import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createAgentService } from '../../agent/service.mjs';
import { tools } from '../../agent/catalog.mjs';
import { inspectWav, resolveWorkflow } from '../../agent/executors.mjs';
import { TaskHub } from '../../tasks/hub.mjs';
import { toResponses, consumeResponse } from '../../gateway/core.mjs';
import { readMcpResponse } from '../../../extensions/courtyard-workspace/mcp-client.js';
import { inferWithRetry } from '../../gateway/inference.mjs';
import { configureAgentRequest } from '../../../extensions/courtyard-workspace/agent-protocol.js';
import fs from 'node:fs';
import os from 'node:os';
import { createDiagnostics } from '../../agent/diagnostics.mjs';
import { WorkspaceStore } from '../../workspace/store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const plan = { steps: ['search', 'image', 'speech'], goal: '查资料、画图并朗读介绍' };
test('clearing a finished diagnostic removes only its files and native backup copies', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-agent-clean-'));
  t.after(() => { assert(directory.startsWith(path.join(os.tmpdir(), 'tavern-agent-clean-'))); fs.rmSync(directory, { recursive: true }); });
  const data = path.join(directory, 'runtime'), id = 'abcdef0123456789abcd';
  const own = ['characters/' + id + '.png', 'chats/' + id + '/QQ-diagnostic-' + id + '.jsonl', 'backups/chat_' + id + '_20261117-120000.jsonl'];
  const keep = ['characters/user.png', 'chats/user/history.jsonl', 'backups/chat_user_20261117-120000.jsonl'];
  for (const name of [...own, ...keep]) { const file = path.join(data, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, name); }
  const job = { id: 'diagnostic', operation: 'agent-test', status: 'done', binding: { id } }, state = { jobs: [job, { id: 'user-job' }] };
  const diagnostics = createDiagnostics({ root: directory, data, state, workspace: new WorkspaceStore(path.join(directory, 'workspace.json')), persist() {} });
  await diagnostics.clear(job);
  for (const name of own) assert(!fs.existsSync(path.join(data, name)));
  for (const name of keep) assert.equal(fs.readFileSync(path.join(data, name), 'utf8'), name);
  assert.deepEqual(state.jobs, [{ id: 'user-job' }]);
  await assert.rejects(diagnostics.clear({ ...job, binding: { id: '../user' } }), /不存在/);
});
test('provider tool selection preserves Work forcing and DeepSeek thinking history across turns', () => {
  const tools = ['tavern_plan', 'tavern_search', 'tavern_speech', 'other'].map(name => ({ type: 'function', function: { name } }));
  const run = { plan: { steps: ['search', 'speech'] }, done: new Set(['tavern_search']), attempts: {} };
  const parameters = { tools, chat_completion_source: 'deepseek', model: 'test-deepseek', messages: [{ role: 'assistant', tool_calls: [{ id: 'real-call' }] }, { role: 'assistant', content: '第一轮回复' }, { role: 'assistant', content: '另一个模型的回复' }] };
  const chat = [{ is_system: true, extra: { api: 'deepseek', model: 'test-deepseek', tool_invocations: [{ id: 'real-call', reasoning: 'real-tool-reasoning' }] } }, { mes: '第一轮回复', extra: { api: 'deepseek', model: 'test-deepseek', reasoning: 'real-text-reasoning' } }, { mes: '另一个模型的回复', extra: { api: 'custom', model: 'other', reasoning: 'foreign-reasoning' } }];
  configureAgentRequest(parameters, run, chat);
  assert.equal(parameters.tool_choice, 'auto'); assert.deepEqual(parameters.tools.map(t => t.function.name), ['tavern_speech']); assert(!('strict' in parameters.tools[0].function));
  assert.equal(parameters.messages[0].reasoning_content, 'real-tool-reasoning'); assert.equal(parameters.messages[1].reasoning_content, 'real-text-reasoning'); assert(!parameters.messages[2].reasoning_content);
  const repeated = { tools, chat_completion_source: 'deepseek', model: 'test-deepseek', messages: [{ role: 'assistant', content: '同一句回复' }, { role: 'assistant', content: '同一句回复' }] };
  configureAgentRequest(repeated, run, ['earlier', 'later'].map(reasoning => ({ mes: '同一句回复', extra: { api: 'deepseek', model: 'test-deepseek', reasoning } })));
  assert.deepEqual(repeated.messages.map(m => m.reasoning_content), ['earlier', 'later']);
  run.done.add('tavern_speech'); configureAgentRequest(parameters, run, chat); assert.equal(parameters.tool_choice, 'none');
  const work = { tools, chat_completion_source: 'custom' }; configureAgentRequest(work, { plan: null, done: new Set(), attempts: {} }, []);
  assert.equal(work.tool_choice.function.name, 'tavern_plan'); assert(work.tools.every(t => t.function.strict));
});
test('transient inference failures retry before exposure, while partial output and permission errors never replay', async () => {
  const success = () => new Response('data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n');
  let count = 0;
  const result = await inferWithRetry({ async api() { if (++count === 1) throw Error('server_is_overloaded'); return success(); } }, {}, { pause: async () => {} });
  assert.equal(count, 2); assert.equal(result.text, '');
  count = 0;
  await assert.rejects(inferWithRetry({ async api() { count++; return new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\ndata: {"type":"error","message":"server_is_overloaded"}\n\n'); } }, {}, { pause: async () => {} }), /overloaded/);
  assert.equal(count, 1);
  count = 0;
  await assert.rejects(inferWithRetry({ async api() { count++; throw Error('HTTP 403'); } }, {}, { pause: async () => {} }), /403/); assert.equal(count, 1);
});
function fixture() {
  const context = { key: 'unit-session', channel: 'web', state: { runs: [] }, origin: { chatId: 'test', name: '测试角色' }, config: { webSearch: true } };
  const calls = [], stored = [], hub = new TaskHub();
  const executors = Object.fromEntries(['search', 'image', 'speech'].map(kind => [kind, async () => { calls.push(kind); return kind === 'search' ? { sources: [{ url: 'https://example.org', title: '资料' }] } : { artifact: { type: kind === 'image' ? 'image' : 'audio', url: '/user/files/unit.wav', recipe: {} } }; }]));
  const service = createAgentService({ root, tasks: hub, workspace: { async addMedia(item) { stored.push(item); } }, resolveContext: () => context, executors });
  return { context, service, calls, stored, hub };
}
test('Work protocol retains function definitions, matching call ids and reasoning replay', () => {
  const input = { model: 'test-model', messages: [{ role: 'user', content: '查询' }, { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'call-1', content: '{"ok":true}' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }] };
  const replay = new Map([['call-1', { model: 'test-model', items: [{ type: 'reasoning', encrypted_content: 'encrypted-unit-fixture' }] }]]);
  const result = toResponses(input, { replay });
  assert.equal(result.input[1].type, 'reasoning'); assert.equal(result.input[2].type, 'function_call'); assert.equal(result.input[3].call_id, 'call-1');
  assert.equal(result.tools[0].name, 'lookup'); assert.equal(result.parallel_tool_calls, false);
  const native = structuredClone(input); delete native.messages[1].content;
  assert.equal(toResponses(native).input[1].type, 'function_call');
  assert.throws(() => toResponses({ ...input, messages: [{ role: 'tool', content: 'missing id' }] }), /编号/);
});
test('Work only exposes tool calls after a completed upstream response', async () => {
  const output = [{ type: 'function_call', call_id: 'call-1', name: 'lookup', arguments: '{}' }];
  const stream = text => new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); } });
  const data = await consumeResponse(stream('data: ' + JSON.stringify({ type: 'response.completed', response: { status: 'completed', output } }) + '\n\n'));
  assert.equal(data.toolCalls[0].id, 'call-1'); assert.equal(data.text, '');
  await assert.rejects(consumeResponse(stream('data: ' + JSON.stringify({ type: 'response.output_item.done', item: output[0] }) + '\n\n')), /未收到/);
  assert.deepEqual(toResponses({ model: 'test', messages: [{ role: 'user', content: 'hello' }] }).input, [{ role: 'user', content: 'hello' }]);
});
test('the real MCP endpoint discovers tools, validates parameters and carries session metadata', async t => {
  const { service, context } = fixture(), server = http.createServer((req, res) => service.handle(req, res));
  await bindFixtureLoopback(server);
  t.after(async () => { await service.close(); await new Promise(resolve => server.close(resolve)); });
  const rpc = async (id, method, params) => readMcpResponse(await fetch('http://127.0.0.1:' + server.address().port, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) }));
  const init = await rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'unit', version: '1' } }); assert(init.serverInfo);
  const list = await rpc(2, 'tools/list', {}); assert.equal(list.tools.length, 4);
  const response = await rpc(3, 'tools/call', { name: 'tavern_plan', arguments: { steps: [], goal: '普通聊天' }, _meta: { 'local.tavern/context': { id: 'test' } } });
  assert.equal(response.isError, false); assert.deepEqual(context.state.plan.steps, []);
  assert.deepEqual(response.structuredContent.skills, []);
  const invalid = await rpc(4, 'tools/call', { name: 'tavern_speech', arguments: { text: '' } }); assert(invalid.isError);
});
test('a declared workflow enforces dependencies and keeps QQ-independent GPU ownership', async t => {
  const { service, context, calls, stored, hub } = fixture(); t.after(() => service.close());
  Object.assign(context.config, { webSearch: true, imageMode: 'quality', image: { prefix: 'safe' } });
  await assert.rejects(service.invoke(context, 'tavern_image', {}, 'unsolicited'), /未要求/);
  const planned = await service.invoke(context, 'tavern_plan', plan, 'plan');
  assert.deepEqual(planned.image, { defaultMode: 'quality', positivePrefix: 'safe' });
  assert.equal(planned.searchEnabled, true);
  assert.match(planned.skills.find(skill => skill.name === 'tavern-image').text, /Gelbooru/);
  await assert.rejects(service.invoke(context, 'tavern_speech', {}, 'wrong-order'), /先完成/);
  await service.invoke(context, 'tavern_search', {}, 'search');
  const first = service.invoke(context, 'tavern_image', {}, 'image');
  await Promise.all([first, service.invoke(context, 'tavern_image', {}, 'image'), service.invoke(context, 'tavern_image', {}, 'same-intent-new-tool-id')]);
  await service.invoke(context, 'tavern_speech', {}, 'voice');
  assert.deepEqual(calls, ['search', 'image', 'speech']); assert.equal(stored.length, 2); assert.equal(hub.owner, null);
  assert.deepEqual(service.report(context).missing, []);
  await assert.rejects(service.invoke(context, 'tavern_image', { different: true }, 'image'), /不同参数/);
});
test('tool failures remain incomplete and can be corrected once without duplicating a completed artifact', async t => {
  const { service, context, calls } = fixture(); t.after(() => service.close());
  await service.invoke(context, 'tavern_plan', { steps: ['image'], goal: '配图' }, 'p');
  const owner = service.invoke(context, 'tavern_image', {}, 'one'); await owner;
  assert.equal(service.report(context).artifacts.length, 1);
  await assert.rejects(service.invoke(context, 'tavern_speech', {}, 'not-planned'), /未要求/);
  assert.deepEqual(calls, ['image']); assert.deepEqual(service.report(context).completed, ['image']);
});
test('media inspection rejects empty or invalid audio and workflow substitution retains numeric sampler settings', () => {
  const wav = Buffer.alloc(48); wav.write('RIFF'); wav.writeUInt32LE(40, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(4, 40);
  assert(inspectWav(wav) > 0); assert.throws(() => inspectWav(Buffer.from('error page')), /WAV/);
  const graph = resolveWorkflow({ inputs: { steps: 10, cfg: 1, width: '%width%', text: '%prompt%' } }, { width: 832, prompt: 'a rose' });
  assert.deepEqual(graph.inputs, { steps: 10, cfg: 1, width: 832, text: 'a rose' });
  for (const tool of tools) assert(tool.schema.safeParse(tool.name === 'tavern_plan' ? { steps: [], goal: '聊天' } : {}).success === (tool.name === 'tavern_plan'));
});
