import { spawn } from 'node:child_process';
import { resolveAgyBinary } from './quota.mjs';

// Thin, isolated adapter over the official unmodified `agy acp --stdio` JSON-RPC 2.0 server.
// Keeping protocol details confined to this single file ensures long-term maintainability across CLI updates.
export class AgyAcpClient {
  proc = null;
  readyPromise = null;
  nextId = 1;
  pending = new Map();
  sessionListeners = new Map();
  sessionPolicies = new Map();
  buffer = '';
  agentInfo = null;
  agentCapabilities = null;
  availableModels = [];
  configOptions = [];
  lastError = '';

  constructor({
    agyBin = resolveAgyBinary(),
    cwd = process.cwd(),
    spawnFn = spawn,
    requestTimeoutMs = 180_000,
    initTimeoutMs = 25_000,
  } = {}) {
    Object.assign(this, { agyBin, cwd, spawnFn, requestTimeoutMs, initTimeoutMs });
  }

  get alive() {
    return Boolean(this.proc && this.proc.exitCode === null && !this.proc.killed);
  }

  async ensureReady() {
    if (this.alive && this.agentInfo) return this.agentInfo;
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this.#startAndInitialize().finally(() => { this.readyPromise = null; });
    return this.readyPromise;
  }

  async #startAndInitialize() {
    this.close();
    const proc = this.spawnFn(this.agyBin, ['acp', '--stdio'], {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = proc;
    this.buffer = '';
    this.lastError = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => this.#onStdout(chunk));
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', chunk => {
      const text = String(chunk || '').trim();
      if (text) this.lastError = text.slice(-400);
    });
    proc.once('error', error => {
      this.lastError = `启动官方 agy acp 失败：${error.message}`;
      this.#rejectAll(Error(this.lastError));
      if (this.proc === proc) this.proc = null;
    });
    proc.once('exit', (code, signal) => {
      if (this.proc === proc) {
        this.proc = null;
        this.agentInfo = null;
      }
      this.#rejectAll(Error(`官方 agy acp 进程已退出（code=${code ?? 'null'}, signal=${signal ?? 'none'}）。`));
    });

    const result = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'courtyard-tavern-acp', version: '1.0.0' },
    }, this.initTimeoutMs);
    this.agentInfo = result?.agentInfo || { name: 'Antigravity ACP Server', version: 'unknown' };
    this.agentCapabilities = result?.agentCapabilities || {};
    return this.agentInfo;
  }

  #onStdout(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { continue; }
      this.#dispatch(msg);
    }
  }

  #dispatch(msg) {
    // Response to our request
    if (msg.id !== undefined && !msg.method && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const err = Error(msg.error.message || JSON.stringify(msg.error));
        err.code = msg.error.code;
        err.data = msg.error.data;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Server-initiated request (e.g. tool permission approval)
    if (msg.id !== undefined && msg.method) {
      void this.#handleServerRequest(msg);
      return;
    }

    // Server notification (session/update)
    if (msg.method === 'session/update') {
      const sid = msg.params?.sessionId;
      const update = msg.params?.update;
      if (sid && update) {
        const listener = this.sessionListeners.get(sid);
        listener?.(update);
      }
    }
  }

  async #handleServerRequest(msg) {
    if (msg.method === 'session/request_permission') {
      const sid = msg.params?.sessionId;
      const policy = this.sessionPolicies.get(sid) || 'tavern_only';
      const options = Array.isArray(msg.params?.options) ? msg.params.options : [];
      const title = String(msg.params?.toolCall?.title || msg.params?.toolCall?.name || '').toLowerCase();
      const isTavernMcp = title.includes('tavern_') || title.includes('tavern-mcp');
      const allow = policy === 'allow_all' || (policy === 'tavern_only' && isTavernMcp);
      const chosen = allow
        ? options.find(o => /allow_once|allow_always|allow/i.test(o.kind || o.optionId || '')) || options[0]
        : options.find(o => /reject_once|reject|deny/i.test(o.kind || o.optionId || '')) || options.at(-1);
      const result = chosen
        ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
        : { outcome: { outcome: 'cancelled' } };
      this.#write({ jsonrpc: '2.0', id: msg.id, result });
      return;
    }
    this.#write({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Unsupported client method: ${msg.method}` },
    });
  }

  #write(payload) {
    if (!this.alive || !this.proc?.stdin?.writable) throw Error('官方 agy acp 未连接。');
    this.proc.stdin.write(JSON.stringify(payload) + '\n');
  }

  request(method, params = {}, timeoutMs = this.requestTimeoutMs) {
    if (!this.alive) return Promise.reject(Error('官方 agy acp 未启动。'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error(`AGY ACP 请求 ${method} 超时。`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.#write({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method, params = {}) {
    if (!this.alive) return;
    try { this.#write({ jsonrpc: '2.0', method, params }); } catch {}
  }

  #rejectAll(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  async createSession({
    cwd = this.cwd,
    mcpServers = [],
    systemPromptAppend = '',
    modelId = '',
    thoughtLevel = '',
    permissionPolicy = 'tavern_only',
  } = {}) {
    await this.ensureReady();
    const params = {
      cwd,
      mcpServers,
      ...(systemPromptAppend ? { _meta: { antigravity: { systemPrompt: { append: systemPromptAppend } } } } : {}),
    };
    const result = await this.request('session/new', params, 30_000);
    const sessionId = result?.sessionId;
    if (!sessionId) throw Error('官方 agy acp 未返回有效的 sessionId。');

    if (Array.isArray(result?.models?.availableModels) && result.models.availableModels.length) {
      this.availableModels = result.models.availableModels;
    }
    if (Array.isArray(result?.configOptions) && result.configOptions.length) {
      this.configOptions = result.configOptions;
    }
    this.sessionPolicies.set(sessionId, permissionPolicy);

    if (modelId) {
      await this.setModel(sessionId, modelId, thoughtLevel).catch(() => {});
    }
    return {
      sessionId,
      currentModelId: result?.models?.currentModelId || '',
      availableModels: this.availableModels,
      configOptions: this.configOptions,
    };
  }

  async setModel(sessionId, modelId, thoughtLevel = '') {
    if (!sessionId || !modelId) return;
    // Try direct model selection first (for full modelId like gemini-4-neon-high)
    const matchFull = this.availableModels.some(m => m.modelId === modelId);
    if (matchFull) {
      try {
        await this.request('session/set_model', { sessionId, modelId }, 15_000);
        return;
      } catch {
        // Fall back to config option below if set_model isn't supported for this model
      }
    }
    // Strip trailing effort suffix if setting base model via config option
    const effortMatch = /-(low|medium|high|xhigh)$/i.exec(modelId);
    const baseModel = effortMatch ? modelId.slice(0, -effortMatch[0].length) : modelId;
    const resolvedThought = thoughtLevel && thoughtLevel !== 'auto'
      ? thoughtLevel
      : effortMatch ? effortMatch[1].toLowerCase() : '';
    await this.request('session/set_config_option', {
      sessionId,
      configId: 'model',
      value: baseModel,
    }, 15_000).catch(() => {});
    if (resolvedThought) {
      await this.request('session/set_config_option', {
        sessionId,
        configId: 'thought_level',
        value: resolvedThought,
      }, 15_000).catch(() => {});
    }
  }

  async prompt(sessionId, blocks, { onChunk, onThought, onUsage, onTool, signal } = {}) {
    await this.ensureReady();
    let text = '';
    let thought = '';
    let latestUsed = 0;
    let contextSize = 0;

    const listener = update => {
      const kind = update?.sessionUpdate;
      if (kind === 'agent_message_chunk') {
        const piece = update?.content?.type === 'text' ? String(update.content.text || '') : '';
        if (piece) {
          text += piece;
          onChunk?.(piece);
        }
      } else if (kind === 'agent_thought_chunk') {
        const piece = update?.content?.type === 'text' ? String(update.content.text || '') : '';
        if (piece) {
          thought += piece;
          onThought?.(piece);
        }
      } else if (kind === 'usage_update') {
        if (Number.isFinite(Number(update.used))) latestUsed = Number(update.used);
        if (Number.isFinite(Number(update.size))) contextSize = Number(update.size);
        onUsage?.({ used: latestUsed, size: contextSize });
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        onTool?.(update);
      }
    };

    const onAbort = () => {
      this.notify('session/cancel', { sessionId });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    this.sessionListeners.set(sessionId, listener);

    try {
      const result = await this.request('session/prompt', { sessionId, prompt: blocks }, this.requestTimeoutMs);
      return {
        text: text.trim(),
        thought: thought.trim(),
        stopReason: result?.stopReason || 'end_turn',
        usage: {
          ...(result?.usage || {}),
          used: latestUsed || result?.usage?.totalTokens || 0,
          size: contextSize,
        },
      };
    } finally {
      this.sessionListeners.delete(sessionId);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async closeSession(sessionId) {
    if (!sessionId) return;
    this.sessionListeners.delete(sessionId);
    this.sessionPolicies.delete(sessionId);
    if (!this.alive) return;
    await this.request('session/close', { sessionId }, 10_000).catch(() => {});
  }

  close() {
    this.#rejectAll(Error('AGY ACP 客户端已关闭。'));
    this.sessionListeners.clear();
    this.sessionPolicies.clear();
    const proc = this.proc;
    this.proc = null;
    this.agentInfo = null;
    if (proc && proc.exitCode === null) {
      try { proc.kill(); } catch {}
    }
  }
}
