import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { OneBot } from '../onebot.mjs';

class Socket extends EventTarget {
  readyState = 0; sent = []; throwSend = false;
  send(text) { if (this.throwSend) throw Error('send failed'); this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  message(data) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })); }
  closed() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  reply(request, data, extra = {}) { this.message({ echo: request.echo, status: 'ok', retcode: 0, data, ...extra }); }
}
function fixture(t) {
  const sockets = [], urls = [], received = [];
  const bot = new OneBot('test-token', event => received.push(event), { url: 'ws://127.0.0.1:19000/onebot',
    socketFactory: url => { urls.push(url); const socket = new Socket(); sockets.push(socket); return socket; }, timeoutMs: 20 });
  t.after(() => bot.stop()); bot.connect(); return { bot, sockets, urls, received };
}
async function login(socket) { socket.open(); socket.reply(socket.sent[0], { user_id: '12345678' }); await setImmediate(); }
test('events arriving before login wait for the verified account and never cross reconnects', async t => {
  const h = fixture(t), socket = h.sockets[0];
  const msg = (id, self_id = 12345678) => ({post_type:'message', self_id, message_id:id, message:[]});
  socket.open();
  socket.message(msg(1)); socket.message(msg(2, 99999));
  assert.equal(h.received.length, 0);
  socket.reply(socket.sent[0], {user_id:12345678});
  socket.message(msg(3));
  await setImmediate();
  assert.deepEqual(h.received.map(e => e.message_id), [1, 3]);
  h.bot.stop(); h.bot.connect();
  const second = h.sockets[1];
  second.open(); second.message(msg(4));
  h.bot.stop(); h.bot.connect();
  await login(h.sockets[2]);
  assert.deepEqual(h.received.map(e => e.message_id), [1, 3]);
});
test('configurable forward WebSocket preserves path and authenticates without coupling to LLBot', async t => {
  const h = fixture(t); await login(h.sockets[0]);
  assert.equal(new URL(h.urls[0]).pathname, '/onebot'); assert.equal(new URL(h.urls[0]).searchParams.get('access_token'), 'test-token');
  assert.equal(h.bot.online, true); assert.equal(h.bot.account, '12345678');
  h.sockets[0].message({ post_type: 'message', message_id: '9007199254740993', message: [] });
  assert.equal(h.received[0].message_id, '9007199254740993');
});
test('echo routes concurrent responses correctly and nonzero retcodes never confirm a send', async t => {
  const h = fixture(t), s = h.sockets[0]; await login(s);
  const a = h.bot.call('get_friend_list'), b = h.bot.call('get_group_list');
  s.reply(s.sent[2], ['groups']); s.reply(s.sent[1], ['friends']);
  assert.deepEqual(await a, ['friends']); assert.deepEqual(await b, ['groups']);
  const failed = h.bot.call('send_private_msg'); const check = assert.rejects(failed, /拒绝/);
  s.reply(s.sent.at(-1), {}, { retcode: 100, message: '拒绝' }); await check;
});
test('stopping and immediately reconnecting cannot let an old close invalidate the new connection', async t => {
  const h = fixture(t), old = h.sockets[0]; await login(old); h.bot.stop(); h.bot.connect();
  const next = h.sockets[1]; await login(next); const request = h.bot.call('get_status');
  old.closed(); assert.equal(h.bot.online, true); assert.equal(h.bot.pending.size, 1);
  next.reply(next.sent.at(-1), { online: true }); assert.deepEqual(await request, { online: true });
});
test('send exceptions and timeouts release reservations without retrying message actions', async t => {
  const h = fixture(t), s = h.sockets[0]; await login(s); s.throwSend = true;
  await assert.rejects(h.bot.call('send_private_msg'), /send failed/); assert.equal(h.bot.pending.size, 0);
  s.throwSend = false; const before = s.sent.length;
  await assert.rejects(h.bot.call('send_private_msg'), /未自动重发/);
  assert.equal(s.sent.length, before + 1); assert.equal(h.bot.pending.size, 0);
});
test('offline heartbeat and stop promptly clear account state and pending calls', async t => {
  const h = fixture(t), s = h.sockets[0]; await login(s);
  const task = h.bot.call('get_group_list'), check = assert.rejects(task, /中断/);
  s.message({ meta_event_type: 'heartbeat', status: { online: false } }); s.closed(); await check;
  assert.equal(h.bot.online, false); assert.equal(h.bot.account, ''); h.bot.stop();
});
