import {reserveFixturePort} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  CONTRACT_API_MAJOR,
  ERROR_CODES,
  createAdapterRegistry,
  createContractError,
  createDescriptor,
  validateScope,
} from '../../core/contracts.mjs';
import { BRIDGE_SSE_TOPICS, createEventBus } from '../../core/event-bus.mjs';
import { createResourceManager } from '../../core/resource-manager.mjs';
import { createModelRegistry } from '../../core/model-registry.mjs';
import { createConversationService } from '../../core/conversation.mjs';
import { createTavernAdapter } from '../../adapters/tavern-adapter.mjs';
import { TaskHub } from '../../tasks/hub.mjs';
import { startQQServer } from '../server.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

test('S3 dependency boundary: tavern-kit/core/* never imports qq/, SillyTavern, or concrete engine modules', () => {
  const coreDir = path.join(REPO_ROOT, 'tavern-kit', 'core');
  const files = fs.readdirSync(coreDir).filter(f => f.endsWith('.mjs'));
  assert.ok(files.length >= 5);
  for (const f of files) {
    const src = fs.readFileSync(path.join(coreDir, f), 'utf8');
    assert.doesNotMatch(src, /from\s+['"][^'"]*\/qq\//, `${f} must not import qq/`);
    assert.doesNotMatch(src, /from\s+['"][^'"]*SillyTavern/, `${f} must not import SillyTavern`);
    assert.doesNotMatch(src, /from\s+['"][^'"]*\/drawing\//, `${f} must not import concrete drawing/`);
  }
});

test('P10 SSE topic registry parity: bridge-client.js subscribes to every backend BRIDGE_SSE_TOPICS event', () => {
  const clientSrc = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/bridge-client.js'), 'utf8');
  for (const topic of BRIDGE_SSE_TOPICS) {
    assert.ok(clientSrc.includes(`'${topic}'`), `bridge-client.js missing SSE topic: ${topic}`);
  }
  assert.ok(BRIDGE_SSE_TOPICS.includes('codex-quota'));
  assert.ok(BRIDGE_SSE_TOPICS.includes('model-download'));

  // EventBus replaySince detects gaps and replays missed events cleanly
  const bus = createEventBus({ instanceId: 'inst-1', maxReplay: 4 });
  bus.publish('codex-quota', { ok: 1 });
  bus.publish('model-download', { pct: 50 });
  const r1 = bus.replaySince('inst-1:1');
  assert.equal(r1.resyncRequired, false);
  assert.equal(r1.events.length, 1);
  assert.equal(r1.events[0].topic, 'model-download');

  const rOther = bus.replaySince('other-inst:1');
  assert.equal(rOther.resyncRequired, true);
});

test('P04 + P10 + P11 live bridge: external QQ skips worker when unused, serves minimal /api/tray-status, and streams codex-quota SSE', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-s2-bridge-'));
  let prepareWorkerCalls = 0;
  let prepareAdapterCalls = 0;
  const fakeRuntime = {
    base: tmp,
    data: tmp,
    root: REPO_ROOT,
    source: tmp,
    characters: () => [],
    provisionBinding: () => {},
    prepareAdapter: () => { prepareAdapterCalls += 1; },
    prepareWorker: async () => { prepareWorkerCalls += 1; },
    alive: () => false,
    stopAll: async () => {},
    reloadWorker: async () => {},
  };
  const srv = startQQServer({
    runtime: fakeRuntime,
    port: await reserveFixturePort(),
    webPort: 38900,
    backend: { mode: 'external', provider: 'llbot', transport: 'reverse', onebotUrl: 'ws://127.0.0.1:1/ws', token: 'tok' },
    oneBotOptions: { connect: false },
    pageCloseUnloadMs: 0,
  });
  await new Promise(resolve => srv.server.once('listening', resolve));
  const port = srv.server.address().port;
  const origin = 'http://127.0.0.1:38900';

  try {
    // Allow startup prepareTransport microtask to run
    await new Promise(r => setTimeout(r, 80));
    // P04: External QQ with zero enabled non-AGY bindings MUST NOT launch secondary ST/Edge worker!
    assert.ok(prepareAdapterCalls >= 1);
    assert.equal(prepareWorkerCalls, 0);

    // P11: Lightweight /api/tray-status returns compact JSON without full state/jobs
    const trayRes = await fetch(`http://127.0.0.1:${port}/api/tray-status`, { headers: { Origin: origin } });
    assert.equal(trayRes.status, 200);
    const trayText = await trayRes.text();
    assert.ok(trayText.length < 300, `tray-status too big: ${trayText.length} bytes`);
    const trayJson = JSON.parse(trayText);
    assert.equal(typeof trayJson.enabled, 'boolean');
    assert.equal(typeof trayJson.agyManualFuse, 'boolean');
    assert.equal(typeof trayJson.codexManualFuse, 'boolean');

    // P10: Live SSE stream receives codex-quota frame when POST /api/codex/fuse executes
    const receivedEvent = new Promise((resolve, reject) => {
      const req = http.get({
        hostname: '127.0.0.1',
        port,
        path: '/api/events',
        headers: { Origin: origin },
      }, res => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          buf += chunk;
          if (buf.includes('event: codex-quota')) {
            req.destroy();
            resolve(buf);
          }
        });
      });
      req.on('error', err => { if (err.code !== 'ECONNRESET') reject(err); });
      setTimeout(() => { req.destroy(); reject(new Error('SSE codex-quota timeout')); }, 3000);
    });

    await new Promise(r => setTimeout(r, 50));
    const fuseRes = await fetch(`http://127.0.0.1:${port}/api/codex/fuse`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ manualFuse: true }),
    });
    assert.equal(fuseRes.status, 200);
    const ssePayload = await receivedEvent;
    assert.match(ssePayload, /event: codex-quota/);
    assert.match(ssePayload, /"manualFuse":true/);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('P08 ResourceManager coordinates TaskHub GPU FIFO, mutual engine unload, shared-engine protection, and reconciling', async () => {
  const hub = new TaskHub({ leaseMs: 5000 });
  const unloads = [];
  let sharedComfy = false;
  const rm = createResourceManager({
    taskHub: hub,
    unloadComfy: async reason => { unloads.push(['comfyui', reason]); return true; },
    unloadVoice: async reason => { unloads.push(['voice', reason]); return true; },
    sharedComfy: () => sharedComfy,
    sharedVoice: () => false,
    idleMs: 0,
  });

  try {
    await rm.withGpuLease({ engine: 'comfyui', owner: 'draw-1', label: 'Draw' }, async () => 'img');
    assert.equal(unloads.length, 0);

    // Switching to voice unloads managed comfyui automatically
    await rm.withGpuLease({ engine: 'voice', owner: 'tts-1', label: 'TTS' }, async () => 'wav');
    assert.deepEqual(unloads[0], ['comfyui', 'switch']);

    // Shared comfyui is protected from unload
    sharedComfy = true;
    await rm.withGpuLease({ engine: 'comfyui', owner: 'draw-2', label: 'Draw2' }, async () => 'img2');
    assert.deepEqual(unloads[1], ['voice', 'switch']);
    const before = unloads.length;
    await rm.withGpuLease({ engine: 'voice', owner: 'tts-2', label: 'TTS2' }, async () => 'wav2');
    assert.equal(unloads.length, before, 'shared comfyui must not be unloaded');

    // Reconciling blocks new GPU dispatches cleanly
    rm.enterReconciling();
    await assert.rejects(
      () => rm.withGpuLease({ engine: 'voice', owner: 'tts-3', label: 'Blocked' }, async () => {}),
      err => err.code === ERROR_CODES.RESOURCE_BUSY,
    );
    rm.exitReconciling();
  } finally {
    rm.close();
  }
});

test('Decoupling Drill #1 (P12): ModelRegistry hot-adds compatible drawing profile with shared assets, guards deletion, and rolls back', () => {
  const reg = createModelRegistry();
  assert.equal(reg.listProfiles().length, 6);
  assert.equal(reg.toOverviewGroups().length, 5);

  // Reject incompatible major
  assert.throws(() => reg.registerProfile({
    profileId: 'bad-v2',
    modelId: 'bad',
    apiMajor: 2,
    requiredAssets: ['krea2Vae'],
  }), err => err.code === ERROR_CODES.UNSUPPORTED);

  // Add new compatible profile sharing existing krea2Vae + krea2Encoder
  reg.registerAsset({ assetId: 'fluxCustom', label: 'Custom Test', relativePath: 'diffusion_models/custom_test.safetensors', bytes: 1024 });
  const { rollback } = reg.registerProfile({
    profileId: 'custom-editorial',
    modelId: 'custom-editorial',
    name: 'Custom Editorial Pack',
    requiredAssets: ['fluxCustom', 'krea2Encoder', 'krea2Vae'],
  });
  assert.equal(reg.listProfiles().length, 7);
  assert.ok(reg.toOverviewGroups().some(g => g.id === 'custom-editorial'));
  assert.equal(reg.canDeleteAsset('krea2Vae').allowed, false);
  assert.ok(reg.canDeleteAsset('krea2Vae').referencedBy.includes('custom-editorial'));

  rollback();
  assert.equal(reg.listProfiles().length, 6);
  assert.equal(reg.canDeleteAsset('fluxCustom').allowed, true);
});

test('Decoupling Drill #2: Speech AdapterRegistry hot-swaps streaming engine, rejects unhealthy/incompatible, and rolls back', async () => {
  const speechRegistry = createAdapterRegistry({ kind: 'speech', expectedMajor: CONTRACT_API_MAJOR });
  speechRegistry.register({
    describe: () => createDescriptor({ id: 'gpt-sovits-v5', capabilities: ['full-wav', 'multi-voice'] }),
    health: async () => ({ ok: true }),
    dispose: async () => {},
  });
  speechRegistry.register({
    describe: () => createDescriptor({ id: 'stream-tts-test', capabilities: ['full-wav', 'streaming-pcm'] }),
    health: async () => ({ ok: true }),
    dispose: async () => {},
  });
  speechRegistry.register({
    describe: () => createDescriptor({ id: 'broken-tts', capabilities: ['full-wav'] }),
    health: async () => ({ ok: false, reason: 'weights missing' }),
    dispose: async () => {},
  });

  await speechRegistry.activate('stream-tts-test');
  assert.equal(speechRegistry.activeId, 'stream-tts-test');
  assert.ok(speechRegistry.current().describe().capabilities.includes('streaming-pcm'));

  // Unhealthy engine rejected while keeping current active engine intact
  await assert.rejects(() => speechRegistry.activate('broken-tts'), err => err.code === ERROR_CODES.OFFLINE);
  assert.equal(speechRegistry.activeId, 'stream-tts-test');

  // Rollback cleanly restores original gpt-sovits-v5
  speechRegistry.rollback();
  assert.equal(speechRegistry.activeId, 'gpt-sovits-v5');
});

test('Decoupling Drills #3, #4, #5: TavernAdapter + ChatProvider hot-swap + QQ ConversationService isolation & idempotent requestId', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-drill-st-'));
  try {
    fs.mkdirSync(path.join(tmp, 'characters'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'chats', 'Alice'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'characters', 'Alice.png'), 'png');
    fs.writeFileSync(path.join(tmp, 'chats', 'Alice', 'chat1.jsonl'), [
      JSON.stringify({ chat_metadata: {} }),
      JSON.stringify({ name: 'User', is_user: true, mes: '早安' }),
      JSON.stringify({ name: 'Alice', is_user: false, mes: '主人早安' }),
    ].join('\n'));

    const tavern = createTavernAdapter({ webDataDir: tmp });
    assert.equal((await tavern.health()).ok, true);
    assert.equal(tavern.listCharacters().length, 1);
    const hist = tavern.readChatHistory('Alice', 'chat1.jsonl');
    assert.equal(hist.length, 2);
    assert.equal(hist[1].role, 'assistant');

    // Drill #5: Swap ChatProvider + test idempotent requestId & quota block
    let providerCalls = 0;
    const providers = new Map();
    providers.set('mock-provider', {
      async *generate({ requestId }) {
        providerCalls += 1;
        yield { type: 'chunk', delta: '你好，' };
        yield { type: 'chunk', delta: `请求 ${requestId}` };
        yield { type: 'done', text: `你好，请求 ${requestId}` };
      },
    });

    const delivered = [];
    const conv = createConversationService({
      tavernAdapter: tavern,
      chatProviders: providers,
      quotaCheck: async ({ providerId }) => providerId === 'blocked' ? { allowed: false, reason: '5h 熔断' } : { allowed: true },
      deliverTurn: async rec => delivered.push(rec),
    });

    // QQ scope requires verified accountId
    assert.throws(() => validateScope({ channel: 'qq', conversationId: 'g1' }), err => err.code === ERROR_CODES.AUTH_REQUIRED);

    // Idempotent duplicate requestId executes provider once
    const scope = { channel: 'qq', accountId: '10001', conversationId: 'group-42', actorId: '20002' };
    const [rA, rB] = await Promise.all([
      conv.executeTurn({ requestId: 'req-dup-1', scope, userText: '测试', providerId: 'mock-provider', modelId: 'test-model' }),
      conv.executeTurn({ requestId: 'req-dup-1', scope, userText: '测试', providerId: 'mock-provider', modelId: 'test-model' }),
    ]);
    assert.equal(providerCalls, 1);
    assert.equal(rA.text, rB.text);
    assert.equal(delivered.length, 1);

    // Quota block returns structured QUOTA_BLOCKED
    await assert.rejects(
      () => conv.executeTurn({ requestId: 'req-q-1', scope, userText: '测试', providerId: 'blocked', modelId: 'test-model' }),
      err => err.code === ERROR_CODES.QUOTA_BLOCKED,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('P14 + S5 verification: aligned 6.0.0-beta.1 version metadata and 320Hz liquid-glass/glass-optics upgrades', () => {
  const man = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/manifest.json'), 'utf8'));
  const tauriConf = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'desktop-app/src-tauri/tauri.conf.json'), 'utf8'));
  const deskPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'desktop-app/package.json'), 'utf8'));
  assert.equal(man.version, tauriConf.version);
  assert.equal(man.version, deskPkg.version);

  const lgSrc = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/vendor/liquid-glass.js'), 'utf8');
  assert.match(lgSrc, /framePeriod/);
  assert.match(lgSrc, /wokenAt/);
  assert.match(lgSrc, /document\.hidden/);

  const opticsSrc = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/glass-optics.js'), 'utf8');
  assert.match(opticsSrc, /createLensWorker/);
  assert.match(opticsSrc, /lastClientX/);
});

test('A1: QQ server delegates engine wakeup, resource probes, and dispatch selection cleanly without reverse job lookup', async () => {
  const { createQQDispatch } = await import('../dispatch.mjs');
  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'tavern-kit/qq/server.mjs'), 'utf8');
  assert.match(serverSrc, /createEngineEnsurer/);
  assert.match(serverSrc, /createEngineResourceHandlers/);
  assert.match(serverSrc, /createQQDispatch/);
  assert.doesNotMatch(serverSrc, /state\.jobs\.find\(j => j\.id === jobId\)/, 'agy-qq must not reverse-lookup global state.jobs');

  // Standalone synthetic dispatch without OneBot
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-a1-dispatch-'));
  try {
    fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({
      extension_settings: { courtyardWorkspace: { agyModel: 'gemini-4-neon-high' }, sd: { width: 832, height: 1216 } },
    }));
    const state = {
      bindings: [
        { id: 'group-9', kind: 'group', target: '9', label: '测试群', character: 'Alice.png', source: 'inherit', model: '', effort: 'auto', webSearch: false },
        { id: 'private-7', kind: 'private', target: '7', label: '测试好友', character: 'Alice.png', source: 'deepseek', model: 'deepseek-chat', effort: 'high', webSearch: true },
      ],
    };
    const agyStub = {
      getContext: ({ contextK, historyCount }) => ({ provider: 'agy', thresholdK: contextK, effectiveBudgetK: contextK, canCompact: true, historyCount, coverage: 'none', summary: '' }),
    };
    const dispatch = createQQDispatch({
      source: tmp,
      data: tmp,
      state,
      history: () => [{ role: 'user', text: '早安', jobId: 'j0' }, { role: 'assistant', output: [{ type: 'text', text: '主人早安' }], jobId: 'j0' }],
      getAgy: () => agyStub,
      workerReady: () => false,
    });

    const grp = dispatch.resolveQueueDispatch({ id: 'j1', binding: { id: 'group-9' } });
    assert.equal(grp.target, 'agy');
    assert.equal(grp.effective.model, 'gemini-4-neon-high');
    const priv = dispatch.resolveQueueDispatch({ id: 'j2', binding: { id: 'private-7' } });
    assert.equal(priv.target, 'worker');
    assert.equal(priv.effective.source, 'deepseek');

    const grpCtx = await dispatch.contextInfo(state.bindings[0], '10001');
    assert.equal(grpCtx.provider, 'agy');
    assert.equal(grpCtx.thresholdK, 64, 'group default contextK must stay 64K');
    const privCtx = await dispatch.contextInfo(state.bindings[1], '10001');
    assert.equal(privCtx.thresholdK, 256, 'private default contextK must stay 256K');
    assert.equal(privCtx.canCompact, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('A2: ConversationService isolates cross-channel same-name & same-requestId boundaries, handles mixed text+image, abort, and never escalates permissions', async () => {
  const seenInputs = [];
  const providers = createAdapterRegistry({ kind: 'chat-provider' });
  providers.register({
    describe: () => createDescriptor({ id: 'provider-a', capabilities: ['text', 'vision'] }),
    async *generate(input) {
      seenInputs.push(input);
      if (input.userText === 'slow-cancel') {
        await new Promise(resolve => setTimeout(resolve, 60));
        if (input.signal?.aborted) return;
      }
      yield { type: 'chunk', delta: `[${input.scope.channel}:${input.scope.accountId || 'web'}:${input.scope.conversationId}] ` };
      yield { type: 'done', text: `[${input.scope.channel}:${input.scope.accountId || 'web'}:${input.scope.conversationId}] ${input.userText}`, usage: { used: 42 } };
    },
  });
  providers.register({
    describe: () => createDescriptor({ id: 'provider-b', capabilities: ['text', 'vision'] }),
    async *generate(input) {
      seenInputs.push(input);
      yield { type: 'done', text: `B:${input.userText}` };
    },
  });

  const conv = createConversationService({ chatProviders: providers });

  // 1. Same short requestId and same character/conversationId across web vs qq vs second qq account MUST NOT collide
  const webScope = { channel: 'web', conversationId: 'Alice', roleId: 'Alice.png' };
  const qqScope1 = { channel: 'qq', accountId: '10001', conversationId: 'Alice', roleId: 'Alice.png', actorId: 'speaker-A' };
  const qqScope2 = { channel: 'qq', accountId: '10002', conversationId: 'Alice', roleId: 'Alice.png', actorId: 'speaker-B' };
  const [rWeb, rQQ1, rQQ2] = await Promise.all([
    conv.executeTurn({ requestId: 'same-id-1', scope: webScope, providerId: 'provider-a', modelId: 'm1', userText: '网页消息', webSearch: true }),
    conv.executeTurn({ requestId: 'same-id-1', scope: qqScope1, providerId: 'provider-a', modelId: 'm1', userText: 'QQ一消息', webSearch: false, images: [{ data: 'AA==', mimeType: 'image/png' }] }),
    conv.executeTurn({ requestId: 'same-id-1', scope: qqScope2, providerId: 'provider-a', modelId: 'm1', userText: 'QQ二消息', webSearch: false }),
  ]);
  assert.equal(seenInputs.length, 3, 'different channel/account boundaries must execute independently');
  assert.match(rWeb.text, /\[web:web:Alice\] 网页消息/);
  assert.match(rQQ1.text, /\[qq:10001:Alice\] QQ一消息/);
  assert.match(rQQ2.text, /\[qq:10002:Alice\] QQ二消息/);
  assert.equal(rQQ1.usage.used, 42);

  // Mixed text + image input preserved and group actorId kept in scope metadata without splitting conversationId
  const qqInput = seenInputs.find(x => x.scope.accountId === '10001');
  assert.equal(qqInput.images.length, 1);
  assert.equal(qqInput.scope.actorId, 'speaker-A');
  assert.equal(qqInput.toolPermissions.webSearch, false);

  // Switching provider/model must NOT escalate webSearch permission
  await conv.executeTurn({ requestId: 'switch-1', scope: qqScope1, providerId: 'provider-b', modelId: 'm2', userText: '切模型', webSearch: false });
  assert.equal(seenInputs.at(-1).toolPermissions.webSearch, false);

  // Same boundary duplicate requestId deduplicates cleanly
  const beforeCount = seenInputs.length;
  const dup = await conv.executeTurn({ requestId: 'same-id-1', scope: qqScope1, providerId: 'provider-a', modelId: 'm1', userText: '重复' });
  assert.equal(seenInputs.length, beforeCount);
  assert.equal(dup.text, rQQ1.text);
  assert.equal(conv.hasCompleted('same-id-1', qqScope1), true);
  assert.equal(conv.hasCompleted('same-id-1', { channel: 'qq', accountId: '99999', conversationId: 'Alice', roleId: 'Alice.png' }), false);

  // Abort mid-stream returns structured CANCELLED (499) and does not poison completed cache
  const ac = new AbortController();
  const slowP = conv.executeTurn({ requestId: 'abort-1', scope: webScope, providerId: 'provider-a', modelId: 'm1', userText: 'slow-cancel', signal: ac.signal });
  setTimeout(() => ac.abort(), 15);
  await assert.rejects(() => slowP, err => err.code === ERROR_CODES.CANCELLED && err.statusCode === 499);
  assert.equal(conv.hasCompleted('abort-1', webScope), false);
});

test('A4: legacy WorkspaceStore & drawing-migration (pipelineRev 7) are backward-compatible and idempotent across double migration', async () => {
  const { WorkspaceStore } = await import('../../workspace/store.mjs');
  const { migrateDrawingSettings } = await import('../../../extensions/courtyard-workspace/drawing-migration.js');
  const { DRAWING_ENGINES } = await import('../../../extensions/courtyard-workspace/drawing-catalog.js');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-a4-compat-'));
  try {
    // 1. Legacy workspace.json missing removedMedia, fact.source, and optional preset fields
    const file = path.join(tmp, 'workspace.json');
    const legacyScope = JSON.stringify(['web', 'Alice.png', '', 'chat1']);
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      memories: { [legacyScope]: { revision: 2, facts: [{ id: 'f1', text: '旧格式记忆无 source' }] } },
      presets: [{ id: 'p1', name: '旧预设', character: 'Alice.png', source: 'custom', model: 'gpt-5.4' }],
      media: [{ id: 'web:/user/images/a.png', channel: 'web', url: '/user/images/a.png', type: 'image' }],
    }));

    const store1 = new WorkspaceStore(file);
    assert.equal(store1.memory(legacyScope).facts.length, 1);
    const savedMem = await store1.setMemory(legacyScope, { revision: 2, facts: store1.memory(legacyScope).facts });
    assert.equal(savedMem.revision, 3);
    assert.deepEqual(savedMem.facts[0].source, { index: null, quote: '' });
    const normPreset1 = await store1.preset(store1.data.presets[0]);
    const snapAfter1 = fs.readFileSync(file, 'utf8');
    const normPreset2 = await store1.preset(normPreset1);
    assert.deepEqual(normPreset2, normPreset1);
    assert.equal(fs.readFileSync(file, 'utf8'), snapAfter1, 'double save of normalized preset must be byte-identical');
    assert.equal(store1.data.media.length, 1, 'original media record preserved');

    // 2. drawing-migration.js baseline pipelineRev=7 preserves custom negative, denoise & scheduler and is idempotent
    const settings = {
      engine: 'mossyume',
      negativePrompt: 'my custom keep negative prompt',
      hiresDenoise: 0.34,
      scheduler: 'simple',
    };
    const first = migrateDrawingSettings(settings, DRAWING_ENGINES);
    assert.equal(first, true);
    assert.equal(settings.pipelineRev, 7);
    assert.equal(settings.negativePrompt, 'my custom keep negative prompt');
    assert.equal(settings.hiresDenoise, 0.34);
    assert.equal(settings.scheduler, 'simple');
    const snapshotAfterMig1 = JSON.stringify(settings);
    const second = migrateDrawingSettings(settings, DRAWING_ENGINES);
    assert.equal(second, false);
    assert.equal(JSON.stringify(settings), snapshotAfterMig1, 'double migration must be identical');

    // 3. A4 EventBus subscribe/unsubscribe 10x + single-flight UI panel mounting prevents duplicate event delivery
    const bus = createEventBus({ instanceId: 'a4-inst' });
    let deliveries = 0;
    const makeStream = () => ({ destroyed: false, writableEnded: false, write() { deliveries++; }, end() { this.writableEnded = true; } });
    let lastUnsub = null;
    for (let i = 0; i < 10; i++) {
      lastUnsub?.();
      lastUnsub = bus.addStream(makeStream());
    }
    assert.equal(bus.size, 1, '10 reopen cycles must keep exactly 1 active stream');
    bus.publish('tasks', []);
    assert.equal(deliveries, 1, '1 published event must trigger exactly 1 update');
    lastUnsub();
    assert.equal(bus.size, 0);

    const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/app.js'), 'utf8');
    const wbSrc = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/workbench.js'), 'utf8');
    assert.match(appSrc, /if \(qqInstance\) return qqInstance;/);
    assert.match(appSrc, /if \(wbInstance\) return wbInstance;/);
    assert.match(wbSrc, /if \(modelManager\) return modelManager;/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('A5 Exercise #1: in-memory mock provider plugs into ConversationService covering text, image-unsupported, cancel, and quota block without channel branching', async () => {
  const convSrc = fs.readFileSync(path.join(REPO_ROOT, 'tavern-kit/core/conversation.mjs'), 'utf8');
  assert.doesNotMatch(convSrc, /agy|deepseek|openai|claude/i, 'ConversationService core must remain provider-agnostic');

  const reg = createAdapterRegistry({ kind: 'chat-provider' });
  reg.register({
    describe: () => createDescriptor({ id: 'test-inmem-text-only', capabilities: ['text'] }),
    supportsImages: false,
    health: async () => ({ ok: true }),
    async *generate({ userText, signal }) {
      yield { type: 'chunk', delta: '回声：' };
      if (signal?.aborted) return;
      yield { type: 'done', text: `回声：${userText}`, usage: { used: 12 } };
    },
    dispose: async () => {},
  });

  let quotaAllowed = true;
  const conv = createConversationService({
    chatProviders: reg,
    quotaCheck: async () => quotaAllowed ? { allowed: true } : { allowed: false, reason: '模拟额度不足' },
  });
  const scope = { channel: 'web', conversationId: 'drill-a5-1' };

  // 1. Text success
  const ok = await conv.executeTurn({ requestId: 'a5-text', scope, providerId: 'test-inmem-text-only', modelId: 'mock-m1', userText: '你好' });
  assert.equal(ok.text, '回声：你好');
  assert.equal(ok.usage.used, 12);

  // 2. Image unsupported rejected cleanly before invoking provider
  await assert.rejects(
    () => conv.executeTurn({
      requestId: 'a5-img', scope, providerId: 'test-inmem-text-only', modelId: 'mock-m1',
      userText: '看图', images: [{ data: 'AA==', mimeType: 'image/png' }],
    }),
    err => err.code === ERROR_CODES.UNSUPPORTED && err.statusCode === 400,
  );

  // 3. Cancellation rejected cleanly with 499
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => conv.executeTurn({ requestId: 'a5-cancel', scope, providerId: 'test-inmem-text-only', modelId: 'mock-m1', userText: '取消', signal: ac.signal }),
    err => err.code === ERROR_CODES.CANCELLED && err.statusCode === 499,
  );

  // 4. Quota blocked rejected cleanly with 429
  quotaAllowed = false;
  await assert.rejects(
    () => conv.executeTurn({ requestId: 'a5-quota', scope, providerId: 'test-inmem-text-only', modelId: 'mock-m1', userText: '超额' }),
    err => err.code === ERROR_CODES.QUOTA_BLOCKED && err.statusCode === 429,
  );
});

test('A5 Exercise #2: weight-only test profile in isolated ModelRegistry diffs only declared asset/params in workflow and restores cleanly on rollback', async () => {
  const { DEFAULT_MODEL_REGISTRY } = await import('../../core/model-registry.mjs');
  const { drawingParameters, drawingWorkflow, DRAWING_ENGINES } = await import('../../drawing/workflow.mjs');

  // Test-only isolated registry; production DEFAULT_MODEL_REGISTRY and DRAWING_ENGINES must stay untouched.
  const testReg = createModelRegistry();
  testReg.registerAsset({
    assetId: 'mossAltV2',
    label: 'Test Variant Weight',
    relativePath: 'diffusion_models/MossYume_v02_test_variant.safetensors',
    bytes: 5413698934,
  });
  const { rollback } = testReg.registerProfile({
    profileId: 'mossyume-test-variant',
    modelId: 'mossyume-5b',
    baseEngine: 'mossyume',
    name: 'Test Weight Swap',
    requiredAssets: ['mossAltV2', 'mossEncoder', 'mossVae'],
    defaults: { steps: 26 },
  });

  // Production lists MUST NOT include the test profile
  assert.equal(DEFAULT_MODEL_REGISTRY.getProfile('mossyume-test-variant'), null);
  assert.equal(Object.hasOwn(DRAWING_ENGINES, 'mossyume-test-variant'), false);

  const fixedInput = {
    prompt: '1girl, solo, moonlit courtyard, painterly illustration',
    width: 832,
    height: 1216,
    seed: 123456,
    cfg: 4,
    sampler: 'er_sde',
    scheduler: 'beta',
  };
  const baseParams = drawingParameters({ ...fixedInput, engine: 'mossyume' });
  const variantParams = drawingParameters({ ...fixedInput, engine: 'mossyume-test-variant' }, { registry: testReg });
  const baseGraph = drawingWorkflow(baseParams);
  const variantGraph = drawingWorkflow(variantParams);

  // Collect exact graph differences between baseline and weight-only variant
  const diffs = [];
  const allNodeIds = new Set([...Object.keys(baseGraph), ...Object.keys(variantGraph)]);
  for (const nodeId of allNodeIds) {
    const a = baseGraph[nodeId];
    const b = variantGraph[nodeId];
    if (a?.class_type !== b?.class_type) {
      diffs.push(`${nodeId}.class_type`);
      continue;
    }
    const keys = new Set([...Object.keys(a.inputs || {}), ...Object.keys(b.inputs || {})]);
    for (const k of keys) {
      if (JSON.stringify(a.inputs[k]) !== JSON.stringify(b.inputs[k])) {
        diffs.push(`${nodeId}.inputs.${k}`);
      }
    }
  }
  assert.deepEqual(diffs.sort(), ['451.inputs.unet_name', '458.inputs.steps']);
  assert.equal(variantGraph[451].inputs.unet_name, 'MossYume_v02_test_variant.safetensors');
  assert.equal(variantGraph[458].inputs.steps, 26);

  // Rollback removes test variant and restores original 6 profiles cleanly
  rollback();
  assert.equal(testReg.getProfile('mossyume-test-variant'), null);
  assert.equal(testReg.listProfiles().length, 6);
  assert.equal(testReg.canDeleteAsset('mossAltV2').allowed, true);
  const restored = drawingParameters({ ...fixedInput, engine: 'mossyume' });
  assert.equal(restored.model, baseParams.model);
  assert.equal(restored.steps, baseParams.steps);
});
