import {bindFixtureLoopback,reserveFixturePort} from './test-loopback-ports.mjs';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { buffer } from 'node:stream/consumers';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { bindingId } from '../core.mjs';
import { startQQServer } from '../server.mjs';
import { createQQStateStore } from '../state-store.mjs';

test('restart scopes legacy ids and requires a receipt or manual confirmation for each completed segment', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-ack-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const job = { account: '10001', key: '10001:private:20001', eventId: '10001:27', status: 'sending',
    output: [{ type: 'text' }, { type: 'image' }], sent: [{ index: 0, messageId: '-52' }, { index: 1, manual: true }] };
  const jobs = [job, { ...job, eventId: '10001:28', sent: [job.sent[0], { index: 1, messageId: 'undefined' }] }];
  fs.writeFileSync(file, JSON.stringify({ enabled: false, jobs, bindings: [], seen: ['10001:27', '10001:28', '10001:29'] }));
  for (let i = 0; i < 2; i++) {
    const { state } = createQQStateStore({ file });
    assert.deepEqual(state.jobs.map(j => j.status), ['done', 'review']);
    assert.deepEqual(state.seen, [job.key + ':id:27', job.key + ':id:28', '10001:29']);
  }
});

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
  let omitReceiptFor = '';
  const outgoing = [];
  const imageRequests = [];
  sockets.on('connection', socket => socket.on('message', data => {
    const { action, params, echo } = JSON.parse(data);
    if (action.startsWith('send_')) {
      outgoing.push({ account, action, params });
      if (!ack) return socket.close(1012, 'no-receipt');
      if (omitReceiptFor === params.message[0]?.type) {
        return socket.send(JSON.stringify({ echo, status: 'ok', retcode: 0, data: {} }));
      }
    }
    if (action === 'get_image') imageRequests.push(params.file);
    const ok = action !== 'get_login_info' || loginAllowed;
    const result = action === 'get_image' ? { base64: picture } : action === 'get_login_info' ? { user_id: account } : { message_id: outgoing.length };
    socket.send(JSON.stringify({ echo, status: ok ? 'ok' : 'failed', data: result }));
  }));
  await bindFixtureLoopback(mock);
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
    coordinator = startQQServer({ runtime, port: await reserveFixturePort(), backend: { mode: 'local', onebotUrl: `ws://127.0.0.1:${mock.address().port}/` },
      workspaceFile: path.join(base, 'workspace.json'), oneBotOptions: { retryMs: 30, timeoutMs: 700 }, now: () => Date.now() + elapsed, monitorMs: 20, sendPacing: false });
    await once(coordinator.server, 'listening');
    url = 'http://127.0.0.1:' + coordinator.server.address().port;
  }
  // Windows can allocate ephemeral ports that Fetch reserves for other protocols.
  async function localRequest(route, body) {
    const req = http.request(url + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: route.startsWith('/worker/') ? 'http://127.0.0.1:8001' : 'http://127.0.0.1:8000', 'Content-Type': 'application/json' },
    });
    const reply = once(req, 'response');
    req.end(JSON.stringify(body));
    const [res] = await reply;
    return { code: res.statusCode, headers: res.headers, bytes: await buffer(res) };
  }
  async function request(route, body) {
    const { code, bytes } = await localRequest(route, body);
    return { code, body: JSON.parse(bytes.toString('utf8')) };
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
  assert.equal((await state()).bindings.length, 0, 'pre-login must not expose previously owned binding metadata');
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
  inject(); await until(state, value => value.queue.waiting === 1);
  assert.equal((await state()).queue.waiting, 1);
  await heartbeat();
  const early = await claim();
  assert.equal(early.binding.id, legacy.id);
  assert.equal(early.rawText, '隔离会话测试');
  await complete(early.id);
  const firstId = messageId + 1;
  inject({ id: firstId, image: true }); inject({ id: firstId, image: true });
  inject({ target: B.target, image: true }); inject({ type: 'group', target: G.target, image: true }); inject({ self: '10002' });
  inject({ type: 'group', target: G.target, at: true, image: true, id: firstId });
  await until(state, value => value.queue.waiting === 2);
  const a = await claim(); assert.equal(a.binding.id, legacy.id);
  assert.equal(a.rawText, ''); assert.equal(a.inputMedia.length, 1);
  const photoRoute = `/api/history/image?id=${legacy.id}&file=${a.inputMedia[0].url.split('/').at(-1)}`;
  const imageResponse = await localRequest(photoRoute);
  assert.equal(imageResponse.headers['content-type'], 'image/png');
  assert.equal(imageResponse.bytes.toString('base64'), picture);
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
  await set('/api/manual', { id: legacy.id, text: '隔离人工接管', operationId:'manual-tested-once' });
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

  // A successful WebSocket action with no receipt must not advance delivery.
  await heartbeat();
  const count = outgoing.length;
  const id = ++messageId;
  inject({ id });
  await until(state, s => s.queue.waiting === 1);
  const mixed = await claim();
  omitReceiptFor = 'image';
  await call('/worker/complete', { id: mixed.id, output: [
    { type: 'text', text: '收到' }, { type: 'image', url: pic }, { type: 'audio', url: voice },
  ] });
  const pendingSegment = async () => (await state()).jobs.find(j => j.id === mixed.id);
  const first = await pendingSegment();
  assert.equal(first.uncertain, true);
  assert.equal(first.sent, 1);
  assert.equal(first.delivery.type, 'image');
  assert.equal(first.delivery.index, 1);
  assert.equal(outgoing.length, count + 2);
  await stop(); await start(); await until(state, s => s.online); await heartbeat();
  inject({ id }); await wait(50);
  assert.equal((await state()).queue.waiting, 0);
  assert.deepEqual((await pendingSegment()).delivery, first.delivery);
  const staleDelivery = { id: mixed.id, confirmed: true, delivery: first.delivery };
  assert.equal((await request('/api/resend', staleDelivery)).code, 409, 'old confirmation alone cannot authorize a new send');
  assert.equal(outgoing.length, count + 2);
  const freshIntent = { ...staleDelivery, decision: 'verified-not-delivered', operationId: 'fresh-resend-test' };
  assert.notEqual((await request('/api/resend', freshIntent)).code, 200);
  const second = await pendingSegment();
  assert.notEqual(second.delivery.revision, first.delivery.revision);
  assert.equal((await request('/api/confirm-delivery', staleDelivery)).code, 409);
  assert.equal((await request('/api/resend', staleDelivery)).code, 409);
  assert.equal(outgoing.length, count + 3);
  await call('/api/confirm-delivery', { ...staleDelivery, delivery: second.delivery });
  const tail = await pendingSegment();
  assert.equal(tail.uncertain, false);
  assert.equal(tail.delivery.index, 2);
  assert.equal(tail.delivery.type, 'audio');
  assert.equal((await request('/api/resend', { ...staleDelivery, delivery: second.delivery })).code, 409);
  await call('/api/resend', { id: mixed.id, delivery: tail.delivery });
  assert.deepEqual(outgoing.slice(count).map(r => r.params.message[0].type), ['text','image','image','record']);
  assert.equal((await pendingSegment()).status, 'done');
  omitReceiptFor = '';

  // Closing during the pacing delay must not lose the unsent text or repeat the ACKed segment.
  await heartbeat();
  inject();
  await until(state, s => s.queue.waiting === 1);
  const pending = await claim();
  const before = outgoing.length;
  const pendingReply = complete(pending.id, ['首段'.repeat(100), '保留此段']);
  const pausedJob = () => saved().jobs.find(j => j.id === pending.id);
  await until(pausedJob, j => j.sent.length === 1 && j.status === 'sending');
  const started = performance.now();
  await Promise.all([stop(), pendingReply]);
  assert.ok(performance.now() - started < 2500, 'shutdown must interrupt the three-second segment wait');
  assert.equal(pausedJob().status, 'held');
  assert.equal(pausedJob().sent.length, 1);
  assert.equal(pausedJob().output.at(-1).text, '保留此段');
  await start(); await until(state, s => s.online);
  assert.equal((await state()).queue.blocked, pending.id);
  assert.equal(outgoing.length, before + 1);
  await stop();
});

test('R1: controlled state.json write ordering prevents stale deferred snapshots from reverting preferences and handles failures/shutdown cleanly', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-r1-order-'));
  const storeDir = path.join(base, 'store');
  fs.mkdirSync(storeDir);
  const stateFile = path.join(storeDir, 'state.json');

  const mock = http.createServer();
  const sockets = new WebSocketServer({ server: mock });
  let account = '10001', workerAlive = false, adapterAlive = false, messageId = 0;
  let holdNextImage = false;
  let releaseHeldImage = null;
  let imageStartedResolve = null;
  const outgoing = [];
  sockets.on('connection', socket => socket.on('message', async data => {
    const { action, params, echo } = JSON.parse(data);
    if (action.startsWith('send_')) outgoing.push({ account, action, params });
    if (action === 'get_image' && holdNextImage) {
      holdNextImage = false;
      imageStartedResolve?.();
      imageStartedResolve = null;
      await new Promise(resolve => { releaseHeldImage = resolve; });
      releaseHeldImage = null;
    }
    const result = action === 'get_image' ? { base64: picture } : action === 'get_login_info' ? { user_id: account } : { message_id: outgoing.length };
    socket.send(JSON.stringify({ echo, status: 'ok', data: result }));
  }));
  await bindFixtureLoopback(mock);

  // Intercept fs.promises write/rename ONLY for this test's isolated stateFile.
  const origRename = fs.promises.rename;
  const origWriteFile = fs.promises.writeFile;
  let renameGate = null;
  let failNextWriteError = null;
  fs.promises.writeFile = async function patchedWriteFile(target, data, ...rest) {
    if (typeof target === 'string' && target.startsWith(stateFile + '.') && failNextWriteError) {
      const err = failNextWriteError;
      failNextWriteError = null;
      throw err;
    }
    return origWriteFile.call(this, target, data, ...rest);
  };
  fs.promises.rename = async function patchedRename(from, to, ...rest) {
    if (to === stateFile && renameGate) {
      const gate = renameGate;
      renameGate = null;
      gate.onHit(from);
      await gate.promise;
    }
    return origRename.call(this, from, to, ...rest);
  };

  let coordinator, url;
  t.after(async () => {
    fs.promises.rename = origRename;
    fs.promises.writeFile = origWriteFile;
    releaseHeldImage?.();
    await coordinator?.close();
    sockets.close();
    await new Promise(resolve => mock.close(resolve));
    assert(path.dirname(base) === path.resolve(os.tmpdir()) && path.basename(base).startsWith('tavern-r1-order-'));
    fs.rmSync(base, { recursive: true, force: true });
  });

  const runtime = {
    root, base, data: base, source: base,
    characters: () => [{ file: role, name: '隔离角色' }],
    provisionBinding(binding) { assert.equal(binding.character, role); },
    prepareAdapter() { adapterAlive = true; },
    async prepareWorker() { workerAlive = true; },
    alive: name => name === 'worker-browser' ? workerAlive : adapterAlive,
    async stopAll() { workerAlive = adapterAlive = false; },
  };
  const saved = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const armRenameGate = () => {
    let release, hitResolve;
    const hit = new Promise(resolve => { hitResolve = resolve; });
    const promise = new Promise(resolve => { release = resolve; });
    renameGate = { onHit: tmpPath => hitResolve(tmpPath), promise };
    return { hit, release };
  };
  async function start() {
    coordinator = startQQServer({
      runtime, port: await reserveFixturePort(),
      backend: { mode: 'local', onebotUrl: `ws://127.0.0.1:${mock.address().port}/` },
      workspaceFile: path.join(base, 'workspace.json'),
      oneBotOptions: { retryMs: 25, timeoutMs: 700 },
      monitorMs: 20, sendPacing: false,
    });
    await once(coordinator.server, 'listening');
    url = 'http://127.0.0.1:' + coordinator.server.address().port;
  }
  async function request(route, body) {
    const req = http.request(url + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: route.startsWith('/worker/') ? 'http://127.0.0.1:8001' : 'http://127.0.0.1:8000', 'Content-Type': 'application/json' },
    });
    const reply = once(req, 'response');
    if (body !== undefined) req.end(JSON.stringify(body));
    else req.end();
    const [res] = await reply;
    const raw = (await buffer(res)).toString('utf8');
    return { code: res.statusCode, body: JSON.parse(raw) };
  }
  async function call(route, body) {
    const r = await request(route, body);
    assert.equal(r.code, 200, JSON.stringify(r.body));
    return r.body;
  }
  const state = () => call('/api/state');
  const set = async (route, values, snap = null) => {
    const { preferenceAccount, revision } = snap ?? await state();
    return call(route, { ...values, account: preferenceAccount, revision });
  };
  function inject({ type = 'private', target = A.target, at = false, self = account, id = ++messageId, image = false } = {}) {
    const event = {
      self_id: Number(self), message_id: id, post_type: 'message', message_type: type,
      user_id: Number(type === 'group' ? A.target : target), group_id: Number(target),
      message: [...(at ? [{ type: 'at', data: { qq: self } }] : []), image ? { type: 'image', data: { file: 'fixture-image' } } : { type: 'text', data: { text: '时序验证' } }],
    };
    for (const socket of sockets.clients) if (socket.readyState === 1) socket.send(JSON.stringify(event));
  }
  const heartbeat = () => call('/worker/heartbeat', {});
  const claim = async () => (await call('/worker/next', {})).job;
  const complete = (id, lines = ['隔离回复']) => call('/worker/complete', { id, output: lines.map(text => ({ type: 'text', text })) });
  const stop = async () => { await call('/api/shutdown', {}); await coordinator.close(); coordinator = null; };

  await start();
  await call('/api/prepare', {});
  await until(state, v => v.online);
  await heartbeat();
  await set('/api/binding', A);
  await set('/api/binding', G);
  await set('/api/enabled', { enabled: true });

  // 1. Forward race (ON -> OFF): delayed image snapshot A writes tmp and pauses before rename;
  //    user disables global auto-reply (B); release A; shutdown & restart -> disk and memory MUST stay OFF!
  const gate1 = armRenameGate();
  inject({ image: true });
  await gate1.hit; // A has written tmp (enabled: true) and is paused right before rename
  const snapBeforeDisable = await state();
  const disableReq = set('/api/enabled', { enabled: false }, snapBeforeDisable);
  await until(state, v => v.enabled === false);
  gate1.release();
  await disableReq;
  await stop();
  assert.equal(saved().replyPreferences.accounts['10001'].enabled, false, 'stale deferred write A must not revert global enabled=false on disk');

  await start();
  await call('/api/prepare', {});
  await until(state, v => v.online);
  await heartbeat();
  assert.equal((await state()).enabled, false);
  const queuedBefore = (await state()).queue.waiting;
  inject({ target: A.target });
  inject({ type: 'group', target: G.target, at: true });
  await wait(80);
  assert.equal((await state()).queue.waiting, queuedBefore, 'disabled global preference must not enqueue new messages after restart');

  // Clear earlier queued image job so queue is clean for reverse test
  const oldHead = (await state()).queue.blocked;
  if (oldHead) await call('/api/skip', { id: oldHead });

  // 2. Reverse race (OFF -> ON): trigger an in-flight image save while enabled=false, pause its rename (A),
  //    then user enables global auto-reply (B); verify enable does NOT take effect before commit; release A;
  //    restart -> MUST stay enabled=true and reply exactly once!
  await set('/api/enabled', { enabled: true });
  holdNextImage = true;
  const imgHeld = new Promise(resolve => { imageStartedResolve = resolve; });
  inject({ image: true });
  await imgHeld;
  const snapBeforeOff = await state();
  await set('/api/enabled', { enabled: false }, snapBeforeOff);
  const gate2 = armRenameGate();
  releaseHeldImage();
  await gate2.hit; // A (enabled: false) has written tmp and paused right before rename
  const snapBeforeOn = await state();
  const enableReq = request('/api/enabled', { account, revision: snapBeforeOn.revision, enabled: true });
  // Wait briefly for HTTP request to enter handler; before disk commit completes, auto-reply must still NOT enqueue!
  await wait(40);
  const waitingWhileEnabling = (await state()).queue.waiting;
  inject({ target: A.target });
  await wait(40);
  assert.equal((await state()).queue.waiting, waitingWhileEnabling, 'enabling must not accept messages before disk commit succeeds');
  gate2.release();
  const enableRes = await enableReq;
  assert.equal(enableRes.code, 200);
  await stop();
  assert.equal(saved().replyPreferences.accounts['10001'].enabled, true, 'stale deferred write A must not revert global enabled=true on disk');

  await start();
  await until(state, v => v.online);
  await heartbeat();
  assert.equal((await state()).enabled, true);
  // Skip any previous restarted image job so we cleanly test single reply for one fresh message
  while ((await state()).queue.blocked) await call('/api/skip', { id: (await state()).queue.blocked });
  const sentBefore = outgoing.length;
  inject({ target: A.target });
  await until(state, v => v.queue.waiting === 1);
  const freshJob = await claim();
  assert.ok(freshJob);
  await complete(freshJob.id, ['开启后唯一回复']);
  assert.equal(outgoing.length, sentBefore + 1);

  // 3. Concurrent double-submit with the same revision: one succeeds (200), the other fails with 409.
  const revSnap = await state();
  const [r1, r2] = await Promise.all([
    request('/api/enabled', { account, revision: revSnap.revision, enabled: false }),
    request('/api/enabled', { account, revision: revSnap.revision, enabled: false }),
  ]);
  const codes = [r1.code, r2.code].sort();
  assert.deepEqual(codes, [200, 409], `expected [200, 409] for concurrent same-revision submit, got ${JSON.stringify(codes)}`);

  // 4. Persist failure reports unsaved error, does not mutate committed state, and allows clean retry with same revision.
  const failSnap = await state();
  assert.equal(failSnap.enabled, false);
  failNextWriteError = Object.assign(Error('simulated disk full'), { code: 'ENOSPC' });
  const failed = await request('/api/enabled', { account, revision: failSnap.revision, enabled: true });
  assert.notEqual(failed.code, 200, 'disk write failure must not report HTTP 200');
  assert.equal((await state()).enabled, false);
  assert.equal((await state()).revision, failSnap.revision);
  const retried = await request('/api/enabled', { account, revision: failSnap.revision, enabled: true });
  assert.equal(retried.code, 200, 'retry after disk error should succeed with same revision');
  assert.equal((await state()).enabled, true);

  // 5. Preference commit must not clobber a concurrent incoming message.
  const gate3 = armRenameGate();
  const bindSnap = await state();
  const bindReq = request('/api/binding', { ...G, enabled: false, account, revision: bindSnap.revision });
  await gate3.hit;
  inject({ target: A.target }); // arrives while binding save is mid-commit
  await wait(30);
  gate3.release();
  assert.equal((await bindReq).code, 200);
  await stop();
  const persistedAfterConcurrent = saved();
  assert.equal(persistedAfterConcurrent.replyPreferences.accounts['10001'].sessions['10001:group:' + G.target], false);
  assert.ok(persistedAfterConcurrent.jobs.some(j => j.target === A.target && j.status === 'queued'), 'concurrent incoming message must be preserved alongside preference commit');

  // 6a. Shutdown while get_image is still waiting on OneBot aborts promptly without hanging or leaking late writes.
  await start();
  await until(state, v => v.online);
  await heartbeat();
  while ((await state()).queue.blocked) await call('/api/skip', { id: (await state()).queue.blocked });
  holdNextImage = true;
  const imgHeld2 = new Promise(resolve => { imageStartedResolve = resolve; });
  inject({ image: true });
  await imgHeld2;
  const abortStart = performance.now();
  await stop();
  releaseHeldImage?.();
  assert.ok(performance.now() - abortStart < 1500, 'shutdown must abort pending get_image promptly');
  assert.deepEqual(saved().jobs.at(-1).inputMedia, []);

  // 6b. Shutdown right after storeImages completes (while 50ms deferred save is pending) flushes inputMedia to disk.
  await start();
  await until(state, v => v.online);
  await heartbeat();
  while ((await state()).queue.blocked) await call('/api/skip', { id: (await state()).queue.blocked });
  inject({ image: true });
  await until(async () => (await call('/api/history?id=' + bindingId(A.kind, A.target))).messages.at(-1)?.inputMedia?.length, n => n === 1);
  await stop();
  assert.equal(saved().jobs.at(-1).inputMedia?.length, 1, 'shutdown must flush pending deferred image metadata to disk');
});
