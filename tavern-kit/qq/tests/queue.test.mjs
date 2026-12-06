import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimNext, queueHead, segmentDelay, sendSegments, trimJobs, completeReply } from '../queue.mjs';

const job = (id, extra = {}) => ({ id, binding: { id: 'contact' }, account: '10001', status: 'queued', output: [{ type: 'text', text: '你好' }, { type: 'text', text: '下一段'.repeat(40) }], sent: [], ...extra });
const policy = { enabled: true, online: true, account: '10001', bindings: [{ id: 'contact', enabled: true }] };
test('segment intervals use Unicode message length, from one to three seconds', () => {
  assert.equal(segmentDelay(''), 1000);
  assert.equal(segmentDelay('字'.repeat(100)), 2000);
  assert.equal(segmentDelay('字'.repeat(500)), 3000);
  assert.equal(segmentDelay('🐉'), 1010);
});
test('FIFO reservation lasts through generation, sending and the complete inter-segment wait', async () => {
  const jobs = [job('first'), job('second')], run = { current: null, manual: false }, sent = [], waits = [];
  const first = claimNext(jobs, run, policy);
  assert.equal(first.id, 'first');
  assert.equal(claimNext(jobs, run, policy), null);
  let continueWait;
  const sending = sendSegments(first, { ready: () => true, persist() {},
    transmit: async item => { sent.push(item.text); return { message_id: String(sent.length) }; },
    wait: ms => new Promise(resolve => { waits.push(ms); continueWait = resolve; }),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(first.status, 'sending');
  assert.equal(claimNext(jobs, run, policy), null);
  assert.equal(sent.length, 1); assert.deepEqual(waits, [segmentDelay('你好')]);
  continueWait(); await sending;
  assert.equal(first.status, 'done'); assert.equal(sent.length, 2);
  run.current = null;
  assert.equal(claimNext(jobs, run, policy).id, 'second');
});
test('a held/uncertain queue head cannot be overtaken, and explicit skip releases the next job', () => {
  const jobs = [job('first', { status: 'review' }), job('second')], run = {};
  assert.equal(queueHead(jobs).id, 'first'); assert.equal(claimNext(jobs, run, policy), null);
  jobs[0].status = 'skipped'; assert.equal(claimNext(jobs, run, policy).id, 'second');
});
test('manual sending and an existing sender both prevent a new model task', () => {
  assert.equal(claimNext([job('first')], { manual: true }, policy), null);
  assert.equal(claimNext([job('first', { status: 'sending' }), job('second')], {}, policy), null);
});
test('local-only compression can run while automatic replies are paused', () => {
  const jobs = [job('compact', { operation: 'compact' })];
  assert.equal(claimNext(jobs, {}, { ...policy, enabled: false, online: false, bindings: [{ id: 'contact', enabled: false }] }).id, 'compact');
  assert.equal(claimNext([job('reply')], {}, { ...policy, enabled: false }), null);
});
test('paused/changed bindings hold the head instead of replying with another account or persona', () => {
  const jobs = [job('first'), job('second')];
  assert.equal(claimNext(jobs, {}, { ...policy, account: '20002' }), null);
  assert.equal(jobs[0].status, 'held'); assert.equal(jobs[1].status, 'queued');
});
test('pausing between segments preserves unsent content', async () => {
  const current = job('first'); let ready = true;
  await sendSegments(current, { ready: () => ready, persist() {}, transmit: async () => ({ message_id: 'confirmed' }), wait: async () => { ready = false; } });
  assert.equal(current.status, 'held'); assert.equal(current.sent.length, 1); assert.equal(current.output.length, 2);
});
test('a failed transmission keeps the uncertain boundary and is never replayed automatically', async () => {
  const current = job('first'); let calls = 0;
  await assert.rejects(sendSegments(current, { ready: () => true, persist() {}, transmit: async () => { calls++; throw Error('connection lost'); }, wait: async () => {} }), /connection lost/);
  assert.equal(calls, 1); assert.equal(current.inFlight, 0); assert.equal(current.sent.length, 0);
});
test('terminal failures do not grow the queue forever; pending work and recent history survive trimming', () => {
  const jobs = Array.from({ length: 300 }, (_, i) => job(String(i), { status: 'failed' }));
  jobs[0].status = 'held'; jobs[1].status = 'queued'; jobs[2].status = 'review';
  const trimmed = trimJobs(jobs);
  assert.equal(trimmed.length, 103); assert.equal(queueHead(trimmed).id, '0');
  assert.deepEqual(trimmed.slice(3).map(j => j.id), jobs.slice(-100).map(j => j.id));
});
test('invalid worker output releases the reservation and allows the next reply', async () => {
  const jobs = [job('first', { output: [] }), job('second')], run = {};
  claimNext(jobs, run, policy); let saves = 0;
  await completeReply(jobs[0], {}, run, { prepareOutput() { throw Error('missing media'); }, append() { assert.fail('must not append'); }, send() { assert.fail('must not send'); }, persist() { saves++; } });
  assert.equal(jobs[0].status, 'failed'); assert.equal(jobs[0].error, 'missing media');
  assert.equal(run.current, null); assert.equal(saves, 1);
  assert.equal(claimNext(jobs, run, policy).id, 'second');
});
test('partial generation stays held and an uncertain send stays in review without duplicate delivery', async () => {
  const current = job('first', { output: [] }), run = { current: 'first' }; let appends = 0;
  const callbacks = { prepareOutput: output => output, append() { appends++; }, persist() {}, send() { assert.fail('must not send'); } };
  await completeReply(current, { output: [{ type: 'text', text: '已生成' }], error: 'voice failed' }, run, callbacks);
  assert.equal(current.status, 'held'); assert.equal(appends, 1); assert.equal(run.current, null);
  run.current = current.id;
  await completeReply(current, { output: current.output }, run, { ...callbacks, send: async job => { job.inFlight = 0; throw Error('connection lost'); } });
  assert.equal(current.status, 'review'); assert.equal(run.current, null); assert.equal(current.inFlight, 0);
});
test('local compaction completes without entering the message sender', async () => {
  const current = job('compact', { operation: 'compact' }), run = { current: 'compact' };
  await completeReply(current, { compaction: { changed: false } }, run, { persist() {}, send() { assert.fail('must not send'); } });
  assert.equal(current.status, 'done'); assert.equal(run.current, null); assert.deepEqual(current.compaction, { changed: false });
});

test('isolated agent diagnostics run while QQ is offline and never append or send a contact reply', async () => {
  const current = job('diagnostic', { operation: 'agent-test', account: 'diagnostic' }), run = {};
  assert.equal(claimNext([current], run, { enabled: false, online: false, account: '', bindings: [] }).id, current.id);
  await completeReply(current, { output: [{ type: 'image', url: '/user/images/test.png' }] }, run, {
    prepareOutput: value => value, persist() {}, append() { assert.fail('diagnostics must not enter contact history'); }, send() { assert.fail('diagnostics must never send'); },
  });
  assert.equal(current.status, 'done'); assert.equal(run.current, null); assert.equal(current.sent.length, 0);
});

test('an incomplete diagnostic is visibly failed even when it has partial generated output', async () => {
  const current = job('diagnostic', { operation: 'agent-test' }), run = { current: 'diagnostic' };
  await completeReply(current, { output: [{ type: 'text', text: '工具尚未完成' }], toolWarning: '语音未完成' }, run, {
    prepareOutput: value => value, persist() {}, append() { assert.fail('must not append'); }, send() { assert.fail('must not send'); },
  });
  assert.equal(current.status, 'failed'); assert.equal(current.error, '语音未完成'); assert.equal(run.current, null);
});
