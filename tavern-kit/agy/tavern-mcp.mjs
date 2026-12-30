#!/usr/bin/env node
// Standalone stdio MCP server bridging Desktop Antigravity & agy acp sessions to 「霜庭酒馆」.
// Single Source of Truth: NEVER directly edits workspace.json on disk; all reads/writes go through
// the running Tavern bridge HTTP API (http://127.0.0.1:9190) to eliminate concurrent file corruption.

import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { tools } from '../agent/catalog.mjs';
import { z } from 'zod';
import { OWNER_MEMORY_SCOPE } from '../workspace/bm25.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';
import { resolveTavernPaths } from '../config/paths.mjs';

const BRIDGE_URL = process.env.TAVERN_BRIDGE_URL || ENDPOINTS.bridgeUrl;
const BRIDGE_ORIGIN = process.env.TAVERN_BRIDGE_ORIGIN || ENDPOINTS.webUrl;
const SESSION = process.env.TAVERN_TOOL_SESSION;
const DEFAULT_SCOPE = process.env.TAVERN_MCP_SCOPE || OWNER_MEMORY_SCOPE;
const ALLOW_OWNER = process.env.TAVERN_MCP_ALLOW_OWNER !== '0';
const NATIVE_TOOLS=process.env.TAVERN_MCP_NATIVE_TOOLS==='1';

function readBridgeToken() {
  if (process.env.TAVERN_BRIDGE_TOKEN) return process.env.TAVERN_BRIDGE_TOKEN.trim();
  try {
    const tokenFile = path.join(resolveTavernPaths().dataDir, '.bridge-session.token');
    if (fs.existsSync(tokenFile)) return fs.readFileSync(tokenFile, 'utf8').trim();
  } catch {}
  return '';
}

async function bridgeJson(route, body, { timeoutMs = 30_000 } = {}) {
  if (SESSION && route.startsWith('/api/memory')) {
    const url = new URL(route, BRIDGE_URL);
    body = { session: SESSION, action: body ? 'save' : url.pathname.endsWith('/recall') ? 'recall' : 'list', ...Object.fromEntries(url.searchParams), ...body };
    route = '/api/agy/memory';
  }
  let baseHeaders;
  if(NATIVE_TOOLS){const target=new URL(BRIDGE_URL);if(!SESSION||route!=='/api/agy/tool'||body?.session!==SESSION||target.protocol!=='http:'||target.hostname!=='127.0.0.1'||!target.port||target.pathname!=='/'||target.username||target.password||target.search||target.hash)throw Error('原生 ACP 工具仅能访问当前回合的固定本机入口。');route='/_native-acp-tool/v1';baseHeaders={'X-Frost-Acp-Tool-Session':SESSION};}
  else{const tok=readBridgeToken();baseHeaders={Origin:BRIDGE_ORIGIN,...(tok?{'X-Tavern-Token':tok}:{})};}
  const init = body === undefined
    ? { method: 'GET', headers: baseHeaders, signal: AbortSignal.timeout(timeoutMs) }
    : {
        method: 'POST',
        headers: { ...baseHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      };
  const res = await fetch(BRIDGE_URL + route, {...init,redirect:'error'});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data.error || `霜庭服务返回 HTTP ${res.status}`);
  return data;
}

function assertScopeAllowed(scope) {
  const target = scope || DEFAULT_SCOPE;
  if (SESSION && target !== DEFAULT_SCOPE) throw Error('仅允许操作当前会话记忆。');
  if (!ALLOW_OWNER && target === OWNER_MEMORY_SCOPE) {
    throw Error('当前群聊/隔离会话不允许访问主人私有共享记忆。');
  }
  return target;
}

function okText(payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return { content: [{ type: 'text', text }] };
}

export function createTavernMcpServer() {
  const server = new McpServer({ name: 'courtyard-tavern-mcp', version: '1.0.0' });
  if(NATIVE_TOOLS&&!SESSION)throw Error('原生 ACP 工具只向本轮已授权会话开放。');
  if(!NATIVE_TOOLS){
  server.registerTool(
    'tavern_memory_recall',
    {
      title: '召回霜庭记忆（BM25）',
      description: '使用零依赖中文 BM25 按话题关键词从霜庭酒馆记忆库召回相关事实。桌面端 AGY 默认查询主人共享记忆（owner）。',
      inputSchema: {
        query: z.string().describe('要检索的话题或关键词'),
        scope: z.string().optional().describe('可选会话 scope JSON；留空使用当前默认 scope（桌面端为 owner 共享记忆）'),
        includeOwner: z.boolean().optional().describe('是否同时检索 owner 共享记忆（仅私聊/桌面端有效，群聊自动禁止）'),
        limit: z.number().int().min(1).max(20).optional().describe('最多返回条数，默认 6'),
      },
    },
    async ({ query, scope, includeOwner = false, limit = 6 }) => {
      const target = assertScopeAllowed(scope);
      const params = new URLSearchParams({
        scope: target,
        q: query,
        limit: String(limit),
        includeOwner: ALLOW_OWNER && includeOwner ? '1' : '0',
      });
      const result = await bridgeJson('/api/memory/recall?' + params.toString());
      return okText(result);
    },
  );

  server.registerTool(
    'tavern_memory_list',
    {
      title: '列出霜庭固定记忆',
      description: '读取指定 scope 或主人共享记忆库中的全部固定记忆条目。',
      inputSchema: {
        scope: z.string().optional().describe('可选会话 scope JSON；留空使用默认 scope'),
      },
    },
    async ({ scope }) => {
      const target = assertScopeAllowed(scope);
      const result = await bridgeJson('/api/memory?scope=' + encodeURIComponent(target));
      return okText({ scope: target, ...result });
    },
  );

  server.registerTool(
    'tavern_memory_save',
    {
      title: '写入霜庭固定记忆',
      description: '向霜庭酒馆记忆库追加一条持久事实（通过本机 9190 服务原子写入，支持并发版本校验）。',
      inputSchema: {
        text: z.string().min(1).max(2000).describe('要长期记住的清晰事实'),
        quote: z.string().max(500).optional().describe('可选原文摘录或出处说明'),
        scope: z.string().optional().describe('可选目标 scope；留空写入当前默认 scope'),
      },
    },
    async ({ text, quote = '', scope }) => {
      const target = assertScopeAllowed(scope);
      const current = await bridgeJson('/api/memory?scope=' + encodeURIComponent(target));
      const trimmed = text.trim();
      if (current.facts.some(f => f.text === trimmed)) {
        return okText({ saved: false, reason: '相同记忆已存在', revision: current.revision });
      }
      const nextFacts = [...current.facts, { text: trimmed, source: { index: null, quote } }];
      const updated = await bridgeJson('/api/memory', {
        scope: target,
        revision: current.revision,
        facts: nextFacts,
      });
      return okText({ saved: true, scope: target, revision: updated.revision, total: updated.facts.length });
    },
  );

  }
  if (SESSION) {
    for (const { name, title, schema, description } of tools) {
      if (name === 'tavern_search' && process.env.TAVERN_MCP_SEARCH !== '1') continue;
      server.registerTool(name, { title, description, inputSchema: schema }, async (args, ctx) =>
        okText(await bridgeJson('/api/agy/tool', { session: SESSION, name, args, id: String(ctx.mcpReq.id) }, { timeoutMs: 610_000 })));
    }
    return server;
  }

  server.registerTool(
    'tavern_search',
    {
      title: '霜庭联网搜索',
      description: '通过霜庭酒馆本机搜索路由（Exa）查询最新公开网络信息。',
      inputSchema: {
        query: z.string().min(1).describe('搜索关键词'),
        limit: z.number().int().min(1).max(8).optional().describe('返回条数'),
      },
    },
    async ({ query, limit = 5 }) => {
      const result = await bridgeJson('/api/search', {
        query,
        limit,
        allowChrome: false,
        fallbackToChrome: false,
      }, { timeoutMs: 45_000 });
      return okText(result);
    },
  );

  server.registerTool(
    'tavern_draw',
    {
      title: '霜庭本机绘图（ComfyUI）',
      description: '调用本机霜庭绘图工作台生成二次元/插画图片，等待完成后保存并返回本地素材路径。',
      inputSchema: {
        prompt: z.string().min(1).describe('英文或中英混合画面提示词'),
        engine: z.enum(['mossyume', 'anima-3.8b', 'anima-aesthetic', 'anima-turbo', 'krea2-turbo', 'krea2-raw']).optional().describe('绘图引擎，默认 anima-aesthetic'),
        width: z.number().int().optional(),
        height: z.number().int().optional(),
      },
    },
    async ({ prompt, engine = 'anima-aesthetic', width, height }) => {
      const started = await bridgeJson('/api/drawing/start', { prompt, engine, width, height }, { timeoutMs: 30_000 });
      const id = started.id;
      const deadline = Date.now() + 240_000;
      let latest = started;
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 1500));
        latest = await bridgeJson('/api/drawing/status?id=' + encodeURIComponent(id));
        if (['done', 'failed', 'cancelled'].includes(latest.status)) break;
      }
      if (!['done','failed','cancelled'].includes(latest.status)) await bridgeJson('/api/drawing/cancel', { id });
      if (latest.status !== 'done') {
        throw Error(latest.error || `本机绘图未完成（状态：${latest.status}）`);
      }
      const saved = await bridgeJson('/api/drawing/save', { id }, { timeoutMs: 30_000 });
      return okText({ id, status: 'done', file: saved.result.file, attachmentUrl: saved.result.mediaUrl });
    },
  );

  server.registerTool(
    'tavern_agy_quota',
    {
      title: '查询 AGY 5h 与周额度状态',
      description: '读取本机霜庭酒馆记录的 AGY 官方 5 小时剩余额度、周剩余额度以及双重熔断状态。',
      inputSchema: {},
    },
    async () => {
      const result = await bridgeJson('/api/agy/quota');
      return okText(result);
    },
  );

  return server;
}

if (import.meta.main) {
  const server = createTavernMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
