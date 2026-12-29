import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { ENDPOINTS } from '../config/endpoints.mjs';
import { resolveAgyBinary } from '../agy/quota.mjs';
import { DEFAULT_MODEL_REGISTRY } from '../core/model-registry.mjs';

const execFileAsync = promisify(execFile);

const ALLOWED_DOWNLOAD_ASSETS = new Set([
  'mossVae', 'anima38bEncoder', 'anima38b', 'mossEncoder', 'mossInt8',
  'krea2Vae', 'krea2Encoder', 'krea2TurboInt8', 'krea2TurboFp8', 'krea2RawInt8',
  'krea2', 'krea2Raw', 'krea2All', 'modelscope', 'all',
]);

function safeStat(filePath) {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() ? { exists: true, bytes: st.size } : { exists: false, bytes: 0 };
  } catch {
    return { exists: false, bytes: 0 };
  }
}

async function probeHardware(root) {
  const ramTotalGB = Number((os.totalmem() / (1024 ** 3)).toFixed(1));
  const ramFreeGB = Number((os.freemem() / (1024 ** 3)).toFixed(1));
  let diskFreeGB = null;
  try {
    const sf = fs.statfsSync(root);
    diskFreeGB = Number(((sf.bavail * sf.bsize) / (1024 ** 3)).toFixed(1));
  } catch {}

  let gpu = null;
  try {
    const { stdout } = await execFileAsync('nvidia-smi', [
      '--query-gpu=name,memory.total,memory.used',
      '--format=csv,noheader,nounits',
    ], { windowsHide: true, timeout: 4000 });
    const line = stdout.trim().split(/\r?\n/)[0];
    if (line) {
      const [name, totalMiB, usedMiB] = line.split(',').map(s => s.trim());
      const total = Number(totalMiB), used = Number(usedMiB);
      if (name && Number.isFinite(total)) {
        gpu = {
          name,
          vramTotalMB: total,
          vramUsedMB: Number.isFinite(used) ? used : 0,
          vramTotalGB: Number((total / 1024).toFixed(1)),
          vramUsedGB: Number(((Number.isFinite(used) ? used : 0) / 1024).toFixed(1)),
        };
      }
    }
  } catch {}

  let recommendation = '未检测到 NVIDIA 独立显卡 · 建议以云端聊天模式为主，本地生图可关闭以节省磁盘';
  let tier = 'cpu-chat';
  if (gpu) {
    if (gpu.vramTotalGB >= 11.5) {
      tier = 'high-vram';
      recommendation = `${gpu.name}（${gpu.vramTotalGB} GB 显存）· 全系 5 档绘图与语音均可高速畅跑`;
    } else if (gpu.vramTotalGB >= 7.5) {
      tier = 'mid-8gb';
      recommendation = `${gpu.name}（${gpu.vramTotalGB} GB 显存 · ${ramTotalGB} GB 内存）· 推荐 MossYume INT8 / Anima 3.8B / Krea 2 INT8 卸载路线`;
    } else {
      tier = 'low-vram';
      recommendation = `${gpu.name}（${gpu.vramTotalGB} GB 显存）· 推荐 Anima 2B 与本机语音，大模型建议云端或谨慎开启`;
    }
  }

  return { gpu, ramTotalGB, ramFreeGB, diskFreeGB, tier, recommendation };
}

async function pingJson(url, timeoutMs = 2000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json().catch(() => ({ ok: true }));
  } catch {
    return null;
  }
}

export function createModelsAndProvidersRoutes({
  root,
  source,
  dataDir,
  accountDir = dataDir,
  json,
  publish = () => {},
  drawing,
  k2Library,
  loraCatalog,
  backend,
  modelRegistry = DEFAULT_MODEL_REGISTRY,
  resourceManager = null,
  getAgyQuota = null,
  getSearchStatus = null,
  readWebSettings = null,
  gatewayUrl = ENDPOINTS.gatewayUrl,
  voiceUrl = ENDPOINTS.voiceUrl,
  comfyUrl = ENDPOINTS.comfyUrl,
} = {}) {
  const gatewayOrigin = new URL(gatewayUrl).origin;
  const adminTokenFile = path.join(accountDir, '.gateway-admin.token');
  const codexConfigFile = path.join(accountDir, 'codex-config.json');
  const voiceDataDir = path.join(dataDir, 'voice');
  const voiceSamplesDir = path.join(voiceDataDir, 'samples');
  const voiceProfilesFile = path.join(voiceDataDir, 'profiles.json');
  const legacyRefFile = path.join(root, 'tavern-kit', 'voice', 'reference.json');
  const legacyRefWav = path.join(root, 'tavern-kit', 'voice', 'reference.wav');

  // --- Gateway (Codex) secure local proxy ---
  function readGatewayAdminToken() {
    try {
      return fs.readFileSync(adminTokenFile, 'utf8').trim();
    } catch {
      return '';
    }
  }

  async function callGatewayAdmin(route, { method = 'GET', body } = {}) {
    const token = readGatewayAdminToken();
    if (!token) throw Object.assign(Error('ChatGPT Work 订阅网关尚未启动，请先确认网关服务在线。'), { statusCode: 503 });
    const headers = {
      'X-Admin-Token': token,
      Origin: gatewayOrigin,
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    };
    const res = await fetch(gatewayOrigin + route, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      signal: AbortSignal.timeout(method === 'POST' && route === '/admin/test' ? 90000 : 25000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || data?.error || `订阅网关返回 HTTP ${res.status}`;
      throw Object.assign(Error(msg), { statusCode: res.status });
    }
    return data;
  }

  function readLocalCodexConfig() {
    try {
      if (fs.existsSync(codexConfigFile)) return JSON.parse(fs.readFileSync(codexConfigFile, 'utf8'));
    } catch {}
    return { fuseEnabled: true, fiveHourMinRemainingPct: 10, weeklyMinRemainingPct: 15, manualFuse: false, groupEnabled: false, readLocalCodexCache: true };
  }

  let cachedCodexQuota = null;
  let lastSuccessCodexQuota = null;
  let codexQuotaSeq = 0;
  let appliedCodexQuotaSeq = 0;
  let inflightCodexRefresh = null;

  function extractLastSuccess(snap, nowTs) {
    if (!snap?.codex) return null;
    const hasNumbers = snap.codex.fiveHourPct != null || snap.codex.weeklyPct != null;
    const checkedAt = Number(snap.checkedAt) || (hasNumbers ? nowTs : 0);
    if (!hasNumbers) return null;
    return {
      checkedAt,
      fiveHourPct: snap.codex.fiveHourPct ?? null,
      weeklyPct: snap.codex.weeklyPct ?? null,
      fiveHourReset: snap.codex.fiveHourReset ?? null,
      weeklyReset: snap.codex.weeklyReset ?? null,
      summary: snap.codex.summary || '',
    };
  }

  function commitCodexSnapshot({ ok, snap = null, error = '', seq = ++codexQuotaSeq, configOverride = null, summaryOverride = '' }) {
    if (seq < appliedCodexQuotaSeq) {
      return cachedCodexQuota;
    }
    appliedCodexQuotaSeq = seq;
    const nowTs = Date.now();
    let unified;
    if (ok && snap) {
      const freshSuccess = extractLastSuccess(snap, nowTs);
      lastSuccessCodexQuota = freshSuccess;
      unified = {
        ...snap,
        seq,
        checkedAt: Number(snap.checkedAt) || 0,
        lastCheckedAt: nowTs,
        lastSuccessAt: lastSuccessCodexQuota?.checkedAt || 0,
        stale: Boolean(snap.lastError),
        lastError: snap.lastError || '',
        ...(lastSuccessCodexQuota ? { lastSuccess: { ...lastSuccessCodexQuota } } : {}),
      };
    } else {
      const cfg = configOverride || readLocalCodexConfig();
      const reason = String(error || '订阅网关未连接');
      unified = {
        config: cfg,
        seq,
        checkedAt: 0,
        lastCheckedAt: nowTs,
        lastSuccessAt: lastSuccessCodexQuota?.checkedAt || 0,
        stale: true,
        lastError: reason,
        lastSuccess: lastSuccessCodexQuota ? { ...lastSuccessCodexQuota } : null,
        codex: {
          allowed: !cfg.manualFuse,
          tripped: Boolean(cfg.manualFuse),
          fiveHourPct: null,
          weeklyPct: null,
          summary: summaryOverride || (cfg.manualFuse
            ? 'Codex 额度熔断生效：已手动开启 Codex 额度熔断开关'
            : reason),
        },
      };
    }
    cachedCodexQuota = unified;
    publish('codex-quota', unified);
    return unified;
  }

  function clearAccountSnapshot() {
    appliedCodexQuotaSeq = ++codexQuotaSeq;
    inflightCodexRefresh = null;
    lastSuccessCodexQuota = null;
    cachedCodexQuota = null;
    commitCodexSnapshot({ ok: true, snap: { config: readLocalCodexConfig(), codex: {} } });
  }

  function snapshotCodexQuota() {
    return cachedCodexQuota;
  }

  async function refreshCodexQuotaInternal(force = false) {
    if (!force && inflightCodexRefresh) return inflightCodexRefresh;
    const seq = ++codexQuotaSeq;
    const run = (async () => {
      try {
        const snap = await callGatewayAdmin(`/admin/quota${force ? '?refresh=1' : ''}`);
        return commitCodexSnapshot({ ok: true, snap, seq });
      } catch (err) {
        return commitCodexSnapshot({ ok: false, error: err.message, seq });
      }
    })();
    if (!force) {
      inflightCodexRefresh = run;
      try { return await run; }
      finally { if (inflightCodexRefresh === run) inflightCodexRefresh = null; }
    }
    return run;
  }

  async function warmCodexQuota(force = false) {
    const snap = await refreshCodexQuotaInternal(force);
    return snap?.stale ? null : snap;
  }

  async function isCodexGroupAllowed() {
    try {
      const state = await callGatewayAdmin('/admin/quota');
      if (state?.config?.groupEnabled === false) return { allowed: false, reason: '已禁止 QQ 群聊消耗 Codex 套餐额度。' };
      if (state?.codex?.tripped) return { allowed: false, reason: state.codex.summary };
      return { allowed: true };
    } catch {
      const cfg = readLocalCodexConfig();
      if (cfg.manualFuse) return { allowed: false, reason: '已手动开启 Codex 额度熔断开关。' };
      if (cfg.groupEnabled === false) return { allowed: false, reason: '已禁止 QQ 群聊消耗 Codex 套餐额度。' };
      return { allowed: true };
    }
  }

  // --- DeepSeek API key / balance helper ---
  function readDeepSeekKeyFromSecrets() {
    const candidates = [
      path.join(source, 'secrets.json'),
      path.join(root, 'SillyTavern', 'data', 'default-user', 'secrets.json'),
    ];
    for (const file of candidates) {
      try {
        if (!fs.existsSync(file)) continue;
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        const raw = parsed?.api_key_deepseek;
        if (typeof raw === 'string' && raw.trim()) return raw.trim();
        if (Array.isArray(raw)) {
          const active = raw.find(item => item?.active && item?.value) || raw.find(item => item?.value);
          if (active?.value) return String(active.value).trim();
        }
      } catch {}
    }
    return '';
  }

  function maskSecret(key) {
    if (!key) return '';
    if (key.length <= 10) return '****';
    return `${key.slice(0, 5)}…${key.slice(-4)}`;
  }

  // --- Multi-voice profile store ---
  function loadVoiceProfiles() {
    fs.mkdirSync(voiceSamplesDir, { recursive: true });
    let store = { activeId: '', profiles: [] };
    if (fs.existsSync(voiceProfilesFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(voiceProfilesFile, 'utf8'));
        if (Array.isArray(parsed?.profiles)) store = { activeId: String(parsed.activeId || ''), profiles: parsed.profiles };
      } catch {}
    }
    // Bootstrap from legacy reference.json + reference.wav on first read
    if (!store.profiles.length && fs.existsSync(legacyRefFile) && fs.existsSync(legacyRefWav)) {
      try {
        const legacy = JSON.parse(fs.readFileSync(legacyRefFile, 'utf8'));
        const id = 'default-voice';
        const wavName = `${id}.wav`;
        fs.copyFileSync(legacyRefWav, path.join(voiceSamplesDir, wavName));
        store = {
          activeId: id,
          profiles: [{
            id,
            name: String(legacy.name || '默认参考音色').slice(0, 60),
            text: String(legacy.text || '').slice(0, 400),
            file: wavName,
            createdAt: Date.now(),
          }],
        };
        saveVoiceProfiles(store);
      } catch {}
    }
    return store;
  }

  let voiceProfileTmpSeq = 0;
  let voiceProfileChain = Promise.resolve();
  function runVoiceProfileTx(fn) {
    const next = voiceProfileChain.catch(() => {}).then(fn);
    voiceProfileChain = next.catch(() => {});
    return next;
  }

  function saveVoiceProfiles(store) {
    fs.mkdirSync(voiceSamplesDir, { recursive: true });
    const tmp = `${voiceProfilesFile}.${process.pid}.${++voiceProfileTmpSeq}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
      fs.renameSync(tmp, voiceProfilesFile);
    } catch (err) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  // --- Model download manager (direct Mainland China via install-models.ps1) ---
  let activeDownload = null;
  let downloadEmitTimer = null;
  let downloadState = { running: false, asset: '', startedAt: 0, finishedAt: 0, status: 'idle', exitCode: null, lines: [], error: '' };

  function snapshotDownload() {
    return { ...downloadState, lines: [...downloadState.lines] };
  }

  function compactDownloadEvent(lastLine = '') {
    // Never duplicate the entire download log array inside every SSE replay frame.
    return {
      running: downloadState.running,
      asset: downloadState.asset,
      startedAt: downloadState.startedAt,
      finishedAt: downloadState.finishedAt,
      status: downloadState.status,
      exitCode: downloadState.exitCode,
      error: downloadState.error,
      lineCount: downloadState.lines.length,
      ...(lastLine ? { lastLine } : {}),
      lines: downloadState.lines.slice(-8),
    };
  }

  function emitDownloadImmediate(lastLine = '') {
    if (downloadEmitTimer) {
      clearTimeout(downloadEmitTimer);
      downloadEmitTimer = null;
    }
    publish('model-download', compactDownloadEvent(lastLine));
  }

  function pushDownloadLine(line) {
    const text = String(line || '').trim();
    if (!text) return;
    downloadState.lines.push(text);
    if (downloadState.lines.length > 60) downloadState.lines = downloadState.lines.slice(-60);
    if (!downloadEmitTimer) {
      downloadEmitTimer = setTimeout(() => {
        downloadEmitTimer = null;
        publish('model-download', compactDownloadEvent(downloadState.lines.at(-1) || ''));
      }, 150);
      downloadEmitTimer.unref?.();
    }
  }

  function syncCustomGatewayKeyToSillyTavern({ baseUrl, localKey }) {
    const secretsFile = path.join(source, 'secrets.json');
    fs.mkdirSync(path.dirname(secretsFile), { recursive: true });
    let secrets = {};
    if (fs.existsSync(secretsFile)) {
      try { secrets = JSON.parse(fs.readFileSync(secretsFile, 'utf8')) || {}; } catch { secrets = {}; }
    }
    const existing = Array.isArray(secrets.api_key_custom)
      ? secrets.api_key_custom.map(entry => ({ ...entry, active: false }))
      : typeof secrets.api_key_custom === 'string' && secrets.api_key_custom.trim()
        ? [{ id: randomUUID(), value: secrets.api_key_custom.trim(), label: 'Custom', active: false }]
        : [];
    const idx = existing.findIndex(e => e.label === 'ChatGPT Work');
    if (idx >= 0) {
      existing[idx] = { ...existing[idx], value: localKey, label: 'ChatGPT Work', active: true };
    } else {
      existing.push({ id: randomUUID(), value: localKey, label: 'ChatGPT Work', active: true });
    }
    secrets.api_key_custom = existing;
    const secTmp = `${secretsFile}.${process.pid}.${++voiceProfileTmpSeq}.tmp`;
    try {
      fs.writeFileSync(secTmp, JSON.stringify(secrets, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(secTmp, secretsFile);
    } catch (err) {
      try { if (fs.existsSync(secTmp)) fs.unlinkSync(secTmp); } catch {}
      throw err;
    }

    const settingsFile = path.join(source, 'settings.json');
    if (baseUrl && fs.existsSync(settingsFile)) {
      try {
        const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        settings.oai_settings = { ...(settings.oai_settings || {}), custom_url: baseUrl };
        const setTmp = `${settingsFile}.${process.pid}.${++voiceProfileTmpSeq}.tmp`;
        fs.writeFileSync(setTmp, JSON.stringify(settings, null, 2), 'utf8');
        fs.renameSync(setTmp, settingsFile);
      } catch {}
    }
  }

  function resolvePowerShellExe() {
    const candidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'pwsh.exe'),
    ];
    for (const c of candidates) {
      if (c && fs.existsSync(c)) return c;
    }
    for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
      if (!dir) continue;
      const p = path.join(dir, 'pwsh.exe');
      if (fs.existsSync(p)) return p;
    }
    return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  }

  function startModelDownload(asset) {
    if (!ALLOWED_DOWNLOAD_ASSETS.has(asset)) throw Error('不支持的模型资产标识。');
    if (activeDownload) throw Error(`当前正在下载 ${downloadState.asset}，请等待完成或先取消。`);
    const script = path.join(root, 'tavern-kit', 'drawing', 'install-models.ps1');
    if (!fs.existsSync(script)) throw Error('找不到本机模型下载脚本 install-models.ps1。');
    const env = { ...process.env };
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[k];
    env.NO_PROXY = '*';
    env.no_proxy = '*';
    const psExe = resolvePowerShellExe();
    const child = spawn(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Asset', asset], {
      cwd: root,
      env,
      windowsHide: true,
    });
    activeDownload = child;
    downloadState = { running: true, asset, startedAt: Date.now(), finishedAt: 0, status: 'running', exitCode: null, lines: [`开始大陆直连下载：${asset}（已强制禁用代理）`], error: '' };
    emitDownloadImmediate(downloadState.lines[0]);

    const consume = chunk => {
      for (const line of String(chunk || '').split(/\r?\n/)) pushDownloadLine(line);
    };
    child.stdout.on('data', consume);
    child.stderr.on('data', consume);
    child.on('error', err => {
      activeDownload = null;
      downloadState = { ...downloadState, running: false, finishedAt: Date.now(), status: 'failed', error: err.message };
      emitDownloadImmediate();
    });
    child.on('close', code => {
      const wasCancelled = downloadState.status === 'cancelled';
      activeDownload = null;
      downloadState = {
        ...downloadState,
        running: false,
        finishedAt: Date.now(),
        exitCode: code,
        status: wasCancelled ? 'cancelled' : code === 0 ? 'done' : 'failed',
        error: wasCancelled ? '已手动取消下载（已保存 .part 断点，下次可续传）' : code === 0 ? '' : `下载未完成（退出码 ${code}）`,
      };
      emitDownloadImmediate();
    });
    return snapshotDownload();
  }

  function cancelModelDownload() {
    if (!activeDownload) return snapshotDownload();
    downloadState.status = 'cancelled';
    try { activeDownload.kill(); } catch {}
    emitDownloadImmediate();
    return snapshotDownload();
  }

  function probeDrawingReadiness() {
    const comfyModelsDir = path.join(root, 'ComfyUI_windows_portable', 'ComfyUI', 'models');
    const groups = modelRegistry.toOverviewGroups().map(group => {
      const files = group.files.map(item => {
        const full = path.join(comfyModelsDir, item.rel);
        const st = safeStat(full);
        const part = safeStat(full + '.part');
        return {
          ...item,
          installed: st.exists,
          bytes: st.bytes,
          partialBytes: part.bytes,
          sizeMismatch: st.exists && item.expectedBytes > 0 && st.bytes !== item.expectedBytes,
        };
      });
      const ready = files.every(f => f.installed && !f.sizeMismatch);
      return {
        id: group.id,
        profileIds: group.profileIds || [group.id],
        name: group.name,
        note: group.note,
        vramMinGB: group.vramMinGB,
        bundleAsset: group.bundleAsset || '',
        capabilities: group.capabilities || [],
        channels: group.channels || [],
        ready,
        files,
      };
    });
    const readyGroups = groups.filter(g => g.ready).length;
    const missingNames = groups.filter(g => !g.ready).map(g => g.name.split('·')[0].trim());
    return {
      modelsDirExists: fs.existsSync(comfyModelsDir),
      groups,
      readyGroups,
      totalGroups: groups.length,
      missingSummary: readyGroups === 0 && missingNames.length ? missingNames.slice(0, 3).join('、') : '',
    };
  }

  function probeVoiceReadiness() {
    const voiceDir = path.join(root, 'tavern-kit', 'voice');
    const voiceProfilePath = path.join(voiceDir, 'profile.json');
    let voiceProfile = null;
    try {
      if (fs.existsSync(voiceProfilePath)) voiceProfile = JSON.parse(fs.readFileSync(voiceProfilePath, 'utf8'));
    } catch {}
    const voiceWeights = [];
    if (voiceProfile?.gpt?.file) {
      const st = safeStat(path.join(voiceDir, 'models', voiceProfile.gpt.file));
      voiceWeights.push({ id: 'gpt', label: `GPT 权重 (${voiceProfile.gpt.file})`, installed: st.exists, bytes: st.bytes, expectedBytes: voiceProfile.gpt.bytes || 0 });
    }
    if (voiceProfile?.sovits?.file) {
      const st = safeStat(path.join(voiceDir, 'models', voiceProfile.sovits.file));
      voiceWeights.push({ id: 'sovits', label: `SoVITS 权重 (${voiceProfile.sovits.file})`, installed: st.exists, bytes: st.bytes, expectedBytes: voiceProfile.sovits.bytes || 0 });
    }
    const profiles = loadVoiceProfiles();
    const activeProfile = profiles.profiles.find(p => p.id === profiles.activeId) || profiles.profiles[0] || null;
    const referenceReady = Boolean(
      activeProfile && activeProfile.text && safeStat(path.join(voiceSamplesDir, activeProfile.file)).exists
    );
    const weightsReady = voiceWeights.length === 0 ? true : voiceWeights.every(w => w.installed);
    return {
      envExists: fs.existsSync(path.join(root, 'voice-env', 'Scripts', 'python.exe')),
      voiceProfile,
      weights: voiceWeights,
      weightsReady,
      profiles,
      referenceReady,
    };
  }

  async function buildOverview() {
    const drawingDisk = probeDrawingReadiness();
    const voiceDisk = probeVoiceReadiness();
    const [hardware, comfyHealth, voiceHealth] = await Promise.all([
      probeHardware(root),
      pingJson(comfyUrl + '/system_stats', 2000),
      pingJson(voiceUrl + '/health', 2000),
    ]);

    const loraCount = (() => {
      try { return loraCatalog?.list?.().loras?.length || 0; } catch { return 0; }
    })();
    const k2Meta = (() => {
      try { return k2Library?.meta?.() || null; } catch { return null; }
    })();
    const webSettings = (() => { try { return readWebSettings?.() || {}; } catch { return {}; } })();
    const agyActiveModel = String(webSettings?.extension_settings?.courtyardWorkspace?.agyModel || '').trim();
    const oaiSource = String(webSettings?.oai_settings?.chat_completion_source || '').toLowerCase();
    const agySnap = (() => { try { return getAgyQuota?.() || null; } catch { return null; } })();
    const codexSnap = cachedCodexQuota || null;
    const dsKey = readDeepSeekKeyFromSecrets();
    const searchStatus = (() => { try { return getSearchStatus?.() || null; } catch { return null; } })();

    const agyTripped = Boolean(agySnap?.gemini?.tripped || agySnap?.thirdParty?.tripped);
    const codexTripped = Boolean(codexSnap?.codex?.tripped);
    const agyActiveGroup = /claude|gpt|^3p-/i.test(agyActiveModel || agySnap?.config?.defaultModel || '') ? 'thirdParty' : 'gemini';
    const agyPrimaryBucket = agySnap?.[agyActiveGroup] || agySnap?.gemini;
    const agyAltBucket = agyActiveGroup === 'gemini' ? agySnap?.thirdParty : agySnap?.gemini;
    const agyPrimaryName = agyActiveGroup === 'gemini' ? 'Gemini' : 'Claude / GPT';
    const agyAltName = agyActiveGroup === 'gemini' ? 'Claude / GPT' : 'Gemini';
    const agyPrimaryTripped = Boolean(agyPrimaryBucket?.tripped);
    const agyAltTripped = Boolean(agyAltBucket?.tripped);
    const agyQuotaSummary = agySnap?.checkedAt
      ? `${agyAltTripped ? `${agyPrimaryName} 正常（${agyAltName} 组熔断）` : '额度正常'} · ${agyPrimaryName} 5h ${Math.round(agyPrimaryBucket?.fiveHourPct ?? 0)}% / 周 ${Math.round(agyPrimaryBucket?.weeklyPct ?? 0)}%`
        + (agyAltBucket?.fiveHourPct != null ? ` · ${agyAltName} 5h ${Math.round(agyAltBucket.fiveHourPct)}% / 周 ${agyAltBucket.weeklyPct != null ? Math.round(agyAltBucket.weeklyPct) + '%' : '--'}` : '')
      : '待刷新额度';
    const chatProviders = [
      {
        id: 'agy',
        name: 'Antigravity（AGY）',
        active: Boolean(agyActiveModel),
        activeModel: agyActiveModel || agySnap?.config?.defaultModel || '',
        status: agyPrimaryTripped ? 'fused' : (agySnap?.lastError ? 'error' : agySnap?.checkedAt ? 'ready' : 'idle'),
        statusLabel: agyPrimaryTripped
          ? agyPrimaryBucket.summary
          : agySnap?.lastError
            ? `检查失败：${agySnap.lastError}`
            : agyQuotaSummary,
        lastCheckedAt: agySnap?.checkedAt || 0,
        lastError: agySnap?.lastError || '',
        capabilities: ['text', 'vision', 'tools', 'thinking', 'compact', 'quota_guard'],
      },
      {
        id: 'codex',
        name: 'ChatGPT Work（Codex）',
        active: !agyActiveModel && oaiSource === 'custom',
        activeModel: String(webSettings?.oai_settings?.custom_model || ''),
        status: codexTripped ? 'fused' : (codexSnap?.stale ? 'offline' : codexSnap?.checkedAt ? 'ready' : 'idle'),
        statusLabel: codexTripped
          ? (codexSnap.codex.summary || '熔断中')
          : codexSnap?.stale
            ? (codexSnap.lastError || '网关未连接')
            : codexSnap?.checkedAt
              ? `额度正常 · 5h ${Math.round(codexSnap?.codex?.fiveHourPct ?? 0)}% / 周 ${Math.round(codexSnap?.codex?.weeklyPct ?? 0)}%`
              : '待刷新额度',
        stale: Boolean(codexSnap?.stale),
        lastCheckedAt: codexSnap?.lastCheckedAt || codexSnap?.checkedAt || 0,
        lastError: codexSnap?.lastError || '',
        capabilities: ['text', 'vision', 'tools', 'thinking', 'quota_guard'],
      },
      {
        id: 'deepseek',
        name: 'DeepSeek API',
        active: !agyActiveModel && oaiSource === 'deepseek',
        activeModel: String(webSettings?.oai_settings?.deepseek_model || 'deepseek-chat'),
        configured: Boolean(dsKey),
        masked: maskSecret(dsKey),
        status: dsKey ? 'configured' : 'unconfigured',
        statusLabel: dsKey ? `已配置密钥（${maskSecret(dsKey)}）` : '未配置密钥',
        lastCheckedAt: 0,
        lastError: '',
        capabilities: ['text', 'tools', 'thinking', 'pay_per_use'],
      },
    ];

    return {
      hardware,
      chatProviders,
      drawing: {
        online: Boolean(comfyHealth),
        modelsDirExists: drawingDisk.modelsDirExists,
        groups: drawingDisk.groups,
        loraCount,
        k2: k2Meta ? {
          motifs: Number(k2Meta.motifs ?? k2Meta.motifCount ?? 0),
          characters: Number(k2Meta.characters ?? k2Meta.characterCount ?? 0),
          outfits: Number(k2Meta.outfits ?? k2Meta.outfitCount ?? 0),
        } : null,
      },
      voice: {
        online: Boolean(voiceHealth),
        envExists: voiceDisk.envExists,
        engineLabel: voiceHealth?.engine_label || voiceDisk.voiceProfile?.label || 'GPT-SoVITS v5 Turbo',
        activeVoiceName: voiceHealth?.voice_name || voiceDisk.voiceProfile?.name || '本机音色',
        referenceName: voiceHealth?.reference_name || '',
        weights: voiceDisk.weights,
        profiles: voiceDisk.profiles,
      },
      external: {
        qqMode: backend?.mode || 'external',
        qqProvider: backend?.provider || 'llbot',
        qqWebui: backend?.launcher?.webuiUrl || '',
        qqAutoStart: backend?.launcher?.autoStart !== false,
        search: {
          exaConfigured: Boolean(searchStatus?.exaConfigured),
          chromeConnected: Boolean(searchStatus?.chromeConnected),
          capabilities: ['public_search', 'chrome_fallback'],
        },
      },
      download: snapshotDownload(),
    };
  }

  async function handle(req, res, url, body) {
    const p = url.pathname;

    // --- Codex (ChatGPT Work) bridge routes ---
    if (p === '/api/codex/status' && req.method === 'GET') {
      const seq = ++codexQuotaSeq;
      try {
        const state = await callGatewayAdmin('/admin/state');
        const { localKey: _hiddenLocalKey, ...publicState } = state || {};
        const quota = state?.quota ? commitCodexSnapshot({ ok: true, snap: state.quota, seq }) : cachedCodexQuota;
        json(res, 200, { online: true, ...publicState, hasLocalKey: Boolean(_hiddenLocalKey), ...(quota ? { quota } : {}) });
      } catch (err) {
        const quota = commitCodexSnapshot({ ok: false, error: err.message, seq, summaryOverride: readLocalCodexConfig().manualFuse ? '已手动开启 Codex 额度熔断开关' : '订阅网关未连接' });
        json(res, 200, {
          online: false,
          authenticated: false,
          email: '',
          profiles: [],
          baseUrl: gatewayOrigin + '/v1',
          hasLocalKey: false,
          error: err.message,
          quota,
        });
      }
      return true;
    }
    if (p === '/api/codex/sync-sillytavern' && req.method === 'POST') {
      const state = await callGatewayAdmin('/admin/state');
      if (!state?.localKey || !state?.baseUrl) {
        throw Object.assign(Error('订阅网关未运行或尚未生成本地连接密钥。'), { statusCode: 503 });
      }
      syncCustomGatewayKeyToSillyTavern({ baseUrl: state.baseUrl, localKey: state.localKey });
      let models = [];
      try {
        const listed = await callGatewayAdmin('/admin/models', { method: 'POST', body: {} });
        const rawList = Array.isArray(listed?.data) ? listed.data : Array.isArray(listed?.models) ? listed.models : [];
        models = rawList.map(m => m?.id || m).filter(Boolean);
      } catch {}
      json(res, 200, { ok: true, synced: true, baseUrl: state.baseUrl, models });
      return true;
    }
    if (p === '/api/codex/quota' && req.method === 'GET') {
      const force = url.searchParams.get('refresh') === '1';
      const snap = await refreshCodexQuotaInternal(force);
      json(res, 200, snap);
      return true;
    }
    if (p === '/api/codex/fuse' && req.method === 'POST') {
      const seq = ++codexQuotaSeq;
      try {
        const snap = await callGatewayAdmin('/admin/fuse', { method: 'POST', body: body || {} });
        const committed = commitCodexSnapshot({ ok: true, snap, seq });
        json(res, 200, committed);
      } catch (err) {
        const current = readLocalCodexConfig();
        const next = { ...current };
        if (typeof body?.fuseEnabled === 'boolean') next.fuseEnabled = body.fuseEnabled;
        if (typeof body?.manualFuse === 'boolean') next.manualFuse = body.manualFuse;
        if (typeof body?.groupEnabled === 'boolean') next.groupEnabled = body.groupEnabled;
        if (typeof body?.readLocalCodexCache === 'boolean') next.readLocalCodexCache = body.readLocalCodexCache;
        if (body?.fiveHourMinRemainingPct !== undefined) next.fiveHourMinRemainingPct = Math.max(0, Math.min(95, Math.round(Number(body.fiveHourMinRemainingPct) || 0)));
        if (body?.weeklyMinRemainingPct !== undefined) next.weeklyMinRemainingPct = Math.max(0, Math.min(95, Math.round(Number(body.weeklyMinRemainingPct) || 0)));
        fs.mkdirSync(path.dirname(codexConfigFile), { recursive: true });
        const codexTmp = `${codexConfigFile}.${process.pid}.${++voiceProfileTmpSeq}.tmp`;
        try {
          fs.writeFileSync(codexTmp, JSON.stringify(next, null, 2));
          fs.renameSync(codexTmp, codexConfigFile);
        } catch (writeErr) {
          try { if (fs.existsSync(codexTmp)) fs.unlinkSync(codexTmp); } catch {}
          throw writeErr;
        }
        const committed = commitCodexSnapshot({
          ok: false,
          error: err.message,
          seq,
          configOverride: next,
          summaryOverride: next.manualFuse ? 'Codex 额度熔断生效：已手动开启 Codex 额度熔断开关' : '已保存本地熔断策略（订阅网关离线）',
        });
        json(res, 200, committed);
      }
      return true;
    }
    if (p === '/api/codex/login' && req.method === 'POST') {
      const data = await callGatewayAdmin('/admin/login', { method: 'POST', body: { clientId: String(body?.clientId || '') } });
      json(res, 200, data);
      return true;
    }
    if (p === '/api/codex/select' && req.method === 'POST') {
      const data = await callGatewayAdmin('/admin/select', { method: 'POST', body: { clientId: String(body?.clientId || '') } });
      clearAccountSnapshot();
      json(res, 200, data);
      return true;
    }
    if (p === '/api/codex/logout' && req.method === 'POST') {
      const data = await callGatewayAdmin('/admin/logout', { method: 'POST', body: {} });
      clearAccountSnapshot();
      json(res, 200, data);
      return true;
    }
    if (p === '/api/codex/models' && req.method === 'POST') {
      const data = await callGatewayAdmin('/admin/models', { method: 'POST', body: {} });
      json(res, 200, data);
      return true;
    }
    if (p === '/api/codex/test' && req.method === 'POST') {
      let testModel = String(body?.model || '').trim();
      if (!testModel) {
        const listed = await callGatewayAdmin('/admin/models', { method: 'POST', body: {} });
        const first = Array.isArray(listed?.data) ? listed.data.find(m => m?.id) : null;
        testModel = first?.id || '';
      }
      if (!testModel) throw Object.assign(Error('尚未拉取到可用的 Codex 模型，请先完成登录授权。'), { statusCode: 400 });
      const data = await callGatewayAdmin('/admin/test', { method: 'POST', body: { model: testModel } });
      const quotaSnap = await warmCodexQuota(false).catch(() => null);
      json(res, 200, { ...data, model: testModel, ...(quotaSnap ? { quota: quotaSnap } : {}) });
      return true;
    }

    // --- AGY CLI Login launcher ---
    if (p === '/api/agy/login' && req.method === 'POST') {
      const agyBin = resolveAgyBinary();
      if (!agyBin) throw Error('本机未找到 Antigravity (agy) CLI，请先安装 Antigravity。');
      const child = spawn(agyBin, ['login'], { cwd: root, detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      json(res, 200, { ok: true, message: '已唤起 Antigravity 登录授权，请在弹出的浏览器页面中完成登录，完成后点击「刷新额度」。' });
      return true;
    }

    // --- DeepSeek API status & official balance query ---
    if (p === '/api/deepseek/status' && req.method === 'GET') {
      const key = readDeepSeekKeyFromSecrets();
      json(res, 200, { configured: Boolean(key), masked: maskSecret(key) });
      return true;
    }
    if (p === '/api/deepseek/balance' && req.method === 'POST') {
      const supplied = typeof body?.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : '';
      const key = supplied || readDeepSeekKeyFromSecrets();
      if (!key) throw Error('尚未配置 DeepSeek API Key，请先填写并保存密钥。');
      const t0 = Date.now();
      const response = await fetch('https://api.deepseek.com/user/balance', {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      const latencyMs = Date.now() - t0;
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const msg = payload?.error?.message || payload?.message || `DeepSeek 返回 HTTP ${response.status}`;
        throw Object.assign(Error(`DeepSeek 密钥或账户检查失败：${msg}`), { statusCode: response.status === 401 ? 401 : 400 });
      }
      json(res, 200, {
        configured: true,
        masked: maskSecret(key),
        isAvailable: Boolean(payload?.is_available),
        balances: Array.isArray(payload?.balance_infos) ? payload.balance_infos : [],
        latencyMs,
      });
      return true;
    }

    // --- Unified Model & Module Manager ---
    if (p === '/api/models/registry' && req.method === 'GET') {
      json(res, 200, {
        profiles: modelRegistry.listProfiles(),
        assets: modelRegistry.listAssets(),
        resources: resourceManager?.snapshot?.() || null,
      });
      return true;
    }
    if (p === '/api/models/overview' && req.method === 'GET') {
      json(res, 200, await buildOverview());
      return true;
    }
    if (p === '/api/models/download' && req.method === 'POST') {
      json(res, 200, startModelDownload(String(body?.asset || '').trim()));
      return true;
    }
    if (p === '/api/models/download/status' && req.method === 'GET') {
      json(res, 200, snapshotDownload());
      return true;
    }
    if (p === '/api/models/download/cancel' && req.method === 'POST') {
      json(res, 200, cancelModelDownload());
      return true;
    }
    if (p === '/api/models/unload-vram' && req.method === 'POST') {
      if (resourceManager?.unloadAll) {
        const resUnload = await resourceManager.unloadAll('manual');
        json(res, resUnload.ok ? 200 : 409, {
          ok: Boolean(resUnload.ok),
          comfy: Boolean(resUnload.comfy?.unloaded),
          voice: Boolean(resUnload.voice?.unloaded),
          ...(resUnload.error ? { error: resUnload.error } : {}),
          detail: resUnload,
        });
        return true;
      }
      const results = { comfy: false, voice: false };
      try {
        if (drawing?.unloadIfIdle) {
          await drawing.unloadIfIdle({ unloadVoice: false, force: true });
          results.comfy = true;
        } else {
          const r = await fetch(comfyUrl + '/free', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5000) });
          results.comfy = r.ok;
        }
      } catch {}
      try {
        const vtok = String(process.env.TAVERN_VOICE_TOKEN || '').trim();
        const r = await fetch(voiceUrl + '/unload', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(vtok ? { 'X-Tavern-Token': vtok } : {}) }, body: '{}', signal: AbortSignal.timeout(5000) });
        results.voice = r.ok;
      } catch {}
      json(res, 200, { ok: true, ...results });
      return true;
    }

    // --- Multi-Voice Profile Manager ---
    if (p === '/api/voice/profiles' && req.method === 'GET') {
      json(res, 200, loadVoiceProfiles());
      return true;
    }
    if (p === '/api/voice/profiles/add' && req.method === 'POST') {
      const name = String(body?.name || '').trim().slice(0, 60);
      const text = String(body?.text || '').trim().slice(0, 400);
      const audio = String(body?.audio || '').trim();
      if (!name || !text || !audio) throw Error('请填写音色名称、参考音频原文并上传 WAV 文件。');
      const bytes = Buffer.from(audio, 'base64');
      if (bytes.length < 1024 || bytes.length > 15 * 1024 * 1024) throw Error('参考音频文件大小需在 1 KB 到 15 MB 之间。');
      if (bytes.subarray(0, 4).toString('ascii') !== 'RIFF') throw Error('请上传标准 WAV 格式音频文件。');
      const result = await runVoiceProfileTx(async () => {
        const store = loadVoiceProfiles();
        const id = 'voice-' + randomUUID().slice(0, 8);
        const file = `${id}.wav`;
        fs.writeFileSync(path.join(voiceSamplesDir, file), bytes);
        const entry = { id, name, text, file, createdAt: Date.now() };
        store.profiles.push(entry);
        saveVoiceProfiles(store);
        let activated = false;
        if (body?.activate !== false) {
          try {
            const vtok = String(process.env.TAVERN_VOICE_TOKEN || '').trim();
            const r = await fetch(voiceUrl + '/reference', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...(vtok ? { 'X-Tavern-Token': vtok } : {}) },
              body: JSON.stringify({ audio, text }),
              signal: AbortSignal.timeout(10000),
            });
            if (r.ok) {
              const latest = loadVoiceProfiles();
              if (latest.profiles.some(item => item.id === id)) {
                latest.activeId = id;
                saveVoiceProfiles(latest);
                activated = true;
                return { ...latest, activated };
              }
            }
          } catch {}
        }
        return { ...loadVoiceProfiles(), activated };
      });
      json(res, 200, result);
      return true;
    }
    if (p === '/api/voice/profiles/activate' && req.method === 'POST') {
      const id = String(body?.id || '').trim();
      const result = await runVoiceProfileTx(async () => {
        const store = loadVoiceProfiles();
        const entry = store.profiles.find(item => item.id === id);
        if (!entry) throw Error('找不到该音色槽位。');
        const wavPath = path.join(voiceSamplesDir, entry.file);
        if (!fs.existsSync(wavPath)) throw Error('音色 WAV 文件缺失。');
        const audio = fs.readFileSync(wavPath).toString('base64');
        let synced = false;
        try {
          const vtok = String(process.env.TAVERN_VOICE_TOKEN || '').trim();
          const r = await fetch(voiceUrl + '/reference', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(vtok ? { 'X-Tavern-Token': vtok } : {}) },
            body: JSON.stringify({ audio, text: entry.text }),
            signal: AbortSignal.timeout(10000),
          });
          if (!r.ok) {
            const err = await r.json().catch(() => ({}));
            if (!body?.allowOffline) throw Error(err?.detail || '语音服务未就绪，无法切换音色。');
          } else {
            synced = true;
          }
        } catch (err) {
          if (!body?.allowOffline) throw Error(err?.message || '语音服务未就绪，无法切换音色。');
        }
        const latest = loadVoiceProfiles();
        if (!latest.profiles.some(item => item.id === id)) throw Error('找不到该音色槽位。');
        latest.activeId = id;
        saveVoiceProfiles(latest);
        return { ...latest, synced };
      });
      json(res, 200, result);
      return true;
    }
    if (p === '/api/voice/profiles/delete' && req.method === 'POST') {
      const id = String(body?.id || '').trim();
      const result = await runVoiceProfileTx(() => {
        const store = loadVoiceProfiles();
        const idx = store.profiles.findIndex(item => item.id === id);
        if (idx < 0) throw Error('找不到该音色槽位。');
        const [removed] = store.profiles.splice(idx, 1);
        if (store.activeId === id) store.activeId = store.profiles[0]?.id || '';
        saveVoiceProfiles(store);
        try { fs.rmSync(path.join(voiceSamplesDir, removed.file), { force: true }); } catch {}
        return store;
      });
      json(res, 200, result);
      return true;
    }

    return false;
  }

  function handleAudioStream(req, res, url) {
    if (url.pathname !== '/api/voice/profiles/audio' || req.method !== 'GET') return false;
    const id = String(url.searchParams.get('id') || '').trim();
    const store = loadVoiceProfiles();
    const entry = store.profiles.find(item => item.id === id);
    if (!entry) {
      res.writeHead(404);
      res.end();
      return true;
    }
    const wavPath = path.join(voiceSamplesDir, entry.file);
    if (!fs.existsSync(wavPath)) {
      res.writeHead(404);
      res.end();
      return true;
    }
    const bytes = fs.readFileSync(wavPath);
    res.writeHead(200, {
      'Content-Type': 'audio/wav',
      'Content-Length': bytes.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(bytes);
    return true;
  }

  return {
    handle,
    handleAudioStream,
    isCodexGroupAllowed,
    cancelModelDownload,
    readCodexConfig: readLocalCodexConfig,
    snapshotDownload,
    snapshotCodexQuota,
    warmCodexQuota,
    probeDrawingReadiness,
    probeVoiceReadiness,
    hasDeepSeekKey: () => Boolean(readDeepSeekKeyFromSecrets()),
  };
}
