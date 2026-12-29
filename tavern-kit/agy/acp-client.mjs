import { spawn } from 'node:child_process';
import { resolveAgyBinary } from './quota.mjs';
import {requireManagedEngine,managedChildEnvironment} from '../config/managed-execution.mjs';

// Thin, isolated adapter over the official unmodified `agy acp --stdio` JSON-RPC 2.0 server.
// Keeping protocol details confined to this single file ensures long-term maintainability across CLI updates.
export class AgyAcpClient {
  proc = null;
  generation = 0;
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
    managedRoot, env=process.env,
    agyBin = resolveAgyBinary(env,managedRoot),
    cwd = process.cwd(),
    spawnFn = spawn,
    requestTimeoutMs = 180_000,
    initTimeoutMs = 25_000,
  } = {}) {
    Object.assign(this, { agyBin, cwd, spawnFn, requestTimeoutMs, initTimeoutMs, managedRoot, env });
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
    const spec=requireManagedEngine('agy-acp',{root:this.managedRoot,env:this.env,requestedExe:this.agyBin || undefined});
    const proc = this.spawnFn(spec?.exe || this.agyBin, spec?.args || ['acp', '--stdio'], {
      cwd: spec?.cwd || this.cwd,
      ...(spec?{env:managedChildEnvironment(spec,this.env)}:{}),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = proc;
    this.generation++;
    this.availableModels = [];
    this.configOptions = [];
    this.buffer = '';
    this.lastError = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => { if (this.proc === proc) this.#onStdout(chunk); });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', chunk => {
      if (this.proc !== proc) return;
      const text = String(chunk || '').trim();
      if (text) this.lastError = text.slice(-400);
    });
    const disconnect = message => {
      if (this.proc !== proc) return;
      this.lastError = message;
      this.close(message);
    };
    proc.once('error', error => disconnect('启动官方 agy acp 失败：' + error.message));
    proc.stdin.on('error', error => disconnect('AGY 通信中断：' + error.message));
    proc.once('exit', (code, signal) => disconnect('官方 agy acp 进程已退出（' + (signal || code) + '）。'));

    const result = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'courtyard-tavern-acp', version: '1.0.0' },
    }, this.initTimeoutMs).catch(error => {
      disconnect(error.message);
      throw error;
    });
    if (this.proc !== proc) throw Error('AGY 初始化时连接已关闭。');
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

  static isAllowedTavernToolName(rawName) {
    const canonical = String(rawName || '').trim().toLowerCase();
    return /^(?:(?:mcp__)?tavern-mcp(?:__|[. :/]+))?tavern_(?:memory_(?:list|recall|save)|plan|image|speech|search)$/i.test(canonical);
  }

  static isAllowedNativeToolName(rawName){return /^(?:(?:mcp__)?tavern-mcp(?:__|[. :/]+))?tavern_(?:plan|image|speech|search)$/i.test(String(rawName||'').trim());}
  async #handleServerRequest(msg) {
    if (msg.method === 'session/request_permission') {
      const sid = msg.params?.sessionId;
      const policy = this.sessionPolicies.get(sid) || 'tavern_only';
      const options = Array.isArray(msg.params?.options) ? msg.params.options : [];
      // Prefer canonical tool name; if present, never allow a spoofed display title to override it.
      // Only fall back to title when ACP omits name/toolName entirely.
      const explicitName = String(msg.params?.toolCall?.name || msg.params?.toolCall?.toolName || '').trim();
      const targetName = explicitName || String(msg.params?.toolCall?.title || '').trim();
      const isTavernMcp = AgyAcpClient.isAllowedTavernToolName(targetName);
      const allow = policy === 'allow_all' || (policy === 'tavern_only' && isTavernMcp) || (policy==='native_tavern_tools'&&AgyAcpClient.isAllowedNativeToolName(targetName));
      const chosen = allow
        ? options.find(o => /^(allow_once|allow)$/i.test(o.kind || o.optionId || ''))
        : options.find(o => /^(reject_once|reject|deny)$/i.test(o.kind || o.optionId || ''));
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
    signal,
  } = {}) {
    signal?.throwIfAborted();
    await this.ensureReady();
    signal?.throwIfAborted();
    const params = {
      cwd,
      mcpServers,
      ...(systemPromptAppend ? { _meta: { antigravity: { systemPrompt: { append: systemPromptAppend } } } } : {}),
    };
    const result = await this.request('session/new', params, 30_000);
    const sessionId = result?.sessionId;
    if (!sessionId) throw Error('官方 agy acp 未返回有效的 sessionId。');

    if (signal?.aborted) {
      await this.closeSession(sessionId);
      signal.throwIfAborted();
    }
    if (Array.isArray(result?.models?.availableModels) && result.models.availableModels.length) {
      this.availableModels = result.models.availableModels;
    }
    if (Array.isArray(result?.configOptions) && result.configOptions.length) {
      this.configOptions = result.configOptions;
    }
    this.sessionPolicies.set(sessionId, permissionPolicy);

    if (modelId) {
      try { await this.setModel(sessionId, modelId, thoughtLevel); }
      catch (error) { await this.closeSession(sessionId); throw error; }
    }
    if (signal?.aborted) {
      await this.closeSession(sessionId);
      signal.throwIfAborted();
    }
    return {
      sessionId,
      currentModelId: modelId || result?.models?.currentModelId || '',
      availableModels: result.models?.availableModels || [],
      configOptions: this.configOptions,
    };
  }

  async setModel(sessionId, modelId, thoughtLevel = '') {
    if (!sessionId || !modelId) return;
    const suffix = /-(low|medium|high|xhigh)$/i.exec(modelId)?.[1];
    const explicit = thoughtLevel && thoughtLevel !== 'auto';
    if (this.availableModels.some(m => m.modelId === modelId)) {
      try {
        await this.request('session/set_model', { sessionId, modelId }, 15_000);
      } catch (error) {
        if (!/unsupported|not supported|method not found|-32601/i.test(error.message)) throw error;
        return this.configureModel(sessionId, modelId, thoughtLevel, suffix);
      }
      if (explicit && thoughtLevel !== suffix) {
        await this.request('session/set_config_option', { sessionId, configId: 'thought_level', value: thoughtLevel }, 15_000);
      }
      return;
    }
    await this.configureModel(sessionId, modelId, thoughtLevel, suffix);
  }

  async configureModel(sessionId, modelId, thoughtLevel, suffix) {
    const set = (configId, value) => this.request('session/set_config_option', { sessionId, configId, value }, 15_000);
    await set('model', suffix ? modelId.slice(0, -suffix.length - 1) : modelId);
    const effort = thoughtLevel && thoughtLevel !== 'auto' ? thoughtLevel : suffix;
    if (effort) await set('thought_level', effort);
  }

  async prompt(sessionId, blocks, { onChunk, onThought, onUsage, onTool, signal } = {}) {
    signal?.throwIfAborted();
    await this.ensureReady();
    signal?.throwIfAborted();
    let text = '';
    let thought = '';
    let latestUsed = 0;
    let contextSize = 0;
    let policyViolation = null;
    const policy = this.sessionPolicies.get(sessionId) || 'tavern_only';

    const listener = update => {
      if (signal?.aborted) return;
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
        // Guard against auto-approved built-in workspace tools (e.g. read_file/list_dir) that skip request_permission.
        const toolName = String(update?.toolCall?.name || update?.name || update?.toolName || '').trim();
        if (toolName && policy !== 'allow_all' && (policy === 'deny_all' || !(policy==='native_tavern_tools'?AgyAcpClient.isAllowedNativeToolName(toolName):AgyAcpClient.isAllowedTavernToolName(toolName)))) {
          if (!policyViolation) {
            policyViolation = Error(`已拦截未授权的内置工具调用：${toolName}`);
            this.notify('session/cancel', { sessionId });
          }
          return;
        }
        onTool?.(update);
      }
    };

    const onAbort = () => {
      this.notify('session/cancel', { sessionId });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    this.sessionListeners.set(sessionId, listener);

    try {
      signal?.throwIfAborted();
      const result = await this.request('session/prompt', { sessionId, prompt: blocks }, this.requestTimeoutMs);
      signal?.throwIfAborted();
      if (policyViolation) throw policyViolation;
      if(result?.stopReason !== 'end_turn'){
        const cancelled=result?.stopReason==='cancelled';
        const err=Object.assign(Error(cancelled?'这次生成已取消。':'ACP 未返回完整结束回执，不保存或送达。'),{code:cancelled?'cancelled':'incomplete_stream',statusCode:cancelled?499:502});
        if(text)Object.defineProperty(err,'partialDraft',{value:text,enumerable:false});
        throw err;
      }
      return {
        text: text.trim(),
        thought: thought.trim(),
        stopReason: result.stopReason,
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

  close(message = 'AGY ACP 客户端已关闭。') {
    this.#rejectAll(Error(message));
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
