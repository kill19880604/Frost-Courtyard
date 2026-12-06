import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import { WebSocketServer } from 'ws';
import { cleanResults } from './results.mjs';
import { referenceSites } from './chrome-extension/site-grants.js';
export { cleanResults } from './results.mjs';

export class SearchBroker {
  socket = null; pending = []; active = null; activeAsset = null;
  pageReader = false; referenceReader = false; assetLane = false; permissionHost = '';
  version = ''; access = {};
  constructor({ timeout = 45000 } = {}) { this.timeout = timeout; }
  get connected() { return this.socket?.readyState === 1; }
  attach(socket) {
    if (this.connected) { socket.close(1008, '只连接一个 Chrome 配置文件'); return; }
    this.socket = socket;
    socket.on('message', raw => {
      let data; try { data = JSON.parse(raw); } catch { return; }
      if (data.type === 'hello') {
        this.pageReader = data.pageReader === true;
        this.referenceReader = data.referenceReader === true;
        this.assetLane = this.referenceReader && data.assetLane === true;
        this.version = typeof data.version === 'string' ? data.version.slice(0, 32) : '';
        this.access = Object.fromEntries(referenceSites.map(({ id }) => [id, data.access?.[id] === true]));
        this.pump();
        return;
      }
      if (data.type === 'ping') { socket.send('{"type":"pong"}'); return; }
      if (data.type !== 'result') return;
      const job = [this.active, this.activeAsset].find(item => item && item.id === data.id);
      if (!job) return;
      if (!job.asset || data.permissionHost) this.permissionHost = data.permissionHost || '';
      if (data.error) { this.finish(job, Error(String(data.error).slice(0, 400))); return; }
      if (job.asset) {
        if (typeof data.image !== 'string') this.finish(job, Error('Chrome 未返回参考图。'));
        else this.finish(job, null, { image: data.image });
        return;
      }
      const results = job.referenceSite && Array.isArray(data.results) ? data.results.slice(0, 8) : cleanResults(data.results);
      this.finish(job, results.length ? null : Error('没有找到可读取的结果，请调整关键词重试。'), { results });
    });
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.pageReader = false;
      this.referenceReader = false;
      this.assetLane = false;
      this.version = ''; this.access = {}; this.permissionHost = '';
      const error = Error('Chrome 搜索扩展已断开，请打开安装扩展的 Chrome。');
      this.finish(this.active, error);
      this.finish(this.activeAsset, error);
      for (const job of this.pending.splice(0)) job.reject(Error('Chrome 搜索扩展已断开。'));
    });
    socket.on('error', () => socket.close());
    this.pump();
  }
  search(query, signal, { url, referenceSite, asset = false } = {}) {
    query = typeof query === 'string' ? query.trim() : '';
    if (!query || query.length > 240) return Promise.reject(Error('搜索关键词需为 1–240 个字符。'));
    if (!this.connected) return Promise.reject(Error('Chrome 搜索尚未连接。请在已登录的 Chrome 中安装并启用「霜庭联网搜索」。'));
    if (referenceSite && !this.referenceReader) return Promise.reject(Error('请在 Chrome 重新加载「霜庭联网搜索」以启用参考图。'));
    if (url && !this.pageReader) return Promise.reject(Error('请在 Chrome 扩展页重新加载「霜庭联网搜索」，以启用登录网页读取。'));
    if (this.pending.filter(job => !this.assetLane || job.asset === asset).length >= 3) return Promise.reject(Error('搜索等待任务较多，请稍后再试。'));
    return new Promise((resolve, reject) => {
      const job = { id: randomUUID(), query, url, referenceSite, asset, resolve, reject };
      const cancel = () => {
        if (this.active === job || this.activeAsset === job) {
          if (this.connected) this.socket.send(JSON.stringify({ type: 'cancel', id: job.id }));
          this.finish(job, Error('搜索已取消。'));
        } else {
          this.pending = this.pending.filter(p => p !== job); job.reject(Error('搜索已取消。'));
        }
      };
      job.cleanup = () => signal?.removeEventListener('abort', cancel);
      const done = fn => value => { job.cleanup(); fn(value); };
      job.resolve = done(resolve); job.reject = done(reject);
      if (signal?.aborted) return job.reject(Error('搜索已取消。'));
      signal?.addEventListener('abort', cancel, { once: true });
      this.pending.push(job); this.pump();
    });
  }
  pump() {
    if (!this.connected) return;
    if (!this.active) this.startJob('active', this.pending.findIndex(job => !this.assetLane || !job.asset));
    if (this.assetLane && !this.activeAsset && !this.active?.asset) this.startJob('activeAsset', this.pending.findIndex(job => job.asset));
  }
  startJob(slot, index) {
    if (index === -1) return;
    const [job] = this.pending.splice(index, 1);
    this[slot] = job;
    job.timer = setTimeout(() => {
      this.socket?.send(JSON.stringify({ type: 'cancel', id: job.id }));
      this.finish(job, Error('Chrome 搜索超时，请检查网络或浏览器验证页面。'));
    }, this.timeout);
    this.socket.send(JSON.stringify({ type: 'search', id: job.id, query: job.query, url: job.url,
      ...(job.referenceSite && { referenceSite: job.referenceSite, asset: job.asset }) }));
  }
  finish(job, error, value) {
    if (!job) return;
    if (this.active === job) this.active = null;
    if (this.activeAsset === job) this.activeAsset = null;
    clearTimeout(job.timer);
    if (error) job.reject(error);
    else job.resolve({ query: job.query, searchedAt: new Date().toISOString(), ...value });
    this.pump();
  }
}

export function installSearch(server) {
  const manifest = JSON.parse(fs.readFileSync(new URL('./chrome-extension/manifest.json', import.meta.url), 'utf8'));
  const extensionId = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)));
  const broker = new SearchBroker();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8_400_000 });
  server.on('upgrade', (req, socket, head) => {
    const expectedHost = `127.0.0.1:${req.socket.localPort || 9190}`;
    if (req.url !== '/search-chrome' || req.headers.host !== expectedHost || req.headers.origin !== `chrome-extension://${extensionId}`) { socket.destroy(); return; }
    sockets.handleUpgrade(req, socket, head, ws => broker.attach(ws));
  });
  return broker;
}
