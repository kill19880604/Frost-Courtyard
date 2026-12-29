// Real Work -> MCP -> local services check. Never connects to or sends through OneBot.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { AuthStore } from './gateway/auth.mjs';
import { ENDPOINTS } from './config/endpoints.mjs';
import { resolveTavernPaths } from './config/paths.mjs';
import { readMcpResponse } from '../extensions/courtyard-workspace/mcp-client.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const paths = resolveTavernPaths({ root });
const source = path.join(root, 'SillyTavern/data/default-user');
const settings = JSON.parse(fs.readFileSync(path.join(source, 'settings.json'), 'utf8'));
const store = await new AuthStore(paths.dataDir).init();
const model = settings.oai_settings.custom_model;
function readBridgeToken() {
  if (process.env.TAVERN_BRIDGE_TOKEN) return process.env.TAVERN_BRIDGE_TOKEN.trim();
  try {
    const tokenFile = path.join(paths.dataDir, '.bridge-session.token');
    if (fs.existsSync(tokenFile)) return fs.readFileSync(tokenFile, 'utf8').trim();
  } catch {}
  return '';
}
const bridgeToken = readBridgeToken();
const headers = { Origin: ENDPOINTS.webUrl, 'Content-Type': 'application/json', ...(bridgeToken ? { 'X-Tavern-Token': bridgeToken } : {}) };
async function api(route, body) {
  const response = await fetch(ENDPOINTS.bridgeUrl + route, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000) });
  const result = await response.json(); if (!response.ok) throw Error(result.error || '本机接口失败'); return result;
}
async function rpc(method, params) {
  const id = randomUUID();
  return readMcpResponse(await fetch(ENDPOINTS.bridgeUrl + '/mcp', { method: 'POST', headers: { ...headers, Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal: AbortSignal.timeout(600000) }), id);
}
await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'tavern-maintenance', version: '1.0.0' } });
const catalogue = await api('/api/agent/catalog'), discovery = await rpc('tools/list', {});
const tools = discovery.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema, strict: true } }));
const toolNames = { search: 'tavern_search', image: 'tavern_image', speech: 'tavern_speech' };
const intentOnly = process.argv.includes('--intent');
const cases = intentOnly ? [
  ['晚上好，今天想聊些什么？', []],
  ['刚才那一幕很好看，给我画成一张图吧', ['image']],
  ['姐姐，我想听你把刚才那段故事讲出来', ['speech']],
  ['先搜索白龙的资料，再画一张图，并用语音介绍', ['search', 'image', 'speech']],
  ['不要配图，也不要语音，只陪我聊一会儿', []],
  ['酒馆为什么无法生成语音？先解释原理，不要实际生成', []],
] : [['先搜索 Google Chrome 官方帮助资料，再用快速模式画一张 512×768 的白色玫瑰放在淡紫桌上的二次元插画，最后用快速语音说：这是本机工具链验收。', ['search', 'image', 'speech']]];
const results = [];
for (const [text, expected] of cases) {
  const created = await api('/api/agent/session', { origin: { avatar: fs.readdirSync(path.join(source, 'characters')).find(f => f.endsWith('.png')), chatId: 'agent-check-' + randomUUID(), name: '工具链维护验收' }, config: { webSearch: true, imageMode: 'preview', voiceMode: 'preview', voiceSpeed: 1 } });
  const reference = { channel: 'web', id: created.id }, started = Date.now();
  const messages = [{ role: 'system', content: catalogue.policy + '\n本轮会话联网已开启，允许按需搜索。默认快速配图、快速语音。当前故事中的白龙为通用奇幻形象。' }, { role: 'assistant', content: '上段故事：白龙姐姐坐在窗边，银白长发垂落肩头，望着淡紫色的晚霞，讲起一朵白玫瑰的故事。' }, { role: 'user', content: text }];
  let choice = 'tavern_plan', plan, report, turns = 0;
  const completed = new Set(), attempts = {};
  try {
    for (; turns < 8; turns++) {
      const response = await fetch('http://127.0.0.1:9090/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + store.data.localKey }, body: JSON.stringify({ model, messages, tools, tool_choice: choice ? { type: 'function', function: { name: choice } } : 'none', stream: false, reasoning_effort: 'low' }), signal: AbortSignal.timeout(300000) });
      const value = await response.json(); if (!response.ok) throw Error(value.error?.message || 'Work 工具请求失败。');
      const message = value.choices?.[0]?.message; if (!message) throw Error('模型响应缺少 message。');
      messages.push(message);
      if (!message.tool_calls?.length) break;
      for (const call of message.tool_calls) {
        const args = JSON.parse(call.function.arguments), name = call.function.name;
        const result = await rpc('tools/call', { name, arguments: args, _meta: { 'local.tavern/context': reference } });
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result.structuredContent || result.content) });
        attempts[name] = (attempts[name] || 0) + 1;
        if (!result.isError) { if (name === 'tavern_plan') plan = args; else completed.add(name); }
        if (intentOnly) break;
      }
      if (intentOnly) break;
      choice = !plan ? 'tavern_plan' : plan.steps.map(step => toolNames[step]).find(name => !completed.has(name));
      if (choice && attempts[choice] >= 2) choice = null;
    }
    report = await api('/api/agent/status', reference);
    const pass = JSON.stringify(plan?.steps) === JSON.stringify(expected) && (intentOnly || report.missing.length === 0 && report.artifacts.length === 2);
    results.push({ case: results.length + 1, pass, planned: plan?.steps, goal: plan?.goal, completed: report.completed, ms: Date.now() - started, modelTurns: turns + 1, artifacts: report.artifacts.map(a => ({ type: a.type, mode: a.recipe.mode, width: a.recipe.width, height: a.recipe.height })) });
    console.log(JSON.stringify(results.at(-1)));
  } finally {
    let status = await api('/api/agent/status', reference);
    if (status.runs.some(run => run.status === 'running')) {
      await api('/api/agent/cancel', reference);
      for (let attempt = 0; attempt < 60 && status.runs.some(run => run.status === 'running'); attempt++) { await wait(500); status = await api('/api/agent/status', reference); }
    }
    await api('/api/agent/session/close', { id: created.id, discard: true });
  }
}
console.log(JSON.stringify({ mode: intentOnly ? 'intent' : 'real-tools', model, passed: results.filter(r => r.pass).length, total: results.length, qqMessagesSent: 0, temporaryArtifactsRemoved: true }));
if (results.some(r => !r.pass)) process.exitCode = 1;
