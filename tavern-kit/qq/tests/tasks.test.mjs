import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskHub } from '../../tasks/hub.mjs';
import { claimNext, completeReply } from '../queue.mjs';
import { createTaskService } from '../../tasks/service.mjs';
import { EventEmitter } from 'node:events';

test('web and QQ GPU tasks share one FIFO resource owner', async () => {
  const hub = new TaskHub(), first = hub.create({ channel: 'web' }), second = hub.create({ channel: 'qq' }), third = hub.create({});
  await hub.acquire(first.id);
  let finished = false; const wait = hub.acquire(second.id).then(() => { finished = true; });
  const last = hub.acquire(third.id);
  assert.equal(finished, false); assert.equal(hub.snapshot().find(t => t.id === second.id).position, 1);
  hub.release(first.id); await wait; assert.equal(hub.owner.id, second.id);
  hub.release(second.id); await last; assert.equal(hub.owner.id, third.id);
});
test('cancelling a queued task never steals ownership from an active generator', async () => {
  const hub = new TaskHub(), first = hub.create({ cancellable: true }), waiting = hub.create({ cancellable: true });
  await hub.acquire(first.id); const rejected = assert.rejects(hub.acquire(waiting.id), /取消/);
  hub.cancel(waiting.id); await rejected; assert.equal(hub.owner.id, first.id);
  hub.cancel(first.id); assert.equal(hub.owner.id, first.id); assert.equal(hub.tasks.get(first.id).status, 'cancelling');
  hub.release(first.id); assert.equal(hub.owner, null);
});
test('request abort removes a waiting task and stale leases expire with an explicit failure', async () => {
  let now = 0; const hub = new TaskHub({ now: () => now, leaseMs: 1000 });
  const a = hub.create({}), b = hub.create({}), c = hub.create({});
  await hub.acquire(a.id); const controller = new AbortController();
  const aborted = assert.rejects(hub.acquire(b.id, { signal: controller.signal }), /取消/); controller.abort(); await aborted;
  const next = hub.acquire(c.id); now = 1001; hub.expire(); await next;
  assert.equal(hub.tasks.get(a.id).status, 'failed'); assert.equal(hub.owner.id, c.id);
});
test('task timings measure actual phase boundaries and finished tasks cannot restart', () => {
  let now = 0; const hub = new TaskHub({ now: () => now }), task = hub.create({ phase: '排队' });
  now = 1500; hub.update(task.id, { phase: '生成' }); now = 3000; hub.update(task.id, { status: 'done' });
  assert.equal(task.duration, 3000); assert.equal(task.phases[0].ms, 1500);
  hub.update(task.id, { phase: '错误重开' }); assert.equal(task.phase, '生成');
});
test('a cancellation before GPU acquisition cannot start a generator', async () => {
  const hub = new TaskHub(), task = hub.create({ cancellable: true }); hub.cancel(task.id);
  await assert.rejects(hub.acquire(task.id), /正在停止/); assert.equal(hub.owner, null);
});
test('a page that disappears cannot leave a text task running forever', () => {
  let now = 0; const hub = new TaskHub({ now: () => now, leaseMs: 1000 }), task = hub.create({ kind: 'text' });
  now = 1001; hub.expire(); assert.equal(task.status, 'failed');
});
test('QQ library regeneration can run with auto replies off and never transmits output', async () => {
  const binding = { id: 'b', enabled: false }, job = { id: 'j', binding, account: '123456', operation: 'regenerate', status: 'queued', sent: [], output: [] };
  const run = { current: null, manual: false };
  assert.equal(claimNext([job], run, { enabled: false, online: true, account: '123456', bindings: [binding] }), job);
  let appended = false;
  await completeReply(job, { output: [{ type: 'image', url: '/user/images/test.png' }] }, run, { prepareOutput: output => output, append: () => { appended = true; }, persist: () => {}, send: () => assert.fail('must not send') });
  assert(appended); assert.equal(job.status, 'done'); assert.equal(run.current, null);
});
test('a partial regeneration failure is retained locally and cannot enter the send queue', async () => {
  const job = { operation: 'regenerate', output: [], status: 'working' }, run = { current: 'test' };
  await completeReply(job, { output: [{ type: 'audio', url: '/user/files/test.wav' }], error: '保存后处理中断' }, run, { prepareOutput: output => output, append() {}, persist() {}, send: () => assert.fail('must not send') });
  assert.equal(job.status, 'failed'); assert.match(job.error, /中断/); assert.equal(run.current, null);
});
test('the legacy GPU API keeps its 409 response and completes implicitly created tasks on release', async t => {
  const service = createTaskService({ publish() {}, json(res, code, body) { res.code = code; res.body = body; res.writableEnded = true; } }); t.after(() => service.close());
  const call = async (route, body = {}) => { const res = new EventEmitter(); res.writableEnded = false; await service.handle({ method: 'POST' }, res, new URL('http://localhost' + route), body); return res; };
  const first = await call('/api/gpu/acquire'); assert.equal(first.code, 200);
  const second = await call('/api/gpu/acquire'); assert.equal(second.code, 409);
  assert.equal(service.hub.tasks.size, 1);
  await call('/api/gpu/release', { id: first.body.id }); assert.equal(service.hub.tasks.get(first.body.id).status, 'done');
});
test('no-op heartbeat updates extend liveness without broadcasting redundant task snapshots', () => {
  let now = 0, broadcasts = 0;
  const hub = new TaskHub({ now: () => now, leaseMs: 1000, changed: () => broadcasts++ });
  const task = hub.create({ kind: 'text', phase: '生成' });
  assert.equal(broadcasts, 1);
  now = 800; hub.update(task.id, {});
  assert.equal(broadcasts, 1);
  now = 1500; hub.expire();
  assert.equal(task.status, 'running');
  now = 1900; hub.expire();
  assert.equal(task.status, 'failed');
  assert.equal(broadcasts, 2);
});
