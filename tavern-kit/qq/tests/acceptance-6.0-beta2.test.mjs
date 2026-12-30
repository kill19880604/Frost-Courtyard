import {reserveFixturePort} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { TaskHub } from '../../tasks/hub.mjs';
import { createResourceManager } from '../../core/resource-manager.mjs';
import { createEventBus } from '../../core/event-bus.mjs';
import { createExecutors } from '../../agent/executors.mjs';
import { startQQServer } from '../server.mjs';
import { createQQStateStore } from '../state-store.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function makeFakeRuntime(tmp, overrides = {}) {
  return {
    base: tmp,
    data: tmp,
    root: REPO_ROOT,
    source: tmp,
    characters: () => [],
    provisionBinding: () => {},
    prepareAdapter: () => {},
    prepareWorker: async () => {},
    alive: () => false,
    stopAll: async () => {},
    reloadWorker: async () => {},
    ...overrides,
  };
}

test('6.2 GPU lease expiry enters reconciling, blocks queued jobs until verified idle, guards stale generation, and reports truthful unload failures', async () => {
  let now = 0;
  let activeCallbacks = 0;
  let maxConcurrent = 0;
  let comfyIdle = false;
  let releaseFirst;

  const hub = new TaskHub({ now: () => now, leaseMs: 120000 });
  const rm = createResourceManager({
    taskHub: hub,
    now: () => now,
    idleMs: 0,
    heartbeatIntervalMs: 0, // disable real timer to drive exact virtual clock
    unloadComfy: async () => false,
    unloadVoice: async () => false,
    verifyComfyIdle: async () => comfyIdle
      ? { idle: true, reason: 'queue_empty' }
      : { idle: false, reason: 'still_running', error: 'ComfyUI 仍在执行旧任务。' },
  });

  try {
    let firstEntered;
    const firstEnteredReady = new Promise(r => { firstEntered = r; });
    const firstJob = rm.withGpuLease({ engine: 'comfyui', label: 'Comfy-1', autoHeartbeat: false }, async () => {
      activeCallbacks += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCallbacks);
      firstEntered();
      await new Promise(r => { releaseFirst = r; });
      activeCallbacks -= 1;
      return 'first-late-return';
    });
    await firstEnteredReady;

    let secondStarted = false;
    const secondJob = rm.withGpuLease({ engine: 'voice', label: 'Voice-2', autoHeartbeat: false }, async () => {
      secondStarted = true;
      activeCallbacks += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCallbacks);
      activeCallbacks -= 1;
      return 'second-ok';
    });

    // Advance virtual clock past 120s heartbeat TTL and expire
    now = 120001;
    hub.expire();
    await new Promise(r => setTimeout(r, 20));

    assert.equal(rm.snapshot().reconciling, true, 'must enter reconciling on expired GPU lease');
    assert.equal(secondStarted, false, 'second GPU task must NOT start while first is still running');
    assert.equal(maxConcurrent, 1, 'max concurrent GPU callbacks must never exceed 1');

    // Reconcile probe while ComfyUI is still busy must keep blocking
    const checkBusy = await rm.reconcileNow();
    assert.equal(checkBusy.ok, false);
    assert.equal(rm.snapshot().reconciling, true);
    assert.equal(secondStarted, false);

    // Unload failure must report ok:false and preserve occupancy instead of lying ok:true
    const badUnload = await rm.unloadAll('manual');
    assert.equal(badUnload.ok, false);
    assert.equal(badUnload.comfy.status, 'failed');
    assert.equal(badUnload.voice.status, 'failed');

    // First callback finishes late: still cannot bypass reconciling without engine verification
    releaseFirst();
    await firstJob;
    assert.equal(secondStarted, false);

    // Once real engine check confirms idle, reconciliation releases the lock and drains Voice-2
    comfyIdle = true;
    const checkIdle = await rm.reconcileNow();
    assert.equal(checkIdle.ok, true);
    assert.equal(rm.snapshot().reconciling, false);

    // Voice-2 fails switch unload because mock unloadComfy returns false (truthful failure!)
    await assert.rejects(() => secondJob, /未能释放|卸载未确认/);
    assert.equal(maxConcurrent, 1);
  } finally {
    rm.close();
  }
});

test('6.1 On-demand service wakeup coalesces concurrent calls and validates whitelist via /api/services/ensure', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-wake-'));
  let voiceWakeCalls = 0;
  const srv = startQQServer({
    runtime: makeFakeRuntime(tmp),
    port: await reserveFixturePort(),
    webPort: 38910,
    backend: { mode: 'external', provider: 'llbot', transport: 'reverse', onebotUrl: 'ws://127.0.0.1:1/ws', token: 'tok' },
    oneBotOptions: { connect: false },
    pageCloseUnloadMs: 0,
    ensureEngine: async (id) => {
      if (id === 'voice') {
        voiceWakeCalls += 1;
        await new Promise(r => setTimeout(r, 40));
        return { ok: true, status: 'ready', ownership: 'owned', port: 9880 };
      }
      return { ok: false, status: 'uninstalled', error: 'mock uninstalled' };
    },
  });
  await new Promise(resolve => srv.server.once('listening', resolve));
  const port = srv.server.address().port;
  const origin = 'http://127.0.0.1:38910';

  try {
    // Disallowed service ID -> 400
    const bad = await fetch(`http://127.0.0.1:${port}/api/services/ensure`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceId: 'gateway' }),
    });
    assert.equal(bad.status, 400);

    // 3 concurrent voice wake calls coalesce into a single spawn
    const results = await Promise.all([1, 2, 3].map(() =>
      fetch(`http://127.0.0.1:${port}/api/services/ensure`, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ serviceId: 'voice' }),
      }).then(r => r.json())
    ));
    assert.equal(voiceWakeCalls, 1, 'concurrent voice wake calls must be coalesced');
    assert.ok(results.every(r => r.ok && r.status === 'ready'));
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('7 QQ boot matrix: clean sessions keep worker counts (0, 0, 1, 0); unknown or interrupted boot stays paused', async () => {
  const cases = [
    { enabled: false, session: false, source: 'custom', expectedWorkers: 0, expectedTray: false },
    { enabled: false, session: true, source: 'custom', expectedWorkers: 0, expectedTray: false },
    { enabled: true, session: true, source: 'custom', expectedWorkers: 1, expectedTray: true },
    { enabled: true, session: true, source: 'agy', expectedWorkers: 0, expectedTray: true },
    { enabled: true, session: true, source: 'custom', boot:'legacy', expectedWorkers:0, expectedTray:false },
    { enabled: true, session: true, source: 'custom', boot:'dirty', expectedWorkers:0, expectedTray:false },
  ];

  for (const c of cases) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-qq-mat-'));
    const storeDir = path.join(tmp, 'store');
    fs.mkdirSync(storeDir, { recursive: true });
    fs.writeFileSync(path.join(storeDir, 'state.json'), JSON.stringify({
      enabled: false,
      token: 'tok',
      bindings: [{
        id: 'b1',
        kind: 'private',
        target: '20001',
        label: '测试好友',
        character: 'Alice.png',
        source: c.source,
        enabled: c.session,
      }],
      replyPreferences: {
        account: '100001',
        revision: 1,
        accounts: {
          '100001': {
            enabled: c.enabled,
            sessions: { '100001:private:20001': c.session },
          },
        },
      },
      jobs: [],
      seen: [],
    }));

    if(c.boot!=='legacy') {
      // Reproduce a previous explicit user preference commit through the same
      // store as production. Four ordinary cases exit cleanly; the dirty case
      // stops after that commit, with no synthetic hard-coded "clean" flag.
      const file=path.join(storeDir,'state.json'), previous=createQQStateStore({file});
      await previous.commitPreference({confirmation:{account:'100001'},prepare:()=>({replyPreferences:previous.state.replyPreferences})});
      if(c.boot!=='dirty')await previous.closeClean();
    }
    let workerCalls = 0;
    const srv = startQQServer({
      runtime: makeFakeRuntime(tmp, {
        prepareWorker: async () => { workerCalls += 1; },
      }),
      port: await reserveFixturePort(),
      webPort: 38912,
      backend: { mode: 'external', provider: 'llbot', transport: 'reverse', onebotUrl: 'ws://127.0.0.1:1/ws', token: 'tok' },
      oneBotOptions: { connect: false },
      pageCloseUnloadMs: 0,
    });
    await new Promise(resolve => srv.server.once('listening', resolve));
    const port = srv.server.address().port;
    const origin = 'http://127.0.0.1:38912';

    try {
      await new Promise(r => setTimeout(r, 80));
      const tray = await fetch(`http://127.0.0.1:${port}/api/tray-status`, { headers: { Origin: origin } }).then(r => r.json());
      assert.equal(workerCalls, c.expectedWorkers, `case ${JSON.stringify(c)} workerCalls mismatch`);
      assert.equal(tray.enabled, c.expectedTray, `case ${JSON.stringify(c)} tray.enabled mismatch`);
    } finally {
      await srv.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('7 EventBus immutable replay, byte cap, >128 eviction, duplicate seq, and SSE resync frame on restart', async () => {
  const bus = createEventBus({ instanceId: 'inst-A', maxReplay: 128, maxReplayBytes: 4096 });
  const sharedObj = { pos: 1, logs: ['a'] };
  bus.publish('tasks', sharedObj);
  sharedObj.pos = 2;
  sharedObj.logs.push('b');
  bus.publish('tasks', sharedObj);

  const replayed = bus.replaySince('inst-A:0');
  assert.equal(replayed.resyncRequired, false);
  assert.deepEqual(replayed.events.map(e => e.payload.pos), [1, 2], 'replayed events must be immutable snapshots');
  assert.deepEqual(replayed.events[0].payload.logs, ['a']);
  assert.deepEqual(replayed.events[1].payload.logs, ['a', 'b']);

  // Duplicate seq -> empty replay, no resync
  const dup = bus.replaySince('inst-A:2');
  assert.equal(dup.resyncRequired, false);
  assert.equal(dup.events.length, 0);

  // Over 128 events -> gap triggers resyncRequired
  for (let i = 0; i < 140; i++) bus.publish('tasks', { i });
  const gap = bus.replaySince('inst-A:1');
  assert.equal(gap.resyncRequired, true);
  assert.ok(bus.replayBytes <= 4096, 'ring buffer must stay within maxReplayBytes');

  // Cross-instance -> resyncRequired
  assert.equal(bus.replaySince('inst-OLD:1').resyncRequired, true);

  // Live SSE /api/events sends explicit event: resync on stale Last-Event-ID
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-sse-resync-'));
  const srv = startQQServer({
    runtime: makeFakeRuntime(tmp),
    port: await reserveFixturePort(),
    webPort: 38914,
    backend: { mode: 'external', provider: 'llbot', transport: 'reverse', onebotUrl: 'ws://127.0.0.1:1/ws', token: 'tok' },
    oneBotOptions: { connect: false },
    pageCloseUnloadMs: 0,
  });
  await new Promise(resolve => srv.server.once('listening', resolve));
  const port = srv.server.address().port;
  try {
    const chunk = await new Promise((resolve, reject) => {
      const req = http.get({
        hostname: '127.0.0.1',
        port,
        path: '/api/events',
        headers: { Origin: 'http://127.0.0.1:38914', 'Last-Event-ID': 'stale-server-id:99' },
      }, res => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', d => {
          buf += d;
          if (buf.includes('event: agy-quota')) {
            req.destroy();
            resolve(buf);
          }
        });
      });
      req.on('error', err => { if (err.code !== 'ECONNRESET') reject(err); });
      setTimeout(() => { req.destroy(); reject(new Error('SSE resync timeout')); }, 3000);
    });
    assert.match(chunk, /event: resync/);
    assert.match(chunk, /"reason":"instance_changed"/);
    assert.match(chunk, /event: qq/);
    assert.match(chunk, /event: tasks/);
    assert.match(chunk, /event: media/);
    assert.match(chunk, /event: agy-quota/);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('4 SillyTavern prebuilt manifest verification, gzip corruption fallback to previous slot, input change invalidation, and upgrade detection', async () => {
  const manifestMod = await import(pathToFileURL(path.join(REPO_ROOT, 'SillyTavern', 'src', 'prebuilt-manifest.js')).href);
  const { resolveVerifiedPrebuiltBundle, readVerifiedVersionMetadata } = manifestMod;

  // Verify real built slots exist and match expected SHA-256
  const realVerified = resolveVerifiedPrebuiltBundle(path.join(REPO_ROOT, 'SillyTavern'));
  assert.equal(realVerified.ok, true, `Real ST prebuilt slot must verify: ${realVerified.reason}`);
  assert.equal(realVerified.slot, 'current');
  assert.equal(realVerified.manifest.files['lib.js'].bytes, 1947206);
  assert.equal(realVerified.manifest.files['lib.js'].sha256, '2d5fb1eedcbefe7062421e8ca54b90a23312f64df8d480c16538714c5157e0bf');

  // Isolated copy tests: corruption rollback, input edit invalidation, version bump
  const tmpSt = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-st-prebuilt-'));
  try {
    fs.mkdirSync(path.join(tmpSt, 'public'), { recursive: true });
    fs.mkdirSync(path.join(tmpSt, 'dist', 'prebuilt'), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, 'SillyTavern', 'package.json'), path.join(tmpSt, 'package.json'));
    fs.copyFileSync(path.join(REPO_ROOT, 'SillyTavern', 'package-lock.json'), path.join(tmpSt, 'package-lock.json'));
    fs.copyFileSync(path.join(REPO_ROOT, 'SillyTavern', 'webpack.config.js'), path.join(tmpSt, 'webpack.config.js'));
    fs.copyFileSync(path.join(REPO_ROOT, 'SillyTavern', 'public', 'lib.js'), path.join(tmpSt, 'public', 'lib.js'));
    fs.cpSync(path.join(REPO_ROOT, 'SillyTavern', 'dist', 'prebuilt', 'current'), path.join(tmpSt, 'dist', 'prebuilt', 'current'), { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, 'SillyTavern', 'dist', 'prebuilt', 'previous'), path.join(tmpSt, 'dist', 'prebuilt', 'previous'), { recursive: true });

    // 1. Corrupt current lib.js.gz -> must fall back to verified previous slot!
    fs.writeFileSync(path.join(tmpSt, 'dist', 'prebuilt', 'current', 'lib.js.gz'), 'CORRUPTED_GZIP');
    const fallback = resolveVerifiedPrebuiltBundle(tmpSt);
    assert.equal(fallback.ok, true);
    assert.equal(fallback.slot, 'previous');
    assert.equal(fallback.fallbackFrom, 'gzip_corrupt');

    // 2. Edit public/lib.js -> both slots invalidated by inputFingerprint mismatch
    fs.appendFileSync(path.join(tmpSt, 'public', 'lib.js'), '\n// modified\n');
    const changed = resolveVerifiedPrebuiltBundle(tmpSt);
    assert.equal(changed.ok, false);
    assert.equal(changed.previousReason, 'fingerprint_mismatch');

    // 3. Upgrade ST pkgVersion -> version metadata and bundle both invalidate cleanly
    const pkg = JSON.parse(fs.readFileSync(path.join(tmpSt, 'package.json'), 'utf8'));
    pkg.version = '1.20.0';
    fs.writeFileSync(path.join(tmpSt, 'package.json'), JSON.stringify(pkg));
    assert.equal(readVerifiedVersionMetadata(tmpSt), null);
    const upgraded = resolveVerifiedPrebuiltBundle(tmpSt);
    assert.equal(upgraded.ok, false);
    assert.equal(upgraded.previousReason, 'version_mismatch');
  } finally {
    fs.rmSync(tmpSt, { recursive: true, force: true });
  }
});

test('6.1 QQ Agent executors wake dormant Voice and ComfyUI via ensureEngine and surface distinct missing-reference error', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-agent-wake-'));
  const prevWeb = process.env.TAVERN_WEB_DATA_DIR;
  const prevData = process.env.TAVERN_DATA_DIR;
  process.env.TAVERN_WEB_DATA_DIR = path.join(tmp, 'web');
  process.env.TAVERN_DATA_DIR = path.join(tmp, 'data');

  const wfDir = path.join(tmp, 'web', 'default-user', 'user', 'workflows');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, 'anima-preview.json'), JSON.stringify({
    '1': { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } },
    '2': { class_type: 'KSampler', inputs: { steps: 10, cfg: 1.0, seed: '%seed%', model: ['0', 0] } },
    '3': { class_type: 'SaveImage', inputs: { filename_prefix: 'test' } },
  }), 'utf8');

  const wakes = [];
  let voiceAwake = false;
  let voiceHasRef = false;
  let comfyAwake = false;

  // Minimal valid 44+4 byte WAV & 24-byte PNG headers
  const validWav = Buffer.alloc(64);
  validWav.write('RIFF', 0, 'ascii'); validWav.writeUInt32LE(56, 4); validWav.write('WAVE', 8, 'ascii');
  validWav.write('fmt ', 12, 'ascii'); validWav.writeUInt32LE(16, 16); validWav.writeUInt16LE(1, 20); validWav.writeUInt16LE(1, 22);
  validWav.writeUInt32LE(16000, 24); validWav.writeUInt32LE(32000, 28); validWav.writeUInt16LE(2, 32); validWav.writeUInt16LE(16, 34);
  validWav.write('data', 36, 'ascii'); validWav.writeUInt32LE(20, 40);

  const validPng = Buffer.alloc(32);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(validPng, 0);
  validPng.writeUInt32BE(832, 16);
  validPng.writeUInt32BE(1216, 20);

  const executors = createExecutors({
    root: REPO_ROOT,
    managedResources: true,
    ensureEngine: async (id) => {
      wakes.push(id);
      if (id === 'voice') voiceAwake = true;
      if (id === 'comfyui') comfyAwake = true;
      return { ok: true, status: 'ready' };
    },
    fetcher: async (url) => {
      if (url.endsWith('/health')) {
        if (!voiceAwake) throw Object.assign(Error('ECONNREFUSED'), { code: 'ECONNREFUSED' });
        return new Response(JSON.stringify({ status: 'ok', reference: voiceHasRef, models: { preview: true, quality: true } }), { status: 200 });
      }
      if (url.endsWith('/synthesize')) {
        if (!voiceAwake) throw Object.assign(Error('ECONNREFUSED'), { code: 'ECONNREFUSED' });
        return new Response(validWav, { status: 200 });
      }
      if (url.endsWith('/prompt')) {
        if (!comfyAwake) throw Object.assign(Error('ECONNREFUSED'), { code: 'ECONNREFUSED' });
        return new Response(JSON.stringify({ prompt_id: 'p-123' }), { status: 200 });
      }
      if (url.includes('/history/p-123')) {
        return new Response(JSON.stringify({ 'p-123': { status: { status_str: 'success' }, outputs: { '3': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } }), { status: 200 });
      }
      if (url.includes('/view?')) {
        return new Response(validPng, { status: 200 });
      }
      throw Error('Unexpected mock URL: ' + url);
    },
  });

  try {
    const ctx = { channel: 'qq', config: { voiceMode: 'preview', imageMode: 'preview', image: {} }, origin: {} };
    const ac = new AbortController();

    // 1. Speech from dormant wakes voice, then surfaces distinct missing-reference message
    await assert.rejects(
      () => executors.speech({ text: '测试语音' }, ctx, { signal: ac.signal, phase: () => {} }),
      /参考音色/,
    );
    assert.deepEqual(wakes, ['voice']);

    // 2. Once reference is configured, speech succeeds and saves WAV in QQ isolated dir
    voiceHasRef = true;
    const sp = await executors.speech({ text: '主人你好' }, ctx, { signal: ac.signal, phase: () => {} });
    assert.ok(sp.artifact.url.startsWith('/user/files/agent-'));

    // 3. Image from dormant wakes ComfyUI and saves validated PNG
    const img = await executors.image({ prompt: '1girl, starry eyes', width: 832, height: 1216 }, ctx, { signal: ac.signal, phase: () => {} });
    assert.deepEqual(wakes, ['voice', 'voice', 'comfyui']);
    assert.equal(img.width, 832);
    assert.equal(img.height, 1216);
    assert.ok(img.artifact.url.startsWith('/user/images/agent-'));
  } finally {
    if (prevWeb === undefined) delete process.env.TAVERN_WEB_DATA_DIR; else process.env.TAVERN_WEB_DATA_DIR = prevWeb;
    if (prevData === undefined) delete process.env.TAVERN_DATA_DIR; else process.env.TAVERN_DATA_DIR = prevData;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
