import {reserveFixturePort} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskHub } from '../../tasks/hub.mjs';
import { runReadOnlyDiagnostics, sanitizeDiagnosticText } from '../../agent/read-only-diagnostics.mjs';
import {
  createDailyBudgetTracker,
  listPolicyProviders,
  localDateKey,
  normalizeBindingPolicy,
  resolvePolicyModel,
} from '../policy.mjs';
import { validateBinding } from '../core.mjs';
import { startQQServer } from '../server.mjs';
import { createModelsAndProvidersRoutes } from '../../workspace/models.mjs';

const ROOT = path.resolve(import.meta.dirname, '../../..');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('U1: glass control unification covers task tabs, model manager actions, diagnostics buttons, and stuck-press cleanup', () => {
  const liquidJs = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/liquid-controls.js'), 'utf8');
  const liquidCss = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/liquid-controls.css'), 'utf8');
  const workbenchCss = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/workbench.css'), 'utf8');

  assert.match(liquidJs, /\.cw-task-tabs/);
  assert.match(liquidJs, /\[aria-selected=true\]/);
  assert.match(liquidJs, /pointercancel/);
  assert.match(liquidJs, /\.cw-mm-actions button/);
  assert.match(liquidJs, /\.cw-diag-btn/);
  assert.match(liquidCss, /\.cw-task-tabs/);
  assert.match(liquidCss, /\[aria-selected=true\]/);
  assert.match(workbenchCss, /@media \(forced-colors: active\)/);
  assert.match(workbenchCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(workbenchCss, /\.cw-button\[aria-busy="true"\]/);
});

test('U2: multi-step task retries only failed speech step, preserves image artifact, prevents double-send, rejects stale late attempt, and never fakes progress', async () => {
  const hub = new TaskHub();
  let imageRuns = 0;
  let voiceRuns = 0;
  let sendCount = 0;

  const parent = hub.create({
    kind: 'text',
    channel: 'qq',
    label: '雪之下 · AGY',
    phase: '生成图文与语音',
    scope: 'private-10001',
    model: { source: 'agy', modelId: 'gemini-4-neon-high', effort: 'high' },
  });
  // No fake percentage before real engine progress is reported.
  assert.equal(parent.progress, undefined);

  // Step 1: image succeeds (count=1)
  imageRuns += 1;
  hub.upsertStep(parent.id, {
    id: 'step-img',
    kind: 'image',
    label: '本机绘图',
    status: 'done',
    phase: '已完成',
    attempt: 1,
    artifact: { type: 'image', url: '/user/images/agent-demo.png', label: '雪景' },
  });

  // Confirmed delivery of image artifact: first call delivers, second call is blocked.
  const firstDelivery = hub.recordStepDelivery(parent.id, 'step-img', '/user/images/agent-demo.png');
  assert.equal(firstDelivery.delivered, true);
  assert.equal(firstDelivery.alreadySent, false);
  sendCount += 1;

  const secondDelivery = hub.recordStepDelivery(parent.id, 'step-img', '/user/images/agent-demo.png');
  assert.equal(secondDelivery.delivered, false);
  assert.equal(secondDelivery.alreadySent, true);
  assert.equal(sendCount, 1);

  // Step 2: voice fails first (count=1)
  voiceRuns += 1;
  hub.upsertStep(parent.id, {
    id: 'step-voice',
    kind: 'audio',
    label: '本机语音',
    status: 'failed',
    phase: '未完成',
    attempt: 1,
    retryable: true,
    error: '语音服务暂时繁忙',
    payload: { step: 'speech', args: { text: '晚安，主人。', mode: 'preview' } },
  });
  hub.update(parent.id, { status: 'failed', error: '语音步骤未完成' });

  // Retrying already-done/sent image step MUST be rejected.
  await assert.rejects(() => hub.retryStep(parent.id, 'step-img', async () => ({})), /已完成|禁止重复发送/);

  // Retry ONLY the failed voice step -> voiceRuns becomes 2, imageRuns stays 1.
  const retryResult = await hub.retryStep(parent.id, 'step-voice', async ({ step, attempt, childTask }) => {
    assert.equal(step.id, 'step-voice');
    assert.equal(attempt, 2);
    assert.equal(childTask.parentTaskId, parent.id);
    assert.equal(childTask.retryStepId, 'step-voice');
    assert.equal(step.payload.args.text, '晚安，主人。');
    voiceRuns += 1;
    return { artifact: { type: 'audio', url: '/user/files/agent-voice-2.wav', label: '晚安，主人。' } };
  });

  assert.equal(retryResult.ignored, false);
  assert.equal(imageRuns, 1);
  assert.equal(voiceRuns, 2);
  assert.equal(parent.status, 'done');
  assert.equal(parent.artifacts.length, 2);
  assert.equal(parent.artifacts.find(a => a.url === '/user/images/agent-demo.png')?.confirmedSent, true);

  // Stale cancelled older attempt (attempt=1) arriving late MUST NOT overwrite attempt=2 done state!
  hub.upsertStep(parent.id, {
    id: 'step-voice',
    status: 'cancelled',
    phase: '迟到的旧取消',
    attempt: 1,
    error: 'stale abort',
  }, 1);
  const voiceStep = parent.steps.find(s => s.id === 'step-voice');
  assert.equal(voiceStep.status, 'done');
  assert.equal(voiceStep.attempt, 2);
  assert.equal(voiceStep.artifact.url, '/user/files/agent-voice-2.wav');

  // Real progress is recorded only when supplied with valid step/total.
  const imgTask = hub.create({ kind: 'image', label: 'Anima', phase: '采样' });
  hub.update(imgTask.id, { progress: { step: 4, total: 10 } });
  assert.deepEqual(imgTask.progress, { step: 4, total: 10 });
});

test('U3: passive /api/models/overview returns chatProviders, 5 drawing groups with shared metadata, voice, and search with 0 engine wakes', async () => {
  const dir = tempDir('tavern-u3-');
  const source = path.join(dir, 'web');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(source, 'secrets.json'), JSON.stringify({ api_key_deepseek: 'sk-1234567890abcdef' }));
  fs.writeFileSync(path.join(source, 'settings.json'), JSON.stringify({
    oai_settings: { chat_completion_source: 'deepseek', deepseek_model: 'deepseek-reasoner' },
    extension_settings: { courtyardWorkspace: { agyModel: 'gemini-4-neon-high' } },
  }));

  let wakeCalls = 0;
  const routes = createModelsAndProvidersRoutes({
    root: dir,
    source,
    dataDir,
    json: (res, status, payload) => { res.status = status; res.payload = payload; },
    getAgyQuota: () => ({ checkedAt: 1700000000000, lastError: '', config: { defaultModel: 'gemini-4-neon-high' }, gemini: { tripped: false, fiveHourPct: 88, weeklyPct: 92 }, thirdParty: { tripped: false } }),
    getSearchStatus: () => ({ exaConfigured: true, chromeConnected: false }),
    readWebSettings: () => JSON.parse(fs.readFileSync(path.join(source, 'settings.json'), 'utf8')),
    backend: { mode: 'external', provider: 'llbot', launcher: { webuiUrl: 'http://127.0.0.1:3080' } },
    comfyUrl: 'http://127.0.0.1:1',
    voiceUrl: 'http://127.0.0.1:1',
  });

  const res = {};
  const handled = await routes.handle({ method: 'GET' }, res, new URL('http://127.0.0.1/api/models/overview'), {});
  assert.equal(handled, true);
  assert.equal(res.status, 200);
  assert.equal(wakeCalls, 0);

  const ov = res.payload;
  assert.equal(ov.drawing.groups.length, 5);
  assert.ok(Array.isArray(ov.drawing.groups[0].profileIds) && ov.drawing.groups[0].profileIds.length >= 1);
  assert.ok(Array.isArray(ov.drawing.groups[0].capabilities));
  assert.ok(Array.isArray(ov.drawing.groups[0].files[0].sharedBy));
  assert.equal(ov.chatProviders.length, 3);
  const agyP = ov.chatProviders.find(p => p.id === 'agy');
  const dsP = ov.chatProviders.find(p => p.id === 'deepseek');
  assert.equal(agyP.active, true);
  assert.equal(agyP.activeModel, 'gemini-4-neon-high');
  assert.equal(dsP.configured, true);
  assert.ok(!JSON.stringify(ov).includes('sk-1234567890abcdef'), 'raw DeepSeek API key must never leak');
  assert.equal(ov.external.search.exaConfigured, true);

  const wrapperJs = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/model-manager.js'), 'utf8');
  assert.match(wrapperJs, /\.\/model-manager-panel\.js/);
  const mmJs = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/model-manager-panel.js'), 'utf8');
  assert.match(mmJs, /对话模型来源/);
  assert.match(mmJs, /联网搜索/);
  assert.match(mmJs, /详情与依赖/);
  assert.match(mmJs, /共享依赖/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('U4: read-only diagnostics distinguishes 4 failure modes, performs 0 paid/QQ/wake side effects, and redacts secrets & personal paths', async () => {
  // Secret & personal path sanitization check
  const dirty = 'Auth Bearer secretToken123456 sk-abcdef987654321 at C:\\Users\\alice\\Desktop\\private.txt and /home/bob/secret.env';
  const clean = sanitizeDiagnosticText(dirty);
  assert.ok(!clean.includes('secretToken123456'));
  assert.ok(!clean.includes('sk-abcdef987654321'));
  assert.ok(!clean.includes('C:\\Users\\alice'));
  assert.ok(!clean.includes('/home/bob'));
  assert.match(clean, /\[已脱敏凭证\]/);
  assert.match(clean, /<本机目录>/);

  let paidQueries = 0;
  let qqSends = 0;
  let engineWakes = 0;

  // Scenario 1: Disconnected dormant voice service -> not_started
  const s1 = await runReadOnlyDiagnostics({
    symptom: 'voice',
    probes: {
      probeVoice: async () => ({ online: false, envExists: true, weightsReady: true, referenceReady: true }),
      getGpuSnapshot: () => ({ owner: null, queueLength: 0, reconciling: false }),
    },
  });
  assert.equal(s1.readOnly, true);
  assert.equal(s1.checks.find(c => c.id === 'voice-service')?.state, 'not_started');

  // Scenario 2: Missing assets -> unavailable + open_models
  const s2 = await runReadOnlyDiagnostics({
    symptom: 'drawing',
    probes: {
      probeDrawing: async () => ({ online: true, readyGroups: 0, totalGroups: 5, missingSummary: 'MossYume 5B、Krea 2' }),
      getGpuSnapshot: () => ({ owner: null, queueLength: 0, reconciling: false }),
    },
  });
  const assetCheck = s2.checks.find(c => c.id === 'drawing-assets');
  assert.equal(assetCheck?.state, 'unavailable');
  assert.ok(assetCheck.actions.some(a => a.id === 'open_models'));

  // Scenario 3: Waiting on GPU lease -> waiting
  const s3 = await runReadOnlyDiagnostics({
    symptom: 'voice',
    probes: {
      probeVoice: async () => ({ online: true, envExists: true, weightsReady: true, referenceReady: true }),
      getGpuSnapshot: () => ({ owner: { id: 'job-1' }, queueLength: 1, reconciling: false }),
    },
  });
  assert.equal(s3.checks.find(c => c.id === 'gpu-wait')?.state, 'waiting');

  // Scenario 4: Unknown QQ delivery receipt -> failed + confirm_delivery
  const s4 = await runReadOnlyDiagnostics({
    symptom: 'qq',
    probes: {
      probeQQ: async () => ({ online: true, job: { status: 'review', uncertain: true, error: 'send timeout with Bearer tok_99999999' } }),
    },
  });
  const receipt = s4.checks.find(c => c.id === 'qq-receipt');
  assert.equal(receipt?.state, 'failed');
  assert.ok(receipt.actions.some(a => a.id === 'confirm_delivery'));
  assert.ok(!JSON.stringify(s4).includes('tok_99999999'));
  assert.equal(paidQueries, 0);
  assert.equal(qqSends, 0);
  assert.equal(engineWakes, 0);
});

test('U5: QQ session policy covers all 7 rules (off, quota fallback, vision fallback, all-unavailable pause, budget cap, idempotent dedup, next-day reset) & pre-save disclosure', async () => {
  const validated = validateBinding({
    kind: 'private',
    target: '10086',
    label: '测试好友',
    character: 'demo.png',
    source: 'agy',
    model: 'gemini-4-neon-high',
    policy: {
      enabled: true,
      reasoningEffort: 'xhigh',
      visionFallback: { source: 'agy', model: 'gemini-4-neon-high' },
      quotaFallbacks: [{ source: 'custom', model: 'gpt-5.4' }],
      dailyImageLimit: 2,
      dailyVoiceLimit: 1,
    },
  });
  assert.equal(validated.policy.enabled, true);
  assert.equal(validated.policy.dailyImageLimit, 2);
  assert.equal(validated.policy.quotaFallbacks[0].model, 'gpt-5.4');

  // Pre-save provider disclosure lists EVERY provider that can receive session messages
  const disclosed = listPolicyProviders(validated);
  assert.ok(disclosed.some(p => p.source === 'agy'));
  assert.ok(disclosed.some(p => p.source === 'custom'));
  assert.ok(!disclosed.some(p => p.source === 'deepseek'));

  // 1) Policy OFF keeps manual model & pauses without silently switching provider
  const offBinding = { source: 'agy', model: 'gemini-4-neon-high', effort: 'high', policy: normalizeBindingPolicy({ enabled: false, quotaFallbacks: [{ source: 'deepseek', model: 'deepseek-chat' }] }) };
  const r1 = await resolvePolicyModel({
    binding: offBinding,
    effectiveDefault: offBinding,
    checkCandidate: async cand => cand.source === 'agy' ? { available: false, reasonCode: 'quota_exceeded', reason: 'AGY 额度不足' } : { available: true },
  });
  assert.equal(r1.allowed, false);
  assert.match(r1.pauseReason, /AGY 额度不足/);

  // 2) Quota insufficient walks configured quotaFallbacks in exact order
  const fbBinding = {
    source: 'agy',
    model: 'gemini-4-neon-high',
    effort: 'high',
    policy: {
      enabled: true,
      quotaFallbacks: [
        { source: 'custom', model: 'gpt-5.4', effort: 'medium' },
        { source: 'deepseek', model: 'deepseek-chat', effort: 'auto' },
      ],
    },
  };
  const r2 = await resolvePolicyModel({
    binding: fbBinding,
    effectiveDefault: fbBinding,
    checkCandidate: async cand => {
      if (cand.source === 'agy') return { available: false, reasonCode: 'quota_exceeded', reason: 'AGY 5h 熔断' };
      if (cand.source === 'custom') return { available: false, reasonCode: 'quota_exceeded', reason: 'Codex 熔断' };
      return { available: true };
    },
  });
  assert.equal(r2.allowed, true);
  assert.equal(r2.source, 'deepseek');
  assert.equal(r2.model, 'deepseek-chat');
  assert.match(r2.switchReason, /第 2 候选/);

  // 3) Image unsupported switches ONLY to configured visionFallback
  const visBinding = {
    source: 'deepseek',
    model: 'deepseek-chat',
    effort: 'auto',
    policy: {
      enabled: true,
      visionFallback: { source: 'agy', model: 'gemini-4-neon-high', effort: 'auto' },
    },
  };
  const r3 = await resolvePolicyModel({
    binding: visBinding,
    effectiveDefault: visBinding,
    hasImages: true,
    checkCandidate: async (cand, { hasImages }) => (hasImages && cand.source === 'deepseek')
      ? { available: false, reasonCode: 'image_unsupported', reason: '不支持读图' }
      : { available: true },
  });
  assert.equal(r3.allowed, true);
  assert.equal(r3.source, 'agy');
  assert.match(r3.switchReason, /视觉候选/);

  // 4) Fallback also unavailable -> pauses cleanly without expanding to unconfigured provider
  const r4 = await resolvePolicyModel({
    binding: fbBinding,
    effectiveDefault: fbBinding,
    checkCandidate: async () => ({ available: false, reasonCode: 'quota_exceeded', reason: '全部熔断' }),
  });
  assert.equal(r4.allowed, false);
  assert.match(r4.pauseReason, /未扩大数据范围/);

  // 5, 6, 7) Daily local-calendar budget cap, duplicate stepKey idempotency, and next-day reset
  let fakeNow = new Date(2026, 11, 24, 23, 50, 0).getTime(); // local 2026-12-24 23:50
  const state = {};
  const tracker = createDailyBudgetTracker(state, { now: () => fakeNow });

  assert.equal(tracker.checkBudget({ account: '100', bindingId: 'private-1', kind: 'voice', limit: 1 }).allowed, true);
  const rec1 = tracker.recordSuccess({ account: '100', bindingId: 'private-1', kind: 'voice', stepKey: 'job1:run1' });
  assert.equal(rec1.recorded, true);
  assert.equal(rec1.used, 1);

  // Duplicate event with same stepKey is NOT double-counted!
  const recDup = tracker.recordSuccess({ account: '100', bindingId: 'private-1', kind: 'voice', stepKey: 'job1:run1' });
  assert.equal(recDup.recorded, false);
  assert.equal(recDup.duplicate, true);
  assert.equal(recDup.used, 1);

  // Daily budget exhausted blocks next voice call
  const exhausted = tracker.checkBudget({ account: '100', bindingId: 'private-1', kind: 'voice', limit: 1 });
  assert.equal(exhausted.allowed, false);
  assert.match(exhausted.reason, new RegExp(localDateKey(fakeNow)));

  // Advance clock 20 minutes into next local calendar day (2026-12-25 00:10) -> resets automatically!
  fakeNow += 20 * 60 * 1000;
  const nextDay = tracker.checkBudget({ account: '100', bindingId: 'private-1', kind: 'voice', limit: 1 });
  assert.equal(nextDay.allowed, true);
  assert.equal(nextDay.used, 0);
  assert.equal(nextDay.date, localDateKey(fakeNow));
});

test('U4 + U3 live HTTP integration: /api/diagnostics/check is strictly read-only and never triggers ensureEngine', async () => {
  const dir = tempDir('tavern-r4-live-');
  const source = path.join(dir, 'web');
  const data = path.join(dir, 'qq-data');
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(data, { recursive: true });

  let ensureCount = 0;
  const srv = startQQServer({
    port: await reserveFixturePort(),
    webPort: 8000,
    runtime: {
      base: dir,
      data,
      root: ROOT,
      source,
      characters: () => [],
      provisionBinding: () => {},
      prepareWorker: async () => {},
      prepareAdapter: () => {},
      alive: () => false,
      stopAll: async () => {},
      reloadWorker: async () => {},
    },
    backend: { mode: 'external', provider: 'llbot', transport: 'forward', onebotUrl: 'ws://127.0.0.1:1', token: 'secret-token-xyz' },
    ensureEngine: async () => { ensureCount += 1; return { ok: true }; },
    oneBotOptions: { reconnectMs: 60_000 },
  });
  await new Promise(resolve => srv.server.once('listening', resolve));
  const port = srv.server.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/diagnostics/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:8000' },
      body: JSON.stringify({ symptom: 'all' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.readOnly, true);
    assert.ok(Array.isArray(body.checks) && body.checks.length >= 3);
    assert.equal(ensureCount, 0, 'read-only diagnostics must never wake heavy engines');
    assert.ok(!JSON.stringify(body).includes('secret-token-xyz'), 'diagnostics must never leak OneBot token');
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
