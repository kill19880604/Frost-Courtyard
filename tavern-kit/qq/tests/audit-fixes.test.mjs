import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { SearchRouter } from '../../search/router.mjs';
import { createExecutors } from '../../agent/executors.mjs';
import { TaskHub } from '../../tasks/hub.mjs';
import { createDrawingService } from '../../drawing/service.mjs';
import { drawingParameters } from '../../drawing/workflow.mjs';
import { createLoraCatalog, readSafetensorsHeader } from '../../drawing/loras.mjs';
import { saveDrawingImage } from '../../drawing/save.mjs';
import { createCharacterArchive } from '../../drawing/characters.mjs';
import { syncWorkerSecrets, stripProxyEnv } from '../runtime.mjs';
import { createSendPacer, isRiskControlError, sendSegments } from '../queue.mjs';
import { createK2Library } from '../../drawing/k2-library.mjs';
import { ANIMA_DEFAULT_NEGATIVE, MOSSYUME_DEFAULT_NEGATIVE } from '../../drawing/workflow.mjs';
import {
  formatArchiveCharacters, formatMotifRule, formatOutfitSelection,
  outfitConflictsWithMatteDStyle, splitDrawingPromptIssues, userHasOutfitOverride,
} from '../../../extensions/courtyard-workspace/drawing-motifs.js';
import { WorkspaceStore } from '../../workspace/store.mjs';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN9sAAAAASUVORK5CYII=',
  'base64',
);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSafetensorsBuffer(headerObj, dataLength) {
  const headerBytes = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const lenBuf = Buffer.alloc(8);
  lenBuf.writeBigUInt64LE(BigInt(headerBytes.length), 0);
  const dataBuf = Buffer.alloc(dataLength, 0);
  return Buffer.concat([lenBuf, headerBytes, dataBuf]);
}

function makeMockSocket() {
  const ws = new EventEmitter();
  ws.close = () => ws.emit('close');
  queueMicrotask(() => ws.emit('open'));
  return ws;
}

// #01: QQ search must never access Chrome login-state browser
test('#01 SearchRouter and executors.search isolate QQ from Chrome login state', async () => {
  let chromeCalls = 0;
  let exaMode = 'ok';
  const chrome = {
    connected: true,
    async search() {
      chromeCalls += 1;
      return { results: [{ title: 'Private Chrome', url: 'https://private.example', snippet: 'secret', text: 'logged in' }] };
    },
  };
  const exa = {
    async search() {
      if (exaMode === 'fail') throw new Error('exa down');
      if (exaMode === 'login') return { provider: 'exa', results: [{ title: '请登录后查看', url: 'https://x.com/login', snippet: '请先登录', text: 'sign in' }] };
      return { provider: 'exa', results: [{ title: 'Public Result', url: 'https://example.com/a', snippet: 'ok', text: 'public content' }] };
    },
  };
  const router = new SearchRouter(chrome, exa);

  // QQ with allowChrome=false: explicit requiresLogin or provider='chrome' rejected
  await assert.rejects(() => router.search({ query: '私密页', url: 'https://private.example/p', requiresLogin: true, allowChrome: false }), /不可读取本机浏览器登录态/);
  await assert.rejects(() => router.search({ query: '私密页', provider: 'chrome', allowChrome: false }), /不可读取本机浏览器登录态/);

  // QQ with Exa failure must NOT fall back to Chrome
  exaMode = 'fail';
  await assert.rejects(() => router.search({ query: '查询', fallbackToChrome: true, allowChrome: false }), /exa down/);
  assert.equal(chromeCalls, 0);

  // QQ with Exa login-wall result must NOT switch to Chrome
  exaMode = 'login';
  const qqLoginWall = await router.search({ query: '微博', fallbackToChrome: true, allowChrome: false });
  assert.equal(qqLoginWall.provider, 'exa');
  assert.equal(chromeCalls, 0);

  // Web channel (allowChrome=true) CAN still use Chrome
  const webChrome = await router.search({ query: '微博', url: 'https://private.example/p', requiresLogin: true, allowChrome: true });
  assert.equal(webChrome.provider, 'chrome');
  assert.equal(chromeCalls, 1);

  // Through createExecutors
  const executors = createExecutors({ root: os.tmpdir(), search: router });
  const ac = new AbortController();
  await assert.rejects(
    () => executors.search({ query: '私密', url: 'https://private.example/p', requiresLogin: true }, { channel: 'qq', config: { webSearch: true } }, { signal: ac.signal, phase: () => {} }),
    /QQ|登录态/,
  );
  await assert.rejects(
    () => executors.search({ query: '私密', provider: 'chrome' }, { channel: 'qq', config: { webSearch: true } }, { signal: ac.signal, phase: () => {} }),
    /QQ|登录态/,
  );
});

// #02: Dual-entry drawing cancellation (Task Center + Drawing Workbench)
test('#02 TaskHub cancel propagates to drawing service and releases GPU lease cleanly', async () => {
  const dir = makeTempDir('audit-cancel-');
  const tasks = new TaskHub();
  const ac = new AbortController();
  let inQueue = true;
  let interruptCalled = 0;
  let socket;

  try {
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.endsWith('/unload')) return { ok: true, json: async () => ({}) };
      if (u.endsWith('/prompt')) return { ok: true, json: async () => ({ prompt_id: JSON.parse(init.body).prompt_id }) };
      if (u.endsWith('/interrupt')) { interruptCalled += 1; inQueue = false; return { ok: true, json: async () => ({}) }; }
      if (u.endsWith('/queue')) {
        if (init.method === 'POST') { inQueue = false; return { ok: true, json: async () => ({}) }; }
        const id = service.latest()?.id;
        return { ok: true, json: async () => ({ queue_running: inQueue ? [[0, id]] : [], queue_pending: [] }) };
      }
      if (u.includes('/history/')) return { ok: true, json: async () => ({}) };
      return { ok: true, json: async () => ({}) };
    };

    const service = createDrawingService({
      tasks, publish: () => {}, root: dir, source: dir, addMedia: async () => ({}),
      signal: ac.signal, fetcher: mockFetch, createSocket: () => (socket = makeMockSocket()), idleUnloadMs: 0,
    });

    const job = service.start({ prompt: 'a girl in rain', engine: 'anima-aesthetic' }, { channel: 'web' });
    await new Promise(r => setTimeout(r, 80));

    const task = [...tasks.tasks.values()].find(t => t.kind === 'image');
    assert.ok(task, 'drawing task should exist in TaskHub');

    const emit = (type, node, value) => socket.emit('message', JSON.stringify({
      type, data: { prompt_id: job.id, node, value, max: 8 },
    }), false);
    emit('executing', '458');
    emit('progress', '458', 7);
    assert.equal(service.status(job.id).stepMs, undefined);
    emit('progress', '458', 8);
    assert.ok(Number.isFinite(service.status(job.id).stepMs));
    emit('executing', '464');
    assert.equal(service.status(job.id).phase, '高清精修');
    assert.equal(service.status(job.id).step, undefined);
    assert.equal(tasks.tasks.get(task.id).progress, undefined);
    emit('progress', '464', 1);
    assert.equal(service.status(job.id).stepMs, undefined);

    // Cancel from Task Center (not drawing.cancel directly)
    tasks.cancel(task.id);
    assert.equal(tasks.tasks.get(task.id).status, 'cancelling');

    // TaskHub must refuse overwriting 'cancelling' with 'done'
    const refused = tasks.update(task.id, { status: 'done' });
    assert.equal(refused.status, 'cancelling');

    // Wait for polling loop to detect removal from /queue and settle
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !['cancelled', 'failed', 'done'].includes(service.status(job.id).status)) {
      await new Promise(r => setTimeout(r, 30));
    }
    assert.equal(service.status(job.id).status, 'cancelled');
    assert.equal(tasks.tasks.get(task.id).status, 'cancelled');
    assert.ok(interruptCalled >= 1);
    // GPU lease must be released
    assert.equal(tasks.owner, null);
  } finally {
    ac.abort();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// #04: Scoped QQ worker secrets sync and deletion
test('#04 syncWorkerSecrets copies only active provider secret and deletes on source removal', () => {
  const dir = makeTempDir('audit-secrets-');
  const src = path.join(dir, 'source');
  const dst = path.join(dir, 'worker');
  fs.mkdirSync(src, { recursive: true });
  fs.mkdirSync(dst, { recursive: true });

  fs.writeFileSync(path.join(src, 'secrets.json'), JSON.stringify({
    api_key_openai: 'sk-openai-1',
    api_key_claude: 'sk-claude-secret',
    api_key_custom: 'sk-custom-active',
  }));

  const res1 = syncWorkerSecrets(src, dst, { oai_settings: { chat_completion_source: 'custom' } });
  assert.equal(res1.changed, true);
  const written = JSON.parse(fs.readFileSync(path.join(dst, 'secrets.json'), 'utf8'));
  assert.deepEqual(written, { api_key_custom: 'sk-custom-active' });
  assert.equal(written.api_key_openai, undefined);
  assert.equal(written.api_key_claude, undefined);

  // Idempotent when unchanged
  const res2 = syncWorkerSecrets(src, dst, { oai_settings: { chat_completion_source: 'custom' } });
  assert.equal(res2.changed, false);

  // Deletes worker secrets.json when source secrets.json is removed
  fs.unlinkSync(path.join(src, 'secrets.json'));
  const res3 = syncWorkerSecrets(src, dst, { oai_settings: { chat_completion_source: 'custom' } });
  assert.equal(res3.changed, true);
  assert.equal(fs.existsSync(path.join(dst, 'secrets.json')), false);

  fs.rmSync(dir, { recursive: true, force: true });
});

// #05: QQ characterAvatar resolves web-bound LoRA and injects node 900
test('#05 executors.image resolves LoRA binding via origin.characterAvatar for QQ', async () => {
  const dir = makeTempDir('audit-qq-lora-');
  const wfDir = path.join(dir, 'SillyTavern', 'data', 'default-user', 'user', 'workflows');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, 'anima-preview.json'), JSON.stringify({
    1: { class_type: 'UNETLoader', inputs: { unet_name: 'anima.safetensors' } },
    3: { class_type: 'KSampler', inputs: { model: ['1', 0], seed: '%seed%', steps: 10, cfg: 4, sampler_name: 'er_sde', scheduler: 'simple', positive: ['2', 0], negative: ['2', 0], latent_image: ['4', 0], denoise: 1 } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['5', 0] } },
  }));

  const seen = [];
  const loraCatalog = {
    getChatBinding(avatar) {
      seen.push(avatar);
      if (avatar === 'bailong.png') return { name: 'anima/bailong.safetensors', strength: 0.85 };
      return null;
    },
  };
  let submittedWorkflow = null;
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/unload')) return { ok: true, json: async () => ({}) };
    if (u.endsWith('/prompt')) {
      submittedWorkflow = JSON.parse(init.body).prompt;
      return { ok: true, json: async () => ({ prompt_id: 'pid-qq-lora' }) };
    }
    if (u.includes('/history/pid-qq-lora')) {
      return { ok: true, json: async () => ({ 'pid-qq-lora': { outputs: { 9: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } }) };
    }
    if (u.includes('/view?')) return { ok: true, arrayBuffer: async () => PNG_1X1.buffer.slice(PNG_1X1.byteOffset, PNG_1X1.byteOffset + PNG_1X1.byteLength) };
    return { ok: true, json: async () => ({}) };
  };

  const executors = createExecutors({ root: dir, loraCatalog, fetcher: mockFetch });
  const ac = new AbortController();
  await executors.image(
    { prompt: 'standing under moon', mode: 'preview', seed: 42 },
    { channel: 'qq', config: { imageMode: 'preview', image: {} }, origin: { avatar: 'binding-123.png', characterAvatar: 'bailong.png' } },
    { signal: ac.signal, phase: () => {} },
  );
  assert.equal(seen[0], 'bailong.png');
  assert.ok(submittedWorkflow['900'], 'LoRA node 900 should be injected');
  assert.equal(submittedWorkflow['900'].inputs.lora_name, 'anima/bailong.safetensors');
  assert.deepEqual(submittedWorkflow['3'].inputs.model, ['900', 0]);
  fs.rmSync(dir, { recursive: true, force: true });
});

// #06: Voice offline (1-layer cause ECONNREFUSED) does not block drawing
test('#06 createDrawingService tolerates 1-layer ECONNREFUSED from Voice /unload', async () => {
  const dir = makeTempDir('audit-voice-');
  const tasks = new TaskHub();
  const ac = new AbortController();
  let promptSubmitted = false;

  try {
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes(':9880/unload')) {
        const err = new TypeError('fetch failed');
        err.cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9880'), { code: 'ECONNREFUSED' });
        throw err;
      }
      if (u.endsWith('/prompt')) {
        promptSubmitted = true;
        const pid = JSON.parse(init.body).prompt_id;
        return { ok: true, json: async () => ({ prompt_id: pid }) };
      }
      if (u.includes('/history/')) {
        const pid = u.split('/history/')[1];
        return { ok: true, json: async () => ({ [pid]: { outputs: { 9: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } }) };
      }
      if (u.includes('/view?')) return { ok: true, arrayBuffer: async () => PNG_1X1.buffer.slice(PNG_1X1.byteOffset, PNG_1X1.byteOffset + PNG_1X1.byteLength) };
      return { ok: true, json: async () => ({}) };
    };

    const service = createDrawingService({
      tasks, publish: () => {}, root: dir, source: dir, addMedia: async () => ({}),
      signal: ac.signal, fetcher: mockFetch, createSocket: makeMockSocket, idleUnloadMs: 0,
    });
    const job = service.start({ prompt: 'sunrise', engine: 'anima-aesthetic' }, { channel: 'web' });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !['done', 'failed', 'cancelled'].includes(service.status(job.id).status)) {
      await new Promise(r => setTimeout(r, 30));
    }
    assert.equal(promptSubmitted, true);
    assert.equal(service.status(job.id).status, 'done');
  } finally {
    ac.abort();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// #07: WorkspaceStore atomic rollback on disk failure
test('#07 WorkspaceStore keeps memory & revision untouched when disk save fails', async () => {
  const dir = makeTempDir('audit-ws-');
  const file = path.join(dir, 'workspace.json');
  const store = new WorkspaceStore(file);

  const scope = JSON.stringify(['web', 'avatar.png', '', 'chat-1']);
  const initialRev = store.memory(scope).revision;
  let failSave = true;
  const origWrite = store._writeAtomic.bind(store);
  store._writeAtomic = async (snapshot) => {
    if (failSave) throw new Error('ENOSPC: no space left on device');
    return origWrite(snapshot);
  };

  await assert.rejects(
    () => store.setMemory(scope, { revision: initialRev, facts: [{ text: 'hello' }] }),
    /ENOSPC/,
  );
  // Memory & revision must remain unchanged!
  assert.equal(store.memory(scope).revision, initialRev);
  assert.deepEqual(store.memory(scope).facts, []);

  // Retry with original revision succeeds once disk recovers
  failSave = false;
  const saved = await store.setMemory(scope, { revision: initialRev, facts: [{ text: 'hello' }] });
  assert.equal(saved.revision, initialRev + 1);
  assert.equal(saved.facts[0].text, 'hello');

  // Genuine concurrent version conflict is still rejected
  await assert.rejects(
    () => store.setMemory(scope, { revision: initialRev, facts: [{ text: 'stale' }] }),
    /其他页面修改/,
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

// #10: drawingParameters preserves valid references and single-pass defaults
test('#10 drawingParameters preserves valid references and verified single-pass defaults', () => {
  const validId = 'a'.repeat(64) + '.png';
  const params = drawingParameters({
    prompt: 'forest',
    engine: 'mossyume',
    references: [
      { id: validId, title: 'Ref 1', site: 'example.com', url: 'https://example.com/1' },
      { id: 'not-a-sha256', title: 'Invalid' },
    ],
  });
  assert.equal(params.sampler, 'er_sde');
  assert.equal(params.scheduler, 'beta');
  assert.equal(params.cfg, 4);
  assert.equal(params.references.length, 1);
  assert.equal(params.references[0].id, validId);
});

// #12: LoRA safetensors full tensor integrity check & 409 conflict protection
test('#12 readSafetensorsHeader verifyData catches truncated tensor payload & import rejects 409', async () => {
  const dir = makeTempDir('audit-lora-');
  const validBuf = makeSafetensorsBuffer({
    'lora_unet.weight': { dtype: 'F16', shape: [2, 2], data_offsets: [0, 8] },
  }, 8);
  const truncatedBuf = makeSafetensorsBuffer({
    'lora_unet.weight': { dtype: 'F16', shape: [2, 2], data_offsets: [0, 64] },
  }, 8);

  const validFile = path.join(dir, 'valid.safetensors');
  const truncFile = path.join(dir, 'trunc.safetensors');
  fs.writeFileSync(validFile, validBuf);
  fs.writeFileSync(truncFile, truncatedBuf);

  assert.ok(readSafetensorsHeader(validFile, { verifyData: true }));
  assert.equal(readSafetensorsHeader(truncFile, { verifyData: true }), null);

  // 409 conflict when importing over an existing same-name file without overwrite
  const lorasDir = path.join(dir, 'ComfyUI_windows_portable', 'ComfyUI', 'models', 'loras', 'anima');
  fs.mkdirSync(lorasDir, { recursive: true });
  fs.writeFileSync(path.join(lorasDir, 'existing.safetensors'), validBuf);
  const catalog = createLoraCatalog({ root: dir });
  await assert.rejects(
    () => catalog.importFromModelScope({
      url: 'https://modelscope.cn/models/owner/repo/resolve/master/existing.safetensors',
      family: 'anima',
    }),
    err => err.statusCode === 409,
  );

  fs.rmSync(dir, { recursive: true, force: true });
});

// #13: saveDrawingImage rollback on partial failure
test('#13 saveDrawingImage cleans up newly written files if addMedia fails', async () => {
  const dir = makeTempDir('audit-save-');
  const sourceDir = path.join(dir, 'source');
  const jobId = randomUUID();

  let shouldFail = true;
  const addMedia = async (entry) => {
    if (shouldFail) throw new Error('workspace write failed');
    return entry;
  };
  const recipe = { prompt: 'castle', engine: 'anima', width: 1, height: 1 };

  await assert.rejects(
    () => saveDrawingImage({ root: dir, source: sourceDir, id: jobId, png: PNG_1X1, origin: { channel: 'web' }, recipe, addMedia }),
    /workspace write failed/,
  );

  // Neither target nor attachment orphan should remain
  const drawingDir = path.join(dir, 'ComfyUI_windows_portable', 'ComfyUI', 'output', 'Drawing');
  const attachDir = path.join(sourceDir, 'user', 'images');
  const leftDrawing = fs.existsSync(drawingDir) ? fs.readdirSync(drawingDir) : [];
  const leftAttach = fs.existsSync(attachDir) ? fs.readdirSync(attachDir) : [];
  assert.equal(leftDrawing.length, 0);
  assert.equal(leftAttach.length, 0);

  // Retry succeeds cleanly
  shouldFail = false;
  const res = await saveDrawingImage({ root: dir, source: sourceDir, id: jobId, png: PNG_1X1, origin: { channel: 'web' }, recipe, addMedia });
  assert.equal(res.saved, true);
  assert.ok(fs.existsSync(path.join(dir, 'ComfyUI_windows_portable', 'ComfyUI', 'output', res.file)));
  fs.rmSync(dir, { recursive: true, force: true });
});

// #16 & #19: Preview cleanup, finished-job trimming, and ComfyUI idle /free unload
test('#16/#19 drawing service clears preview on finish, trims old finished jobs, and calls /free when idle', async () => {
  const dir = makeTempDir('audit-idle-');
  const tasks = new TaskHub();
  const ac = new AbortController();
  let freeCalls = 0;

  try {
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.endsWith('/unload')) return { ok: true, json: async () => ({}) };
      if (u.endsWith('/free') && init.method === 'POST') { freeCalls += 1; return { ok: true, json: async () => ({}) }; }
      if (u.endsWith('/prompt')) return { ok: true, json: async () => ({ prompt_id: JSON.parse(init.body).prompt_id }) };
      if (u.includes('/history/')) {
        const pid = u.split('/history/')[1];
        return { ok: true, json: async () => ({ [pid]: { outputs: { 9: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } }) };
      }
      if (u.includes('/view?')) return { ok: true, arrayBuffer: async () => PNG_1X1.buffer.slice(PNG_1X1.byteOffset, PNG_1X1.byteOffset + PNG_1X1.byteLength) };
      return { ok: true, json: async () => ({}) };
    };

    const service = createDrawingService({
      tasks, publish: () => {}, root: dir, source: dir, addMedia: async () => ({}),
      signal: ac.signal, fetcher: mockFetch, createSocket: makeMockSocket, idleUnloadMs: 80,
    });

    const job = service.start({ prompt: 'moon', engine: 'anima-aesthetic' }, { channel: 'web' });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !['done', 'failed', 'cancelled'].includes(service.status(job.id).status)) {
      await new Promise(r => setTimeout(r, 30));
    }
    assert.equal(service.status(job.id).status, 'done');
    assert.equal(service.preview(job.id), undefined);

    // Wait for idle /free trigger
    await new Promise(r => setTimeout(r, 150));
    assert.ok(freeCalls >= 1, `expected /free to be called at least once, got ${freeCalls}`);

    // Explicit page-close unloadIfIdle unloads both ComfyUI and Voice when idle
    let voiceUnloads = 0;
    const service2 = createDrawingService({
      tasks, publish: () => {}, root: dir, source: dir, addMedia: async () => ({}),
      signal: ac.signal,
      fetcher: async (url) => {
        if (String(url).endsWith('/free')) freeCalls += 1;
        if (String(url).endsWith('/unload')) voiceUnloads += 1;
        return { ok: true, json: async () => ({}) };
      },
      createSocket: makeMockSocket, idleUnloadMs: 0,
    });
    const unloaded = await service2.unloadIfIdle({ unloadVoice: true });
    assert.equal(unloaded, true);
    assert.equal(voiceUnloads, 1);
  } finally {
    ac.abort();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// #17: Character archive maxRecords cap & corrupt JSON backup
test('#17 createCharacterArchive enforces maxRecords and backs up corrupt JSON', () => {
  const dir = makeTempDir('audit-chars-');
  const file = path.join(dir, 'characters.json');
  fs.writeFileSync(file, '{not valid json!!!', 'utf8');

  const archive = createCharacterArchive({ file, maxRecords: 2 });
  assert.equal(archive.list().length, 0);
  const backups = fs.readdirSync(dir).filter(f => f.includes('.corrupt-'));
  assert.equal(backups.length, 1);

  const a = archive.upsert({ name: 'Char A', slots: { hairEyes: 'silver hair' } });
  archive.upsert({ name: 'Char B', slots: { hairEyes: 'blue eyes' } });
  // Updating existing record is allowed even at cap
  const aUpdated = archive.upsert({ id: a.id, name: 'Char A', slots: { hairEyes: 'silver hair, red ribbon' } });
  assert.equal(aUpdated.slots.hairEyes, 'silver hair, red ribbon');
  // Adding 3rd new record is rejected
  assert.throws(() => archive.upsert({ name: 'Char C', slots: { hairEyes: 'green cloak' } }), /上限/);

  fs.rmSync(dir, { recursive: true, force: true });
});

// K2 Motif Alignment + D-style preservation & conflict priority
test('K2 motif parser extracts full structured slots from rawOnly seeds without Miku/costume leaks and enforces D-style priority', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const lib = createK2Library({ dir: path.join(root, 'tavern-kit', 'data', 'k2-editorial') });

  const afterschool = lib.getMotif('k2x_v6_afterschool');
  assert.equal(afterschool.styleMode, 'd-compatible');
  assert.ok(afterschool.camera.length > 20);
  assert.ok(afterschool.environment.length > 20);
  assert.doesNotMatch(afterschool.digest, /Hatsune Miku|canonical identity|wool coat/i);

  const poster = lib.getMotif('k2p_arashi');
  assert.equal(poster.styleMode, 'override');
  const rulePoster = formatMotifRule('auto', '1344×768', poster, '银发少女站在雨夜');
  assert.match(rulePoster, /母题画风冲突让位/);

  const hy = lib.getMotif('k2s_hy_069');
  assert.equal(hy.styleMode, 'palette-override');
  const ruleHyExplicit = formatMotifRule('auto', '832×1216', hy, '在酒吧吧台后');
  assert.match(ruleHyExplicit, /D 图笔触保留 \+ 母题配色优先/);
  assert.match(ruleHyExplicit, /色彩基调/);
  assert.doesNotMatch(ruleHyExplicit, /空间与纵深/);
});

// Character outfit adherence & canon-outfit stripping on override
test('Outfit override strips canon clothing slots, flags missing selected garments, and allows glossy/vinyl materials', () => {
  assert.equal(userHasOutfitOverride('画甘雨穿白色针织衫和黑裙', null), true);
  assert.equal(userHasOutfitOverride('画甘雨原设服装站在璃月港', null), false);
  assert.equal(userHasOutfitOverride('画甘雨站在璃月港', { id: 'ol_1', zh: '露肩针织', tags: ['white sweater', 'black skirt'] }), true);

  const rec = [{
    name: '甘雨', englishName: 'Ganyu', work: '原神', booruTag: 'ganyu_(genshin_impact)',
    slots: {
      identity: '1girl, adult woman',
      hairEyes: 'long blue hair, purple eyes',
      upper: 'black bodysuit, white detached sleeves',
      lower: 'blue apron skirt',
      legsShoes: 'black pantyhose, heels',
      accessories: 'red horns, gold bell, black gloves, red ribbon',
    },
  }];
  const stripped = formatArchiveCharacters(rec, { omitCanonOutfit: true });
  assert.doesNotMatch(stripped, /black bodysuit|apron skirt|pantyhose|black gloves/i);
  assert.match(stripped, /red horns/);
  assert.match(stripped, /alternate costume/);

  const kept = formatArchiveCharacters(rec, { omitCanonOutfit: false });
  assert.match(kept, /black bodysuit/);

  assert.equal(outfitConflictsWithMatteDStyle('穿着黑色漆皮紧身胶衣', null), true);
  assert.doesNotMatch(MOSSYUME_DEFAULT_NEGATIVE, /shiny vinyl/i);
  assert.doesNotMatch(ANIMA_DEFAULT_NEGATIVE, /shiny vinyl/i);
  assert.match(formatOutfitSelection({ zh: '针织裙', tags: ['white sweater', 'black pleated skirt'], fields: { top: 'sweater' } }), /最高优先级/);

  const checkMissing = splitDrawingPromptIssues('1girl, solo, ganyu, standing in park, sunlight.', {
    engine: 'anima-3.8b',
    selectedOutfit: { zh: '露肩针织·百褶裙', tags: ['white off-shoulder sweater', 'black pleated skirt', 'brown loafers'] },
  });
  assert.ok(checkMissing.warnings.some(w => w.includes('服装提醒')));
});

// QQ anti-risk-control: proxy env stripping, send pacing, and risk-control circuit breaker
test('QQ anti-risk-control strips proxy env, throttles bursts with jitter, and pauses auto-reply on risk-control errors', async () => {
  const env = stripProxyEnv({ HTTP_PROXY: 'http://127.0.0.1:7890', https_proxy: 'http://127.0.0.1:7890', ALL_PROXY: 'socks5://127.0.0.1:7890', PATH: 'ok' });
  assert.equal(env.HTTP_PROXY, undefined);
  assert.equal(env.https_proxy, undefined);
  assert.equal(env.ALL_PROXY, undefined);
  assert.equal(env.NO_PROXY, '*');
  assert.equal(env.PATH, 'ok');

  let t = 100_000;
  const pacer = createSendPacer({ now: () => t, rand: () => 0.5, groupMinGapMs: 3000, maxPerMinuteGroup: 2, maxPerMinuteGlobal: 5, jitterRatio: 0 });
  const groupJob = { kind: 'group', target: '123456' };
  assert.equal(pacer.nextBeforeSendDelay(groupJob), 0);
  pacer.recordSent(groupJob);
  t += 1000;
  assert.equal(pacer.nextBeforeSendDelay(groupJob), 2000);
  t += 3000;
  pacer.recordSent(groupJob);
  t += 4000;
  assert.ok(pacer.nextBeforeSendDelay(groupJob) > 40_000, 'should throttle after hitting per-minute group cap');

  assert.equal(isRiskControlError('QQ 返回错误 120'), true);
  assert.equal(isRiskControlError('消息发送频繁，触发安全风控限制'), true);
  assert.equal(isRiskControlError('普通网络超时'), false);

  let circuitTripped = false;
  const job = { status: 'queued', output: [{ type: 'text', text: '测试消息' }], sent: [], error: '' };
  await sendSegments(job, {
    ready: () => true,
    persist: () => {},
    wait: async () => {},
    onRiskControl: () => { circuitTripped = true; },
    async transmit() { throw new Error('QQ 返回错误 120'); },
  });
  assert.equal(circuitTripped, true);
  assert.equal(job.status, 'held');
  assert.equal(job.inFlight, undefined);
  assert.match(job.error, /风控/);
});
