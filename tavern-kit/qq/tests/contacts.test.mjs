import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContactDirectory } from '../contacts.mjs';
import { localConnection } from '../connection.mjs';
import { bindingId, validateBinding } from '../core.mjs';

function fixture() {
  const calls = [];
  const bot = { online: true, account: '10001', async call(action) {
    calls.push(action);
    return action === 'get_friend_list'
      ? [{ user_id: 20002, nickname: '好友', remark: '备注' }, { user_id: 10001 }, { user_id: 'invalid' }, { user_id: 20002, remark: '备注' }]
      : [{ group_id: 30003, group_name: '群聊' }];
  } };
  return { bot, calls };
}
test('reads and deduplicates real directory shapes without creating bindings or sending messages', async () => {
  const { bot, calls } = fixture();
  const result = await createContactDirectory(bot)();
  assert.equal(result.contacts.length, 2);
  assert.deepEqual(result.contacts.find(c => c.kind === 'private'), { id: bindingId('private', '20002', '10001'), kind: 'private', target: '20002', label: '备注' });
  assert.deepEqual(calls.sort(), ['get_friend_list', 'get_group_list']);
  assert.equal(bot.bindings, undefined);
});
test('coalesces simultaneous reads, reuses cache and allows explicit refresh', async () => {
  const { bot, calls } = fixture(), read = createContactDirectory(bot);
  await Promise.all([read(), read(), read()]);
  assert.equal(calls.length, 2);
  await read(); assert.equal(calls.length, 2);
  await read(true); assert.equal(calls.length, 4);
});
test('preserves last valid category if only one of the directory queries fails', async () => {
  const { bot } = fixture(), read = createContactDirectory(bot);
  await read();
  bot.call = async action => { if (action === 'get_group_list') throw Error('群查询失败'); return [{ user_id: 40004, nickname: '新好友' }]; };
  const next = await read(true);
  assert.equal(next.contacts.find(c => c.kind === 'private').target, '40004');
  assert.equal(next.contacts.find(c => c.kind === 'group').target, '30003');
  assert.equal(next.errors.length, 1);
});
test('refreshes an expired cache while ordinary polling reuses it', async () => {
  let time = 0;
  const { bot, calls } = fixture(), read = createContactDirectory(bot, { now: () => time, ttl: 100 });
  await read(); time = 99; await read(); assert.equal(calls.length, 2);
  time = 100; await read(); assert.equal(calls.length, 4);
});
test('never returns a cached directory for another account or an offline account', async () => {
  const { bot } = fixture(), read = createContactDirectory(bot);
  await read(); bot.account = '50005';
  bot.call = async () => { throw Error('query failed'); };
  assert.equal((await read()).contacts.length, 0);
  bot.online = false; await assert.rejects(read(), /登录 QQ/);
});
test('rejects an in-flight result when the QQ account changes', async () => {
  const callbacks = [];
  const other = { online: true, account: '10001', call: () => new Promise(resolve => callbacks.push(resolve)) };
  const changing = createContactDirectory(other)(); other.account = '30003';
  callbacks.forEach(resolve => resolve([]));
  await assert.rejects(changing, /账号已变化/);
});
test('UI-selected identities and models retain the existing binding validation and defaults', () => {
  const binding = validateBinding({ kind: 'private', target: '20002', character: '角色.png', source: 'custom', model: 'configured-model' });
  assert.equal(binding.id, bindingId('private', '20002'));
  assert.equal(binding.enabled, false);
  assert.equal(binding.model, 'configured-model');
  assert.throws(() => validateBinding({ kind: 'group', target: 'bad', character: '角色.png' }));
});
test('login proxy carries its credential only on the server-to-server request', async () => {
  const response = await localConnection('test-only', '/api/status', undefined, async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:9191/api/status');
    assert.equal(options.headers.Authorization, 'Bearer test-only');
    return Response.json({ connected: true });
  });
  assert.deepEqual(response, { connected: true });
});
test('login proxy preserves explicit QR refresh requests and actual QR bytes', async () => {
  const body = { method: 'qr', refresh: true };
  await localConnection('test-only', '/api/login', body, async (_url, options) => {
    assert.equal(options.method, 'POST'); assert.deepEqual(JSON.parse(options.body), body);
    return Response.json({ requested: true });
  });
  const result = await localConnection('test-only', '/qrcode.png', undefined, async () => new Response(new Uint8Array([1, 2, 3])));
  assert.equal(result.pngBase64, 'AQID');
});
test('proxy reports backend errors instead of claiming a successful login', async () => {
  await assert.rejects(localConnection('test-only', '/api/status', undefined, async () => Response.json({ error: '实际连接失败' }, { status: 403 })), /实际连接失败/);
});
