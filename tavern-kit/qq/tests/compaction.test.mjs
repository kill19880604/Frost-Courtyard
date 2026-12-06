import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONTEXT_K, isCompactionCommand, planCompaction, prefixHash, validMemory, createCompactionController } from '../../../SillyTavern/data/default-user/extensions/courtyard-workspace/compaction-core.js';
import { saveCompaction } from '../../../SillyTavern/src/courtyard-context.js';

const count = async text => Math.ceil(text.length / 4);
const history = (n = 40, size = 300) => Array.from({ length: n }, (_, i) => ({ is_user: i % 2 === 0, name: `发言者${i % 3}`, mes: `事件${i}：${'历史事实。'.repeat(Math.ceil(size / 5))}` }));
const summarize = async () => '摘要：保留角色关系、已发生的事件、各发言者的偏好与待办。';
const options = { force: true, contextSize: 16384, count, summarize };
test('only explicit compression commands trigger; help, negation and quotations do not', () => {
  for (const text of ['压缩上下文', '请压缩一下当前上下文', '帮我压缩聊天记录', '/compact', '/compress']) assert.equal(isCompactionCommand(text), true, text);
  for (const text of ['不要压缩上下文', '怎么压缩上下文？', '“压缩上下文”是什么意思', '请给我压缩包', '她说要压缩上下文', '压缩上下文后会怎样']) assert.equal(isCompactionCommand(text), false, text);
});
test('default threshold is 256K tokens, and short histories do not call a model automatically', async () => {
  let calls = 0;
  const result = await planCompaction(history(4, 20), null, { ...options, force: false, summarize: async () => { calls++; return '摘要'; } });
  assert.equal(DEFAULT_CONTEXT_K, 256); assert.equal(result.threshold, 262144); assert.equal(result.changed, false); assert.equal(calls, 0);
});
test('automatic compaction respects the smaller connection budget and leaves raw history untouched', async () => {
  const messages = history(80, 600), original = structuredClone(messages), sizes = [];
  const result = await planCompaction(messages, null, { ...options, force: false, contextSize: 4096, summarize: async input => { sizes.push(await count(input.text)); return summarize(); } });
  assert.equal(result.changed, true); assert(result.after < result.before); assert(result.after < result.budget);
  assert(sizes.every(size => size < 2500)); assert.deepEqual(messages, original);
  assert(result.memory.through < messages.length); assert(await validMemory(messages, result.memory));
});
test('a true 256K crossing triggers bounded chunking when the connection has a larger window', async () => {
  const messages = history(40, 30000);
  const result = await planCompaction(messages, null, { ...options, force: false, contextSize: 1048576 });
  assert.equal(result.budget, 262144); assert.equal(result.changed, true); assert(result.before >= 262144);
});
test('rolling compaction reads only new older messages plus the previous summary', async () => {
  const messages = history(40), first = await planCompaction(messages, null, options);
  const later = [...messages, ...history(16).map((m, i) => ({ ...m, mes: `新增记录${i}：${'后来的事实。'.repeat(50)}` }))], inputs = [];
  const second = await planCompaction(later, first.memory, { ...options, summarize: async input => { inputs.push(input); return summarize(); } });
  assert(second.memory.through > first.memory.through);
  assert(inputs[0].previous.includes('摘要'));
  assert(!inputs.some(input => input.text.includes('事件0：')));
});
test('editing a compressed prefix invalidates its old summary', async () => {
  const messages = history(12), first = await planCompaction(messages, null, options);
  messages[0].mes = '已更正的事实';
  assert.equal(await validMemory(messages, first.memory), null);
  const result = await planCompaction(messages, first.memory, { ...options, force: false });
  assert.equal(result.memory, null); assert.equal(result.changed, false);
});
test('model failure, overlong output and overlong newest messages never produce a replacement', async () => {
  await assert.rejects(planCompaction(history(), null, { ...options, summarize: async () => { throw Error('model failed'); } }), /model failed/);
  let calls = 0;
  await assert.rejects(planCompaction(history(), null, { ...options, summarize: async () => { calls++; return '长'.repeat(40000); } }), /摘要仍然过长/);
  assert.equal(calls, 2);
  const messages = history(4, 20); messages.at(-1).mes = '长'.repeat(40000);
  await assert.rejects(planCompaction(messages, null, { ...options, contextSize: 4096 }), /最新消息过长/);
});
test('an already summarized prefix cannot let an oversized latest message bypass the budget', async () => {
  const messages = history(3, 20);
  const memory = { summary: '已有摘要', through: 2, hash: await prefixHash(messages, 2) };
  messages[2].mes = '长'.repeat(20000);
  await assert.rejects(planCompaction(messages, memory, { ...options, force: false, contextSize: 4096 }), /最新消息过长/);
});
test('a non-shrinking summary above the budget must stop generation instead of returning unchanged', async () => {
  const messages = [450, 450, 3200].map(size => ({ name: '', mes: '字'.repeat(size) }));
  await assert.rejects(planCompaction(messages, null, {
    ...options, force: false, contextSize: 1366, summarize: async () => '摘'.repeat(1024),
  }), /超出当前安全预算/);
});
test('simultaneous requests for the same chat share one compaction and one commit', async () => {
  const state = { identity: 'chat-a', messages: history(12) }; let calls = 0, commits = 0;
  const controller = createCompactionController({ getState: () => structuredClone(state), count, summarize: async () => { calls++; return summarize(); }, commit: async (_state, memory) => { commits++; return memory; } });
  await Promise.all([controller.run({ force: true }), controller.run({ force: true })]);
  assert.equal(calls, 1); assert.equal(commits, 1); assert.equal(controller.busy, false);
});
test('switching chats during model generation does not commit into either chat', async () => {
  const state = { identity: 'chat-a', messages: history(12) }; let release, entered, commits = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const controller = createCompactionController({ getState: () => structuredClone(state), count, summarize: () => new Promise(resolve => { release = resolve; entered(); }), commit: async () => { commits++; } });
  const task = controller.run({ force: true }); await started; state.identity = 'chat-b'; release('事实摘要');
  await assert.rejects(task, /会话已切换/); assert.equal(commits, 0);
});
test('editing old text during generation prevents committing stale facts', async () => {
  const state = { identity: 'chat-a', messages: history(12) }; let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const controller = createCompactionController({ getState: () => structuredClone(state), count, summarize: () => new Promise(resolve => { release = resolve; entered(); }), commit: async () => { throw Error('must not commit'); } });
  const task = controller.run({ force: true }); await started; state.messages[0].mes = '已编辑'; release('事实摘要');
  await assert.rejects(task, /旧消息已修改/);
});
function chatFile(t, messages) {
  const root = path.resolve('cache/qq-context-check'); fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'case-')), filename = path.join(directory, 'chat.jsonl');
  const tail = messages.map(m => JSON.stringify(m)).join('\r\n') + '\r\n';
  fs.writeFileSync(filename, `${JSON.stringify({ chat_metadata: { integrity: 'existing', custom: 7 } })}\n${tail}`);
  t.after(() => {
    if (!path.resolve(directory).startsWith(root + path.sep)) throw Error('Unexpected test cleanup target');
    fs.rmSync(directory, { recursive: true, force: true }); if (!fs.readdirSync(root).length) fs.rmdirSync(root);
  });
  return { filename, tail };
}
test('metadata persistence keeps every raw message byte and all existing header keys', async t => {
  const messages = history(12), { filename, tail } = chatFile(t, messages);
  const result = await planCompaction(messages, null, options), saved = saveCompaction(filename, result.memory);
  const content = fs.readFileSync(filename, 'utf8'), header = JSON.parse(content.split('\n', 1)[0]);
  assert.equal(content.slice(content.indexOf('\n') + 1), tail);
  assert.equal(header.chat_metadata.integrity, 'existing'); assert.equal(header.chat_metadata.custom, 7);
  assert.equal(header.chat_metadata.courtyardCompaction.summary, saved.summary);
  assert(await validMemory(messages, saved));
});
test('on-disk edits and a different conversation reject the old summary without modifying files', async t => {
  const messages = history(12), { filename } = chatFile(t, messages), before = fs.readFileSync(filename, 'utf8');
  const result = await planCompaction(messages, null, options);
  result.memory.hash = await prefixHash([{ ...messages[0], mes: '另一个会话' }, ...messages.slice(1)], result.memory.through);
  assert.throws(() => saveCompaction(filename, result.memory), error => error.status === 409);
  assert.equal(fs.readFileSync(filename, 'utf8'), before);
});
