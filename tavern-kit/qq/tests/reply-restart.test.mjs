import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { bindingId } from '../core.mjs';
import { startQQServer } from '../server.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const role = 'fixture.png';
const A = { kind: 'private', target: '20001', character: role, label: '好友甲', enabled: true };
const B = { ...A, target: '20002', label: '好友乙', enabled: false };
const G = { ...A, target: '30001', kind: 'group', label: '测试群' };
const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGikAAAAASUVORK5CYII=';

async function until(read, predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await read();
    if (predicate(value)) return value;
    await wait(20);
  }
  assert.fail('等待隔离服务状态超时');
}

test('saved QQ preferences survive the real coordinator lifecycle and gate OneBot delivery by account', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-reply-restart-'));
  const storeDir = path.join(base, 'store');
  fs.mkdirSync(storeDir);
  const stateFile = path.join(storeDir, 'state.json');
  const legacy = { ...A, id: bindingId(A.kind, A.target) };
  fs.writeFileSync(stateFile, JSON.stringify({ enabled: true, token: 'fixture', bindings: [legacy], jobs: [], seen: [] }));
  const historyFile = path.join(storeDir, '10001-' + legacy.id + '.json');
  const original = JSON.stringify([{ role: 'manual', text: '原历史', jobId: 'original-history' }]);
  fs.writeFileSync(historyFile, original);

  const mock = http.createServer();
  const sockets = new WebSocketServer({ server: mock });
  let account = '10001', loginAllowed = false, workerAlive = false, adapterAlive = false, starts = 0, elapsed = 0;
  let coordinator, url, messageId = 0, ack = true;
  const outgoing = [];
  const imageRequests = [];
  sockets.on('connection', socket => socket.on('message', data => {
    const { action, params, echo } = JSON.parse(data);
    if (action.startsWith('send_')) {
      outgoing.push({ account, action, params });
      if (!ack) return socket.close(1012, 'no-receipt');
    }
    if (action === 'get_image') imageRequests.push(params.file);
    const ok = action !== 'get_login_info' || loginAllowed;
    const result = action === 'get_image' ? { base64: picture } : action === 'get_login_info' ? { user_id: account } : { message_id: outgoing.length };
    socket.send(JSON.stringify({ echo, status: ok ? 'ok' : 'failed', data: result }));
  }));
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(async () => {
    await coordinator?.close();
    sockets.close();
    await new Promise(resolve => mock.close(resolve));
    assert(path.dirname(base) === path.resolve(os.tmpdir()) && path.basename(base).startsWith('tavern-reply-restart-'));
    fs.rmSync(base, { recursive: true, force: true });
  });
  const runtime = {
    root, base, data: base, source: base,
    characters: () => [{ file: role, name: '隔离角色' }],
    provisionBinding(binding) { assert.equal(binding.character, role); },
    prepareAdapter() { adapterAlive = true; starts++; },
    async prepareWorker() { workerAlive = true; },
    alive: name => name === 'worker-browser' ? workerAlive : adapterAlive,
    async stopAll() { workerAlive = adapterAlive = false; },
  };
  const saved = () => JSON.parse(fs.readFileSync(stateFile));
  async function start() {
    coordinator = startQQServer({ runtime, port: 0, backend: { mode: 'local', onebotUrl: `ws://127.0.0.1:${mock.address().port}/` },
      workspaceFile: path.join(base, 'workspace.json'), oneBotOptions: { retryMs: 30, timeoutMs: 700 }, now: () => Date.now() + elapsed, monitorMs: 20, sendPacing: false });
    await once(coordinator.server, 'listening');
    url = 'http://127.0.0.1:' + coordinator.server.address().port;
  }
  async function request(route, body) {
    const response = await fetch(url + route, { method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: route.startsWith('/worker/') ? 'http://127.0.0.1:8001' : 'http://127.0.0.1:8000', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: response.status, body: await response.json() };
  }
  async function call(route, body) {
    const response = await request(route, body);
    assert.equal(response.code, 200, JSON.stringify(response.body));
    return response.body;
  }
  const state = () => call('/api/state');
  const set = async (route, values, snapshot = null) => {
    const { preferenceAccount, revision } = snapshot ?? await state();
    return call(route, { ...values, account: preferenceAccount, revision });
  };
  const disconnect = () => { for (const socket of sockets.clients) socket.close(1012, 'fixture'); };
  function inject({ type = 'private', target = A.target, at = false, self = account, id = ++messageId, image = false } = {}) {
    const event = { self_id: Number(self), message_id: id, post_type: 'message', message_type: type,
      user_id: Number(type === 'group' ? A.target : target), group_id: Number(target),
      message: [...(at ? [{ type: 'at', data: { qq: self } }] : []), image ? { type: 'image', data: { file: 'fixture-image' } } : { type: 'text', data: { text: '隔离会话测试' } }] };
    for (const socket of sockets.clients) if (socket.readyState === 1) socket.send(JSON.stringify(event));
  }
  const heartbeat = () => call('/worker/heartbeat', {});
  const complete = (id, lines = ['隔离回复']) => call('/worker/complete', { id, output: lines.map(text => ({ type: 'text', text })) });
  const claim = async () => (await call('/worker/next', {})).job;
  const stop = async () => { await call('/api/shutdown', {}); await coordinator.close(); coordinator = null; };

  await start();
  assert.equal((await state()).enabled, false);
  assert.equal((await state()).bindings[0].needsConfirmation, true);
  assert.equal(starts, 0);
  loginAllowed = true;
  await call('/api/prepare', {});
  await until(state, value => value.online);
  await heartbeat();
  for (const binding of [A, B, G]) await set('/api/binding', binding);
  assert.equal(fs.readFileSync(historyFile, 'utf8'), original);
  await set('/api/enabled', { enabled: true });
  await stop();
  assert.equal(saved().replyPreferences.accounts['10001'].enabled, true);

  loginAllowed = false;
  await start();
  await until(async () => starts, value => value === 2);
  assert.equal((await state()).replyStatus, 'offline');
  assert.equal((await state()).enabled, true);
  loginAllowed = true;
  await until(state, value => value.online);
  inject(); await wait(70);
  assert.equal((await state()).queue.waiting, 1);
  await heartbeat();
  const early = await claim();
  assert.equal(early.binding.id, legacy.id);
  assert.equal(early.rawText, '隔离会话测试');
  await complete(early.id);
  const firstId = messageId + 1;
  inject({ id: firstId, image: true }); inject({ id: firstId, image: true });
  inject({ target: B.target, image: true }); inject({ type: 'group', target: G.target, image: true }); inject({ self: '10002' });
  inject({ type: 'group', target: G.target, at: true, image: true });
  await until(state, value => value.queue.waiting === 2);
  const a = await claim(); assert.equal(a.binding.id, legacy.id);
  assert.equal(a.rawText, ''); assert.equal(a.inputMedia.length, 1);
  const photoRoute = `/api/history/image?id=${legacy.id}&file=${a.inputMedia[0].url.split('/').at(-1)}`;
  const imageResponse = await fetch(url + photoRoute, { headers: { Origin: 'http://127.0.0.1:8000' } });
  assert.equal(imageResponse.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await imageResponse.arrayBuffer()).toString('base64'), picture);
  await complete(a.id); await complete(a.id);
  const g = await claim(); assert.equal(g.target, G.target);
  assert.equal(g.inputMedia.length, 1);
  assert.deepEqual(imageRequests, ['fixture-image', 'fixture-image']);
  await complete(g.id);
  assert.deepEqual(outgoing.map(x => [x.action, x.params.user_id ?? x.params.group_id]), [
    ['send_private_msg', Number(A.target)], ['send_private_msg', Number(A.target)], ['send_group_msg', Number(G.target)],
  ]);
  assert.equal(await claim(), null);

  const stale = await state();
  await set('/api/enabled', { enabled: false });
  assert.equal((await request('/api/enabled', { account, revision: stale.revision, enabled: true })).code, 409);
  await stop(); await start(); assert.equal(starts, 2);
  await call('/api/prepare', {}); await until(state, value => value.online); await heartbeat();
  const paused = await state();
  assert.equal(paused.enabled, false);
  assert.equal(paused.bindings.find(b => b.id === legacy.id).enabled, true);
  inject(); await wait(70); assert.equal(await claim(), null);
  await set('/api/enabled', { enabled: true });
  await set('/api/manual', { id: legacy.id, text: '隔离人工接管' });
  await stop(); await start(); await until(state, value => value.online); await heartbeat();
  assert.equal((await state()).bindings.find(b => b.id === legacy.id).enabled, false);
  inject(); await wait(70); assert.equal(await claim(), null);
  assert.equal(outgoing.length, 4);

  await set('/api/binding', A);
  account = '10002'; disconnect();
  const newcomer = await until(state, value => value.account === account);
  assert.equal(newcomer.enabled, false);
  assert(newcomer.bindings.every(b => !b.enabled));
  inject(); await wait(70); assert.equal(await claim(), null);
  const foreign = await call('/api/history?id=' + legacy.id);
  assert.equal(foreign.total, 0);
  assert.equal((await request(photoRoute)).code, 404);
  account = '10001'; disconnect();
  await until(state, value => value.account === account);
  await heartbeat();
  assert.equal((await state()).enabled, true);

  inject(); await until(state, value => value.queue.waiting === 1);
  const expired = await claim();
  elapsed += 31000;
  await until(state, value => value.queue.blocked === expired.id);
  assert.equal((await state()).enabled, true);
  await complete(expired.id); assert.equal(outgoing.length, 4);
  await call('/api/skip', { id: expired.id });
  inject(); await until(state, value => value.queue.waiting === 1);
  const split = await claim();
  const completing = complete(split.id, ['第一段', '第二段']);
  await until(async () => outgoing.length, value => value === 5);
  ack = false;
  await completing;
  assert.equal(outgoing.length, 6);
  const uncertain = saved().jobs.find(j => j.id === split.id);
  assert.equal(uncertain.status, 'review'); assert.equal(uncertain.sent.length, 1); assert.equal(uncertain.inFlight, 1);
  await stop(); await start(); await until(state, value => value.online); await heartbeat();
  assert.equal((await state()).queue.blocked, split.id);
  inject(); await until(state, value => value.queue.waiting === 1);
  assert.equal(await claim(), null);
  assert.equal(outgoing.length, 6);
  assert.equal(saved().jobs.find(j => j.id === split.id).sent.length, 1);
  assert.equal(saved().bindings.find(b => b.id === legacy.id).character, role);
  assert.equal(JSON.parse(fs.readFileSync(historyFile))[0].jobId, 'original-history');
  assert.notEqual((await request('/api/resume', { id: split.id })).code, 200);
  await call('/api/confirm-delivery', { id: split.id, confirmed: true });
  assert.equal(saved().jobs.find(j => j.id === split.id).status, 'done');
  assert.equal(outgoing.length, 6);
  ack = true;
  inject({ image: true });
  await until(state, s => s.queue.waiting === 2);
  await until(async () => saved().jobs.at(-1).inputMedia?.length, n => n === 1);
  const [one, two] = saved().jobs.slice(-2);
  await stop(); await start(); await until(state, s => s.online); await heartbeat();
  assert.equal((await state()).queue.blocked, one.id);
  assert.notEqual((await request('/api/resume', { id: two.id })).code, 200);
  await call('/api/resume', { id: one.id });
  assert.equal((await claim()).id, one.id);
  await complete(one.id);
  await call('/api/resume', { id: two.id });
  const restored = await claim();
  assert.equal(restored.id, two.id);
  assert.equal(restored.inputMedia[0].url, two.inputMedia[0].url);
  const pic = restored.inputMedia[0].url;
  const voice = '/user/files/fixture.wav';
  fs.mkdirSync(path.join(base, 'user/files'),{ recursive:true });
  fs.writeFileSync(path.join(base, voice), Buffer.from('RIFF0000WAVE'));
  await call('/worker/complete', { id: two.id, output: [{type:'text',text:'好的'}, { type:'image',url:pic }, { type:'audio',url:voice }] });
  assert.deepEqual(outgoing.slice(-3).map(r => r.params.message[0].type), ['text','image','record']);
  for (const r of outgoing.slice(-2)) assert(fs.statSync(fileURLToPath(r.params.message[0].data.file)).size > 0);
  assert.equal((await state()).queue.waiting, 0);
  await stop();
});
