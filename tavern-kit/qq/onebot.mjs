import { randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { ENDPOINTS } from '../config/endpoints.mjs';

function tokenMatches(expected, actual) {
  if (!expected) return true;
  if (typeof actual !== 'string' || !actual) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function normalizePath(pathname) {
  const cleaned = String(pathname || '/').replace(/\/+$/, '');
  return cleaned || '/';
}

function extractRequestToken(req) {
  const auth = String(req?.headers?.authorization || '');
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  const parsed = URL.parse(req?.url || '/', 'http://127.0.0.1');
  return parsed?.searchParams.get('access_token') || '';
}

export class OneBot {
  socket; server; pending = new Map(); online = false; account = ''; error = ''; stopped = true;
  constructor(
    token,
    onMessage,
    {
      url = ENDPOINTS.onebotForwardUrl,
      transport = 'forward',
      onNotice = null,
      socketFactory = url => new WebSocket(url),
      serverFactory = options => new WebSocketServer(options),
      retryMs = 5000,
      timeoutMs = 45000,
      disabledReason = '',
    } = {},
  ) {
    Object.assign(this, { token, onMessage, onNotice, url, transport, socketFactory, serverFactory, retryMs, timeoutMs, disabledReason });
  }
  dispatchIncoming(event) {
    try {
      const result = this.onMessage(event);
      if (result?.then) void Promise.resolve(result).catch(() => { this.error = 'QQ 入站处理失败，未确认接纳；请核对消息或磁盘后重试。'; });
    } catch { this.error = 'QQ 入站处理失败，未确认接纳；请核对消息或磁盘后重试。'; }
  }
  handlePayload(socket, raw) {
    if (this.socket !== socket || this.stopped) return;
    let event;
    try {
      const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
      event = JSON.parse(text);
    } catch { return; }
    if (!event || typeof event !== 'object') return;
    if (event.echo && this.pending.has(event.echo)) {
      const request = this.pending.get(event.echo);
      this.pending.delete(event.echo); clearTimeout(request.timer);
      event.status === 'ok' && Number(event.retcode || 0) === 0
        ? request.resolve(event.data)
        : request.reject(Error([event.retcode != null && `QQ 返回错误 ${event.retcode}`, event.message || event.wording].filter(Boolean).join(' · ') || 'QQ 未确认请求'));
    } else if (event.post_type === 'message') {
      if (this.online) this.dispatchIncoming(event);
      else if (this.loginQueue?.socket === socket) {
        if (this.loginQueue.messages.length < 100) this.loginQueue.messages.push(event);
        else this.loginQueue.overflow = true;
      }
    } else if (event.post_type === 'notice') {
      this.onNotice?.(event);
    } else if (event.meta_event_type === 'heartbeat' && event.status?.online === false) {
      this.error = 'QQ 账号已离线。';
      this.online = false; this.account = ''; this.loginQueue = null;
      this.rejectPending('QQ 连接中断，发送结果需要核对。');
      socket.close();
    }
  }
  async verifyLogin(socket) {
    if (this.socket !== socket || this.stopped) return;
    const queue = this.loginQueue = { socket, messages: [] };
    try {
      const login = await this.call('get_login_info');
      if (this.socket !== socket || this.stopped || this.loginQueue !== queue) return;
      if (!login?.user_id) throw Error('OneBot 没有返回已登录的账号身份。');
      this.account = String(login.user_id); this.online = true;
      this.error = queue.overflow ? '登录期间消息超过 100 条，请在 QQ 核对未处理消息。' : '';
      for (const event of queue.messages) {
        if (this.socket !== socket || !this.online) break;
        if (String(event.self_id) === this.account) this.dispatchIncoming(event);
      }
    } catch (error) {
      if (this.socket === socket) this.error = error.message;
      socket.close();
    } finally {
      if (this.loginQueue === queue) this.loginQueue = null;
    }
  }
  connect() {
    if(this.disabledReason){this.error=this.disabledReason;return;}
    if (!this.stopped) return;
    this.stopped = false;
    if (this.transport === 'reverse') {
      this.listenReverse();
      return;
    }
    const open = () => {
      if (this.stopped) return;
      const url = new URL(this.url); if (this.token) url.searchParams.set('access_token', this.token);
      const socket = this.socket = this.socketFactory(url.href);
      socket.addEventListener('open', () => { void this.verifyLogin(socket); });
      socket.addEventListener('message', ({ data }) => this.handlePayload(socket, data));
      socket.addEventListener('error', () => { if (this.socket === socket) this.error = 'QQ 尚未登录或 OneBot 接口尚未就绪。'; });
      socket.addEventListener('close', () => {
        if (this.socket !== socket) return;
        this.online = false; this.account = ''; this.socket = null;
        this.rejectPending('QQ 连接中断，发送结果需要核对。');
        if (!this.stopped) this.retry = setTimeout(open, this.retryMs);
      });
    };
    open();
  }
  listenReverse() {
    if(this.disabledReason){this.error=this.disabledReason;return;}
    const parsed = new URL(this.url);
    const expectedPath = normalizePath(parsed.pathname);
    const host = parsed.hostname === 'localhost' ? '127.0.0.1' : parsed.hostname;
    const port = Number(parsed.port || 9192);
    const server = this.server = this.serverFactory({ host, port });
    this.error = `等待外部 OneBot 反向 WebSocket 连入 ${parsed.href}`;
    server.on('error', error => {
      if (this.server === server) this.error = `反向 WebSocket 监听失败：${error.message}`;
    });
    server.on('connection', (socket, req) => {
      if (this.stopped || this.server !== server) { socket.close(1001, 'stopped'); return; }
      const reqPath = normalizePath(URL.parse(req?.url || '/', 'http://127.0.0.1')?.pathname || '/');
      if (expectedPath !== '/' && reqPath !== expectedPath) {
        socket.close(1008, 'invalid path');
        return;
      }
      if (!tokenMatches(this.token, extractRequestToken(req))) {
        this.error = '拒绝了未授权的 OneBot 反向连接，请检查 OneBot Token 配置。';
        socket.close(1008, 'unauthorized');
        return;
      }
      const previous = this.socket;
      this.socket = socket;
      this.online = false;
      this.account = '';
      this.rejectPending('OneBot 反向连接已切换，旧请求需要核对。');
      if (previous && previous !== socket) {
        try { previous.close(1000, 'replaced'); } catch {}
      }
      socket.on('message', data => this.handlePayload(socket, data));
      socket.on('error', () => { if (this.socket === socket) this.error = 'OneBot 反向连接出现异常。'; });
      socket.on('close', () => {
        if (this.socket !== socket) return;
        this.online = false; this.account = ''; this.socket = null;
        this.error = `OneBot 反向连接已断开，等待重连 ${parsed.href}`;
        this.rejectPending('QQ 连接中断，发送结果需要核对。');
      });
      void this.verifyLogin(socket);
    });
  }
  call(action, params = {}) {
    if(this.disabledReason)return Promise.reject(Error(this.disabledReason));
    if (this.socket?.readyState !== 1) return Promise.reject(Error('QQ 未连接。'));
    const echo = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(echo); reject(Error('QQ 请求超时，发送结果需要核对；未自动重发。')); }, this.timeoutMs);
      this.pending.set(echo, { resolve, reject, timer });
      try { this.socket.send(JSON.stringify({ action, params, echo })); }
      catch (error) { clearTimeout(timer); this.pending.delete(echo); reject(error); }
    });
  }
  rejectPending(message) {
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(Error(message)); }
    this.pending.clear();
  }
  stop() {
    this.loginQueue = null;
    this.stopped = true; clearTimeout(this.retry); this.online = false; this.account = '';
    const socket = this.socket; this.socket = null;
    const server = this.server; this.server = null;
    this.rejectPending('OneBot 已停止，未完成的发送需要核对。');
    try { socket?.close(); } catch {}
    try { server?.close(); } catch {}
  }
}
