import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeQQJob } from '../../../SillyTavern/data/default-user/extensions/courtyard-workspace/qq-agent-execute.js';

function fixture(report = { artifacts: [], missing: [], runs: [] }) {
  const calls = [], context = { characters: [{ avatar: 'test.png' }], characterId: 0, name2: '测试角色', chat: [], async getCharacters() {}, async selectCharacterById() {}, getCurrentChatId: () => 'QQ-account-test', setExtensionPrompt() {}, async saveChat() {}, async generate() { calls.push('generate'); context.chat.push({ is_user: false, mes: '主人，晚上好。' }); } };
  const deps = { context: () => context, connect: async () => calls.push('connect'), sendUser: async text => context.chat.push({ is_user: true, mes: text }), agent: { async begin(ref) { calls.push(['begin', ref]); }, async call(name, args) { calls.push([name, args]); }, async report() { return report; } }, compact: async () => ({ before: 100, after: 20, changed: true }), compactCommand: () => false, compactReport: () => '压缩完成', compactionFailure: () => '' };
  const job = { id: 'job-test', account: 'account', binding: { id: 'test', voiceMode: 'quality' }, rawText: '发一段基于问候词的语音给我', text: '发一段基于问候词的语音给我', kind: 'private', nickname: '测试用户' };
  return { deps, job, calls, context };
}
test('QQ greeting returns verified speech and the final role reply rather than tool/intermediate text', async () => {
  const f = fixture({ artifacts: [{ type: 'audio', url: '/user/files/verified.wav' }], missing: [], runs: [] });
  f.context.generate = async () => { f.context.chat.push({ is_user: false, mes: '我先处理' }, { is_system: true, mes: 'tool data' }, { is_user: false, mes: '主人，晚上好。' }); };
  const result = await executeQQJob(f.job, f.deps);
  assert.deepEqual(result.output, [{ type: 'text', text: '主人，晚上好。' }, { type: 'audio', url: '/user/files/verified.wav' }]);
  assert.equal(f.calls.find(c => Array.isArray(c) && c[0] === 'begin')[1].id, 'job-test');
});
test('ordinary QQ messages remain plain text without creating a media artifact', async () => {
  const f = fixture(); f.job.rawText = f.job.text = '晚上好';
  assert.deepEqual((await executeQQJob(f.job, f.deps)).output.map(o => o.type), ['text']);
});
test('image-only QQ turns pass real attachments to the chat user message and report incompatible models', async () => {
  const f = fixture();
  const photo = { type: 'image', url: '/user/images/qq-fixture.png', vision_input: true };
  Object.assign(f.job, { rawText: '', text: '', inputMedia: [photo], imageCount: 1 });
  f.deps.canReadImages = () => true; f.deps.imageQuestion = '看看这张图片。';
  f.deps.sendUser = async (text, name, media) => { f.calls.push({ text, name, media }); };
  assert.deepEqual((await executeQQJob(f.job, f.deps)).output, [{ type: 'text', text: '主人，晚上好。' }]);
  assert.deepEqual(f.calls.find(value => value.media), { text: '看看这张图片。', name: '测试用户', media: [photo] });
  f.calls.length = 0; f.deps.canReadImages = () => false;
  assert.match((await executeQQJob(f.job, f.deps)).output[0].text, /只支持文字/);
  assert(!f.calls.includes('generate'));
});
test('a failed tool produces an explicit unfinished notice and never a fake audio segment', async () => {
  const f = fixture({ artifacts: [], missing: ['speech'], runs: [{ error: '合成服务暂不可用' }] });
  const result = await executeQQJob(f.job, f.deps);
  assert.match(result.toolWarning, /语音尚未完成/); assert.match(result.output.at(-1).text, /合成服务暂不可用/);
  assert.deepEqual(result.output.map(o => o.type), ['text', 'text']); assert.equal(result.error, undefined);
});
test('unexpected model failure preserves already verified media for manual review', async () => {
  const f = fixture({ artifacts: [{ type: 'image', url: '/user/images/verified.png' }], missing: [], runs: [] });
  f.context.generate = async () => { throw Error('连接中断'); };
  const result = await executeQQJob(f.job, f.deps);
  assert.equal(result.error, '连接中断'); assert.deepEqual(result.output, [{ type: 'image', url: '/user/images/verified.png' }]);
});
test('regenerate uses the shared MCP tools with the saved recipe and never asks the chat model to rewrite it', async () => {
  const f = fixture({ artifacts: [{ type: 'image', url: '/user/images/verified.png' }], missing: [], runs: [] });
  Object.assign(f.job, { operation: 'regenerate', mediaType: 'image', recipe: { prompt: 'a rose', mode: 'quality', width: 832, height: 1216, seed: 123 } });
  const result = await executeQQJob(f.job, f.deps);
  assert.equal(f.calls.includes('generate'), false);
  assert.deepEqual(f.calls.find(c => Array.isArray(c) && c[0] === 'tavern_image')[1], { prompt: 'a rose', mode: 'quality', width: 832, height: 1216, seed: 123 });
  assert.deepEqual(result.output.map(o => o.type), ['image']); assert.equal(f.context.chat.length, 0);
});
test('QQ manual context messages are applied once and compression retains its original operation', async () => {
  const f = fixture(); f.job.manual = [{ jobId: 'manual', text: '人工回复', time: '2026-01-01' }]; f.job.operation = 'compact';
  const first = await executeQQJob(f.job, f.deps); await executeQQJob(f.job, f.deps);
  assert.equal(f.context.chat.filter(m => m.extra?.qqManualId === 'manual').length, 1);
  assert.equal(first.compaction.changed, true); assert.equal(f.calls.includes('generate'), false);
});
