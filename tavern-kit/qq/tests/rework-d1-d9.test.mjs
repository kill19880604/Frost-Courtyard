import {bindFixtureLoopback,reserveFixturePort} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { buffer } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { startQQServer } from '../server.mjs';
import { bindingId } from '../core.mjs';
import { providerDisplayName } from '../policy.mjs';
import { TaskHub } from '../../tasks/hub.mjs';
import { createResourceManager } from '../../core/resource-manager.mjs';
import { buildComparisonPlan, createDrawingComparisonService } from '../../drawing/comparison.mjs';
import { analyzeProjectDependencies, buildReleaseManifest } from '../../release-manifest.mjs';
import { resolveCharacterConfig as backendResolveCharacterConfig } from '../../workspace/character-presets.mjs';
import { resolveCharacterConfig as frontendResolveCharacterConfig, createCharacterConfigApplier } from '../../../extensions/courtyard-workspace/character-config.js';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function until(read, predicate, timeoutMs = 8000, stepMs = 20) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (predicate(last)) return last;
    await wait(stepMs);
  }
  throw new Error(`Timed out waiting for condition; last=${JSON.stringify(last)}`);
}

async function createQQIntegrationEnv(t, { receiptDelayMs = 0, existingDir = null, agyAllowed = true, codexTripped = false, hasDeepSeek = true } = {}) {
  const base = existingDir || makeTempDir('tavern-d1-');
  const storeDir = path.join(base, 'store');
  fs.mkdirSync(storeDir, { recursive: true });
  const settingsPath = path.join(base, 'settings.json');
  if (!fs.existsSync(settingsPath)) {
    fs.writeFileSync(settingsPath, JSON.stringify({
      oai_settings: { chat_completion_source: 'custom', custom_model: 'gpt-inherited', deepseek_model: 'deepseek-v4-pro' },
      extension_settings: { courtyardWorkspace: {} },
    }));
  }

  const mock = http.createServer();
  const sockets = new WebSocketServer({ server: mock });
  const outgoing = [];
  let wsClient = null;
  const sendControl = { dropNextReceipt: false };
  sockets.on('connection', socket => {
    wsClient = socket;
    socket.on('message', raw => {
      const { action, params, echo } = JSON.parse(raw);
      if (action.startsWith('send_')) {
        outgoing.push({ action, params });
        if (sendControl.dropNextReceipt) {
          sendControl.dropNextReceipt = false;
          return; // Simulate timeout / unknown delivery receipt -> status becomes 'review' with inFlight!
        }
      }
      const data = action === 'get_login_info' ? { user_id: '10001' } : { message_id: String(outgoing.length) };
      const reply = () => {
        if (socket.readyState === 1) socket.send(JSON.stringify({ echo, status: 'ok', data }));
      };
      if (receiptDelayMs > 0 && action.startsWith('send_')) setTimeout(reply, receiptDelayMs);
      else reply();
    });
  });
  await bindFixtureLoopback(mock);

  const acpCalls = [];
  let agyQuotaAllowed = agyAllowed;
  let codexFused = codexTripped;
  let deepSeekConfigured = hasDeepSeek;
  let sessionSeq = 0;

  const fakeAcp = {
    generation: 1,
    alive: true,
    agentInfo: { name: 'MockACP' },
    async createSession(opts) {
      const id = `acp-${++sessionSeq}`;
      acpCalls.push({ op: 'createSession', id, modelId: opts.modelId, effort: opts.thoughtLevel });
      return { sessionId: id, availableModels: [{ modelId: opts.modelId || 'gemini-4-neon-high', name: 'Mock' }] };
    },
    async setModel(id, modelId, effort) {
      acpCalls.push({ op: 'setModel', id, modelId, effort });
    },
    async prompt(id, blocks) {
      const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n');
      acpCalls.push({ op: 'prompt', id, text });
      return { stopReason:'end_turn', text: `AGY回复(${id})`, usage: { used: 200 } };
    },
    async closeSession(id) { acpCalls.push({ op: 'closeSession', id }); },
    close() { this.alive = false; },
  };
  const fakeQuota = {
    config: { defaultModel: 'gemini-4-neon-high', groupEnabled: true },
    async refresh() {},
    evaluate(modelId) {
      return agyQuotaAllowed
        ? { allowed: true, modelId, summary: '正常' }
        : { allowed: false, modelId, summary: 'AGY 额度不足（模拟）' };
    },
    snapshot() { return { gemini: { tripped: !agyQuotaAllowed }, thirdParty: { tripped: !agyQuotaAllowed } }; },
    updateConfig(patch) { Object.assign(this.config, patch || {}); return this.snapshot(); },
  };

  let workerAlive = true;
  const workerAuths = [];
  const runtime = {
    base,
    data: base,
    root: REPO_ROOT,
    source: base,
    characters: () => [{ file: 'role.png', name: '测试角色' }],
    provisionBinding: () => {},
    prepareAdapter: () => {},
    prepareWorker: async () => { workerAlive = true; },
    alive: name => (name === 'worker-browser' ? workerAlive : true),
    authorizeWorker: b => { workerAuths.push({ source: b.source, model: b.model, effort: b.effort, webSearch: b.webSearch, imageMode: b.imageMode, voiceMode: b.voiceMode }); },
    releaseWorker: () => {},
    stopAll: async () => {},
    reloadWorker: async () => {},
  };

  const coordinator = startQQServer({
    runtime,
    port: await reserveFixturePort(),
    backend: { mode: 'external', onebotUrl: `ws://127.0.0.1:${mock.address().port}/` },
    workspaceFile: path.join(base, 'workspace.json'),
    oneBotOptions: { retryMs: 20, timeoutMs: 700 },
    monitorMs: 20,
    sendPacing: false,
    agyOptions: { client: fakeAcp, quota: fakeQuota },
  });
  const close = async ({ removeDir = true } = {}) => {
    await coordinator.close();
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    mock.closeAllConnections?.();
    await new Promise(r => mock.close(r));
    if (removeDir) fs.rmSync(base, { recursive: true, force: true });
  };
  if (t && !existingDir) t.after(async () => { await close({ removeDir: true }).catch(() => {}); });
  await once(coordinator.server, 'listening');
  const port = coordinator.server.address().port;

  const call = async (urlPath, body, origin = 'http://127.0.0.1:8000', method = body === undefined ? 'GET' : 'POST') => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: { Origin: origin, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    });
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
    const [res] = await once(req, 'response');
    const raw = (await buffer(res)).toString('utf8');
    return { status: res.statusCode, json: raw ? JSON.parse(raw) : null };
  };
  const getState = async () => (await call('/api/state')).json;
  const setPref = async (urlPath, body) => {
    const s = await getState();
    const res = await call(urlPath, { ...body, account: s.preferenceAccount || s.account, revision: s.revision });
    assert.equal(res.status, 200, `${urlPath} failed: ${JSON.stringify(res.json)}`);
    return res.json;
  };
  if (hasDeepSeek) {
    fs.writeFileSync(path.join(base, 'secrets.json'), JSON.stringify({ api_key_deepseek: 'sk-test-isolated-key' }));
  }
  if (codexTripped) {
    await call('/api/codex/fuse', { manualFuse: true });
  }

  // Mark worker heartbeat online & connect OneBot
  await call('/worker/heartbeat', {}, 'http://127.0.0.1:8001');
  await until(getState, s => s.online && s.account === '10001');

  let msgSeq = 5000;
  const inject = ({ type = 'private', target = '20001', text = '你好', messageId = null } = {}) => {
    const mid = messageId ?? ++msgSeq;
    wsClient.send(JSON.stringify({
      post_type: 'message',
      message_type: type,
      self_id: 10001,
      user_id: Number(target),
      group_id: type === 'group' ? Number(target) : undefined,
      message_id: mid,
      raw_message: text,
      message: [{ type: 'text', data: { text } }],
      sender: { user_id: Number(target), nickname: '测试好友' },
    }));
    return mid;
  };

  return {
    base, storeDir, outgoing, acpCalls, workerAuths, sendControl, call, getState, setPref, inject, close,
    setAgyAllowed: v => { agyQuotaAllowed = v; },
    setCodexTripped: async v => { codexFused = v; await call('/api/codex/fuse', { manualFuse: Boolean(v) }); },
    setDeepSeekConfigured: v => {
      deepSeekConfigured = v;
      fs.writeFileSync(path.join(base, 'secrets.json'), JSON.stringify(v ? { api_key_deepseek: 'sk-test-isolated-key' } : {}));
    },
    setWorkerAlive: v => { workerAlive = v; },
  };
}

// ============================================================================
// D1: QQ policyResolved invalidation, consistent dispatch, lifecycle & tools
// ============================================================================

test('D1: AGY -> Work fallback invalidates stale policyResolved on binding change / policy off, preserves valid fallback, and covers Work -> AGY, pause/resume, restart, tools & dedup', async t => {
  const env = await createQQIntegrationEnv(t, { agyAllowed: false });
  const friendBase = {
    kind: 'private', target: '20001', label: '测试好友', character: 'role.png',
    enabled: true, source: 'agy', model: 'gemini-4-neon-high', effort: 'high',
    webSearch: true, imageMode: 'preview', voiceMode: 'preview', split: true, segmentLength: 160,
  };
  const fid = bindingId('private', '20001');

  // 1) Exact Codex D1 repro: AGY quota exhausted -> falls back to custom/old-work & requeues;
  //    BEFORE worker claims, user disables policy and switches to deepseek/current-deepseek + disables tools.
  await env.setPref('/api/binding', {
    ...friendBase,
    policy: { enabled: true, quotaFallbacks: [{ source: 'custom', model: 'old-work', effort: 'low' }] },
  });
  await env.setPref('/api/enabled', { enabled: true });

  env.inject({ target: '20001', text: '触发回退后改绑测试' });
  // Wait for the exact durable fallback record and visible queue state. Seeing a
  // freshly admitted queued turn alone never means provider selection is complete.
  await until(async () => {
    const [view,raw]=await Promise.all([env.getState(),fs.promises.readFile(path.join(env.storeDir,'state.json'),'utf8').then(JSON.parse)]);
    const j=raw.jobs[0];
    const job=j?{status:j.status,source:j.policyResolved?.source,model:j.policyResolved?.model,error:j.error}:null;
    if(job && ['held','review','done','failed'].includes(job.status)) throw Error('unexpected terminal fallback state '+JSON.stringify({queue:view.queue,error:view.error,job}));
    return {queue:view.queue,error:view.error,online:view.online,job};
  }, ({queue,job})=>queue.waiting===1 && queue.active===null && queue.blocked===null && job?.status==='queued' && job.source==='custom' && job.model==='old-work',30000);
  assert.equal(env.acpCalls.length, 0, 'exhausted AGY must NOT invoke ACP prompt');

  // Now turn policy OFF, switch to deepseek/current-deepseek, and turn OFF webSearch/image/voice!
  await env.setPref('/api/binding', {
    ...friendBase,
    source: 'deepseek',
    model: 'current-deepseek',
    effort: 'medium',
    webSearch: false,
    imageMode: 'off',
    voiceMode: 'off',
    policy: { enabled: false, quotaFallbacks: [{ source: 'custom', model: 'old-work', effort: 'low' }] },
  });

  const claimed1 = (await env.call('/worker/next', {}, 'http://127.0.0.1:8001')).json.job;
  assert.ok(claimed1, 'worker must claim the queued job');
  assert.equal(claimed1.binding.source, 'deepseek', 'stale custom fallback MUST be invalidated');
  assert.equal(claimed1.binding.model, 'current-deepseek');
  assert.equal(claimed1.binding.effort, 'medium');
  assert.equal(claimed1.binding.webSearch, false, 'disabled webSearch must take effect');
  assert.equal(claimed1.binding.imageMode, 'off', 'disabled imageMode must take effect');
  assert.equal(claimed1.binding.voiceMode, 'off', 'disabled voiceMode must take effect');
  assert.equal(env.workerAuths.at(-1).source, 'deepseek');
  assert.equal(env.workerAuths.at(-1).model, 'current-deepseek');
  assert.equal(env.workerAuths.filter(a => a.model === 'old-work').length, 0, 'old fallback provider calls must be 0');
  await env.call('/worker/complete', { id: claimed1.id, output: [{ type: 'text', text: 'DeepSeek正常回复' }] }, 'http://127.0.0.1:8001');
  await until(env.getState, s => !s.queue.active && s.queue.waiting === 0);

  // 2) Same config + policy still enabled -> AGY -> Work fallback decision IS reused (no ping-pong!)
  await env.setPref('/api/binding', {
    ...friendBase,
    source: 'agy',
    model: 'gemini-4-neon-high',
    effort: 'high',
    policy: { enabled: true, quotaFallbacks: [{ source: 'custom', model: 'keep-work', effort: 'low' }] },
  });
  env.inject({ target: '20001', text: '保持同配置应复用回退' });
  await until(async () => {
    const raw = JSON.parse(fs.readFileSync(path.join(env.storeDir, 'state.json'), 'utf8'));
    return raw.jobs.some(j => j.status === 'queued' && j.policyResolved?.model === 'keep-work');
  }, Boolean);
  const claimedKeep = (await env.call('/worker/next', {}, 'http://127.0.0.1:8001')).json.job;
  assert.ok(claimedKeep);
  assert.equal(claimedKeep.binding.source, 'custom');
  assert.equal(claimedKeep.binding.model, 'keep-work');
  await env.call('/worker/complete', { id: claimedKeep.id, output: [{ type: 'text', text: 'Work回退成功' }] }, 'http://127.0.0.1:8001');
  await until(env.getState, s => !s.queue.active && s.queue.waiting === 0);

  // 3) Reverse fallback: Work (codex tripped) -> AGY, AND Work -> AGY fallback invalidated when switched to DeepSeek while paused!
  await env.setCodexTripped(true);
  env.setAgyAllowed(true);
  await env.setPref('/api/binding', {
    ...friendBase,
    source: 'custom',
    model: 'gpt-5.3-codex',
    effort: 'high',
    policy: { enabled: true, quotaFallbacks: [{ source: 'agy', model: 'gemini-4-neon-low', effort: 'low' }] },
  });
  env.inject({ target: '20001', text: 'Work触发回退到AGY' });
  await until(env.getState, s => s.queue.waiting === 1);
  const acpBeforeReverse = env.acpCalls.filter(c => c.op === 'prompt').length;
  // Worker tries /worker/next -> sees Codex tripped -> requeues for AGY -> AGY pumps and replies!
  const workerPoll = (await env.call('/worker/next', {}, 'http://127.0.0.1:8001')).json.job;
  assert.equal(workerPoll, null, 'worker must requeue tripped Codex job to AGY');
  await until(() => env.acpCalls.filter(c => c.op === 'prompt').length, n => n > acpBeforeReverse);
  await until(env.getState, s => !s.queue.active && s.queue.waiting === 0);

  // 3b) Work -> AGY fallback requeued, then user pauses & switches to DeepSeek before AGY claims (must NOT use stale AGY!)
  env.setAgyAllowed(false); // hold AGY briefly? No, keep AGY allowed but pause auto-reply right after fallback or test with second queued job behind active!
  await env.setPref('/api/binding', {
    ...friendBase,
    source: 'custom',
    model: 'gpt-5.3-codex',
    effort: 'high',
    policy: { enabled: true, quotaFallbacks: [{ source: 'deepseek', model: 'deepseek-fallback-old', effort: 'low' }] },
  });
  env.inject({ target: '20001', text: 'Work回退DeepSeek后改绑AGY' });
  await until(env.getState, s => s.queue.waiting === 1);
  // Pause before worker claims, switch to AGY directly
  await env.setPref('/api/enabled', { enabled: false });
  env.setAgyAllowed(true);
  await env.setPref('/api/binding', {
    ...friendBase,
    source: 'agy',
    model: 'gemini-4-neon-high',
    effort: 'high',
    policy: { enabled: false },
  });
  const acpBeforeDirect = env.acpCalls.filter(c => c.op === 'prompt').length;
  await env.setPref('/api/enabled', { enabled: true });
  await until(() => env.acpCalls.filter(c => c.op === 'prompt').length, n => n > acpBeforeDirect);
  await until(env.getState, s => !s.queue.active && s.queue.waiting === 0);

  // 4) Pause -> change model (DeepSeek -> Work) -> Resume + duplicate message_id dedup + running+queued coexistence
  await env.setCodexTripped(false);
  await env.setPref('/api/binding', {
    ...friendBase,
    source: 'deepseek',
    model: 'deepseek-old',
    policy: { enabled: false },
  });
  const dupId = env.inject({ target: '20001', text: '第一条运行中消息' });
  env.inject({ target: '20001', text: '第一条重复投递', messageId: dupId }); // duplicate message_id!
  env.inject({ target: '20001', text: '第二条排队等待改模' });
  await until(env.getState, s => s.queue.waiting === 2);
  // Claim job 1 (now running!) while job 2 stays queued
  const runningJob = (await env.call('/worker/next', {}, 'http://127.0.0.1:8001')).json.job;
  assert.equal(runningJob.binding.source, 'deepseek');
  assert.equal(runningJob.binding.model, 'deepseek-old');
  // Attempting binding edit while runningJob is active must be rejected (400 protection!)
  const sActive = await env.getState();
  const blockedEdit = await env.call('/api/binding', {
    ...friendBase, source: 'custom', model: 'gpt-new-work', policy: { enabled: false },
    account: sActive.preferenceAccount || sActive.account, revision: sActive.revision,
  });
  assert.equal(blockedEdit.status, 400);

  // Finish job 1 cleanly, pause, switch DeepSeek -> Work, resume -> job 2 claims with Work!
  await env.call('/worker/complete', { id: runningJob.id, output: [{ type: 'text', text: '运行中任务完成' }] }, 'http://127.0.0.1:8001');
  await until(env.getState, s => !s.queue.active && s.queue.waiting === 1);
  await env.setPref('/api/enabled', { enabled: false });
  await env.setPref('/api/binding', {
    ...friendBase, source: 'custom', model: 'gpt-new-work', effort: 'high', policy: { enabled: false },
  });
  await env.setPref('/api/enabled', { enabled: true });
  const job2 = (await env.call('/worker/next', {}, 'http://127.0.0.1:8001')).json.job;
  assert.equal(job2.binding.source, 'custom');
  assert.equal(job2.binding.model, 'gpt-new-work');
  assert.equal(job2.binding.effort, 'high');

  // 5) Already-generated / held job with output MUST NOT regenerate when binding changes!
  await env.call('/worker/complete', { id: job2.id, output: [{ type: 'text', text: '已生成结果待发' }], error: '模拟保留' }, 'http://127.0.0.1:8001');
  await until(env.getState, s => s.queue.blocked === job2.id);
  const outBeforeResend = env.outgoing.length;
  await env.setPref('/api/binding', { ...friendBase, source: 'deepseek', model: 'deepseek-after-held', policy: { enabled: false } });
  const resendRes = await env.call('/api/resend', { id: job2.id });
  assert.equal(resendRes.status, 200);
  assert.equal(env.outgoing.length, outBeforeResend + 1);
  assert.equal(env.outgoing.at(-1).params.message[0].data.text, '已生成结果待发', 'already-generated output must be sent as-is without re-running model');
  assert.equal(env.workerAuths.filter(a => a.model === 'deepseek-after-held').length, 0);

  // 5b) Unknown receipt ('review' with inFlight) + binding change -> must keep review/uncertain intact, never duplicate-send or regenerate!
  env.inject({ target: '20001', text: '触发回执未知测试' });
  await until(env.getState, s => s.queue.waiting === 1);
  const jobUnknown = (await env.call('/worker/next', {}, 'http://127.0.0.1:8001')).json.job;
  env.sendControl.dropNextReceipt = true;
  await env.call('/worker/complete', {
    id: jobUnknown.id,
    output: [{ type: 'text', text: '第一段回执未知' }, { type: 'text', text: '第二段待确认后发送' }],
  }, 'http://127.0.0.1:8001');
  const reviewState = await until(env.getState, s => s.queue.blocked === jobUnknown.id && s.jobs.some(j => j.id === jobUnknown.id && j.uncertain));
  assert.ok(reviewState.jobs.find(j => j.id === jobUnknown.id).uncertain, 'unknown receipt must enter uncertain review state');
  // Edit binding while review/inFlight exists -> must NOT regenerate or auto-resend segment 0
  const outBeforeEdit = env.outgoing.length;
  await env.setPref('/api/binding', { ...friendBase, source: 'custom', model: 'gpt-after-review', policy: { enabled: false } });
  assert.equal(env.outgoing.length, outBeforeEdit, 'editing binding during uncertain receipt must not duplicate send');
  assert.equal(env.workerAuths.filter(a => a.model === 'gpt-after-review').length, 0);
  // Resend without confirmation must be blocked
  const unconfirmedResend = await env.call('/api/resend', { id: jobUnknown.id });
  assert.equal(unconfirmedResend.status, 409);
  // Confirm segment 0 delivered -> status becomes held -> resend sends ONLY segment 1 without regenerating!
  const confirmRes = await env.call('/api/confirm-delivery', { id: jobUnknown.id, confirmed: true });
  assert.equal(confirmRes.status, 200);
  const resendSeg1 = await env.call('/api/resend', { id: jobUnknown.id });
  assert.equal(resendSeg1.status, 200);
  assert.equal(env.outgoing.length, outBeforeEdit + 1);
  assert.equal(env.outgoing.at(-1).params.message[0].data.text, '第二段待确认后发送');
  await until(env.getState, s => !s.queue.blocked && !s.queue.active && s.queue.waiting === 0);

  // 6) App restart with stale policyResolved queued job -> after restart & binding update, claims latest binding!
  const restartDir = makeTempDir('tavern-d1-restart-');
  const envA = await createQQIntegrationEnv(null, { existingDir: restartDir, agyAllowed: false });
  try {
    await envA.setPref('/api/binding', {
      ...friendBase,
      source: 'agy',
      model: 'gemini-4-neon-high',
      policy: { enabled: true, quotaFallbacks: [{ source: 'custom', model: 'stale-before-restart', effort: 'low' }] },
    });
    await envA.setPref('/api/enabled', { enabled: true });
    envA.inject({ target: '20001', text: '重启前排队消息' });
    await until(async () => {
      const raw = JSON.parse(fs.readFileSync(path.join(envA.storeDir, 'state.json'), 'utf8'));
      return raw.jobs.some(j => j.status === 'queued' && j.policyResolved?.model === 'stale-before-restart');
    }, Boolean);
    await envA.close({ removeDir: false });

    const envB = await createQQIntegrationEnv(null, { existingDir: restartDir, agyAllowed: true });
    try {
      const restartedState = await envB.getState();
      assert.equal(restartedState.enabled, true, 'auto-reply enabled preference must survive restart');
      const reviewJob = restartedState.jobs.find(j => j.canResume);
      assert.ok(reviewJob, 'unclaimed queued job must survive restart as resumable review job');
      // Simulate user changing binding after restart, then resuming the ungenerated job
      await envB.setPref('/api/binding', {
        ...friendBase,
        source: 'deepseek',
        model: 'post-restart-deepseek',
        effort: 'low',
        policy: { enabled: false },
      });
      const resumeRes = await envB.call('/api/resume', { id: reviewJob.id });
      assert.equal(resumeRes.status, 200);
      const postRestartJob = (await envB.call('/worker/next', {}, 'http://127.0.0.1:8001')).json.job;
      assert.ok(postRestartJob, 'resumed post-restart job must be claimable by worker');
      assert.equal(postRestartJob.binding.source, 'deepseek');
      assert.equal(postRestartJob.binding.model, 'post-restart-deepseek');
      assert.equal(envB.workerAuths.filter(a => a.model === 'stale-before-restart').length, 0);
    } finally {
      await envB.close({ removeDir: true });
    }
  } catch (err) {
    fs.rmSync(restartDir, { recursive: true, force: true });
    throw err;
  }
});

// ============================================================================
// D2: Non-recursive QQ provider disclosure labels across all sources & edge states
// ============================================================================

test('D2: QQ provider disclosure label never recurses on openai/empty/unknown/uninitialized sources', () => {
  // Backend providerDisplayName matrix
  assert.equal(providerDisplayName('openai', 'gpt-4-turbo'), 'OpenAI 接口');
  assert.equal(providerDisplayName('custom', 'gpt-5.3-codex'), 'ChatGPT Work / Codex');
  assert.equal(providerDisplayName('deepseek', 'deepseek-chat'), 'DeepSeek API（按量计费）');
  assert.equal(providerDisplayName('agy', 'gemini-4-neon-high'), 'Antigravity (Gemini)');
  assert.equal(providerDisplayName('agy', 'claude-opus-5-5-high'), 'Antigravity (Claude)');
  assert.equal(providerDisplayName('inherit', ''), '沿用主连接');
  assert.equal(providerDisplayName('', ''), '沿用主连接');
  assert.equal(providerDisplayName(null, ''), '沿用主连接');
  assert.match(providerDisplayName('mystery_vendor', ''), /mystery_vendor/);

  // Extract and execute the exact frontend qq.js disclosure functions across all contexts!
  const qqSrc = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/qq.js'), 'utf8');
  const startIdx = qqSrc.indexOf('function resolveMainConnectionForDisclosure()');
  const endIdx = qqSrc.indexOf('function readPolicyFromForm(');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'qq.js must separate resolveMainConnectionForDisclosure & formatProviderDisclosureLabel');
  const snippet = qqSrc.slice(startIdx, endIdx);
  const fmtBody = snippet.slice(snippet.indexOf('function formatProviderDisclosureLabel'), snippet.indexOf('function providerDisclosureLabel'));
  assert.doesNotMatch(fmtBody, /providerDisclosureLabel\(/, 'formatter must not recurse back into providerDisclosureLabel');

  const scenarios = [
    { name: 'default openai', ctx: () => ({ chatCompletionSettings: { chat_completion_source: 'openai' }, extensionSettings: {} }) },
    { name: 'custom work', ctx: () => ({ chatCompletionSettings: { chat_completion_source: 'custom', custom_model: 'gpt-5.3' }, extensionSettings: {} }) },
    { name: 'deepseek', ctx: () => ({ chatCompletionSettings: { chat_completion_source: 'deepseek', deepseek_model: 'deepseek-chat' }, extensionSettings: {} }) },
    { name: 'agy gemini', ctx: () => ({ chatCompletionSettings: { chat_completion_source: 'openai' }, extensionSettings: { courtyardWorkspace: { agyModel: 'gemini-4-neon-high' } } }) },
    { name: 'agy claude', ctx: () => ({ chatCompletionSettings: { chat_completion_source: 'openai' }, extensionSettings: { courtyardWorkspace: { agyModel: 'claude-opus-5-5-high' } } }) },
    { name: 'empty/unconfigured', ctx: () => ({ chatCompletionSettings: {}, extensionSettings: {} }) },
    { name: 'unknown main source', ctx: () => ({ chatCompletionSettings: { chat_completion_source: 'koboldhorde' }, extensionSettings: {} }) },
    { name: 'getContext throws before init', ctx: () => { throw new Error('not initialized'); } },
  ];

  for (const sc of scenarios) {
    const fn = new Function('getContext', `${snippet}\nreturn { resolveMainConnectionForDisclosure, formatProviderDisclosureLabel, providerDisclosureLabel };`)(sc.ctx);
    for (const [src, mod] of [['openai', ''], ['custom', 'gpt-5'], ['deepseek', 'ds'], ['agy', 'gemini-4'], ['agy', 'claude-5'], ['inherit', ''], ['', ''], [null, ''], [undefined, ''], ['unknown-xyz', 'foo']]) {
      const label = fn.providerDisclosureLabel(src, mod);
      assert.equal(typeof label, 'string', `${sc.name}/${src} returned non-string`);
      assert.ok(label.length > 0, `${sc.name}/${src} returned empty label`);
    }
    if (sc.name === 'default openai') {
      assert.equal(fn.providerDisclosureLabel('inherit', ''), 'OpenAI 接口');
      assert.equal(fn.providerDisclosureLabel('openai', ''), 'OpenAI 接口');
    }
    if (sc.name === 'getContext throws before init' || sc.name === 'empty/unconfigured') {
      assert.match(fn.providerDisclosureLabel('inherit', ''), /沿用主连接/);
    }
  }
});

// ============================================================================
// D3: TaskHub step retry cancellation finalization, late attempts, GPU lease & re-retry
// ============================================================================

test('D3: cancelled retryStep finalizes cleanly regardless of normal resolve, AbortError, generic error, double cancel, queued cancel, or late stale resolve', async () => {
  const hub = new TaskHub();
  const parent = hub.create({
    kind: 'agent',
    label: '图片+语音任务',
    channel: 'qq',
    steps: [
      { id: 'img-1', kind: 'image', label: '生图', status: 'done', artifact: { type: 'image', url: '/user/images/ok.png' } },
      { id: 'tts-1', kind: 'audio', label: '语音', status: 'failed', error: '首次语音失败', retryable: true },
    ],
  });
  parent.status = 'failed';
  hub.recordStepDelivery(parent.id, 'img-1', '/user/images/ok.png');

  // 1) Exact Codex D3 repro: cancel while running, runner STILL resolves normally -> child & step finalize to 'cancelled', immediate retry succeeds!
  let resolveRun1;
  const run1Started = new Promise(r => { resolveRun1 = r; });
  let finishRun1;
  const p1 = hub.retryStep(parent.id, 'tts-1', async ({ childTask }) => {
    resolveRun1(childTask.id);
    await new Promise(r => { finishRun1 = r; });
    return { artifact: { type: 'audio', url: '/user/files/cancelled-should-ignore.wav' } };
  });
  const child1Id = await run1Started;
  hub.cancel(child1Id);
  // Consecutive duplicate cancel must be idempotent (no crash!)
  assert.doesNotThrow(() => hub.cancel(child1Id));
  finishRun1();
  const out1 = await p1;
  assert.equal(out1.ignored, true);
  assert.equal(out1.cancelled, true);
  assert.equal(hub.tasks.get(child1Id).status, 'cancelled', 'child MUST NOT remain stuck in cancelling');
  assert.equal(parent.steps.find(s => s.id === 'tts-1').status, 'cancelled', 'parent step MUST NOT remain stuck in running');
  assert.equal(parent.steps.find(s => s.id === 'img-1').status, 'done');
  assert.equal(parent.steps.find(s => s.id === 'img-1').confirmedSent, true);
  assert.ok(!parent.artifacts.some(a => a.url.includes('cancelled-should-ignore')), 'cancelled normal return must not attach artifact');

  // 2) Cancel while running -> runner throws AbortError -> cleanly cancelled & GPU lease released!
  let resolveRun2, finishRun2Reject;
  const run2Ready = new Promise(r => { resolveRun2 = r; });
  const p2 = hub.retryStep(parent.id, 'tts-1', async ({ childTask, signal }) => {
    const lease = await hub.acquire(childTask.id, { engine: 'voice' });
    resolveRun2({ childId: childTask.id, lease, signal });
    await new Promise((_res, rej) => { finishRun2Reject = rej; });
  });
  const r2 = await run2Ready;
  assert.equal(hub.owner?.id, r2.childId);
  hub.cancel(r2.childId);
  await wait(15);
  assert.equal(r2.signal.aborted, true, 'retryStep must abort attempt signal on cancel');
  finishRun2Reject(Object.assign(Error('aborted'), { name: 'AbortError' }));
  await assert.rejects(p2, /aborted/);
  assert.equal(hub.tasks.get(r2.childId).status, 'cancelled');
  assert.equal(parent.steps.find(s => s.id === 'tts-1').status, 'cancelled');
  assert.equal(hub.owner, null, 'GPU lease held by cancelled retry child must be released');

  // 3) Cancel while running -> runner throws generic non-Abort error -> still cleanly cancelled!
  let resolveRun3, finishRun3Err;
  const run3Ready = new Promise(r => { resolveRun3 = r; });
  const p3 = hub.retryStep(parent.id, 'tts-1', async ({ childTask }) => {
    resolveRun3(childTask.id);
    await new Promise((_res, rej) => { finishRun3Err = rej; });
  });
  const child3Id = await run3Ready;
  hub.cancel(child3Id);
  finishRun3Err(new Error('backend socket closed'));
  await assert.rejects(p3, /backend socket closed/);
  assert.equal(hub.tasks.get(child3Id).status, 'cancelled');
  assert.equal(parent.steps.find(s => s.id === 'tts-1').status, 'cancelled');

  // 4) Cancel BEFORE task starts (waiting in GPU queue) -> cleanly cancelled, 0 inference!
  const holder = hub.create({ kind: 'image', label: '占卡', cancellable: true });
  const holderLease = await hub.acquire(holder.id, { engine: 'comfyui' });
  let queuedInferenceCalls = 0;
  let queuedChildId = null;
  const pQueued = hub.retryStep(parent.id, 'tts-1', async ({ childTask, signal }) => {
    queuedChildId = childTask.id;
    await hub.acquire(childTask.id, { engine: 'voice', signal });
    queuedInferenceCalls++;
    return { artifact: { type: 'audio', url: '/user/files/never.wav' } };
  });
  await until(() => hub.queue.length, n => n === 1);
  hub.cancel(queuedChildId);
  await assert.rejects(pQueued, /取消/);
  assert.equal(queuedInferenceCalls, 0);
  assert.equal(hub.tasks.get(queuedChildId).status, 'cancelled');
  assert.equal(parent.steps.find(s => s.id === 'tts-1').status, 'cancelled');
  hub.release(holder.id, holderLease.leaseGeneration);

  // 5) Immediate re-retry succeeds AND late stale attempt from an earlier cancelled run cannot overwrite it!
  let releaseLateAttempt;
  const lateReady = new Promise(r => { releaseLateAttempt = r; });
  let resolveLateBody;
  const latePromise = hub.retryStep(parent.id, 'tts-1', async ({ childTask }) => {
    releaseLateAttempt(childTask.id);
    await new Promise(r => { resolveLateBody = r; });
    return { artifact: { type: 'audio', url: '/user/files/stale-late.wav' } };
  });
  const lateChildId = await lateReady;
  hub.cancel(lateChildId);
  // Simulate immediate new attempt taking over after previous step is cancelled -> first finish late or allow next retry after cancel?
  // Wait: latePromise hasn't returned yet, so finalize late via normal return, then retry immediately, AND verify upsertStep ignores lower attempt!
  resolveLateBody();
  const lateOut = await latePromise;
  assert.equal(lateOut.cancelled, true);

  let speechSuccessRuns = 0;
  const finalOut = await hub.retryStep(parent.id, 'tts-1', async () => {
    speechSuccessRuns++;
    return { artifact: { type: 'audio', url: '/user/files/final-good.wav' } };
  });
  assert.equal(finalOut.ignored, false);
  assert.equal(speechSuccessRuns, 1);
  assert.equal(parent.status, 'done');
  assert.equal(parent.steps.find(s => s.id === 'tts-1').status, 'done');
  assert.equal(parent.steps.find(s => s.id === 'tts-1').artifact.url, '/user/files/final-good.wav');
  // Late stale attempt write must be ignored by upsertStep
  hub.upsertStep(parent.id, { id: 'tts-1', status: 'failed', attempt: 2, error: 'late ghost' }, 2);
  assert.equal(parent.steps.find(s => s.id === 'tts-1').status, 'done');
  assert.equal(parent.steps.find(s => s.id === 'tts-1').artifact.url, '/user/files/final-good.wav');
  // Image artifact & confirmedSent preserved intact
  assert.equal(parent.steps.find(s => s.id === 'img-1').confirmedSent, true);
  assert.equal(parent.sentCount, 1);

  // 6) Shutdown / AbortSignal firing while retryStep is running -> cleanly cancels & releases GPU lease without hanging!
  const shutdownCtrl = new AbortController();
  let run6ReadyResolve;
  const run6Ready = new Promise(r => { run6ReadyResolve = r; });
  const parent2 = hub.create({
    kind: 'agent',
    label: '关闭时运行中任务',
    channel: 'qq',
    steps: [{ id: 'tts-2', kind: 'audio', label: '语音', status: 'failed', retryable: true }],
  });
  parent2.status = 'failed';
  const pShutdown = hub.retryStep(parent2.id, 'tts-2', async ({ childTask, signal }) => {
    await hub.acquire(childTask.id, { engine: 'voice', signal });
    const combined = AbortSignal.any([shutdownCtrl.signal, signal]);
    run6ReadyResolve(childTask.id);
    await new Promise((_res, rej) => {
      combined.addEventListener('abort', () => rej(Object.assign(Error('shutdown aborted'), { name: 'AbortError' })), { once: true });
    });
  });
  const child6Id = await run6Ready;
  hub.cancel(child6Id);
  shutdownCtrl.abort();
  await assert.rejects(pShutdown, /shutdown aborted/);
  assert.equal(hub.tasks.get(child6Id).status, 'cancelled');
  assert.equal(parent2.steps.find(s => s.id === 'tts-2').status, 'cancelled');
  assert.equal(hub.owner, null);
});

// ============================================================================
// D4: VRAM handoff protects external shared engines, STILL checks read-only VRAM,
//     and refuses blind pass-through when VRAM reading is unknown.
// ============================================================================

test('D4: external shared ComfyUI never unloads yet enforces read-only VRAM check, unknown probe fails retryably, transient probe recovers, and reverse/same-engine behave cleanly', async () => {
  const GiB = 1024 ** 3;

  // 1) External shared ComfyUI + insufficient VRAM -> 0 /free calls, read-only probe runs, blocks voice with 409 & 0 inference!
  {
    const hub = new TaskHub();
    let freeCalls = 0, probeCalls = 0, voiceRuns = 0;
    const rm = createResourceManager({
      taskHub: hub,
      handoffPollMs: 10,
      handoffTimeoutMs: 50,
      sharedComfy: () => true,
      unloadComfy: async () => { freeCalls++; return { status: 'unloaded' }; },
      probeComfyVram: async () => { probeCalls++; return { device: 'cuda:0', totalBytes: 8 * GiB, freeBytes: 0.4 * GiB }; },
    });
    await rm.withGpuLease({ engine: 'comfyui', label: 'ext-draw' }, async () => 'img');
    await assert.rejects(
      rm.withGpuLease({ engine: 'voice', label: 'ext-voice', requiredFreeBytes: 2 * GiB }, async () => { voiceRuns++; }),
      err => err.statusCode === 409 && err.retryable === true && /显存/.test(err.message),
    );
    assert.equal(freeCalls, 0, 'external shared ComfyUI must NEVER be unloaded');
    assert.ok(probeCalls >= 1, 'external shared ComfyUI must STILL run read-only VRAM probe');
    assert.equal(voiceRuns, 0);
    assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_insufficient');
    rm.close();
  }

  // 2) Cold start voice when external shared ComfyUI holds VRAM -> 0 /free calls, blocks with 409; when sufficient -> passes!
  {
    const hub = new TaskHub();
    let freeCalls = 0, freeVram = 0.5 * GiB, voiceRuns = 0;
    const rm = createResourceManager({
      taskHub: hub,
      handoffPollMs: 10,
      handoffTimeoutMs: 40,
      sharedComfy: () => true,
      unloadComfy: async () => { freeCalls++; return { status: 'unloaded' }; },
      probeComfyVram: async () => ({ device: 'cuda:0', totalBytes: 8 * GiB, freeBytes: freeVram }),
    });
    await assert.rejects(
      rm.withGpuLease({ engine: 'voice', label: 'cold-ext-voice', requiredFreeBytes: 2 * GiB }, async () => { voiceRuns++; }),
      err => err.statusCode === 409,
    );
    assert.equal(freeCalls, 0);
    assert.equal(voiceRuns, 0);
    freeVram = 4.6 * GiB;
    const res = await rm.withGpuLease({ engine: 'voice', label: 'cold-ext-voice-ok', requiredFreeBytes: 2 * GiB }, async () => { voiceRuns++; return 'ok'; });
    assert.equal(res, 'ok');
    assert.equal(freeCalls, 0);
    assert.equal(voiceRuns, 1);
    assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_ready');
    rm.close();
  }

  // 3) Managed ComfyUI /free succeeds BUT VRAM probe returns null -> preserves vram_unknown, rejects 409 retryably, 0 voice runs!
  {
    const hub = new TaskHub();
    let freeCalls = 0, probeCalls = 0, voiceRuns = 0;
    const rm = createResourceManager({
      taskHub: hub,
      handoffPollMs: 10,
      handoffTimeoutMs: 50,
      unloadComfy: async () => { freeCalls++; return { status: 'unloaded' }; },
      probeComfyVram: async () => { probeCalls++; return null; },
    });
    await rm.withGpuLease({ engine: 'comfyui', label: 'draw-unk' }, async () => 'img');
    await assert.rejects(
      rm.withGpuLease({ engine: 'voice', label: 'voice-unk', requiredFreeBytes: 2 * GiB }, async () => { voiceRuns++; }),
      err => err.statusCode === 409 && err.retryable === true && /未知|探针/.test(err.message),
    );
    assert.equal(freeCalls, 1);
    assert.ok(probeCalls >= 2, 'unknown probe should retry until handoffTimeoutMs before rejecting');
    assert.equal(voiceRuns, 0, 'unknown VRAM must NOT blindly start next inference');
    assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_unknown');
    rm.close();
  }

  // 4) Transient probe null -> recovers on next poll -> voice runs once cleanly!
  {
    const hub = new TaskHub();
    let probeCalls = 0, voiceRuns = 0;
    const rm = createResourceManager({
      taskHub: hub,
      handoffPollMs: 10,
      handoffTimeoutMs: 250,
      unloadComfy: async () => ({ status: 'unloaded' }),
      probeComfyVram: async () => {
        probeCalls++;
        return probeCalls === 1 ? null : { device: 'cuda:0', totalBytes: 8 * GiB, freeBytes: 5.0 * GiB };
      },
    });
    await rm.withGpuLease({ engine: 'comfyui', label: 'draw-rec' }, async () => 'img');
    await rm.withGpuLease({ engine: 'voice', label: 'voice-rec', requiredFreeBytes: 2 * GiB }, async () => { voiceRuns++; });
    assert.equal(probeCalls, 2);
    assert.equal(voiceRuns, 1);
    assert.equal(rm.snapshot().lastHandoff?.handoff, 'vram_ready');
    rm.close();
  }

  // 5) Reverse switch (voice -> comfyui) with shared voice & budget + same-engine consecutive reuse (0 unloads, 0 probes)
  {
    const hub = new TaskHub();
    let voiceUnloadCalls = 0, comfyUnloadCalls = 0, probeCalls = 0, drawRuns = 0;
    const rm = createResourceManager({
      taskHub: hub,
      handoffPollMs: 10,
      handoffTimeoutMs: 50,
      sharedVoice: () => true,
      unloadVoice: async () => { voiceUnloadCalls++; return { status: 'unloaded' }; },
      unloadComfy: async () => { comfyUnloadCalls++; return { status: 'unloaded' }; },
      probeComfyVram: async () => { probeCalls++; return { device: 'cuda:0', totalBytes: 8 * GiB, freeBytes: 5.5 * GiB }; },
    });
    await rm.withGpuLease({ engine: 'voice', label: 'v1' }, async () => 'v1');
    await rm.withGpuLease({ engine: 'voice', label: 'v2' }, async () => 'v2');
    assert.equal(voiceUnloadCalls, 0);
    assert.equal(probeCalls, 0, 'same-engine consecutive voice tasks must not probe or unload');
    await rm.withGpuLease({ engine: 'comfyui', label: 'd1', requiredFreeBytes: 3 * GiB }, async ({ handoffVram }) => {
      assert.equal(handoffVram.freeBytes, 5.5 * GiB);
      drawRuns++;
    });
    assert.equal(voiceUnloadCalls, 0, 'external shared voice must never be unloaded');
    assert.equal(probeCalls, 1, 'reverse switch from shared voice checks read-only VRAM');
    assert.equal(drawRuns, 1);
    await rm.withGpuLease({ engine: 'comfyui', label: 'd2', requiredFreeBytes: 3 * GiB }, async ({ handoffVram }) => {
      assert.equal(handoffVram, undefined);
      drawRuns++;
    });
    assert.equal(comfyUnloadCalls, 0);
    assert.equal(probeCalls, 1, 'same-engine consecutive comfyui tasks must not re-probe or unload');
    assert.equal(drawRuns, 2);
    rm.close();
  }
});

// ============================================================================
// D5: Drawing comparison preview seed === executed seed across 2/3/4 variants,
//     manual seed respected, stale async preview discarded, cancel/restart & recipe repro
// ============================================================================

test('D5: drawing comparison keeps preview seed identical to executed workflow seed across 2/3/4 variants and guards stale async previews', async () => {
  // 1) Backend comparison service with 2, 3, 4 variants + cancel + recipe reproduction
  const startedPayloads = [];
  const fakeJobs = new Map();
  let seq = 0;
  const fakeDrawing = {
    start(payload) {
      const id = `draw-${++seq}`;
      startedPayloads.push(payload);
      const job = {
        id, status: 'done', phase: '已完成', elapsedMs: 120,
        result: { url: `/api/drawing/draft?id=${id}`, width: payload.width, height: payload.height, saved: false, recipe: { ...payload } },
      };
      fakeJobs.set(id, job);
      return { id, phase: '排队' };
    },
    async waitFor() {},
    status(id) { return fakeJobs.get(id); },
    async cancel() {},
    async save(id) {
      const job = fakeJobs.get(id);
      job.result.saved = true;
      return job;
    },
  };
  const svc = createDrawingComparisonService({ drawing: fakeDrawing });

  // Preview + start using a shared seed produced once (simulating frontend flow)
  for (const count of [2, 3, 4]) {
    startedPayloads.length = 0;
    const variants = Array.from({ length: count }, (_, i) => i === 0 ? { label: '基准', overrides: {} } : { label: `方案${i}`, overrides: { cfg: 3.5 + i * 0.5 } });
    const draftSeed = 424242 + count;
    const baseRecipe = { engine: 'anima-aesthetic', prompt: 'masterpiece, silver hair girl under starry sky', negativePrompt: 'lowres', width: 832, height: 1216, steps: 28, cfg: 4, sampler: 'er_sde', scheduler: 'beta', seed: draftSeed };
    const previewPlan = svc.plan({ baseRecipe, variants });
    assert.equal(previewPlan.seed, draftSeed);
    assert.equal(previewPlan.slots.length, count);
    const exp = svc.start({ baseRecipe: { ...baseRecipe, seed: previewPlan.seed }, variants });
    await svc.waitFor(exp.id);
    assert.equal(exp.seed, previewPlan.seed, `count=${count}: executed experiment seed must equal preview seed`);
    assert.equal(startedPayloads.length, count);
    for (let i = 0; i < count; i++) {
      assert.equal(startedPayloads[i].seed, previewPlan.seed, `slot ${i} executed payload seed mismatch`);
      const ksampler = Object.values(previewPlan.slots[i].workflow).find(n => n?.inputs && Object.hasOwn(n.inputs, 'seed'));
      assert.equal(ksampler.inputs.seed, previewPlan.seed, `slot ${i} workflow KSampler seed mismatch`);
    }
    // Saved slot recipe reproduces identical seed & parameters
    const savedSnap = await svc.saveSlot(exp.id, 1);
    const reproduced = buildComparisonPlan({ baseRecipe: savedSnap.slots[1].recipe, variants: [{ overrides: {} }, { overrides: { steps: 32 } }] });
    assert.equal(reproduced.seed, previewPlan.seed);
  }

  // 2) Verify actual frontend drawing-comparison.js source invariants + execute seed lifecycle & stale preview protection!
  const cmpSrc = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/drawing-comparison.js'), 'utf8');
  assert.match(cmpSrc, /buildEffectiveBaseRecipe/, 'frontend must resolve draft seed once via buildEffectiveBaseRecipe');
  assert.match(cmpSrc, /if \(seq !== planSeq\) return/, 'frontend must discard stale async plan preview responses');
  assert.match(cmpSrc, /重新随机种子/, 'frontend must offer explicit seed re-roll button');

  // Execute the seed & stale-plan logic directly in an isolated minimal DOM harness
  let baseDraft = { engine: 'anima-aesthetic', prompt: 'starry courtyard portrait', negativePrompt: '', width: 832, height: 1216, steps: 28, cfg: 4, sampler: 'er_sde', scheduler: 'beta', seed: '' };
  const calls = [];
  let slowFirstPlanResolve;
  const mockBridge = async (route, body) => {
    calls.push({ route, body: structuredClone(body) });
    if (route === '/api/drawing/compare/plan') {
      if (calls.filter(c => c.route === '/api/drawing/compare/plan').length === 1) {
        // Deliberately delay first plan call so second faster plan call arrives first (stale race test!)
        await new Promise(r => { slowFirstPlanResolve = r; });
      }
      return buildComparisonPlan(body);
    }
    if (route === '/api/drawing/compare/start') {
      const plan = buildComparisonPlan(body);
      return { id: 'exp-1', status: 'done', seed: plan.seed, taskCount: plan.taskCount, seedNote: plan.seedNote, slots: plan.slots.map(s => ({ ...s, status: 'done', seed: plan.seed, width: 832, height: 1216 })) };
    }
    return {};
  };
  // Verify via lightweight virtual DOM elements
  const makeEl = (tag = 'div') => {
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      hidden: false,
      disabled: false,
      value: '',
      textContent: '',
      dataset: {},
      style: {},
      children: [],
      options: [],
      attributes: {},
      isConnected: true,
      setAttribute(k, v) { this.attributes[k] = String(v); },
      addEventListener(ev, fn) { (listeners.get(ev) || listeners.set(ev, []).get(ev)).push(fn); },
      dispatch(ev) { for (const fn of listeners.get(ev) || []) fn({ target: this }); },
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      add(opt) { this.options.push(opt); },
      scrollIntoView() {},
      querySelector(sel) { return this._bySelector?.[sel] || null; },
      querySelectorAll() { return []; },
    };
    return el;
  };
  // Strip ESM imports and run setupDrawingComparison against mockBridge!
  const bodySrc = cmpSrc
    .replace(/^import .*$/gm, '')
    .replace('export function setupDrawingComparison', 'function setupDrawingComparison');
  const fakeDoc = {
    createElement(tag) {
      const el = makeEl(tag);
      if (tag === 'section') {
        const axis = makeEl('select'); axis.value = 'cfg';
        const count = makeEl('select'); count.value = '2';
        const zoom = makeEl('input'); zoom.value = '1';
        el._bySelector = {
          '.cw-compare-head-actions': makeEl('div'),
          '.cw-compare-axis': axis,
          '.cw-compare-count': count,
          '.cw-compare-zoom': zoom,
          '.cw-compare-zoom-val': makeEl('span'),
          '.cw-compare-variants': makeEl('div'),
          '.cw-compare-plan-preview': makeEl('div'),
          '.cw-compare-actions': makeEl('div'),
          '.cw-compare-grid': makeEl('div'),
        };
      }
      return el;
    },
  };
  const buttons = {};
  const fakeButton = (label, _icon, onClick) => {
    const b = makeEl('button');
    b.textContent = label;
    b.click = onClick;
    buttons[label] = b;
    return b;
  };
  const factory = new Function('document', 'Option', 'bridge', 'subscribe', 'DRAWING_ENGINES', 'ALLOWED_SAMPLERS', `${bodySrc}\nreturn setupDrawingComparison;`);
  const setupCmp = factory(
    fakeDoc,
    function Option(text, value) { return { text, value }; },
    mockBridge,
    () => {},
    { 'anima-aesthetic': { label: 'Anima 2B 精画' }, 'anima-turbo': { label: 'Anima 2B 快速' } },
    ['er_sde', 'euler', 'res_multistep'],
  );
  const host = makeEl('div');
  const cmp = setupCmp({
    host,
    button: fakeButton,
    getBaseRecipe: () => ({ ...baseDraft }),
    applyRecipeToDraft: () => {},
    onTell: () => {},
    onSaved: () => {},
  });
  cmp.openFromDraft(); // triggers slow plan #1 (seed S1)
  const previewHost = cmp.panel._bySelector['.cw-compare-plan-preview'];
  // Before slow plan #1 finishes, user changes count to 3 -> triggers fast plan #2 (SAME seed S1!)
  cmp.panel._bySelector['.cw-compare-count'].value = '3';
  cmp.panel._bySelector['.cw-compare-count'].dispatch('change');
  await wait(10);
  const seedAfterFastPlan2 = cmp.getEffectiveBaseRecipe().seed;
  assert.ok(Number.isInteger(seedAfterFastPlan2) && seedAfterFastPlan2 > 0);
  assert.match(previewHost.children[0].textContent, /3 组/, 'fast newer plan #2 must render 3 variants');
  // Now resolve slow stale plan #1 (which had only 2 variants!) -> MUST be discarded!
  slowFirstPlanResolve();
  await wait(10);
  assert.match(previewHost.children[0].textContent, /3 组/, 'stale async plan #1 MUST NOT overwrite newer plan #2');
  assert.equal(cmp.getEffectiveBaseRecipe().seed, seedAfterFastPlan2, 'ordinary variant edit must keep exact same draft seed');

  // Click Start -> executed seed MUST equal previewed seed!
  await buttons['开始对照生成'].click();
  const startCall = calls.find(c => c.route === '/api/drawing/compare/start');
  assert.ok(startCall);
  assert.equal(startCall.body.baseRecipe.seed, seedAfterFastPlan2, 'start seed MUST match previewed random seed');

  // Explicit re-roll generates a new random seed
  buttons['重新随机种子'].click();
  await wait(10);
  const rerolledSeed = cmp.getEffectiveBaseRecipe().seed;
  assert.notEqual(rerolledSeed, seedAfterFastPlan2, 'explicit reroll must generate a fresh seed');

  // Manual seed ALWAYS overrides random seed
  baseDraft.seed = '777888';
  assert.equal(cmp.getEffectiveBaseRecipe().seed, 777888);
});

// ============================================================================
// D6: Dependency-driven release manifest covers all runtime deps & catches missing files
// ============================================================================

test('D6: dependency analyzer captures all untracked runtime modules, excludes secrets, and pinpoints missing files with importer', () => {
  const manifest = buildReleaseManifest(REPO_ROOT);
  assert.equal(manifest.summary.missingDependencyCount, 0, `unexpected missing deps: ${JSON.stringify(manifest.missingDependencies)}`);
  const runtimePaths = new Set(manifest.runtimeRequired.map(r => r.path));
  for (const required of [
    'tavern-kit/qq/dispatch.mjs',
    'tavern-kit/qq/engine-ensure.mjs',
    'tavern-kit/qq/policy.mjs',
    'tavern-kit/qq/resource-probes.mjs',
    'tavern-kit/qq/state-store.mjs',
    'tavern-kit/drawing/comparison.mjs',
    'tavern-kit/workspace/local-docs.mjs',
    'tavern-kit/workspace/media-scan-worker.mjs',
    'extensions/courtyard-workspace/command-palette.js',
    'extensions/courtyard-workspace/drawing-comparison.js',
    'extensions/courtyard-workspace/emblem-optics.webp',
    'extensions/courtyard-workspace/bundle.css',
  ]) {
    assert.ok(runtimePaths.has(required), `manifest runtimeRequired must include ${required}`);
  }
  // Never include personal secrets/chats/backend.json
  for (const p of runtimePaths) {
    assert.doesNotMatch(p, /secrets\.json|backend\.json|chats\/|qq\/store\//i, `personal data leaked into manifest: ${p}`);
  }

  // Missing dependency detection pinpoints exact importer & missing target in an isolated mini repo
  const miniRoot = makeTempDir('tavern-d6-missing-');
  try {
    fs.mkdirSync(path.join(miniRoot, 'extensions/courtyard-workspace'), { recursive: true });
    fs.mkdirSync(path.join(miniRoot, 'tavern-kit/qq'), { recursive: true });
    fs.writeFileSync(path.join(miniRoot, 'tavern-kit/qq/server.mjs'), "import { missingHelper } from './does-not-exist.mjs';\n");
    const analysis = analyzeProjectDependencies(miniRoot);
    const hit = analysis.missingDependencies.find(m => m.from === 'tavern-kit/qq/server.mjs' && m.specifier === './does-not-exist.mjs');
    assert.ok(hit, 'dependency analyzer must report exact importer and missing specifier');
  } finally {
    fs.rmSync(miniRoot, { recursive: true, force: true });
  }
});

// ============================================================================
// D7: Deterministic 120ms delayed OneBot receipt proves 400 guard during send
//     and deterministic 200 after waiting for terminal state
// ============================================================================

test('D7: 120ms delayed OneBot receipt rejects /api/binding while sending (400) and succeeds deterministically once terminal', async t => {
  const env = await createQQIntegrationEnv(t, { receiptDelayMs: 120, agyAllowed: true });
  const friend = {
    kind: 'private', target: '20001', label: '延迟回执好友', character: 'role.png',
    enabled: true, source: 'agy', model: 'gemini-4-neon-high', effort: 'high',
  };
  await env.setPref('/api/binding', friend);
  await env.setPref('/api/enabled', { enabled: true });

  const outBefore = env.outgoing.length;
  env.inject({ target: '20001', text: '测试120ms延迟回执' });
  // Wait ONLY for OneBot server to receive send_private_msg (receipt is still delayed 120ms!)
  await until(() => env.outgoing.length, n => n === outBefore + 1);
  // Production guard MUST reject /api/binding with HTTP 400 while run.current is still active!
  const midState = await env.getState();
  assert.ok(midState.queue.active, 'run.current must still be active before delayed receipt arrives');
  const premature = await env.call('/api/binding', {
    ...friend, source: 'custom', model: 'gpt-5.4',
    account: midState.preferenceAccount || midState.account, revision: midState.revision,
  });
  assert.equal(premature.status, 400, 'production guard must reject premature binding edit during delayed receipt');

  // Now wait for actual business completion (receipt confirmed, persisted, run.current released)
  await until(env.getState, s => !s.queue.active && !s.jobs.some(j => ['working', 'sending'].includes(j.status)));
  const updated = await env.setPref('/api/binding', { ...friend, source: 'custom', model: 'gpt-5.4' });
  assert.equal(updated.state.bindings.find(b => b.target === '20001').model, 'gpt-5.4');
});

// ============================================================================
// D8: Single shared character config resolver wired into production app.js & presets.js,
//     A -> B -> A race protection, honest connection failure, session priority & QQ isolation
// ============================================================================

test('D8: production app.js/presets.js share one resolveCharacterConfig, block stale A->B->A overwrites, and fail cleanly without conflicting partial state', async () => {
  // 1) Exact same function identity across backend, frontend & tests!
  assert.equal(backendResolveCharacterConfig, frontendResolveCharacterConfig, 'backend and frontend must share the exact same resolveCharacterConfig function');
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/app.js'), 'utf8');
  const presetsSrc = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/presets.js'), 'utf8');
  assert.match(appSrc, /createCharacterConfigApplier/, 'app.js must use shared character-config applier');
  assert.match(presetsSrc, /createCharacterConfigApplier/, 'presets.js must use shared character-config applier');

  // 2) Full A -> B -> A rapid switch + slow connection race + connection failure + session override + outgoing payload check
  const ctx = {
    groupId: null,
    characterId: 0,
    chatId: 'chat-A-1',
    characters: [{ avatar: 'charA.png', name: '角色A' }, { avatar: 'charB.png', name: '角色B' }],
    chatCompletionSettings: { chat_completion_source: 'custom', custom_model: 'gpt-default' },
    getChatCompletionModel() { return this.chatCompletionSettings.custom_model; },
    extensionSettings: {
      courtyardWorkspace: { agyModel: '', reasoningByModel: {}, webSearch: false, compactionK: 256, sessionOverrides: {} },
      courtyardVoice: { mode: 'preview', speed: 1 },
      courtyardDrawing: { engine: 'anima-aesthetic', motif: 'auto' },
      sd: { comfy_workflow: 'anima-preview.json' },
    },
    saveCount: 0,
    saveSettingsDebounced() { this.saveCount++; },
  };

  const presetA = { character: 'charA.png', isCharacterDefault: true, source: 'agy', model: 'gemini-4-neon-high', effort: 'high', webSearch: true, voiceMode: 'quality', voiceSpeed: 1.2, imageMode: 'quality', drawingEngine: 'krea2-turbo', contextK: 512 };
  const presetB = { character: 'charB.png', isCharacterDefault: true, source: 'deepseek', model: 'deepseek-v4-pro', effort: 'low', webSearch: false, voiceMode: 'preview', voiceSpeed: 0.9, imageMode: 'preview', drawingEngine: 'mossyume', contextK: 128 };

  const appliedLog = [];
  const errorsLog = [];
  const executorCalls = [];
  let slowSelectResolve = null;
  let failNextSelect = false;

  const applier = createCharacterConfigApplier({
    getContext: () => ctx,
    selectConnection: async (source, model, effort, options = {}) => {
      executorCalls.push({ source, model, effort, origin: options.origin, scopeKey: options.scopeKey });
      if (failNextSelect) {
        failNextSelect = false;
        throw Error('模拟连接失败：网关离线');
      }
      if (model === 'deepseek-v4-pro' && !slowSelectResolve) {
        await new Promise(r => { slowSelectResolve = r; });
      }
      if (options.guard && !options.guard()) {
        return { ok: false, superseded: true };
      }
      if (source === 'agy') {
        ctx.extensionSettings.courtyardWorkspace.agyModel = model;
        ctx.extensionSettings.courtyardWorkspace.reasoningByModel[`agy|${model.replace(/-(?:minimal|low|medium|high|xhigh|max)$/, '')}`] = effort;
      } else {
        ctx.extensionSettings.courtyardWorkspace.agyModel = '';
        ctx.chatCompletionSettings.chat_completion_source = source;
        ctx.chatCompletionSettings.custom_model = model;
      }
      return { ok: true, superseded: false };
    },
    resolveImageWorkflow: mode => (mode === 'quality' ? 'anima-quality.json' : 'anima-preview.json'),
    onApplied: ev => appliedLog.push(ev),
    onError: err => errorsLog.push(err.message),
  });

  // Switch to A -> succeeds cleanly
  const resA = await applier.apply({ avatar: 'charA.png', characterPreset: presetA });
  assert.equal(resA.ok, true);
  assert.equal(ctx.extensionSettings.courtyardWorkspace.agyModel, 'gemini-4-neon-high');
  assert.equal(ctx.extensionSettings.courtyardWorkspace.webSearch, true);
  assert.equal(ctx.extensionSettings.courtyardVoice.mode, 'quality');
  assert.equal(ctx.extensionSettings.courtyardDrawing.engine, 'krea2-turbo');
  assert.equal(ctx.extensionSettings.sd.comfy_workflow, 'anima-quality.json');

  // Rapid switch A -> B (slow!) -> immediately back to A BEFORE B's selectConnection finishes!
  ctx.characterId = 1; ctx.chatId = 'chat-B-1';
  const slowBPromise = applier.apply({ avatar: 'charB.png', characterPreset: presetB });
  await wait(10); // B is now awaiting slow selectConnection
  ctx.characterId = 0; ctx.chatId = 'chat-A-1';
  // Explicit session override on A (wins over presetA: model -> claude-opus, webSearch -> false!)
  const sessionOverrideA = { source: 'agy', model: 'claude-opus-5-5-medium', effort: 'medium', webSearch: false };
  const resBackA = await applier.apply({ avatar: 'charA.png', characterPreset: presetA, sessionSettings: sessionOverrideA });
  assert.equal(resBackA.ok, true);
  assert.equal(resBackA.config.model, 'claude-opus-5-5-medium');
  assert.equal(resBackA.provenance.model, 'session');
  assert.equal(resBackA.config.webSearch, false);
  assert.equal(resBackA.provenance.webSearch, 'session');
  // Now resolve stale B's selectConnection -> MUST be discarded as stale and NOT overwrite A's model, effort, webSearch, or drawing!
  slowSelectResolve();
  const resB = await slowBPromise;
  assert.equal(resB.ok, false);
  assert.equal(resB.stale, true);
  assert.equal(ctx.extensionSettings.courtyardWorkspace.agyModel, 'claude-opus-5-5-medium', 'stale B switch MUST NOT overwrite A final agyModel');
  assert.equal(ctx.extensionSettings.courtyardWorkspace.reasoningByModel['agy|claude-opus-5-5'], 'medium', 'stale B switch MUST NOT overwrite A effort');
  assert.equal(ctx.extensionSettings.courtyardWorkspace.webSearch, false, 'stale B switch MUST NOT overwrite A');
  assert.equal(ctx.extensionSettings.courtyardDrawing.engine, 'krea2-turbo', 'stale B drawingEngine MUST NOT overwrite A');

  // Connection failure MUST NOT swallow error, MUST NOT write conflicting reasoningByModel or emit onApplied!
  const appliedCountBeforeFail = appliedLog.length;
  failNextSelect = true;
  ctx.characterId = 1; ctx.chatId = 'chat-B-2';
  const failRes = await applier.apply({ avatar: 'charB.png', characterPreset: presetB });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.connectionFailed, true);
  assert.equal(appliedLog.length, appliedCountBeforeFail, 'failed connection must NEVER emit onApplied');
  assert.equal(errorsLog.length, 1);
  assert.equal(ctx.extensionSettings.courtyardWorkspace.reasoningByModel['deepseek-v4-pro'], undefined, 'failed model switch must NOT write conflicting reasoningByModel');

  // QQ channel policy guardrail ALWAYS supersedes characterPreset
  const qqResolved = backendResolveCharacterConfig({
    appDefaults: { source: 'custom', model: 'gpt-default', webSearch: false, imageMode: 'preview' },
    characterPreset: presetA, // tries to enable webSearch: true and imageMode: 'quality'
    channelPolicy: { allowWebSearch: false, allowedImageModes: ['preview'] },
  });
  assert.equal(qqResolved.config.webSearch, false);
  assert.equal(qqResolved.provenance.webSearch, 'channel_policy');
  assert.equal(qqResolved.config.imageMode, 'preview');
  assert.equal(qqResolved.provenance.imageMode, 'channel_policy');
});
