import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { discardArtifacts } from './cleanup.mjs';

// Dedicated HTTP route handler for /mcp and /api/agent/* session lifecycle endpoints.
export function createAgentRoutes({
  root,
  source,
  workerOrigin,
  webSessions,
  state,
  tasks,
  workspace,
  getAgent,
  getDiagnostics, nativeDiagnostics = false,
  resolveEffectiveBinding = binding => binding,
  hasDeepSeekKey,
  agentContext,
  imageDefaults,
  persist,
  json,
}) {
  async function handle(req, res, url, body, origin) {
    const agent = getAgent();
    const diagnostics = getDiagnostics();
    if (url.pathname === '/mcp') {
      await agent.handle(req, res, body);
      return true;
    }
    if (!url.pathname.startsWith('/api/agent/')) return false;

    if (url.pathname === '/api/agent/catalog' && req.method === 'GET') {
      json(res, 200, agent.catalog());
      return true;
    }
    if (url.pathname === '/api/agent/session' && req.method === 'POST') {
      if (origin === workerOrigin) throw Error('QQ 执行端请使用当前队列任务。');
      const value = body.origin || {}, avatar = String(value.avatar || ''), group = String(value.groupId || '');
      if (!value.chatId || String(value.chatId).length > 500) throw Error('请先打开一个聊天。');
      if (group
        ? path.basename(group) !== group || !fs.existsSync(path.join(source, 'groups', group + '.json'))
        : path.basename(avatar) !== avatar || !fs.existsSync(path.join(source, 'characters', avatar))) {
        throw Error('原角色或群组不存在。');
      }
      for (const [key, session] of webSessions) {
        if (Date.now() - session.seen > 3600000 && !session.state.runs?.some(r => r.status === 'running')) webSessions.delete(key);
      }
      if (webSessions.size >= 50) throw Error('当前工具会话过多，请关闭闲置页面后重试。');
      const id = randomUUID(), config = body.config || {};
      webSessions.set(id, {
        key: id,
        channel: 'web',
        state: { runs: [] },
        seen: Date.now(),
        origin: {
          chatId: String(value.chatId),
          avatar: avatar || null,
          groupId: value.groupId || null,
          name: String(value.name || '当前聊天').slice(0, 100),
        },
        config: {
          imageMode: config.imageMode === 'quality' ? 'quality' : 'preview',
          voiceMode: config.voiceMode === 'quality' ? 'quality' : 'preview',
          voiceSpeed: Math.max(.5, Math.min(2, Number(config.voiceSpeed) || 1)),
          webSearch: config.webSearch === true,
          image: imageDefaults(),
        },
      });
      json(res, 200, { id });
      return true;
    }
    if (url.pathname === '/api/agent/status' && req.method === 'POST') {
      json(res, 200, agent.report(agentContext(body, origin)));
      return true;
    }
    if (url.pathname === '/api/agent/cancel' && req.method === 'POST') {
      const context = agentContext(body, origin);
      context.state.cancelled = true;
      for (const task of tasks.hub.snapshot()) {
        if (task.scope === context.key && task.cancellable && ['running', 'queued'].includes(task.status)) tasks.hub.cancel(task.id);
      }
      if (context.channel === 'qq') await persist();
      json(res, 200, { ok: true });
      return true;
    }
    if (url.pathname === '/api/agent/session/close' && req.method === 'POST') {
      const context = agentContext({ channel: 'web', id: body.id }, origin);
      if (context.state.runs.some(r => r.status === 'running')) {
        if (body.discard) throw Error('工具仍在执行，请先停止或等待完成。');
        context.state.closed = true;
        json(res, 200, { ok: true });
        return true;
      }
      if (body.discard === true) {
        await discardArtifacts(root, 'web', workspace.store, agent.report(context).artifacts);
      }
      webSessions.delete(body.id);
      json(res, 200, { ok: true });
      return true;
    }
    if (url.pathname === '/api/agent/test' && req.method === 'POST') {
      const binding = state.bindings.find(b => b.id === body.id);
      if (!binding) throw Error('请先保存并选择一个会话。');
      const testBinding = body.testModel === 'deepseek-flash'
        ? { ...binding, source: 'deepseek', model: 'deepseek-flash', effort: 'auto' }
        : resolveEffectiveBinding(binding);
      if (!nativeDiagnostics && testBinding.source === 'agy') throw Error('请在工具自检旁选择 DeepSeek Flash，当前会话模型保持不变。');
      if (testBinding.source === 'deepseek' && !hasDeepSeekKey()) throw Error('请先在「对话配置 → 连接」配置 DeepSeek。');
      json(res, 200, await diagnostics.start(testBinding));
      return true;
    }
    if (url.pathname === '/api/agent/test/clear' && req.method === 'POST') {
      json(res, 200, await diagnostics.clear(state.jobs.find(j => j.id === body.id)));
      return true;
    }
    return false;
  }

  return { handle };
}
