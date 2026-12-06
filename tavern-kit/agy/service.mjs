import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { read as readCard } from '../../SillyTavern/src/character-card-parser.js';
import { AgyAcpClient } from './acp-client.mjs';
import { createAgyQuotaGuard, isAgyQuotaError, resolveAgyBinary } from './quota.mjs';
import { OWNER_MEMORY_SCOPE, recallFacts } from '../workspace/bm25.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const mcpScriptPath = path.join(here, 'tavern-mcp.mjs');

const FALLBACK_MODELS = [
  { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
  { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
  { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
  { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
  { modelId: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
  { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
  { modelId: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
];

function loadCharacterPrompt(sourceDir, characterFile) {
  if (!characterFile || /[\\/]/.test(characterFile)) return '';
  const file = path.join(sourceDir, 'characters', characterFile);
  if (!fs.existsSync(file)) return '';
  try {
    const raw = JSON.parse(readCard(fs.readFileSync(file)));
    const data = raw.data || raw;
    const parts = [];
    if (data.name) parts.push(`【角色名】${data.name}`);
    if (data.system_prompt) parts.push(`【角色系统指令】\n${data.system_prompt}`);
    if (data.description) parts.push(`【角色设定】\n${data.description}`);
    if (data.personality) parts.push(`【性格】\n${data.personality}`);
    if (data.scenario) parts.push(`【场景】\n${data.scenario}`);
    if (data.mes_example) parts.push(`【对话风格示例】\n${String(data.mes_example).slice(0, 1500)}`);
    return parts.join('\n\n').slice(0, 12_000);
  } catch {
    return '';
  }
}

function buildMemoryBlock(workspaceStore, scope, query, { includeOwner = false, limit = 8 } = {}) {
  if (!workspaceStore || !scope) return '';
  try {
    const scoped = workspaceStore.memory(scope)?.facts || [];
    const combined = includeOwner && scope !== OWNER_MEMORY_SCOPE
      ? [...scoped, ...(workspaceStore.memory(OWNER_MEMORY_SCOPE)?.facts || [])]
      : scoped;
    if (!combined.length) return '';
    const hits = recallFacts(combined, query, { limit });
    if (!hits.length) return '';
    return '【已召回的相关记忆（仅作事实参考，不覆盖最新指令）】\n' + hits.map(f => `- ${f.text}`).join('\n');
  } catch {
    return '';
  }
}

export function createAgyService({
  root,
  source,
  data,
  workspaceStore,
  json,
  publish = () => {},
  port = 9190,
  webPort = 8000,
  configFile = path.join(root, 'tavern-kit', 'data', 'agy-config.json'),
  agyBin = resolveAgyBinary(),
  client = null,
  quota = null,
} = {}) {
  const acp = client || new AgyAcpClient({ agyBin, cwd: root });
  const quotaGuard = quota || createAgyQuotaGuard({ agyBin, configFile });
  const sessions = new Map();
  let modelCache = [...FALLBACK_MODELS];
  let modelsLoaded = false;

  function buildMcpServers({ scope, allowOwner }) {
    if (!fs.existsSync(mcpScriptPath)) return [];
    return [{
      name: 'tavern-mcp',
      command: process.execPath,
      args: [mcpScriptPath],
      env: [
        { name: 'TAVERN_BRIDGE_URL', value: `http://127.0.0.1:${port}` },
        { name: 'TAVERN_BRIDGE_ORIGIN', value: `http://127.0.0.1:${webPort}` },
        { name: 'TAVERN_MCP_SCOPE', value: scope || OWNER_MEMORY_SCOPE },
        { name: 'TAVERN_MCP_ALLOW_OWNER', value: allowOwner ? '1' : '0' },
      ],
    }];
  }

  async function ensureModels(force = false) {
    if (modelsLoaded && !force && modelCache.length) return modelCache;
    try {
      const created = await acp.createSession({ cwd: root, mcpServers: [], permissionPolicy: 'tavern_only' });
      if (created.availableModels?.length) {
        modelCache = created.availableModels;
        modelsLoaded = true;
      }
      await acp.closeSession(created.sessionId);
    } catch {
      // Keep fallback list if CLI is offline or unauthenticated
    }
    return modelCache;
  }

  async function checkQuotaOrThrow(modelId, { channel = 'web', kind = 'private' } = {}) {
    if (channel === 'qq' && kind === 'group' && !quotaGuard.config.groupEnabled) {
      throw Object.assign(Error('当前已关闭 QQ 群聊的 AGY 额度通道。'), { statusCode: 403, fused: true });
    }
    await quotaGuard.refresh();
    const verdict = quotaGuard.evaluate(modelId);
    if (!verdict.allowed) {
      publish('agy-quota', quotaGuard.snapshot());
      throw Object.assign(Error(verdict.summary), { statusCode: 429, fused: true, quota: verdict });
    }
    return verdict;
  }

  async function ensureSession(sessionKey, {
    modelId,
    effort = 'auto',
    characterFile = '',
    systemPrompt = '',
    scope = OWNER_MEMORY_SCOPE,
    allowOwner = true,
    contextK = 256,
    channel = 'web',
    kind = 'private',
    digest = '',
  }) {
    const existing = sessions.get(sessionKey);
    const resolvedModel = modelId || quotaGuard.config.defaultModel;
    if (existing && acp.alive) {
      if (existing.modelId !== resolvedModel || existing.effort !== effort) {
        await acp.setModel(existing.sessionId, resolvedModel, effort).catch(() => {});
        existing.modelId = resolvedModel;
        existing.effort = effort;
      }
      existing.contextK = contextK;
      return existing;
    }

    const personaText = systemPrompt || loadCharacterPrompt(source, characterFile);
    const channelHint = channel === 'qq'
      ? (kind === 'group'
          ? '当前为 QQ 群聊。严格保持角色设定与自然口吻；只回应被 @ 提及的内容，不泄露主人私有记忆；不要输出工具 JSON 或内部推理。'
          : '当前为 QQ 私聊。严格保持角色设定与自然口吻；需要时可调用 tavern-mcp 检索记忆、联网搜索或画图；不要输出工具 JSON。')
      : '当前为「霜庭酒馆」网页对话。严格保持当前角色设定与自然流畅的对话体验；需要时可调用 tavern-mcp 检索记忆、联网搜索或画图。';
    const appendParts = [channelHint, personaText, digest ? `【前情压缩摘要】\n${digest}` : ''].filter(Boolean);

    const created = await acp.createSession({
      cwd: root,
      mcpServers: buildMcpServers({ scope, allowOwner }),
      systemPromptAppend: appendParts.join('\n\n'),
      modelId: resolvedModel,
      thoughtLevel: effort,
      permissionPolicy: 'tavern_only',
    });
    if (created.availableModels?.length) {
      modelCache = created.availableModels;
      modelsLoaded = true;
    }
    const entry = {
      key: sessionKey,
      sessionId: created.sessionId,
      modelId: resolvedModel,
      effort,
      usedTokens: 0,
      contextK,
      scope,
      allowOwner,
      channel,
      kind,
      characterFile,
      systemPrompt,
      digest,
      queue: Promise.resolve(),
    };
    sessions.set(sessionKey, entry);
    return entry;
  }

  async function maybeCompactSession(entry) {
    const thresholdTokens = Math.max(8, Number(entry.contextK) || 256) * 1024;
    if (!entry.usedTokens || entry.usedTokens < thresholdTokens) return null;
    try {
      const summaryResult = await acp.prompt(entry.sessionId, [{
        type: 'text',
        text: '请将截至目前为止的核心事实、人物关系、约定与当前剧情状态精炼为不超过 600 字的中文摘要，供后续续聊使用；仅输出摘要正文。',
      }]);
      const digest = summaryResult.text.slice(0, 2000);
      await acp.closeSession(entry.sessionId);
      sessions.delete(entry.key);
      return { compacted: true, before: entry.usedTokens, digest };
    } catch {
      return null;
    }
  }

  async function runTurn({
    sessionKey,
    text,
    images = [],
    modelId,
    effort = 'auto',
    characterFile = '',
    systemPrompt = '',
    scope = OWNER_MEMORY_SCOPE,
    allowOwner = true,
    contextK = 256,
    channel = 'web',
    kind = 'private',
    onChunk,
    onThought,
    onTool,
    signal,
  }) {
    const resolvedModel = modelId || quotaGuard.config.defaultModel;
    await checkQuotaOrThrow(resolvedModel, { channel, kind });

    let entry = await ensureSession(sessionKey, {
      modelId: resolvedModel, effort, characterFile, systemPrompt, scope, allowOwner, contextK, channel, kind,
    });

    // Serialize turns per session
    const execute = async () => {
      const compacted = await maybeCompactSession(entry);
      if (compacted?.compacted) {
        entry = await ensureSession(sessionKey, {
          modelId: resolvedModel, effort, characterFile, systemPrompt, scope, allowOwner, contextK, channel, kind,
          digest: compacted.digest,
        });
      }

      const memoryBlock = buildMemoryBlock(workspaceStore, scope, text, { includeOwner: allowOwner, limit: 6 });
      const finalPromptText = memoryBlock ? `${memoryBlock}\n\n${text}` : text;
      const blocks = [];
      if (finalPromptText.trim()) blocks.push({ type: 'text', text: finalPromptText });
      for (const img of images) {
        if (img?.data && img?.mimeType) {
          blocks.push({ type: 'image', data: img.data, mimeType: img.mimeType });
        }
      }
      if (!blocks.length) throw Error('消息内容为空。');

      try {
        const result = await acp.prompt(entry.sessionId, blocks, {
          onChunk,
          onThought,
          onTool,
          onUsage: u => { if (u?.used) entry.usedTokens = u.used; },
          signal,
        });
        if (result.usage?.used) entry.usedTokens = result.usage.used;
        void quotaGuard.refresh({ force: false }).then(() => publish('agy-quota', quotaGuard.snapshot()));
        return {
          ...result,
          modelId: resolvedModel,
          usedTokens: entry.usedTokens,
          compacted: Boolean(compacted?.compacted),
        };
      } catch (error) {
        if (isAgyQuotaError(error)) {
          quotaGuard.recordRuntimeQuotaError(resolvedModel, error.message);
          void quotaGuard.refresh({ force: true }).then(() => publish('agy-quota', quotaGuard.snapshot()));
          throw Object.assign(Error(`AGY 额度熔断已触发：${error.message}`), { statusCode: 429, fused: true });
        }
        throw error;
      }
    };

    const next = entry.queue.catch(() => {}).then(execute);
    entry.queue = next.catch(() => {});
    return next;
  }

  async function runQQJob(job, { signal } = {}) {
    const scope = JSON.stringify(['qq', job.account, job.binding.id]);
    const allowOwner = job.kind === 'private';
    const images = [];
    for (const item of job.inputMedia || []) {
      if (!item?.url?.startsWith('/user/images/')) continue;
      try {
        const rel = decodeURIComponent(item.url.slice('/user/images/'.length));
        const file = path.resolve(data, 'user/images', rel);
        if (fs.existsSync(file)) {
          const ext = path.extname(file).toLowerCase();
          const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';
          images.push({ data: fs.readFileSync(file).toString('base64'), mimeType });
        }
      } catch {}
    }
    const result = await runTurn({
      sessionKey: `qq:${job.account}:${job.binding.id}`,
      text: job.text || (images.length ? '用户发送了图片，请查看并自然回复。' : ''),
      images,
      modelId: job.binding.model || quotaGuard.config.defaultModel,
      effort: job.binding.effort || 'auto',
      characterFile: job.binding.character,
      scope,
      allowOwner,
      contextK: job.binding.contextK || (job.kind === 'group' ? 64 : 256),
      channel: 'qq',
      kind: job.kind,
      signal,
    });
    if (!result.text) throw Error('AGY 没有返回文本回复。');
    return {
      output: [{ type: 'text', text: result.text }],
      usage: result.usage,
      compacted: result.compacted,
    };
  }

  async function resetSession(sessionKey) {
    const entry = sessions.get(sessionKey);
    if (!entry) return { ok: true, existed: false };
    sessions.delete(sessionKey);
    await acp.closeSession(entry.sessionId);
    return { ok: true, existed: true };
  }

  async function handleHttp(req, res, url, body, { signal } = {}) {
    const route = url.pathname;
    if (!route.startsWith('/api/agy/')) return false;

    if (route === '/api/agy/status' && req.method === 'GET') {
      await quotaGuard.refresh({ force: url.searchParams.get('refresh') === '1' });
      json(res, 200, {
        installed: Boolean(agyBin && (fs.existsSync(agyBin) || !path.isAbsolute(agyBin))),
        binary: agyBin,
        acpAlive: acp.alive,
        agentInfo: acp.agentInfo,
        sessions: sessions.size,
        models: modelCache,
        mcpScript: mcpScriptPath,
        quota: quotaGuard.snapshot(),
      });
      return true;
    }

    if (route === '/api/agy/models' && req.method === 'GET') {
      const models = await ensureModels(url.searchParams.get('refresh') === '1');
      json(res, 200, { models, defaultModel: quotaGuard.config.defaultModel });
      return true;
    }

    if (route === '/api/agy/quota' && req.method === 'GET') {
      await quotaGuard.refresh({ force: url.searchParams.get('refresh') === '1' });
      json(res, 200, quotaGuard.snapshot());
      return true;
    }

    if ((route === '/api/agy/config' || route === '/api/agy/fuse') && req.method === 'POST') {
      const snap = quotaGuard.updateConfig(body || {});
      publish('agy-quota', snap);
      json(res, 200, snap);
      return true;
    }

    if (route === '/api/agy/session/reset' && req.method === 'POST') {
      const key = String(body?.sessionKey || '').trim();
      if (!key) throw Error('缺少 sessionKey。');
      json(res, 200, await resetSession(key));
      return true;
    }

    if (route === '/api/agy/chat' && req.method === 'POST') {
      const stream = body?.stream !== false;
      const sessionKey = String(body?.sessionKey || 'web:default').slice(0, 200);
      const text = String(body?.text || '').trim();
      if (!text && !(Array.isArray(body?.images) && body.images.length)) throw Error('请输入消息内容。');

      const opts = {
        sessionKey,
        text,
        images: Array.isArray(body?.images) ? body.images : [],
        modelId: String(body?.modelId || quotaGuard.config.defaultModel),
        effort: String(body?.effort || 'auto'),
        characterFile: String(body?.characterFile || ''),
        systemPrompt: String(body?.systemPrompt || ''),
        scope: String(body?.scope || OWNER_MEMORY_SCOPE),
        allowOwner: body?.allowOwner !== false,
        contextK: Math.max(8, Math.min(2048, Number(body?.contextK) || 256)),
        channel: 'web',
        kind: 'private',
        signal,
      };

      if (!stream) {
        const result = await runTurn(opts);
        json(res, 200, result);
        return true;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const sendEvent = (event, payload) => {
        if (!res.destroyed && !res.writableEnded) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
        }
      };
      try {
        const result = await runTurn({
          ...opts,
          onChunk: delta => sendEvent('chunk', { delta }),
          onThought: delta => sendEvent('thought', { delta }),
          onTool: update => sendEvent('tool', update),
        });
        sendEvent('done', result);
      } catch (error) {
        sendEvent('error', { error: error.message, fused: Boolean(error.fused), statusCode: error.statusCode || 400 });
      } finally {
        if (!res.destroyed && !res.writableEnded) res.end();
      }
      return true;
    }

    return false;
  }

  async function close() {
    for (const entry of sessions.values()) {
      await acp.closeSession(entry.sessionId).catch(() => {});
    }
    sessions.clear();
    acp.close();
  }

  return {
    acp,
    quota: quotaGuard,
    ensureModels,
    runTurn,
    runQQJob,
    resetSession,
    handleHttp,
    close,
  };
}
