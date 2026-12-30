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
test('request abort removes a waiting task and stale leases enter reconciling before draining next GPU task', async () => {
  let now = 0; const hub = new TaskHub({ now: () => now, leaseMs: 1000 });
  const a = hub.create({}), b = hub.create({}), c = hub.create({});
  const leaseA = await hub.acquire(a.id); const controller = new AbortController();
  const aborted = assert.rejects(hub.acquire(b.id, { signal: controller.signal }), /取消/); controller.abort(); await aborted;
  let cAcquired = false;
  const next = hub.acquire(c.id).then(res => { cAcquired = true; return res; });
  now = 1001; hub.expire();
  await Promise.resolve();
  assert.equal(hub.tasks.get(a.id).status, 'failed');
  assert.ok(hub.reconciling, 'expired GPU lease must enter reconciling instead of immediately draining');
  assert.equal(cAcquired, false, 'queued GPU task must NOT execute while expired owner is unverified');
  // Stale late release from expired generation cannot steal or bypass reconciliation.
  assert.equal(hub.release(a.id, leaseA.leaseGeneration), false);
  assert.equal(cAcquired, false);
  // Once actual engine idle is confirmed, reconciliation drains the queued task cleanly.
  assert.equal(hub.confirmReconciled(leaseA.leaseGeneration), true);
  await next;
  assert.equal(cAcquired, true);
  assert.equal(hub.owner.id, c.id);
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

test('R6: GPU engine switch distinguishes /free request from sufficient device VRAM, handles delayed availability, insufficiency, cancellation, shared external, and same-engine reuse', async () => {
  const { createResourceManager } = await import('../../core/resource-manager.mjs');
  const GiB = 1024 ** 3;
  const makeHub = () => new TaskHub();

  // 1. Delayed VRAM availability after async /free -> displays phase, waits cleanly, then runs inference once
  {
    const hub = makeHub();
    let freeCalls = 0, statsCalls = 0, voiceRuns = 0;
    const phasesSeen = [];
    const rm = createResourceManager({
      taskHub: hub,
      handoffPollMs: 10,
      handoffTimeoutMs: 500,
      unloadComfy: async () => { freeCalls++; return { status: 'unloaded' }; },
      probeComfyVram: async () => {
        statsCalls++;
        // First 2 probes: VRAM still occupied (only 0.6 GiB free); 3rd probe: freed to 4.5 GiB!
        return { device: 'cuda:0', totalBytes: 8 * GiB, freeBytes: statsCalls < 3 ? 0.6 * GiB : 4.5 * GiB };
      },
    });
    // First run a comfyui task so activeEngine = 'comfyui'
    await rm.withGpuLease({ engine: 'comfyui', label: 'draw-1' }, async () => 'img-1');
    // Switch to voice
    await rm.withGpuLease({ engine: 'voice', label: 'voice-1', requiredFreeBytes: 2.0 * GiB }, async ({ task }) => {
      phasesSeen.push(...task.phases.map(p => p.name), task.phase);
      voiceRuns++;
      return 'wav-1';
    });
    assert.equal(freeCalls, 1);
    assert.equal(statsCalls, 3, 'must poll /system_stats until VRAM is sufficient');
    assert.equal(voiceRuns, 1);
    assert.ok(phasesSeen.includes('正在释放绘图显存'), `expected releasing VRAM phase, got ${JSON.stringify(phasesSeen)}`);
    assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_ready');
    rm.close();
  }

  // 2. Persistent insufficient VRAM after /free -> fails with 409 RESOURCE_BUSY and 0 downstream inference calls!
  {
    const hub = makeHub();
    let voiceRuns = 0;
    const rm = createResourceManager({
      taskHub: hub,
      handoffPollMs: 10,
      handoffTimeoutMs: 60,
      unloadComfy: async () => ({ status: 'unloaded' }),
      probeComfyVram: async () => ({ device: 'cuda:0', totalBytes: 8 * GiB, freeBytes: 0.4 * GiB }),
    });
    await rm.withGpuLease({ engine: 'comfyui', label: 'draw-2' }, async () => 'img-2');
    await assert.rejects(
      rm.withGpuLease({ engine: 'voice', label: 'voice-2', requiredFreeBytes: 2.0 * GiB }, async () => { voiceRuns++; }),
      err => err.statusCode === 409 && /显存/.test(err.message),
    );
    assert.equal(voiceRuns, 0, 'must NOT start voice inference when VRAM stays insufficient');
    assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_insufficient');
    rm.close();
  }

  // 3. Cancellation during VRAM handoff wait -> aborts cleanly with 0 downstream inference calls
  {
    const hub = makeHub();
    let voiceRuns = 0;
    const controller = new AbortController();
    const rm = createResourceManager({
      taskHub: hub,
      handoffPollMs: 15,
      handoffTimeoutMs: 2000,
      unloadComfy: async () => ({ status: 'unloaded' }),
      probeComfyVram: async () => {
        setTimeout(() => controller.abort(), 20);
        return { device: 'cuda:0', totalBytes: 8 * GiB, freeBytes: 0.3 * GiB };
      },
    });
    await rm.withGpuLease({ engine: 'comfyui', label: 'draw-3' }, async () => 'img-3');
    await assert.rejects(
      rm.withGpuLease({ engine: 'voice', label: 'voice-3', requiredFreeBytes: 2.0 * GiB, signal: controller.signal }, async () => { voiceRuns++; }),
      err => err.name === 'AbortError' || /取消/.test(err.message),
    );
    assert.equal(voiceRuns, 0, 'cancelled handoff must not start inference');
    rm.close();
  }

  // 4. External shared ComfyUI -> skipped_external, never calls /free
  {
    const hub = makeHub();
    let freeCalls = 0;
    const rm = createResourceManager({
      taskHub: hub,
      sharedComfy: () => true,
      unloadComfy: async () => { freeCalls++; return { status: 'unloaded' }; },
    });
    await rm.withGpuLease({ engine: 'comfyui', label: 'draw-ext' }, async () => 'ok');
    const handoff = await rm.prepareForEngineSwitch('voice');
    assert.equal(handoff.status, 'skipped_external');
    assert.equal(freeCalls, 0);
    rm.close();
  }

  // 5. Same-engine consecutive tasks -> does NOT unload or poll VRAM
  {
    const hub = makeHub();
    let freeCalls = 0, voiceUnloadCalls = 0;
    const rm = createResourceManager({
      taskHub: hub,
      unloadComfy: async () => { freeCalls++; return { status: 'unloaded' }; },
      unloadVoice: async () => { voiceUnloadCalls++; return { status: 'unloaded' }; },
    });
    await rm.withGpuLease({ engine: 'comfyui', label: 'draw-a' }, async () => 'a');
    await rm.withGpuLease({ engine: 'comfyui', label: 'draw-b' }, async () => 'b');
    assert.equal(freeCalls, 0);
    assert.equal(voiceUnloadCalls, 0);
    rm.close();
  }

  // 6. R3 internal caller check: failed shared ensureEngine inside withGpuLease runs 0 inference calls
  {
    const hub = makeHub();
    let inferenceCalls = 0;
    const rm = createResourceManager({
      taskHub: hub,
      ensureEngine: async () => { throw Object.assign(Error('语音服务离线'), { statusCode: 503 }); },
    });
    await assert.rejects(
      rm.withGpuLease({ engine: 'voice', label: 'voice-fail', ensureReady: true }, async () => { inferenceCalls++; }),
      /语音服务离线/,
    );
    assert.equal(inferenceCalls, 0);
    rm.close();
  }
});
