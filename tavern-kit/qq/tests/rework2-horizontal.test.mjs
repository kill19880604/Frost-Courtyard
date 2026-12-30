import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { TaskHub } from '../../tasks/hub.mjs';
import { createTaskService } from '../../tasks/service.mjs';
import { createResourceManager } from '../../core/resource-manager.mjs';
import { drawingVramAdmissionBytes, VOICE_VRAM_ADMISSION_BYTES } from '../../core/model-registry.mjs';
import { createEngineResourceHandlers, createNvidiaSmiProbe } from '../resource-probes.mjs';
import { createDrawingService } from '../../drawing/service.mjs';
import { createModelsAndProvidersRoutes } from '../../workspace/models.mjs';
import { createAgyService } from '../../agy/service.mjs';
import { createAgyQuotaGuard } from '../../agy/quota.mjs';
import { buildReleaseManifest } from '../../release-manifest.mjs';
import { createCharacterConfigApplier, currentChatSessionKey } from '../../../extensions/courtyard-workspace/character-config.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const EXT_DIR = path.join(REPO_ROOT, 'extensions', 'courtyard-workspace');
const GiB = 1024 ** 3;

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

let dynamicModSeq = 0;

function makeFakeElement(tag = 'div') {
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    checked: false,
    dataset: {},
    style: {},
    children: [],
    options: [],
    attributes: {},
    isConnected: true,
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    removeAttribute(k) { delete this.attributes[k]; },
    addEventListener(ev, fn) { (listeners.get(ev) || listeners.set(ev, []).get(ev)).push(fn); },
    removeEventListener(ev, fn) {
      const list = listeners.get(ev);
      if (list) listeners.set(ev, list.filter(f => f !== fn));
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
      return true;
    },
    get firstElementChild() { return this.children[0]; },
    get options() { return this._options; },
    set options(v) { this._options = v; },
    _options: [],
    append(...nodes) {
      this.children.push(...nodes);
      if (this.tagName === 'SELECT') {
        for (const n of nodes) {
          if (n?.tagName === 'OPTGROUP') this._options.push(...(n.children || []));
          else if (n?.tagName === 'OPTION') this._options.push(n);
        }
      }
    },
    prepend(...nodes) { this.children.unshift(...nodes); },
    replaceChildren(...nodes) {
      this.children = [...nodes];
      if (this.tagName === 'SELECT') this._options = nodes.filter(n => n?.tagName === 'OPTION');
    },
    add(opt) { this._options.push(opt); this.children.push(opt); },
    cloneNode() { return makeFakeElement(this.tagName); },
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, v) { if (v === undefined) { if (this._set.has(c)) this._set.delete(c); else this._set.add(c); } else if (v) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    querySelector(sel) { return this._bySelector?.[sel] || null; },
    querySelectorAll(sel) { return this._bySelectorAll?.[sel] || []; },
    focus() {},
    closest() { return null; },
    after() {},
  };
  el.classList = {
    _set: new Set(),
    add(c) { this._set.add(c); },
    remove(c) { this._set.delete(c); },
    toggle(c, v) { if (v === undefined) { if (this._set.has(c)) this._set.delete(c); else this._set.add(c); } else if (v) this._set.add(c); else this._set.delete(c); },
    contains(c) { return this._set.has(c); },
  };
  return el;
}

// ============================================================================
// D8: Real production connections.js + character-config.js coordination test
//     (exact Codex A -> B [delayed] -> A scenario, same-char different-chat,
//      manual override winning over auto-preset, and failure rollback)
// ============================================================================

test('D8 (production connections.js): A -> B(delayed) -> A keeps A Claude model, effort, webSearch, theme & clean sessionOverrides; isolates same-char different-chat', async () => {
  const modelCatalogUrl = new URL('../../../extensions/courtyard-workspace/model-catalog.js', import.meta.url).href;
  const reasoningUrl = new URL('../../../extensions/courtyard-workspace/reasoning.js', import.meta.url).href;
  const charConfigUrl = new URL('../../../extensions/courtyard-workspace/character-config.js', import.meta.url).href;

  const ctx = {
    groupId: null,
    characterId: 0,
    chatId: 'chat-A-1',
    getCurrentChatId() { return this.chatId; },
    characters: [
      { avatar: 'default_Seraphina.png', name: 'Seraphina' },
      { avatar: 'Acceptance_B.png', name: 'Acceptance B' },
    ],
    chatCompletionSettings: {
      chat_completion_source: 'custom',
      custom_model: 'gpt-5.4',
      deepseek_model: 'deepseek-chat',
      reasoning_effort: 'medium',
    },
    getChatCompletionModel() {
      const src = this.chatCompletionSettings.chat_completion_source;
      return src === 'deepseek' ? this.chatCompletionSettings.deepseek_model : this.chatCompletionSettings.custom_model;
    },
    extensionSettings: {
      courtyardWorkspace: {
        agyModel: '',
        reasoningByModel: {},
        webSearch: false,
        compactionK: 256,
        sessionOverrides: {},
      },
      courtyardVoice: { mode: 'preview', speed: 1 },
      courtyardDrawing: { engine: 'anima-aesthetic', motif: 'auto' },
      sd: { comfy_workflow: 'anima-preview.json' },
    },
    eventSource: {
      handlers: new Map(),
      on(name, fn) { (this.handlers.get(name) || this.handlers.set(name, []).get(name)).push(fn); },
    },
    eventTypes: {
      CHATCOMPLETION_SOURCE_CHANGED: 'src_changed',
      CHATCOMPLETION_MODEL_CHANGED: 'model_changed',
      ONLINE_STATUS_CHANGED: 'online_changed',
    },
    saveSettingsDebounced() {},
  };

  const selectRequests = [];
  let delayGemini = false;
  let releaseGemini = null;
  let geminiSignalAborted = false;
  let failNextSelectError = null;
  const themeHistory = [];
  const emittedEvents = [];

  const mockBridge = async (route, body, signal) => {
    if (route === '/api/agy/select') {
      const rec = { modelId: body.modelId, effort: body.effort, aborted: false };
      selectRequests.push(rec);
      if (signal) {
        signal.addEventListener('abort', () => {
          rec.aborted = true;
          if (body.modelId.includes('gemini')) geminiSignalAborted = true;
        }, { once: true });
      }
      if (failNextSelectError) {
        const err = failNextSelectError;
        failNextSelectError = null;
        throw err;
      }
      if (delayGemini && body.modelId.includes('gemini')) {
        delayGemini = false;
        await new Promise((resolve, reject) => {
          releaseGemini = resolve;
          signal?.addEventListener('abort', () => reject(Object.assign(Error('aborted'), { name: 'AbortError' })), { once: true });
        });
      }
      signal?.throwIfAborted?.();
      return {
        modelId: body.modelId,
        models: [
          { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
          { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
          { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
          { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
        ],
      };
    }
    if (route === '/api/agy/models') {
      return {
        models: [
          { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
          { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
        ],
        verified: true,
      };
    }
    return {};
  };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevOption = globalThis.Option;
  const prevSetTimeout = globalThis.setTimeout;
  const trackedTimers = [];
  globalThis.setTimeout = (fn, ms, ...args) => {
    const id = prevSetTimeout(fn, ms, ...args);
    trackedTimers.push(id);
    return id;
  };
  const docTarget = new EventTarget();
  const fakeActiveModel = makeFakeElement('span');
  const fakeSelectRow = makeFakeElement('div');
  const fakeReasoning = makeFakeElement('select');
  const fakeComposer = makeFakeElement('textarea');
  const fakeModelMenu = makeFakeElement('div');
  const fakeApiBlock = makeFakeElement('div');
  const fakeMainApi = makeFakeElement('select');
  const fakeSourceSel = makeFakeElement('select');
  const fakeCustomModel = makeFakeElement('input');
  const fakeDeepSeekModel = makeFakeElement('select');
  const fakeConnectBtn = makeFakeElement('button');
  const fakeStatus = makeFakeElement('div');
  const domMap = {
    '#cw-active-model': fakeActiveModel,
    '#cw-model-select-row': fakeSelectRow,
    '#cw-reasoning': fakeReasoning,
    '#send_textarea': fakeComposer,
    '#cw-model-menu': fakeModelMenu,
    '#rm_api_block': fakeApiBlock,
    '#main_api': fakeMainApi,
    '#chat_completion_source': fakeSourceSel,
    '#custom_model_id': fakeCustomModel,
    '#model_deepseek_select': fakeDeepSeekModel,
    '#api_button_openai': fakeConnectBtn,
    '#online_status_text2': fakeStatus,
    '#cw-chat-status': makeFakeElement('button'),
  };
  const fakeDoc = {
    body: {
      dataset: {},
      classList: makeFakeElement('body').classList,
    },
    addEventListener: docTarget.addEventListener.bind(docTarget),
    removeEventListener: docTarget.removeEventListener.bind(docTarget),
    dispatchEvent(ev) {
      if (ev.type === 'cw:connection-changed') emittedEvents.push(ev.detail);
      return docTarget.dispatchEvent(ev);
    },
    querySelector(sel) { return domMap[sel] || null; },
    createElement(tag) {
      const el = makeFakeElement(tag);
      if (tag === 'section') {
        const lbl = makeFakeElement('label');
        const eff = makeFakeElement('select');
        el._bySelector = { label: lbl, '#cw-connection-effort': eff };
      }
      return el;
    },
  };
  globalThis.document = fakeDoc;
  globalThis.window = { toastr: { warning() {}, error() {}, success() {} }, addEventListener() {} };
  globalThis.Option = function Option(text, value) { return { text, value, tagName: 'OPTION' }; };
  globalThis.__d8Test = {
    ctx,
    mockBridge,
    showProvider: prov => {
      themeHistory.push({ prov, agyModel: ctx.extensionSettings.courtyardWorkspace.agyModel });
    },
  };

  try {
    const rawConnections = fs.readFileSync(path.join(EXT_DIR, 'connections.js'), 'utf8')
      .replace("import { showProvider } from './provider-theme.js';", 'const showProvider = p => globalThis.__d8Test.showProvider(p);')
      .replace("import { bridge, isBridgeConnected } from './bridge-client.js';", 'const bridge = (...a) => globalThis.__d8Test.mockBridge(...a); const isBridgeConnected = () => true;')
      .replace("import { getContext } from '/scripts/extensions.js';", 'const getContext = () => globalThis.__d8Test.ctx;')
      .replace("import { createIcon } from './icons.js';", 'const createIcon = () => document.createElement("span");')
      .replace("import { cancelStatusCheck, isGenerating } from '/script.js';", 'const cancelStatusCheck = () => {}; const isGenerating = () => false;')
      .replace("import { getChatCompletionModel, model_list } from '/scripts/openai.js';", 'const getChatCompletionModel = () => globalThis.__d8Test.ctx.getChatCompletionModel(); const model_list = [];')
      .replace("import { connectionState, isPlanBridge } from './connection-state.js';", 'const connectionState = () => ({ connected: true, text: "ok" }); const isPlanBridge = () => false;')
      .replace("import { fetchAgyModels, isAgyGenerating, mountAgyQuotaCard } from './agy-chat.js';", 'const fetchAgyModels = async () => ({ models: [], verified: true }); const isAgyGenerating = () => false; const mountAgyQuotaCard = () => ({ setModel() {} });')
      .replace("import { mountCodexCard, mountDeepSeekCard } from './codex-panel.js';", 'const mountCodexCard = () => ({}); const mountDeepSeekCard = () => ({});')
      .replace("import { agyEffort, agyGroups, agySelection, modelChoice, portraitProvider, setAgyModels } from './model-catalog.js';", `import { agyEffort, agyGroups, agySelection, modelChoice, portraitProvider, setAgyModels } from ${JSON.stringify(modelCatalogUrl)};`)
      .replace("import { currentChatSessionKey } from './character-config.js';", `import { currentChatSessionKey } from ${JSON.stringify(charConfigUrl)};`);

    const connMod = await import('data:text/javascript;base64,' + Buffer.from(rawConnections + `\n//${++dynamicModSeq}`).toString('base64'));
    connMod.setupConnections(() => {});

    // Wire sessionOverrides recording identically to production app.js: ONLY origin === 'user' writes sessionOverrides!
    fakeDoc.addEventListener('cw:connection-changed', ev => {
      if (ev.detail?.origin !== 'user') return;
      const scopeKey = ev.detail?.scopeKey || currentChatSessionKey(ctx);
      if (!scopeKey || scopeKey !== currentChatSessionKey(ctx)) return;
      const cw = ctx.extensionSettings.courtyardWorkspace;
      cw.sessionOverrides[scopeKey] = {
        ...(cw.sessionOverrides[scopeKey] || {}),
        source: ev.detail.source,
        model: ev.detail.model,
        effort: ev.detail.effort || 'auto',
      };
    });

    const applier = createCharacterConfigApplier({
      getContext: () => ctx,
      selectConnection: (source, model, effort, options) => connMod.selectConnection(source, model, effort, options),
      resolveImageWorkflow: mode => (mode === 'quality' ? 'anima-quality.json' : 'anima-preview.json'),
      onApplied: () => {},
      onError: () => {},
    });

    const presetA = { character: 'default_Seraphina.png', isCharacterDefault: true, source: 'agy', model: 'claude-opus-5-5-medium', effort: 'medium', webSearch: false, voiceMode: 'preview', voiceSpeed: 1, imageMode: 'preview', contextK: 256 };
    const presetB = { character: 'Acceptance_B.png', isCharacterDefault: true, source: 'agy', model: 'gemini-4-neon-high', effort: 'high', webSearch: true, voiceMode: 'quality', voiceSpeed: 1.2, imageMode: 'quality', contextK: 512 };

    // 1) Open Character A -> settles cleanly on Claude Opus 5.5 Medium, webSearch=false
    const rA1 = await applier.apply({ avatar: 'default_Seraphina.png', scopeKey: currentChatSessionKey(ctx), characterPreset: presetA });
    assert.equal(rA1.ok, true);
    assert.equal(ctx.extensionSettings.courtyardWorkspace.agyModel, 'claude-opus-5-5-medium');
    assert.equal(ctx.extensionSettings.courtyardWorkspace.webSearch, false);
    assert.equal(themeHistory.at(-1).prov, 'claude');

    // 2) Switch to B with delayed Gemini /api/agy/select
    delayGemini = true;
    ctx.characterId = 1;
    ctx.chatId = 'chat-B-1';
    const bScope = currentChatSessionKey(ctx);
    const pB = applier.apply({ avatar: 'Acceptance_B.png', scopeKey: bScope, characterPreset: presetB });
    await wait(15);
    assert.equal(connMod.isConnectionSwitching(), true, 'switching state must be true while B is in flight (blocks chat sends)');

    // 3) Rapidly switch BACK to A before B finishes!
    ctx.characterId = 0;
    ctx.chatId = 'chat-A-1';
    const aScope = currentChatSessionKey(ctx);
    const pBackA = applier.apply({ avatar: 'default_Seraphina.png', scopeKey: aScope, characterPreset: presetA });
    // Release B's delayed promise (in case abort didn't immediately reject it)
    releaseGemini?.();
    const [resB, resBackA] = await Promise.all([pB, pBackA]);
    await connMod.waitForPendingConnection();

    // 4) Verify EVERY final business state!
    assert.equal(geminiSignalAborted, true, 'superseded B /api/agy/select request MUST be aborted');
    assert.equal(resB.ok, false);
    assert.equal(resB.stale, true);
    assert.equal(resBackA.ok, true);
    assert.equal(connMod.isConnectionSwitching(), false);
    assert.equal(ctx.extensionSettings.courtyardWorkspace.agyModel, 'claude-opus-5-5-medium', 'final agyModel MUST stay Claude, NOT Gemini');
    assert.equal(ctx.extensionSettings.courtyardWorkspace.reasoningByModel['agy|claude-opus-5-5'], 'medium', 'final effort MUST stay medium');
    assert.equal(ctx.extensionSettings.courtyardWorkspace.webSearch, false, 'final webSearch MUST stay false');
    assert.equal(themeHistory.at(-1).prov, 'claude', 'final theme MUST stay Claude');
    assert.equal(ctx.extensionSettings.courtyardWorkspace.sessionOverrides[aScope], undefined, 'auto-preset MUST NEVER pollute sessionOverrides on A');
    assert.equal(selectRequests.at(-1).modelId, 'claude-opus-5-5-medium', 'gateway MUST be reconciled back to Claude after B dirtied in-flight state');

    // 5) Same-character different-chat isolation: manual override on A::chat-1 does NOT bleed into A::chat-2!
    const manualRes = await connMod.selectConnection('agy', 'gemini-4-neon-high', 'high', { origin: 'user', scopeKey: aScope });
    assert.equal(manualRes?.ok, true);
    assert.equal(ctx.extensionSettings.courtyardWorkspace.sessionOverrides[aScope]?.model, 'gemini-4-neon-high');
    ctx.chatId = 'chat-A-2';
    const aScope2 = currentChatSessionKey(ctx);
    assert.notEqual(aScope, aScope2);
    const rA2 = await applier.apply({
      avatar: 'default_Seraphina.png',
      scopeKey: aScope2,
      characterPreset: presetA,
      sessionSettings: ctx.extensionSettings.courtyardWorkspace.sessionOverrides[aScope2] || null,
    });
    assert.equal(rA2.ok, true);
    assert.equal(ctx.extensionSettings.courtyardWorkspace.agyModel, 'claude-opus-5-5-medium', 'chat-A-2 must follow preset A (Claude), NOT chat-A-1 override (Gemini)');
    assert.equal(ctx.extensionSettings.courtyardWorkspace.sessionOverrides[aScope2], undefined);

    // 6) Failed /api/agy/select keeps prior confirmed model intact and rejects without corrupting state!
    failNextSelectError = Error('上游模型接口不可达');
    await assert.rejects(
      () => connMod.selectConnection('agy', 'gemini-4-neon-high', 'high', { origin: 'user', scopeKey: aScope2 }),
      /上游模型接口不可达/,
    );
    assert.equal(ctx.extensionSettings.courtyardWorkspace.agyModel, 'claude-opus-5-5-medium', 'failed switch MUST NOT overwrite confirmed model');
    assert.equal(ctx.extensionSettings.courtyardWorkspace.sessionOverrides[aScope2], undefined, 'failed switch MUST NOT persist to sessionOverrides');
  } finally {
    for (const id of trackedTimers) clearTimeout(id);
    globalThis.setTimeout = prevSetTimeout;
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.Option = prevOption;
    delete globalThis.__d8Test;
  }
});

// ============================================================================
// D4 + X02: Real HTTP ECONNREFUSED probe handling, Nvidia-SMI fallback,
//           production drawing/service.mjs reverse switch (voice -> comfyui),
//           and tasks/service.mjs /api/resources/gpu/acquire activeEngine tracking
// ============================================================================

test('D4: real createEngineResourceHandlers never fabricates MAX_SAFE_INTEGER on ECONNREFUSED, preserves standalone cold voice, and enforces reverse voice->comfyui admission via production drawing/service.mjs', async () => {
  const connRefusedErr = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(Error('connect ECONNREFUSED 127.0.0.1:8188'), { code: 'ECONNREFUSED' }) });

  // 1) Shared external ComfyUI offline (ECONNREFUSED) -> probe returns engine_offline (freeBytes: null), RM rejects 409 vram_unknown, 0 voice runs!
  {
    const handlers = createEngineResourceHandlers({
      endpoints: { comfyUrl: 'http://127.0.0.1:18188', voiceUrl: 'http://127.0.0.1:19880' },
      env: { TAVERN_SHARED_COMFY: '1' },
      fetcher: async () => { throw connRefusedErr(); },
    });
    const rawSample = await handlers.probeComfyVram();
    assert.equal(rawSample.status, 'engine_offline');
    assert.equal(rawSample.freeBytes, null, 'ECONNREFUSED MUST NEVER fabricate Number.MAX_SAFE_INTEGER');

    const hub = new TaskHub();
    let voiceRuns = 0;
    const rm = createResourceManager({
      taskHub: hub,
      handoffPollMs: 10,
      handoffTimeoutMs: 45,
      sharedComfy: () => true,
      ...handlers,
    });
    await assert.rejects(
      rm.withGpuLease({ engine: 'voice', label: 'ext-offline-voice', requiredFreeBytes: VOICE_VRAM_ADMISSION_BYTES }, async () => { voiceRuns++; }),
      err => err.statusCode === 409 && err.retryable === true && /未知|离线/.test(err.message),
    );
    assert.equal(voiceRuns, 0);
    assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_unknown');
    assert.equal(rm.snapshot().lastHandoff?.reason, 'engine_offline');
    rm.close();
  }

  // 2) Managed ComfyUI /free succeeds then crashes (ECONNREFUSED on /system_stats) -> rejects 409 vram_unknown, 0 voice runs!
  {
    let freeCalls = 0;
    const handlers = createEngineResourceHandlers({
      endpoints: { comfyUrl: 'http://127.0.0.1:18188', voiceUrl: 'http://127.0.0.1:19880' },
      env: {},
      fetcher: async url => {
        if (url.endsWith('/queue')) return { ok: true, json: async () => ({ queue_running: [], queue_pending: [] }) };
        if (url.endsWith('/free')) { freeCalls++; return { ok: true, json: async () => ({}) }; }
        if (url.endsWith('/system_stats')) throw connRefusedErr();
        return { ok: true, json: async () => ({}) };
      },
    });
    const hub = new TaskHub();
    let voiceRuns = 0;
    const rm = createResourceManager({ taskHub: hub, handoffPollMs: 10, handoffTimeoutMs: 45, ...handlers });
    await rm.withGpuLease({ engine: 'comfyui', label: 'draw-then-crash' }, async () => 'img');
    await assert.rejects(
      rm.withGpuLease({ engine: 'voice', label: 'voice-after-crash', requiredFreeBytes: VOICE_VRAM_ADMISSION_BYTES }, async () => { voiceRuns++; }),
      err => err.statusCode === 409,
    );
    assert.equal(freeCalls, 1);
    assert.equal(voiceRuns, 0);
    assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_unknown');
    assert.equal(rm.snapshot().lastHandoff?.reason, 'engine_offline');
    rm.close();
  }

  // 3) Standalone cold Voice start when managed ComfyUI is dormant/offline -> succeeds WITHOUT requiring ComfyUI online!
  {
    const handlers = createEngineResourceHandlers({
      endpoints: { comfyUrl: 'http://127.0.0.1:18188', voiceUrl: 'http://127.0.0.1:19880' },
      env: {},
      fetcher: async () => { throw connRefusedErr(); },
    });
    const hub = new TaskHub();
    let voiceRuns = 0;
    const rm = createResourceManager({
      taskHub: hub,
      unloadOppositeOnColdStart: true,
      sharedComfy: () => false,
      ...handlers,
    });
    const out = await rm.withGpuLease({ engine: 'voice', label: 'cold-standalone-voice', requiredFreeBytes: VOICE_VRAM_ADMISSION_BYTES }, async () => {
      voiceRuns++;
      return 'wav-ok';
    });
    assert.equal(out, 'wav-ok');
    assert.equal(voiceRuns, 1);
    rm.close();
  }

  // 4) Optional on-demand nvidia-smi device fallback (injectable, never polled in background)
  {
    let execCount = 0;
    let fakeMiB = 128;
    const smiProbe = createNvidiaSmiProbe({
      cacheTtlMs: 0,
      execFile: (_cmd, _args, _opts, cb) => {
        execCount++;
        cb(null, `NVIDIA GeForce RTX 4070 Laptop GPU, ${fakeMiB}, 8188\n`);
      },
    });
    const handlers = createEngineResourceHandlers({
      endpoints: { comfyUrl: 'http://127.0.0.1:18188', voiceUrl: 'http://127.0.0.1:19880' },
      env: { TAVERN_SHARED_COMFY: '1' },
      fetcher: async () => { throw connRefusedErr(); },
      probeDeviceVram: smiProbe,
    });
    const hub = new TaskHub();
    let voiceRuns = 0;
    const rm = createResourceManager({ taskHub: hub, handoffPollMs: 10, handoffTimeoutMs: 40, sharedComfy: () => true, ...handlers });
    await assert.rejects(
      rm.withGpuLease({ engine: 'voice', label: 'smi-low', requiredFreeBytes: VOICE_VRAM_ADMISSION_BYTES }, async () => { voiceRuns++; }),
      err => err.statusCode === 409 && /显存/.test(err.message),
    );
    assert.equal(voiceRuns, 0);
    assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_insufficient');
    assert.equal(rm.snapshot().lastHandoff?.vram?.source, 'nvidia-smi');
    assert.ok(execCount >= 1);

    fakeMiB = 4800;
    await rm.withGpuLease({ engine: 'voice', label: 'smi-ok', requiredFreeBytes: VOICE_VRAM_ADMISSION_BYTES }, async () => { voiceRuns++; });
    assert.equal(voiceRuns, 1);
    assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_ready');
    rm.close();
  }

  // 5) Production drawing/service.mjs reverse switch (voice -> comfyui) when only 128 MiB free -> probes VRAM & blocks with 0 ComfyUI prompts!
  {
    const dir = makeTempDir('tavern-d4-reverse-');
    let promptPosts = 0;
    let probeCalls = 0;
    let voiceUnloads = 0;
    const hub = new TaskHub();
    const rm = createResourceManager({
      taskHub: hub,
      handoffPollMs: 10,
      handoffTimeoutMs: 45,
      unloadVoice: async () => { voiceUnloads++; return { status: 'unloaded' }; },
      probeComfyVram: async () => {
        probeCalls++;
        return { status: 'ready', source: 'comfyui', device: 'cuda:0', totalBytes: 8 * GiB, freeBytes: 128 * 1024 * 1024 };
      },
    });
    // Establish active voice engine first
    await rm.withGpuLease({ engine: 'voice', label: 'prev-voice', requiredFreeBytes: VOICE_VRAM_ADMISSION_BYTES }, async () => 'wav');
    const drawing = createDrawingService({
      draftDir: path.join(dir, 'drafts'),
      tasks: hub,
      resourceManager: rm,
      ensureEngine: async () => ({ ok: true }),
      publish: () => {},
      root: REPO_ROOT,
      source: dir,
      addMedia: async () => {},
      signal: new AbortController().signal,
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = async url => {
      if (String(url).includes('/prompt')) promptPosts++;
      return { ok: true, json: async () => ({}) };
    };
    try {
      const started = drawing.start({
        engine: 'anima-turbo',
        prompt: '1girl, courtyard lantern',
        width: 832,
        height: 1216,
      });
      await drawing.waitFor(started.id);
      const finalJob = drawing.status(started.id);
      assert.equal(voiceUnloads, 1, 'reverse switch must unload voice first');
      assert.ok(probeCalls >= 1, 'production drawing/service.mjs MUST trigger VRAM probe on reverse voice->comfyui switch');
      assert.equal(promptPosts, 0, 'drawing/service.mjs MUST NOT submit ComfyUI prompt when VRAM is 128 MiB');
      assert.equal(finalJob.status, 'failed');
      assert.match(finalJob.error, /显存/);
      assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_insufficient');
      assert.equal(rm.snapshot().lastHandoff?.vram?.requiredBytes, drawingVramAdmissionBytes('anima-turbo'));
    } finally {
      globalThis.fetch = origFetch;
      rm.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // 6) X02: tasks/service.mjs /api/resources/gpu/acquire commits activeEngine so subsequent drawing unloads voice & checks VRAM!
  {
    let voiceUnloads = 0, probeCalls = 0;
    const taskSvc = createTaskService({
      json: (res, code, payload) => { res.status = code; res.payload = payload; },
      publish: () => {},
      getResourceManager: () => rm,
    });
    const rm = createResourceManager({
      taskHub: taskSvc.hub,
      handoffPollMs: 10,
      handoffTimeoutMs: 40,
      unloadVoice: async () => { voiceUnloads++; return { status: 'unloaded' }; },
      probeComfyVram: async () => {
        probeCalls++;
        return { status: 'ready', source: 'comfyui', device: 'cuda:0', totalBytes: 8 * GiB, freeBytes: 5 * GiB };
      },
    });
    try {
      const res1 = { writableEnded: false, on() {}, off() {} };
      await taskSvc.handle({ method: 'POST' }, res1, new URL('http://127.0.0.1/api/resources/gpu/acquire'), { engine: 'voice' });
      assert.equal(res1.status, 200);
      assert.equal(rm.snapshot().activeEngine, 'voice', '/api/resources/gpu/acquire MUST commit activeEngine');
      const res2 = { writableEnded: false, on() {}, off() {} };
      await taskSvc.handle({ method: 'POST' }, res2, new URL('http://127.0.0.1/api/resources/gpu/release'), { id: res1.payload.id, leaseGeneration: res1.payload.leaseGeneration });
      assert.equal(res2.status, 200);
      await rm.withGpuLease({ engine: 'comfyui', label: 'after-http-voice', requiredFreeBytes: 2 * GiB }, async () => 'ok');
      assert.equal(voiceUnloads, 1, 'switching from HTTP-acquired voice to comfyui MUST unload voice');
      assert.equal(probeCalls, 1, 'switching from HTTP-acquired voice to comfyui MUST check VRAM');
    } finally {
      rm.close();
      taskSvc.close();
    }
  }
});

// ============================================================================
// D6: Manifest splits normalRestore / desktopRebuild / optionalAssetRebuild,
//     never requires build-emblem-optics.mjs for normal restore, covers desktop
//     splash/icons & modified tracked files, and verifies all package scripts
// ============================================================================

test('D6: release manifest splits restore categories, never runs build-emblem-optics.mjs on normal restore, inventories desktop assets, and validates package scripts', () => {
  const manifest = buildReleaseManifest(REPO_ROOT);
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.summary.missingDependencyCount, 0);
  assert.equal(manifest.restoreInstructions.emblemOptics, undefined, 'top-level failing emblemOptics command must be removed');
  assert.doesNotMatch(JSON.stringify(manifest.restoreInstructions.normalRestore), /node(?:\.exe)?\s+tavern-kit\/build-emblem-optics\.mjs/i);
  assert.match(manifest.restoreInstructions.optionalAssetRebuild.emblemOpticsFromVideo, /build-emblem-optics\.mjs/);
  assert.ok(manifest.recoveryClassification?.gitBaselineFiles);
  assert.ok(manifest.recoveryClassification?.localSourceDiffs);
  assert.ok(Array.isArray(manifest.modifiedTrackedFiles));

  const buildPaths = new Set(manifest.buildTools.map(b => b.path));
  for (const requiredBuildAsset of [
    'desktop-app/splash/index.html',
    'desktop-app/src-tauri/icons/icon.ico',
    'desktop-app/src-tauri/capabilities/default.json',
    'desktop-app/src-tauri/Cargo.lock',
  ]) {
    assert.ok(buildPaths.has(requiredBuildAsset), `buildTools must include ${requiredBuildAsset}`);
  }
  const opticsTool = manifest.buildTools.find(b => b.path === 'tavern-kit/build-emblem-optics.mjs');
  assert.equal(opticsTool?.optionalAuthoringTool, true);

  // Validate every script target referenced in tavern-kit/package.json exists on disk
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tavern-kit', 'package.json'), 'utf8'));
  for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
    const match = /\bnode\s+([a-zA-Z0-9._/-]+\.mjs)\b/.exec(cmd);
    if (match) {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, 'tavern-kit', match[1])), `package.json script "${name}" target missing: ${match[1]}`);
    }
  }
});

// ============================================================================
// Horizontal Behavior Tests: X03 (memory.js), X08 (speech-input.js),
//                            X12 (models.mjs voice profile tx),
//                            X13 (agy/service.mjs /select abort cleanup),
//                            X14 (agy/quota.mjs concurrent force refresh)
// ============================================================================

test('X12 + X14: voice profile mutations serialize cleanly under concurrency and report honest activated state when voice is offline', async () => {
  const dir = makeTempDir('tavern-x12-');
  const voiceMock = http.createServer((req, res) => {
    setTimeout(() => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'offline' }));
    }, 35);
  });
  await bindFixtureLoopback(voiceMock);
  const voicePort = voiceMock.address().port;
  try {
    const routes = createModelsAndProvidersRoutes({
      root: dir,
      source: dir,
      dataDir: dir,
      json: (res, status, payload) => { res.status = status; res.payload = payload; },
      voiceUrl: `http://127.0.0.1:${voicePort}`,
    });
    const fakeWav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(2048, 1)]).toString('base64');
    const r1 = {}, r2 = {};
    // Fire two concurrent adds while voice service delays 35ms and returns 503
    await Promise.all([
      routes.handle({ method: 'POST' }, r1, new URL('http://127.0.0.1/api/voice/profiles/add'), { name: '音色A', text: '测试A', audio: fakeWav, activate: true }),
      routes.handle({ method: 'POST' }, r2, new URL('http://127.0.0.1/api/voice/profiles/add'), { name: '音色B', text: '测试B', audio: fakeWav, activate: true }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r1.payload.activated, false, 'offline voice must honestly report activated=false');
    assert.equal(r2.payload.activated, false);
    const listRes = {};
    await routes.handle({ method: 'GET' }, listRes, new URL('http://127.0.0.1/api/voice/profiles'), {});
    assert.equal(listRes.payload.profiles.length, 2, 'concurrent adds must NOT clobber each other in profiles.json');
    assert.deepEqual(listRes.payload.profiles.map(p => p.name).sort(), ['音色A', '音色B']);
  } finally {
    await new Promise(r => voiceMock.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('X13: /api/agy/select always closes verification ACP session even when client aborts mid-flight', async () => {
  const dir = makeTempDir('tavern-x13-');
  const closedSessions = [];
  let resolveCreate;
  const fakeAcp = {
    alive: true,
    generation: 1,
    agentInfo: { name: 'mock' },
    createSession() {
      return new Promise(r => {
        resolveCreate = () => r({ sessionId: 'sess-verify-1', availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini' }] });
      });
    },
    async closeSession(id) { closedSessions.push(id); },
    close() {},
  };
  const svc = createAgyService({
    root: REPO_ROOT,
    source: dir,
    data: dir,
    configFile: path.join(dir, 'agy.json'),
    json: (res, status, payload) => { res.status = status; res.payload = payload; },
    client: fakeAcp,
    quota: createAgyQuotaGuard({ configFile: path.join(dir, 'agy.json'), execUsage: async () => ({ gemini: {}, thirdParty: {} }) }),
  });
  try {
    const ac = new AbortController();
    const res = { destroyed: false, writableEnded: false };
    const reqP = svc.handleHttp({ method: 'POST' }, res, new URL('http://127.0.0.1/api/agy/select'), { modelId: 'gemini-4-neon-high', effort: 'high' }, { signal: ac.signal });
    await wait(5);
    ac.abort();
    resolveCreate();
    await reqP;
    assert.deepEqual(closedSessions, ['sess-verify-1'], 'ACP verification session MUST be closed even when client aborts');
    assert.equal(res.status, undefined, 'aborted client response must not write JSON');
  } finally {
    await svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('X14: agy quota guard serializes concurrent forced refreshes without overlapping execUsage or dropping inflight', async () => {
  const dir = makeTempDir('tavern-x14-');
  let activeCalls = 0, maxActive = 0, totalCalls = 0;
  const guard = createAgyQuotaGuard({
    configFile: path.join(dir, 'agy-q.json'),
    execUsage: async () => {
      activeCalls++;
      totalCalls++;
      maxActive = Math.max(maxActive, activeCalls);
      await wait(20);
      activeCalls--;
      return { gemini: { fiveHourPct: 80, weeklyPct: 90 }, thirdParty: { fiveHourPct: 70, weeklyPct: 85 } };
    },
  });
  try {
    await Promise.all([
      guard.refresh({ force: true }),
      guard.refresh({ force: true }),
      guard.refresh({ force: true }),
    ]);
    assert.equal(maxActive, 1, 'concurrent forced refreshes MUST NOT overlap execUsage');
    assert.equal(totalCalls, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('X08: speech-input discards late STT transcription after window blur so composer is never polluted', async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevMR = globalThis.MediaRecorder;
  const prevFetch = globalThis.fetch;

  const winTarget = new EventTarget();
  const docTarget = new EventTarget();
  const inserted = [];
  let resolveFetch;
  let fetchAborted = false;

  globalThis.window = {
    addEventListener: winTarget.addEventListener.bind(winTarget),
    dispatchEvent: winTarget.dispatchEvent.bind(winTarget),
  };
  globalThis.document = {
    hidden: false,
    hasFocus: () => true,
    addEventListener: docTarget.addEventListener.bind(docTarget),
    dispatchEvent: docTarget.dispatchEvent.bind(docTarget),
    createElement(tag) {
      const el = makeFakeElement(tag);
      if (tag === 'div') {
        el._bySelector = {
          '.cw-speech-input-row': makeFakeElement('div'),
          '.cw-speech-continuous': makeFakeElement('input'),
        };
      }
      return el;
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        async getUserMedia() {
          return {
            getAudioTracks: () => [{ addEventListener() {} }],
            getTracks: () => [{ stop() {} }],
          };
        },
      },
    },
  });
  globalThis.MediaRecorder = class {
    constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => this.onstop?.());
    }
  };
  globalThis.fetch = (_url, opts) => new Promise((resolve, reject) => {
    opts?.signal?.addEventListener('abort', () => {
      fetchAborted = true;
      reject(Object.assign(Error('aborted'), { name: 'AbortError' }));
    }, { once: true });
    resolveFetch = () => resolve({ ok: true, json: async () => ({ text: '迟到的错误转写' }) });
  });

  try {
    const { setupSpeechInput } = await import('../../../extensions/courtyard-workspace/speech-input.js');
    const host = makeFakeElement('div');
    const api = setupSpeechInput({
      container: host,
      button: (label) => {
        const b = makeFakeElement('button');
        const span = makeFakeElement('span');
        span.textContent = label;
        b._bySelector = { span };
        return b;
      },
      onStatus: () => {},
      getSttEndpoint: () => 'http://127.0.0.1:9999/stt',
      insertIntoComposer: text => inserted.push(text),
    });
    api.startRecording();
    await wait(10);
    // Normal release starts STT upload
    api.stopRecording();
    await wait(10);
    // Window blurs while STT fetch is in flight -> MUST abort fetch and discard late text!
    winTarget.dispatchEvent(new Event('blur'));
    resolveFetch?.();
    await wait(15);
    assert.equal(fetchAborted, true, 'blur must abort in-flight STT HTTP fetch');
    assert.deepEqual(inserted, [], 'discarded STT transcription must NEVER enter composer');
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    globalThis.MediaRecorder = prevMR;
    globalThis.fetch = prevFetch;
  }
});

test('X03 + X05: memory.js guards stale scope history responses and codex-panel.js ignores out-of-order seq & false DeepSeek success toasts', async () => {
  // 1) X03: memory.js stale /api/memory/history response from Scope A MUST NOT overwrite Scope B's history
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevOption = globalThis.Option;
  const prevIO = globalThis.IntersectionObserver;
  const prevSetTimeout = globalThis.setTimeout;
  const trackedTimers = [];
  globalThis.setTimeout = (fn, ms, ...args) => {
    const id = prevSetTimeout(fn, ms, ...args);
    trackedTimers.push(id);
    return id;
  };
  const toastrCalls = { success: [], error: [] };
  const docTarget = new EventTarget();
  let currentScope = '["web","a.png","","chat-1"]';
  let resolveSlowHistoryA;
  const historyCalls = [];
  const memMockBridge = async route => {
    if (route.startsWith('/api/memory?scope=')) {
      const s = decodeURIComponent(route.split('scope=')[1]);
      return { revision: s.includes('chat-1') ? 1 : 2, facts: [{ id: 'f-' + s, text: 'fact for ' + s }] };
    }
    if (route.startsWith('/api/memory/history?scope=')) {
      const s = decodeURIComponent(route.split('scope=')[1]);
      historyCalls.push(s);
      if (s.includes('chat-1')) {
        await new Promise(r => { resolveSlowHistoryA = r; });
        return { versions: [{ revision: 101, updated: Date.now(), facts: [{ text: 'STALE A' }] }] };
      }
      return { versions: [{ revision: 202, updated: Date.now(), facts: [{ text: 'FRESH B' }] }] };
    }
    return {};
  };

  globalThis.Option = function Option(text, value) { return { text, value, tagName: 'OPTION' }; };
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
  globalThis.window = {
    toastr: {
      success: m => toastrCalls.success.push(m),
      error: m => toastrCalls.error.push(m),
      warning() {},
      info() {},
    },
    addEventListener() {},
  };
  globalThis.document = {
    activeElement: null,
    addEventListener: docTarget.addEventListener.bind(docTarget),
    dispatchEvent: docTarget.dispatchEvent.bind(docTarget),
    createElement(tag) {
      const el = makeFakeElement(tag);
      if (tag === 'section') {
        const rows = makeFakeElement('div');
        const srcSel = makeFakeElement('select');
        const ta = makeFakeElement('textarea');
        const st = makeFakeElement('p');
        const histDet = makeFakeElement('details');
        const histList = makeFakeElement('ul');
        const acts = makeFakeElement('div');
        const dsStatus = makeFakeElement('p');
        const dsInput = makeFakeElement('input');
        const dsToggle = makeFakeElement('button');
        const dsSave = makeFakeElement('button');
        const dsBal = makeFakeElement('button');
        const dsChip = makeFakeElement('button');
        dsChip.dataset.model = 'deepseek-v4-pro';
        el._bySelector = {
          '.cw-memory-rows': rows,
          '.cw-memory-source-select': srcSel,
          textarea: ta,
          '[role=status]': st,
          '.cw-memory-history': histDet,
          '.cw-memory-history-list': histList,
          '.cw-memory-actions': acts,
          '.cw-ds-status': dsStatus,
          '.cw-ds-key-input': dsInput,
          '.cw-ds-toggle-vis': dsToggle,
          '.cw-ds-save-btn': dsSave,
          '.cw-ds-balance-btn': dsBal,
        };
        el._bySelectorAll = {
          'button,textarea,select': [],
          '.cw-ds-model-chip': [dsChip],
        };
      }
      return el;
    },
  };
  globalThis.__x03Test = {
    bridge: memMockBridge,
    ctx: {
      eventSource: { on() {} },
      eventTypes: { CHAT_CHANGED: 'chat_changed' },
      setExtensionPrompt() {},
    },
  };

  try {
    const rawMem = fs.readFileSync(path.join(EXT_DIR, 'memory.js'), 'utf8')
      .replace("import { getContext } from '/scripts/extensions.js';", 'const getContext = () => globalThis.__x03Test.ctx;')
      .replace("import { bridge, subscribe } from './bridge-client.js';", 'const bridge = (...a) => globalThis.__x03Test.bridge(...a); const subscribe = () => () => {};')
      .replace("import { captureOrigin } from './media-results.js';", 'const captureOrigin = () => ({ chatId: "chat-1", avatar: "a.png", groupId: "" });');
    const memMod = await import('data:text/javascript;base64,' + Buffer.from(rawMem + `\n//${++dynamicModSeq}`).toString('base64'));
    const editor = memMod.createMemoryEditor({
      button: (label, _icon, onClick) => {
        const b = makeFakeElement('button');
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      },
      scope: () => currentScope,
      sources: () => [],
      locate: () => {},
    });
    const loadA = editor.load(true);
    await wait(10);
    // Switch to Scope B while Scope A history is still pending!
    currentScope = '["web","b.png","","chat-2"]';
    await editor.load(true);
    // Now resolve stale Scope A history!
    resolveSlowHistoryA();
    await loadA;
    await wait(5);
    const histItems = editor.root._bySelector['.cw-memory-history-list'].children;
    assert.equal(histItems.length, 1);
    assert.match(histItems[0].children[0].textContent, /#202/, 'stale Scope A history (#101) MUST NOT overwrite Scope B history (#202)');

    // 2) X05: codex-panel.js ignores out-of-order seq snapshots & does NOT show success toast when onSelectModel returns { ok: false, superseded: true }
    let sseCallback = null;
    globalThis.__x05Test = {
      bridge: async () => ({ configured: true, masked: 'sk-12...34' }),
      subscribe: (_topic, fn) => { sseCallback = fn; return () => {}; },
    };
    const rawCodex = fs.readFileSync(path.join(EXT_DIR, 'codex-panel.js'), 'utf8')
      .replace("import { getContext } from '/scripts/extensions.js';", 'const getContext = () => ({});')
      .replace("import { SECRET_KEYS, readSecretState, writeSecret } from '/scripts/secrets.js';", 'const SECRET_KEYS = {}; const readSecretState = async () => {}; const writeSecret = async () => "";')
      .replace("import { bridge, subscribe } from './bridge-client.js';", 'const bridge = (...a) => globalThis.__x05Test.bridge(...a); const subscribe = (...a) => globalThis.__x05Test.subscribe(...a);')
      .replace("import { openExternalUrl } from './desktop-shell.js';", 'const openExternalUrl = async () => {};')
      .replace("import { cwConfirm } from './modal.js';", 'const cwConfirm = async () => true;')
      .replace("import {mountLocalQuotaReference} from './quota-reference-file.js';", "import {mountLocalQuotaReference} from "+JSON.stringify(pathToFileURL(path.join(EXT_DIR,'quota-reference-file.js')).href)+';');
    const codexMod = await import('data:text/javascript;base64,' + Buffer.from(rawCodex + `\n//${++dynamicModSeq}`).toString('base64'));
    const observed = [];
    codexMod.onCodexQuotaChange(s => observed.push(s.seq));
    sseCallback({ seq: 5, codex: { fiveHourPct: 90 } });
    sseCallback({ seq: 3, codex: { fiveHourPct: 10 } }); // stale lower seq MUST be ignored!
    sseCallback({ seq: 6, codex: { fiveHourPct: 85 } });
    assert.deepEqual(observed, [5, 6], 'out-of-order Codex quota snapshot with lower seq MUST be ignored');

    const host = makeFakeElement('div');
    const dsCard = codexMod.mountDeepSeekCard(host, {
      onSelectModel: async () => ({ ok: false, superseded: true }),
    });
    const chip = dsCard._bySelectorAll['.cw-ds-model-chip'][0];
    chip.dispatchEvent({ type: 'click' });
    await wait(10);
    assert.equal(toastrCalls.success.length, 0, 'superseded/failed DeepSeek switch MUST NOT show success toast');
  } finally {
    for (const id of trackedTimers) clearTimeout(id);
    globalThis.setTimeout = prevSetTimeout;
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.Option = prevOption;
    globalThis.IntersectionObserver = prevIO;
    delete globalThis.__x03Test;
    delete globalThis.__x05Test;
  }
});
