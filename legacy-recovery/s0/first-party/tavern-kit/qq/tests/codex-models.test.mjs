import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  createCodexQuotaGuard,
  isCodexQuotaError,
  parseCodexRateHeaders,
  parseCodexUsagePayload,
} from '../../gateway/quota.mjs';
import { createModelsAndProvidersRoutes } from '../../workspace/models.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

test('parseCodexRateHeaders parses Codex primary (5h) and secondary (weekly) used percentages', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const headers = new Headers({
    'x-codex-primary-used-percent': '38',
    'x-codex-primary-reset-after-seconds': '7200',
    'x-codex-secondary-used-percent': '22.5',
    'x-codex-secondary-reset-at': String(Math.floor((now + 86400_000) / 1000)),
  });
  const parsed = parseCodexRateHeaders(headers, now);
  assert.ok(parsed);
  assert.equal(parsed.fiveHourPct, 62);
  assert.equal(parsed.weeklyPct, 77.5);
  assert.equal(parsed.fiveHourReset, new Date(now + 7200_000).toISOString());
  assert.equal(parsed.weeklyReset, new Date(now + 86400_000).toISOString());
});

test('parseCodexUsagePayload parses ChatGPT backend-api wham usage structure', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const parsed = parseCodexUsagePayload({
    rate_limit: {
      primary_window: { used_percent: 85, reset_after_seconds: 1800 },
      secondary_window: { used_percent: 40, reset_at: Math.floor((now + 3600_000) / 1000) },
    },
  }, now);
  assert.ok(parsed);
  assert.equal(parsed.fiveHourPct, 15);
  assert.equal(parsed.weeklyPct, 60);
});

test('createCodexQuotaGuard enforces 5h/weekly dual fuse, manual fuse, QQ group gate, and 429 cooldown', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-quota-'));
  try {
    let clock = Date.parse('2026-12-16T12:00:00Z');
    const configFile = path.join(tmp, 'codex-config.json');
    const guard = createCodexQuotaGuard({ configFile, now: () => clock });

    // Healthy initially
    assert.doesNotThrow(() => guard.assertAllowed());

    // Capture 5h remaining = 8% (below default 10% threshold) -> trips fuse
    guard.observeHeaders(new Headers({
      'x-codex-primary-used-percent': '92',
      'x-codex-secondary-used-percent': '20',
    }));
    const snap1 = guard.snapshot();
    assert.equal(snap1.codex.tripped, true);
    assert.equal(snap1.codex.fiveHourPct, 8);
    assert.throws(() => guard.assertAllowed(), err => err.fused === true && err.statusCode === 429);

    // Lower 5h threshold to 5%, trip weekly instead (weekly remaining = 12% < 15%)
    guard.updateConfig({ fiveHourMinRemainingPct: 5 });
    guard.observeHeaders(new Headers({
      'x-codex-primary-used-percent': '50',
      'x-codex-secondary-used-percent': '88',
    }));
    assert.equal(guard.snapshot().codex.tripped, true);
    assert.match(guard.snapshot().codex.summary, /周剩余/);

    // Restore healthy quota, test manual fuse & group toggle persistence
    guard.observeHeaders(new Headers({
      'x-codex-primary-used-percent': '10',
      'x-codex-secondary-used-percent': '10',
    }));
    assert.equal(guard.snapshot().codex.tripped, false);
    guard.updateConfig({ manualFuse: true, groupEnabled: false });
    assert.throws(() => guard.assertAllowed(), err => /手动/.test(err.message));

    // Reload from disk verifies persistence
    const reloaded = createCodexQuotaGuard({ configFile, now: () => clock });
    assert.equal(reloaded.snapshot().config.manualFuse, true);
    assert.equal(reloaded.snapshot().config.groupEnabled, false);

    // Disable manual fuse, test QQ group gate and 429 cooldown
    reloaded.updateConfig({ manualFuse: false });
    assert.throws(() => reloaded.assertAllowed({ channel: 'qq', kind: 'group' }), err => /QQ 群聊/.test(err.message));
    assert.doesNotThrow(() => reloaded.assertAllowed({ channel: 'qq', kind: 'private' }));

    assert.equal(isCodexQuotaError('HTTP 429 usage_limit_reached'), true);
    reloaded.recordRuntimeQuotaError('rate_limit_exceeded');
    assert.equal(reloaded.snapshot().codex.tripped, true);
    clock += 16 * 60_000;
    assert.equal(reloaded.snapshot().codex.tripped, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('models routes proxy Codex, mask DeepSeek keys, report overview, and manage multi-voice profiles', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'models-routes-'));
  const dataDir = path.join(tmp, 'data');
  const sourceDir = path.join(tmp, 'source');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, 'secrets.json'), JSON.stringify({
    api_key_deepseek: 'sk-test-1234567890abcdef',
  }));
  const adminToken = 'test-admin-token-0123456789abcdef';
  fs.writeFileSync(path.join(dataDir, '.gateway-admin.token'), adminToken);

  // Tiny mock gateway server
  let manualFuse = false;
  const mockGw = http.createServer(async (req, res) => {
    if (req.headers['x-admin-token'] !== adminToken) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'forbidden' }));
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.url === '/admin/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ authenticated: true, email: 'test@example.com', baseUrl: 'http://127.0.0.1:9090/v1', quota: { config: { manualFuse }, codex: { tripped: manualFuse, fiveHourPct: 80, weeklyPct: 90 } } }));
    }
    if (req.url === '/admin/models' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'gpt-6-work', display_name: 'GPT-6 Work' }] }));
    }
    if (req.url === '/admin/test' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ text: '订阅连接成功。', model: body.model }));
    }
    if (req.url === '/admin/fuse' && req.method === 'POST') {
      if (typeof body.manualFuse === 'boolean') manualFuse = body.manualFuse;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ config: { manualFuse, groupEnabled: true }, codex: { tripped: manualFuse, fiveHourPct: 80, weeklyPct: 90, summary: manualFuse ? '手动熔断' : '正常' } }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ config: { manualFuse, groupEnabled: true }, codex: { tripped: manualFuse, fiveHourPct: 80, weeklyPct: 90 } }));
  });
  await new Promise(resolve => mockGw.listen(0, '127.0.0.1', resolve));
  const gwPort = mockGw.address().port;

  try {
    const events = [];
    let lastStatus = 0, lastPayload = null;
    const json = (res, status, value) => { lastStatus = status; lastPayload = value; };
    const routes = createModelsAndProvidersRoutes({
      root: REPO_ROOT,
      source: sourceDir,
      dataDir,
      json,
      publish: (ev, data) => events.push([ev, data]),
      gatewayUrl: `http://127.0.0.1:${gwPort}`,
      comfyUrl: 'http://127.0.0.1:1',
      voiceUrl: 'http://127.0.0.1:1',
    });

    // 1. Codex status proxy
    await routes.handle({ method: 'GET' }, {}, new URL('http://127.0.0.1/api/codex/status'), {});
    assert.equal(lastStatus, 200);
    assert.equal(lastPayload.online, true);
    assert.equal(lastPayload.email, 'test@example.com');

    // 2. Codex manual fuse toggle broadcasts SSE
    await routes.handle({ method: 'POST' }, {}, new URL('http://127.0.0.1/api/codex/fuse'), { manualFuse: true });
    assert.equal(lastStatus, 200);
    assert.equal(lastPayload.config.manualFuse, true);
    assert.ok(events.some(([ev]) => ev === 'codex-quota'));
    const groupCheck = await routes.isCodexGroupAllowed();
    assert.equal(groupCheck.allowed, false);

    // 2b. Codex test auto-resolves first model when body.model is omitted and returns text + model
    await routes.handle({ method: 'POST' }, {}, new URL('http://127.0.0.1/api/codex/test'), {});
    assert.equal(lastStatus, 200);
    assert.equal(lastPayload.model, 'gpt-6-work');
    assert.match(lastPayload.text, /订阅连接成功/);
    assert.ok(routes.snapshotCodexQuota());

    // 3. DeepSeek status masks secret (never exposes full key)
    await routes.handle({ method: 'GET' }, {}, new URL('http://127.0.0.1/api/deepseek/status'), {});
    assert.equal(lastStatus, 200);
    assert.equal(lastPayload.configured, true);
    assert.ok(!JSON.stringify(lastPayload).includes('1234567890'));
    assert.match(lastPayload.masked, /^sk-te…cdef$/);

    // 4. Models overview returns 5 drawing engines + hardware info
    await routes.handle({ method: 'GET' }, {}, new URL('http://127.0.0.1/api/models/overview'), {});
    assert.equal(lastStatus, 200);
    assert.equal(lastPayload.drawing.groups.length, 5);
    assert.ok(lastPayload.hardware.ramTotalGB > 0);

    // 5. Voice profile add rejects non-WAV and accepts valid RIFF WAV
    const fakeWav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(2048, 0)]);
    await routes.handle({ method: 'POST' }, {}, new URL('http://127.0.0.1/api/voice/profiles/add'), {
      name: '测试音色',
      text: '主人你好呀',
      audio: fakeWav.toString('base64'),
      activate: false,
    });
    assert.equal(lastStatus, 200);
    const added = lastPayload.profiles.find(p => p.name === '测试音色');
    assert.ok(added);

    await assert.rejects(() => routes.handle({ method: 'POST' }, {}, new URL('http://127.0.0.1/api/voice/profiles/add'), {
      name: '坏文件',
      text: '测试',
      audio: Buffer.alloc(2048, 65).toString('base64'),
    }), /WAV/);

    await routes.handle({ method: 'POST' }, {}, new URL('http://127.0.0.1/api/voice/profiles/delete'), { id: added.id });
    assert.equal(lastStatus, 200);
    assert.ok(!lastPayload.profiles.some(p => p.id === added.id));
  } finally {
    await new Promise(resolve => mockGw.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('desktop app tray and frontend wiring include 1:1 Codex quota fuse and merged Model Manager', () => {
  const connJs = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/connections.js'), 'utf8');
  assert.match(connJs, /mountAgyQuotaCard/);
  assert.match(connJs, /mountCodexCard/);
  assert.match(connJs, /mountDeepSeekCard/);

  const wbJs = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/workbench.js'), 'utf8');
  assert.match(wbJs, /运行任务/);
  assert.match(wbJs, /模型与模块/);
  assert.match(wbJs, /createModelManager/);

  const trayRs = fs.readFileSync(path.join(REPO_ROOT, 'desktop-app/src-tauri/src/tray.rs'), 'utf8');
  assert.match(trayRs, /toggle_agy_fuse/);
  assert.match(trayRs, /toggle_codex_fuse/);
  assert.match(trayRs, /Codex 额度紧急手动熔断/);

  const libRs = fs.readFileSync(path.join(REPO_ROOT, 'desktop-app/src-tauri/src/lib.rs'), 'utf8');
  assert.match(libRs, /CloseRequested/);
  assert.match(libRs, /prevent_close/);
  assert.match(libRs, /window_is_maximized/);

  const buildRs = fs.readFileSync(path.join(REPO_ROOT, 'desktop-app/src-tauri/build.rs'), 'utf8');
  assert.match(buildRs, /AppManifest::new\(\)\.commands/);
  assert.match(buildRs, /window_minimize/);
  assert.match(buildRs, /window_toggle_maximize/);
  assert.match(buildRs, /window_close_to_tray/);

  const capJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'desktop-app/src-tauri/capabilities/default.json'), 'utf8'));
  assert.ok(capJson.remote?.urls?.includes('http://127.0.0.1:*'));
  assert.ok(capJson.permissions.includes('allow-window-minimize'));
  assert.ok(capJson.permissions.includes('allow-window-toggle-maximize'));
  assert.ok(capJson.permissions.includes('allow-window-close-to-tray'));
  assert.ok(capJson.permissions.includes('core:window:allow-start-dragging'));

  const liquidJs = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/liquid-controls.js'), 'utf8');
  assert.match(liquidJs, /\.cw-tauri-controls > button/);

  const desktopCss = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/desktop.css'), 'utf8');
  assert.match(desktopCss, /user-select:\s*none/);
  assert.match(desktopCss, /#chat \.mes_text[\s\S]*user-select:\s*text/);
});

test('nav submenus, liquid-controls visibility, SSE snapshot dedup, codex-panel contracts, and 4-provider liquid-metal emblems are wired', async () => {
  // 1. Bridge SSE snapshot topics do not drop same-seq initial agy-quota / codex-quota frames
  const bridgeJs = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/bridge-client.js'), 'utf8');
  assert.match(bridgeJs, /SNAPSHOT_TOPICS[\s\S]*agy-quota[\s\S]*codex-quota/);
  assert.match(bridgeJs, /SNAPSHOT_TOPICS\.has\(name\) \? seqNum < lastSeq : seqNum <= lastSeq/);

  // 2. Codex panel reads gateway profiles (client_id / authorized / active), opens OAuth url, syncs server-side without browser localKey, & reads test.text
  const codexJs = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/codex-panel.js'), 'utf8');
  assert.match(codexJs, /p\.client_id/);
  assert.match(codexJs, /p\.authorized/);
  assert.match(codexJs, /openExternalUrl\(res\.url\)/);
  assert.match(codexJs, /\/api\/codex\/sync-sillytavern/);
  assert.doesNotMatch(codexJs, /st\?\.localKey|st\.localKey/);
  assert.match(codexJs, /res\?\.text \|\| res\?\.reply/);

  // 3. Stage-1 details submenu only closes its own open drawers and guards active siblings
  const navOwnerJs = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/app.js'), 'utf8');
  assert.doesNotMatch(navOwnerJs, /!details\.open && details\.querySelector\('\.openDrawer'\)\) closePanel\(undefined/);
  assert.match(navOwnerJs, /!sibling\.querySelector\('\.drawer-content\.openDrawer'\)/);

  // 4. Liquid controls checks inert/hidden/off-chat visibility and wakes engine on hide
  const liquidJs = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/liquid-controls.js'), 'utf8');
  assert.match(liquidJs, /function isHostHidden/);
  assert.match(liquidJs, /\[inert\]/);
  assert.match(liquidJs, /cw:pill-settled/);
  assert.match(liquidJs, /cw:subtab-changed/);

  // 5. Four-provider optical liquid-metal emblems cover Gemini, OpenAI, Claude, DeepSeek
  // with authentic company icon + wordmark SVGs (including Anthropic's backslash wordmark) and RGSS anti-aliasing
  const { getProviderMeta } = await import('../../../extensions/courtyard-workspace/provider-emblem.js');
  const expectedCompanies = { gemini: 'Google', openai: 'OpenAI', claude: 'Anthropic', deepseek: 'DeepSeek' };
  for (const key of ['gemini', 'openai', 'claude', 'deepseek']) {
    const meta = getProviderMeta(key);
    assert.equal(meta.key, key);
    assert.equal(meta.company, expectedCompanies[key]);
    assert.equal(meta.poolTint.length, 3);
    assert.equal(meta.rimTint.length, 3);
    assert.match(meta.markSvg, /^<svg\b/);
    assert.match(meta.wordmarkSvg, /^<svg\b/);
    assert.equal(meta.subtitle, undefined, 'no invented poetic subtitle text');
  }
  const appJs = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/app.js'), 'utf8');
  assert.match(appJs, /setupProviderEmblems/);
  assert.match(appJs, /registerProviderOrb/);
  assert.match(appJs, /cw-model-menu-hero/);
  assert.match(appJs, /cw-provider-brand/);
  assert.match(appJs, /cw-latest-reply/);
  assert.match(appJs, /cw-reply-meta-bar/);
  assert.match(appJs, /createEmblemElement\('pill'\)/);
  assert.match(appJs, /createEmblemElement\('hero'\)/);

  const emblemJs = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/provider-emblem.js'), 'utf8');
  assert.match(emblemJs, /evalOpticalCaustic/);
  assert.match(emblemJs, /uSpin/);
  assert.match(emblemJs, /export function registerProviderOrb/);

  const qqJs = fs.readFileSync(path.join(REPO_ROOT, 'extensions/courtyard-workspace/qq.js'), 'utf8');
  assert.match(qqJs, /cw-qq-model-pill/);
  assert.match(qqJs, /cw-qq-latest-reply/);
  assert.match(qqJs, /registerProviderOrb/);
});

test('R5: Codex quota refresh failure marks cached & SSE-reconnect snapshots stale without leaking old numbers as current, and guards slow out-of-order refreshes', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-r5-'));
  const dataDir = path.join(tmp, 'data');
  const sourceDir = path.join(tmp, 'source');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(sourceDir, { recursive: true });
  const adminToken = 'r5-admin-token-0123456789';
  fs.writeFileSync(path.join(dataDir, '.gateway-admin.token'), adminToken);

  let mode = 'online-75'; // 'online-75' | 'offline' | 'online-61' | 'slow-stale'
  let manualFuse = false;
  let releaseSlow = null;
  let slowHit = null;
  const mockGw = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (mode === 'offline') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'gateway offline' }));
    }
    if (req.url.startsWith('/admin/fuse') && req.method === 'POST') {
      if (typeof body.manualFuse === 'boolean') manualFuse = body.manualFuse;
    }
    if (req.url.startsWith('/admin/quota') && mode === 'slow-stale') {
      mode = 'online-61';
      slowHit?.();
      await new Promise(resolve => { releaseSlow = resolve; });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ checkedAt: Date.now() - 5000, config: { manualFuse, groupEnabled: true }, codex: { allowed: !manualFuse, tripped: manualFuse, fiveHourPct: 75, weeklyPct: 80, summary: '旧慢请求' } }));
    }
    const pct = mode === 'online-61' ? 61 : 75;
    const quota = { checkedAt: Date.now(), config: { manualFuse, groupEnabled: true }, codex: { allowed: !manualFuse, tripped: manualFuse, fiveHourPct: pct, weeklyPct: pct + 5, summary: `剩余 ${pct}%` } };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/admin/state') return res.end(JSON.stringify({ authenticated: true, email: 'r5@example.com', baseUrl: 'http://127.0.0.1:9090/v1', quota }));
    return res.end(JSON.stringify(quota));
  });
  await new Promise(resolve => mockGw.listen(0, '127.0.0.1', resolve));
  const gwPort = mockGw.address().port;

  try {
    const events = [];
    let lastPayload = null;
    const json = (_res, _status, value) => { lastPayload = value; };
    const routes = createModelsAndProvidersRoutes({
      root: REPO_ROOT, source: sourceDir, dataDir, json,
      publish: (ev, data) => events.push([ev, data]),
      gatewayUrl: `http://127.0.0.1:${gwPort}`,
      comfyUrl: 'http://127.0.0.1:1', voiceUrl: 'http://127.0.0.1:1',
    });

    // 0. First-boot offline before any success
    mode = 'offline';
    await routes.handle({ method: 'GET' }, {}, new URL('http://127.0.0.1/api/codex/quota?refresh=1'), {});
    assert.equal(lastPayload.stale, true);
    assert.equal(lastPayload.codex.fiveHourPct, null);
    assert.equal(lastPayload.lastSuccessAt, 0);
    assert.equal(routes.snapshotCodexQuota().codex.fiveHourPct, null);
    assert.equal(routes.snapshotCodexQuota().stale, true);

    // 1. Online 75%
    mode = 'online-75';
    await routes.handle({ method: 'GET' }, {}, new URL('http://127.0.0.1/api/codex/quota?refresh=1'), {});
    assert.equal(lastPayload.stale, false);
    assert.equal(lastPayload.codex.fiveHourPct, 75);
    assert.equal(routes.snapshotCodexQuota().codex.fiveHourPct, 75);
    assert.ok(lastPayload.lastSuccessAt > 0);

    // 2. Gateway goes offline -> refresh fails -> HTTP AND SSE reconnect snapshot BOTH clear live 75% to null and mark stale with lastSuccess=75
    mode = 'offline';
    await routes.handle({ method: 'GET' }, {}, new URL('http://127.0.0.1/api/codex/quota?refresh=1'), {});
    const reconnectSnap = routes.snapshotCodexQuota();
    assert.equal(lastPayload.stale, true, 'HTTP response must be marked stale on refresh failure');
    assert.equal(lastPayload.codex.fiveHourPct, null, 'current fiveHourPct must be null when stale, not 75 or 0');
    assert.equal(lastPayload.lastSuccess?.fiveHourPct, 75, 'lastSuccess must preserve previous 75% explicitly');
    assert.equal(reconnectSnap.stale, true, 'SSE reconnect snapshot must ALSO be stale (no stale 75%回流)');
    assert.equal(reconnectSnap.codex.fiveHourPct, null, 'SSE reconnect snapshot must NOT return 75% as current');
    assert.equal(reconnectSnap.lastSuccess?.fiveHourPct, 75);
    assert.ok(reconnectSnap.lastError);
    assert.equal(events.at(-1)[0], 'codex-quota');
    assert.equal(events.at(-1)[1].codex.fiveHourPct, null);

    // 3. Manual fuse ON & OFF while offline keeps stale status & updates tripped state consistently
    await routes.handle({ method: 'POST' }, {}, new URL('http://127.0.0.1/api/codex/fuse'), { manualFuse: true });
    assert.equal(lastPayload.config.manualFuse, true);
    assert.equal(lastPayload.codex.tripped, true);
    assert.equal(routes.snapshotCodexQuota().codex.tripped, true);
    await routes.handle({ method: 'POST' }, {}, new URL('http://127.0.0.1/api/codex/fuse'), { manualFuse: false });
    assert.equal(lastPayload.config.manualFuse, false);
    assert.equal(lastPayload.codex.tripped, false);

    // 4. Slow old request (75%) starts, faster new request (61%) finishes first, then slow old request finishes -> MUST NOT overwrite 61%!
    mode = 'slow-stale';
    const slowStarted = new Promise(resolve => { slowHit = resolve; });
    const slowReq = routes.handle({ method: 'GET' }, {}, new URL('http://127.0.0.1/api/codex/quota?refresh=1'), {});
    await slowStarted;
    // Now mode flipped to 'online-61'
    await routes.handle({ method: 'GET' }, {}, new URL('http://127.0.0.1/api/codex/quota?refresh=1'), {});
    assert.equal(routes.snapshotCodexQuota().codex.fiveHourPct, 61);
    assert.equal(routes.snapshotCodexQuota().stale, false);
    releaseSlow();
    await slowReq;
    assert.equal(routes.snapshotCodexQuota().codex.fiveHourPct, 61, 'slow older refresh must not overwrite newer 61% snapshot');
    assert.equal(routes.snapshotCodexQuota().stale, false);
    assert.equal(routes.snapshotCodexQuota().lastError, '');
  } finally {
    releaseSlow?.();
    await new Promise(resolve => mockGw.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
