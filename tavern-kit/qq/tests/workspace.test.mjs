import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceStore, validateScope } from '../../workspace/store.mjs';
import { historyPage, createHistoryCache } from '../history.mjs';
import { inspectContract } from '../contract.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-workspace-')), file = path.join(dir, 'workspace.json');
  t.after(() => { for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name)); fs.rmdirSync(dir); });
  return { file, store: new WorkspaceStore(file) };
}
test('memory remains isolated by channel, account, group and chat; revisions survive reload', async t => {
  const { file, store } = fixture(t);
  const scopes = ['["qq","111111","group-a"]', '["qq","222222","group-a"]', '["qq","111111","group-b"]', '["web","role.png","","chat-a"]'];
  const value = await store.setMemory(scopes[0], { revision: 0, facts: [{ text: 'A 的事实', source: { index: 5, quote: '来源' } }] });
  assert.equal(value.revision, 1);
  for (const scope of scopes.slice(1)) assert.deepEqual(store.memory(scope).facts, []);
  await assert.rejects(store.setMemory(scopes[0], { revision: 0, facts: [] }), /其他页面修改/);
  const reloaded = new WorkspaceStore(file); assert.equal(reloaded.memory(scopes[0]).facts[0].source.index, 5);
  await reloaded.setMemory(scopes[0], { revision: 1, facts: [] }); assert.deepEqual(reloaded.memory(scopes[0]).facts, []);
});
test('memory and media reject invalid paths and oversized content', async t => {
  const { store } = fixture(t);
  assert.throws(() => validateScope('["unknown","chat"]'), /有效/);
  await assert.rejects(store.setMemory('["qq","111111","test"]', { revision: 0, facts: Array.from({ length: 41 }, () => ({ text: 'x' })) }), /40/);
  await assert.rejects(store.addMedia({ type: 'image', url: '/user/images/../secrets.json' }), /路径/);
});
test('presets contain only configuration and do not copy memories, credentials or enabled switches', async t => {
  const { store, file } = fixture(t);
  const preset = await store.preset({ name: '常用', character: 'role.png', source: 'custom', model: 'test-model', token: 'secret', enabled: true, memories: ['private'], imageMode: 'quality', voiceMode: 'quality', voiceSpeed: 1.2 });
  assert.equal(preset.voiceSpeed, 1.2); assert.equal(preset.token, undefined); assert.equal(preset.enabled, undefined); assert.equal(preset.memories, undefined);
  assert.equal(new WorkspaceStore(file).data.presets.length, 1);
  await store.removePreset(preset.id); assert.equal(new WorkspaceStore(file).data.presets.length, 0);
});
test('media uses a stable channel plus URL identity, retaining provenance on reload', async t => {
  const { store, file } = fixture(t), item = { type: 'audio', url: '/user/files/speech.wav', channel: 'qq', origin: { account: '111111', bindingId: 'test' }, recipe: { text: '原文', mode: 'quality' } };
  await store.addMedia(item); await store.addMedia({ ...item, messageIndex: 7 });
  const media = new WorkspaceStore(file).data.media;
  assert.equal(media.length, 1); assert.equal(media[0].messageIndex, 7); assert.equal(media[0].recipe.text, '原文');
  assert.equal(store.findMedia('qq:/user/files/speech.wav')?.messageIndex, 7);
  store.removeMediaByKey('qq:/user/files/speech.wav');
  assert.equal(store.findMedia('qq:/user/files/speech.wav'), undefined);
});
test('history pages join without losing or repeating messages; file cache notices changes', t => {
  const { file } = fixture(t), messages = Array.from({ length: 250 }, (_, i) => ({ id: i }));
  const latest = historyPage(messages, new URLSearchParams());
  assert.deepEqual([latest.start, latest.end], [150, 250]);
  const older = historyPage(messages, new URLSearchParams({ before: '150' }));
  const next = historyPage([...messages, { id: 250 }], new URLSearchParams({ after: '250' }));
  assert.deepEqual([older.start, older.end], [50, 150]); assert.deepEqual(next.messages, [{ id: 250 }]);
  assert.equal(historyPage(messages, new URLSearchParams({ after: '250' })).messages.length, 0);
  const cache = createHistoryCache(); fs.writeFileSync(file, JSON.stringify(messages));
  assert.equal(cache.read(file).length, 250); fs.writeFileSync(file, '[{"id":"new"}]'); assert.equal(cache.read(file)[0].id, 'new');
});
test('OneBot read-only contract detects incompatible shapes without requiring sends', () => {
  assert(inspectContract('get_friend_list', [{ user_id: 123456, nickname: 'test' }]));
  assert(!inspectContract('get_friend_list', { friends: [] }));
  assert(!inspectContract('get_group_list', [{ group_id: 123456 }]));
  assert(inspectContract('get_login_info', { user_id: 123456, nickname: 'test' }));
});
