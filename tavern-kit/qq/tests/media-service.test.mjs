import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createWorkspaceService } from '../../workspace/service.mjs';
import { mediaKey } from '../../workspace/store.mjs';

test('library origins use the owning group id for both current and historical chats', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-group-library-'));
  const groups = path.join(root, 'SillyTavern/data/default-user/groups'), chats = path.join(root, 'SillyTavern/data/default-user/group chats');
  const files = [path.join(groups, '23.json'), ...['current-chat', 'older-chat', 'orphan-chat'].map(name => path.join(chats, name + '.jsonl')), path.join(root, 'tavern-kit/data/workspace.json')];
  t.after(() => {
    for (const file of files) if (fs.existsSync(file)) fs.unlinkSync(file);
    for (const folder of ['SillyTavern/data/default-user/group chats', 'SillyTavern/data/default-user/groups', 'SillyTavern/data/default-user', 'SillyTavern/data', 'SillyTavern', 'tavern-kit/data', 'tavern-kit']) if (fs.existsSync(path.join(root, folder))) fs.rmdirSync(path.join(root, folder));
    fs.rmdirSync(root);
  });
  fs.mkdirSync(groups, { recursive: true }); fs.mkdirSync(chats);
  fs.writeFileSync(files[0], JSON.stringify({ id: 23, name: '共同故事', chat_id: 'current-chat', chats: ['older-chat'] }));
  for (const [index, file] of files.slice(1, 4).entries()) fs.writeFileSync(file, '{}\n' + JSON.stringify({ extra: { image: '/user/images/group-' + index + '.png' } }) + '\n');
  let response;
  const service = createWorkspaceService({ root, publish() {}, json(_res, _status, value) { response = value; } });
  await service.handle({ method: 'GET' }, {}, new URL('http://localhost/api/library'), {});
  assert.equal(response.total, 3);
  for (const item of response.items.filter(item => item.origin.chatId !== 'orphan-chat')) {
    assert.equal(item.origin.groupId, 23); assert.equal(item.messageIndex, 0); assert.equal(item.origin.unavailable, undefined);
  }
  assert.equal(response.items.find(item => item.origin.chatId === 'orphan-chat').origin.unavailable, true);
});

test('media reads encoded filenames and byte ranges without requiring the QQ browser', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-media-service-'));
  const folders = ['SillyTavern/data/default-user/user/files', 'SillyTavern/data/default-user/user', 'SillyTavern/data/default-user', 'SillyTavern/data', 'SillyTavern', 'tavern-kit/data', 'tavern-kit'];
  const media = path.join(root, folders[0], 'sample space.wav'), storeFile = path.join(root, 'tavern-kit/data/workspace.json');
  t.after(() => {
    for (const file of [media, storeFile]) if (fs.existsSync(file)) fs.unlinkSync(file);
    for (const folder of folders) if (fs.existsSync(path.join(root, folder))) fs.rmdirSync(path.join(root, folder));
    fs.rmdirSync(root);
  });
  fs.mkdirSync(path.dirname(media), { recursive: true }); fs.writeFileSync(media, 'RIFF1234WAVE test payload');
  const service = createWorkspaceService({ root, json() {}, publish() {} });
  const item = await service.store.addMedia({ channel: 'web', type: 'audio', url: '/user/files/sample%20space.wav' });
  const response = new PassThrough(); response.writeHead = (status, headers) => { response.status = status; response.headers = headers; };
  const chunks = []; response.on('data', chunk => chunks.push(chunk));
  const finished = new Promise(resolve => response.on('end', resolve));
  await service.media({ headers: { range: 'bytes=0-3' } }, response, new URL('http://localhost/api/library/file?id=' + encodeURIComponent(item.id)));
  await finished;
  assert.equal(response.status, 206); assert.equal(Buffer.concat(chunks).toString(), 'RIFF');
  assert.equal(response.headers['Content-Type'], 'audio/wav'); assert.equal(response.headers['Accept-Ranges'], 'bytes');
  const attack = await service.store.addMedia({ channel: 'web', type: 'image', url: '/user/files/%2e%2e/%2e%2e/secrets.png' });
  await assert.rejects(service.media({ headers: {} }, response, new URL('http://localhost/api/library/file?id=' + encodeURIComponent(attack.id))), /路径无效/);
});

function deletionFixture(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-media-delete-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
    assert(path.basename(root).startsWith('tavern-media-delete-'));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const webData = path.join(root, 'web'), qqData = path.join(root, 'qq'), events = [];
  const service = () => createWorkspaceService({ root, webData, qqData, ...extra,
    json(res, status, value) { assert.equal(status, 200); res.value = value; },
    publish(event, value) { events.push({ event, value }); },
  });
  async function call(instance, route, body) {
    const res = {};
    assert(await instance.handle({ method: body ? 'POST' : 'GET' }, res, new URL('http://localhost' + route), body));
    return res.value;
  }
  function file(relative, bytes = 'fixture') {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    return target;
  }
  return { service, call, file, events };
}

test('deletes the local file once while retaining history text and other channel media after reindex and restart', async t => {
  const { service, call, file, events } = deletionFixture(t), original = service();
  const image = '/user/images/fixture%20image.png', voice = '/user/files/fixture.wav';
  const webImage = file('web/user/images/fixture image.png'), qqImage = file('qq/user/images/fixture image.png');
  const qqVoice = file('qq/user/files/fixture.wav');
  const lines = '{}\n' + JSON.stringify({ mes: '原网页文字', extra: { image, image_swipes: [image] } });
  const chat = file('web/chats/fixture/conversation.jsonl', lines);
  const output = [{ type: 'text', text: '原 QQ 文字' }, { type: 'image', url: image }, { type: 'audio', url: voice }];
  const binding = { id: 'abc', label: '隔离会话' }, history = [{ output }];
  await original.registerHistory(binding, '10001', history, 0);
  const erase = (channel, url) => call(original, '/api/library/delete', { id: channel + ':' + url });
  await Promise.all([erase('web', image), erase('web', '/user/images/fixture image.png'), erase('qq', voice)]);
  assert.equal(events.length, 2);
  assert.equal(fs.existsSync(webImage), false);
  assert.equal(fs.existsSync(qqVoice), false);
  assert.equal(fs.existsSync(qqImage), true);
  assert.equal(fs.readFileSync(chat, 'utf8'), lines);
  const restarted = service();
  await restarted.registerHistory(binding, '10001', history, 0);
  assert.deepEqual(restarted.visibleHistory(history), [{ output: output.slice(0, 2) }]);
  assert.equal(history[0].output.length, 3);
  assert.equal(await restarted.store.addMedia({ type: 'image', url: image }), null);
  const result = await call(restarted, '/api/library?refresh=1');
  assert.deepEqual(result.items.map(item => item.id), ['qq:' + image]);
});

test('a blocked deletion preserves its file, and a recorded request finishes after restart', async t => {
  let blocked = true;
  const { service, call, file } = deletionFixture(t, { assertMediaIdle() { if (blocked) throw Error('等待发送'); } });
  const original = service(), url = '/user/files/pending.wav', voice = file('qq/user/files/pending.wav');
  const item = await original.store.addMedia({ channel: 'qq', type: 'audio', url });
  await assert.rejects(call(original, '/api/library/delete', { id: item.id }), /等待发送/);
  assert(fs.existsSync(voice));
  assert.deepEqual(original.removedKeys(), []);
  blocked = false;
  const key = mediaKey('qq', url);
  original.store.data.removedMedia[key] = { channel: 'qq', url };
  await original.store.save();
  const restarted = service();
  await restarted.ready;
  assert.equal(fs.existsSync(voice), false);
  assert.deepEqual(restarted.removedKeys(), [key]);
  await call(restarted, '/api/library/delete', { id: item.id });
});

test('library deletion skips user uploads and paths outside the generated media folders', async t => {
  const { service, call, file } = deletionFixture(t), instance = service();
  const upload = '/user/images/upload.png';
  const uploadedFile = file('web' + upload);
  const otherFile = file('web/keep.png');
  const chat = { mes: '上传图片', is_user: true, extra: { media: [{ type: 'image', url: upload, source: 'upload' }] } };
  file('web/chats/fixture/conversation.jsonl', '{}\n' + JSON.stringify(chat));
  const invalid = await instance.store.addMedia({ channel: 'web', type: 'image', url: '/user/images/%2e%2e/%2e%2e/keep.png' });
  await assert.rejects(call(instance, '/api/library/delete', { id: 'web:' + upload }), /没有找到/);
  await assert.rejects(call(instance, '/api/library/delete', { id: invalid.id }), /路径无效/);
  assert(fs.existsSync(uploadedFile));
  assert(fs.existsSync(otherFile));
});
