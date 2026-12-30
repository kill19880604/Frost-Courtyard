import {reserveFixturePort} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { AgyAcpClient } from '../../agy/acp-client.mjs';
import { createAgyService } from '../../agy/service.mjs';

function processStub() {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, killed: false, kill() { this.killed = true; },
  });
}

test('a late exit cannot cancel the replacement ACP handshake or reuse its model list', async t => {
  const children = [];
  const client = new AgyAcpClient({ spawnFn: () => {
    const child = processStub();
    children.push(child);
    return child;
  }, initTimeoutMs: 500 });
  t.after(() => client.close());
  const first = client.ensureReady();
  children[0].stdin.emit('error', Error('broken pipe'));
  await assert.rejects(first, /broken pipe/);
  const next = [client.ensureReady(), client.ensureReady()];
  assert.equal(children.length, 2);
  const request = JSON.parse(children[1].stdin.read());
  children[0].emit('exit', 1);
  children[0].stdout.write('invalid fragment');
  children[1].stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { agentInfo: { name: 'second' } } }) + '\n');
  for (const info of await Promise.all(next)) assert.equal(info.name, 'second');
  assert.ok(client.alive);
});

test('an unresponsive ACP child is stopped on initialization timeout', async () => {
  const child = processStub();
  const client = new AgyAcpClient({ spawnFn: () => child, initTimeoutMs: 15 });
  await assert.rejects(client.ensureReady(), /超时/);
  assert.equal(child.killed, true);
  assert.equal(client.pending.size, 0);
});

test('recheck failure invalidates verified cache and restart rebuilds the conversation', async t => {
  const turns = [];
  let count = 0;
  const client = {
    generation: 1, alive: true, close() {}, async closeSession() {},
    async createSession() {
      if (!this.alive) throw Error('offline');
      return { sessionId: ++count, availableModels: [{ modelId: 'test' }] };
    },
    async prompt(id) { turns.push(id); return { text: 'ok' }; },
  };
  const service = createAgyService({
    root: process.cwd(), client, json: (res, code, data) => { res.body = data; },
    workspaceStore: { memory: () => ({ facts: [] }) },
    quota: { config: { defaultModel: 'test' }, refresh: async () => {}, evaluate: () => ({ allowed: true }), snapshot: () => ({}) },
  });
  t.after(() => service.close());
  const probe = async () => {
    const res = {};
    await service.handleHttp({ method: 'GET' }, res, new URL('http://localhost/api/agy/models?refresh=1'));
    return res.body.verified;
  };
  const turn = () => service.runTurn({ sessionKey: 'web:a', text: 'test' });
  assert.equal(await probe(), true);
  await turn();
  client.alive = false;
  assert.equal(await probe(), false);
  client.alive = true;
  client.generation++;
  assert.equal(await probe(), true);
  await turn();
  assert.deepEqual(turns, [2, 4]);
});

test('R3: concurrent service wake shares one flight, propagates identical failures to all waiters, isolates waiter cancellation, and allows retry', async t => {
  const { once } = await import('node:events');
  const http = await import('node:http');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { buffer } = await import('node:stream/consumers');
  const { fileURLToPath } = await import('node:url');
  const { startQQServer } = await import('../server.mjs');

  const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-r3-wake-'));
  let wakeCalls = 0;
  let wakeBehavior = async () => ({ ok: true, status: 'ready' });
  let lastWakeSignal = null;

  const runtime = {
    root: repoRoot, base, data: base, source: base,
    characters: () => [],
    provisionBinding() {},
    prepareAdapter() {},
    async prepareWorker() {},
    alive: () => false,
    async stopAll() {},
  };
  const coordinator = startQQServer({
    runtime, port: await reserveFixturePort(),
    backend: { mode: 'external', transport: 'reverse', onebotUrl: 'ws://127.0.0.1:0/onebot/v11/ws' },
    workspaceFile: path.join(base, 'workspace.json'),
    monitorMs: 1000, sendPacing: false,
    ensureEngine: async (serviceId, opts) => {
      wakeCalls += 1;
      lastWakeSignal = opts?.signal || null;
      return wakeBehavior(serviceId, opts);
    },
  });
  await once(coordinator.server, 'listening');
  const port = coordinator.server.address().port;
  t.after(async () => {
    await coordinator.close();
    fs.rmSync(base, { recursive: true, force: true });
  });

  function postEnsure(serviceId, { abortAfterMs = null } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(`http://127.0.0.1:${port}/api/services/ensure`, {
        method: 'POST',
        headers: { Origin: 'http://127.0.0.1:8000', 'Content-Type': 'application/json' },
      }, async res => {
        const raw = (await buffer(res)).toString('utf8');
        resolve({ code: res.statusCode, body: JSON.parse(raw) });
      });
      req.on('error', err => resolve({ aborted: true, error: err.message }));
      req.end(JSON.stringify({ serviceId }));
      if (abortAfterMs !== null) {
        setTimeout(() => req.destroy(), abortAfterMs);
      }
    });
  }

  // 1. Concurrent ok:false failure -> BOTH callers must receive 503 with ok:false, single wake invocation!
  let releaseFail;
  wakeCalls = 0;
  wakeBehavior = () => new Promise(resolve => { releaseFail = () => resolve({ ok: false, status: 'offline', error: '语音环境未就绪' }); });
  const p1 = postEnsure('voice');
  const p2 = postEnsure('voice');
  await new Promise(r => setTimeout(r, 40));
  assert.equal(wakeCalls, 1, 'concurrent callers must share one wake invocation');
  releaseFail();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.code, 503, `first caller expected 503, got ${r1.code}`);
  assert.equal(r2.code, 503, `second caller expected 503, got ${r2.code}: ${JSON.stringify(r2.body)}`);
  assert.equal(r1.body.ok, false);
  assert.equal(r2.body.ok, false);

  // 2. Concurrent thrown error -> BOTH callers fail identically (503/500), and subsequent retry succeeds!
  let releaseThrow;
  wakeCalls = 0;
  wakeBehavior = () => new Promise((_, reject) => { releaseThrow = () => reject(Object.assign(Error('监督端点异常'), { statusCode: 503 })); });
  const t1 = postEnsure('comfyui');
  const t2 = postEnsure('comfyui');
  await new Promise(r => setTimeout(r, 40));
  assert.equal(wakeCalls, 1);
  releaseThrow();
  const [tr1, tr2] = await Promise.all([t1, t2]);
  assert.notEqual(tr1.code, 200);
  assert.notEqual(tr2.code, 200);

  // 3. Cancelling caller #1 must NOT abort the shared wake for caller #2!
  let releaseCancelTest;
  wakeCalls = 0;
  wakeBehavior = (_serviceId, opts) => new Promise((resolve, reject) => {
    releaseCancelTest = () => {
      if (opts?.signal?.aborted) return reject(Object.assign(Error('shared wake was wrongly aborted by caller 1'), { name: 'AbortError' }));
      resolve({ ok: true, status: 'ready', ownership: 'owned' });
    };
  });
  const c1 = postEnsure('voice', { abortAfterMs: 30 });
  await new Promise(r => setTimeout(r, 10));
  const c2 = postEnsure('voice');
  await new Promise(r => setTimeout(r, 60));
  assert.equal(wakeCalls, 1);
  assert.equal(lastWakeSignal?.aborted, false, 'caller 1 disconnect must not abort underlying wake signal');
  releaseCancelTest();
  await c1;
  const cr2 = await c2;
  assert.equal(cr2.code, 200, `caller 2 must succeed even after caller 1 cancelled: ${JSON.stringify(cr2)}`);
  assert.equal(cr2.body.ok, true);

  // 4. Retry after previous failure succeeds cleanly
  wakeCalls = 0;
  wakeBehavior = async () => ({ ok: true, status: 'ready', ownership: 'owned' });
  const retryRes = await postEnsure('voice');
  assert.equal(retryRes.code, 200);
  assert.equal(wakeCalls, 1);
});

test('P3: passive drawing encoders (?wake=0) and browse UI never wake dormant heavy services, while explicit wake does', async () => {
  const { createDrawingService } = await import('../../drawing/service.mjs');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');

  let wakeCalls = 0;
  let online = false;
  const service = createDrawingService({
    tasks: null,
    publish: () => {},
    root: repoRoot,
    source: repoRoot,
    addMedia: () => {},
    signal: new AbortController().signal,
    ensureEngine: async serviceId => {
      assert.equal(serviceId, 'comfyui');
      wakeCalls++;
      online = true;
      return { ok: true, status: 'ready' };
    },
    fetcher: async () => {
      if (!online) {
        const err = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
        throw err;
      }
      return { ok: true, json: async () => ({ UNETLoader: { input: { required: { unet_name: [[]] } } }, EmptyFlux2LatentImage: {}, EmptySD3LatentImage: {} }) };
    },
  });

  // Passive browse (?wake=0) must NOT wake ComfyUI
  await assert.rejects(() => service.encoders({ wake: false }), /fetch failed|ECONNREFUSED/);
  assert.equal(wakeCalls, 0, 'passive encoders probe must not wake dormant ComfyUI');

  // Explicit wake (?wake=1) wakes ComfyUI once and returns online encoders
  const info = await service.encoders({ wake: true });
  assert.equal(wakeCalls, 1, 'explicit encoders probe must wake ComfyUI once');
  assert.equal(info.connected, true);

  // Exercise the same loaders used by page.load rather than assuming a source-code ordering.
  const {loadDrawingSurface,drawingDirectoryState}=await import('../../../extensions/courtyard-workspace/drawing-read-state.js');
  const reads=[];let catalog, clock=10;
  const directory=drawingDirectoryState({now:()=>++clock,changed(){},accepted:data=>{catalog=data.loras;},
    read:()=>new Promise((resolve,reject)=>reads.push({resolve,reject}))});
  const turn=()=>new Promise(r=>setImmediate(r));const passive=[], seen=[];
  const opening=loadDrawingSurface({directory:()=>directory.load(),latest:()=>{throw Error('latest offline')},
    drafts:()=>seen.push('drafts'),archive:()=>seen.push('archive'),k2:()=>seen.push('k2'),health:args=>{passive.push(args);return service.encoders(args)}});
  await turn();assert.deepEqual(passive,[{wake:false}]);assert.deepEqual(seen,['drafts','archive','k2']);assert.equal(reads.length,1);
  reads[0].resolve({loras:['first']});assert.equal((await opening)[1].status,'rejected');assert.deepEqual(catalog,['first']);
  const last=directory.state.lastSuccess;
  const failed=directory.load();assert.equal(failed,directory.load());await turn();reads[1].reject(Error('offline'));await failed;
  assert.equal(directory.state.phase,'stale');assert.deepEqual(catalog,['first']);assert.equal(directory.state.lastSuccess,last);
  const late=directory.load();await turn();directory.leave();const again=directory.load();await turn();
  reads[3].resolve({loras:['new']});await again;reads[2].resolve({loras:['obsolete']});await late;
  assert.equal(directory.state.phase,'ready');assert.deepEqual(catalog,['new']);assert.ok(directory.state.lastSuccess>last);
  assert.equal(wakeCalls,1,'opening, directory retry and reconnect cannot add a wake');
  const voiceUi = fs.readFileSync(path.join(repoRoot, 'extensions/courtyard-workspace/voice.js'), 'utf8');
  assert.match(voiceUi, /onOpen:\s*\(\)\s*=>\s*\{\s*render\(\);\s*check\(\{\s*wake:\s*false\s*\}\);/);
});

test('P5: AGY quota warmup aborts immediately on lifecycle shutdown signal without blocking exit', async () => {
  const { createAgyQuotaGuard } = await import('../../agy/quota.mjs');
  const controller = new AbortController();
  let observedAbort = false;
  const guard = createAgyQuotaGuard({
    signal: controller.signal,
    execUsage: ({ signal }) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        observedAbort = true;
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      }, { once: true });
    }),
  });
  const t0 = Date.now();
  const pending = guard.refresh({ force: true });
  setTimeout(() => controller.abort(), 30);
  const result = await pending;
  const elapsed = Date.now() - t0;
  assert.equal(observedAbort, true, 'lifecycle abort must propagate to in-flight agy usage');
  assert.equal(result, null);
  assert.ok(elapsed < 500, `shutdown abort took too long: ${elapsed}ms`);
});