import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const DEFAULT_CODEX_CONFIG = Object.freeze({
  fuseEnabled: true,
  fiveHourMinRemainingPct: 10,
  weeklyMinRemainingPct: 15,
  manualFuse: false,
  groupEnabled: false,
  readLocalCodexCache: true,
});

function clampPct(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(95, Math.round(n)));
}

function toRemainingPctFromUsed(usedPercent) {
  if (usedPercent == null || usedPercent === '') return null;
  const n = Number(usedPercent);
  if (!Number.isFinite(n)) return null;
  const clampedUsed = Math.max(0, Math.min(100, n));
  return Number((100 - clampedUsed).toFixed(2));
}

function toIsoReset(resetAt, resetAfterSeconds, nowMs = Date.now()) {
  if (resetAt !== undefined && resetAt !== null && String(resetAt).trim() !== '') {
    const raw = String(resetAt).trim();
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric > 0) {
      const ms = numeric > 1e12 ? numeric : numeric * 1000;
      return new Date(ms).toISOString();
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return new Date(parsed).toISOString();
  }
  if (resetAfterSeconds !== undefined && resetAfterSeconds !== null && String(resetAfterSeconds).trim() !== '') {
    const secs = Number(resetAfterSeconds);
    if (Number.isFinite(secs) && secs > 0) return new Date(nowMs + secs * 1000).toISOString();
  }
  return null;
}

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? v[0] : v;
  }
  return null;
}

export function parseCodexRateHeaders(headers, nowMs = Date.now()) {
  if (!headers) return null;
  // Request-per-minute headers are unrelated to the subscription allowance.
  const window = prefix => ({
    used_percent: readHeader(headers, 'x-codex-' + prefix + '-used-percent'),
    window_minutes: readHeader(headers, 'x-codex-' + prefix + '-window-minutes'),
    reset_at: readHeader(headers, 'x-codex-' + prefix + '-reset-at'),
    reset_after_seconds: readHeader(headers, 'x-codex-' + prefix + '-reset-after-seconds'),
  });
  const quota = parseCodexUsagePayload({ primary: window('primary'), secondary: window('secondary') }, nowMs);
  return quota && { ...quota, source: 'codex-headers' };
}

export function parseCodexUsagePayload(raw, nowMs = Date.now()) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const rl = data?.rate_limit || data?.codex_rate_limit || data;
  const windows = [rl?.primary_window || rl?.primary, rl?.secondary_window || rl?.secondary];
  const minutes = w => Number(w?.window_minutes ?? w?.limit_window_seconds / 60);
  const lookup = (duration, position) => windows.find(w => minutes(w) === duration)
    ?? (!minutes(windows[position]) ? windows[position] : null);
  const primary = lookup(300, 0);
  const secondary = lookup(10080, 1);
  const fiveHourPct = primary?.used_percent !== undefined ? toRemainingPctFromUsed(primary.used_percent) : null;
  const weeklyPct = secondary?.used_percent !== undefined ? toRemainingPctFromUsed(secondary.used_percent) : null;
  if (fiveHourPct === null && weeklyPct === null) return null;
  return {
    fiveHourPct,
    fiveHourReset: toIsoReset(primary?.reset_at ?? primary?.resets_at, primary?.reset_after_seconds, nowMs),
    weeklyPct,
    weeklyReset: toIsoReset(secondary?.reset_at ?? secondary?.resets_at, secondary?.reset_after_seconds, nowMs),
    planType: String(rl?.plan_type || data?.plan_type || ''),
    source: 'codex-session-cache',
  };
}

// Read recent rollouts only. A truncated first record is skipped by the parser.
export async function readCodexSessionRateLimits({
  sessionsDir = path.join(os.homedir(), '.codex', 'sessions'),
  nowMs = Date.now(),
} = {}) {
  const files = [];
  async function walk(dir, depth = 0) {
    if (depth > 4 || files.length >= 32) return;
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name))) {
      if (files.length >= 32) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const stat = await fs.promises.stat(full).catch(() => null);
        if (stat) files.push({ full, mtime: stat.mtimeMs, size: stat.size });
      }
    }
  }
  await walk(sessionsDir);
  let best = null;
  for (const file of files.sort((a, b) => b.mtime - a.mtime).slice(0, 8)) {
    if (best && best.observedAt >= file.mtime) break;
    const handle = await fs.promises.open(file.full, 'r').catch(() => null);
    if (!handle) continue;
    try {
      const buf = Buffer.alloc(Math.min(file.size, 512 * 1024));
      const { bytesRead } = await handle.read(buf, 0, buf.length, file.size - buf.length);
      for (const line of buf.toString('utf8', 0, bytesRead).split('\n').reverse()) {
        if (!line.includes('rate_limits')) continue;
        try {
          const obj = JSON.parse(line);
          const observedAt = Date.parse(obj?.timestamp || obj?.payload?.timestamp || '') || Math.round(file.mtime);
          const limits = obj?.payload?.rate_limits || obj?.rate_limits;
          if (limits?.limit_id && limits.limit_id !== 'codex') continue;
          const parsed = parseCodexUsagePayload(limits, observedAt || nowMs);
          if (!parsed) continue;
          if (!best || observedAt > best.observedAt) best = { ...parsed, observedAt };
          break;
        } catch {}
      }
    } finally { await handle.close(); }
  }
  return best;
}

export const readLocalCodexQuota = readCodexSessionRateLimits;

export async function fetchCodexOfficialUsage(opts = {}) {
  return readLocalCodexQuota({
    sessionsDir: opts?.sessionsDir,
    nowMs: opts?.nowMs,
  });
}

export function isCodexQuotaError(error) {
  const msg = String(error?.message || error || '');
  return /(quota|rate.?limit|usage.?limit|429|five.?hour|weekly.?limit|limit.?reached|limit.?exceeded|insufficient_quota|too many requests)/i.test(msg);
}

export function createCodexQuotaGuard({
  configFile,
  cacheFile = configFile ? path.join(path.dirname(configFile), 'codex-quota-cache.json') : undefined,
  fetchUsage,
  account = () => 'standalone',
  cacheTtlMs = 45_000,
  runtimeCooldownMs = 15 * 60_000,
  now = Date.now,
} = {}) {
  let config = { ...DEFAULT_CODEX_CONFIG };
  if (configFile && fs.existsSync(configFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      config = {
        ...config,
        ...(typeof saved.fuseEnabled === 'boolean' ? { fuseEnabled: saved.fuseEnabled } : {}),
        ...(typeof saved.manualFuse === 'boolean' ? { manualFuse: saved.manualFuse } : {}),
        ...(typeof saved.groupEnabled === 'boolean' ? { groupEnabled: saved.groupEnabled } : {}),
        ...(typeof saved.readLocalCodexCache === 'boolean' ? { readLocalCodexCache: saved.readLocalCodexCache } : {}),
        fiveHourMinRemainingPct: clampPct(saved.fiveHourMinRemainingPct, config.fiveHourMinRemainingPct),
        weeklyMinRemainingPct: clampPct(saved.weeklyMinRemainingPct, config.weeklyMinRemainingPct),
      };
    } catch {}
  }

  let cached = null;
  let checkedAt = 0;
  let lastError = '';
  let inflight = null;
  let runtimeFuseUntil = 0;
  let runtimeFuseReason = '';

  let owner;
  let revision = 0;
  let accounts = {};
  if (cacheFile && fs.existsSync(cacheFile)) {
    try { accounts = JSON.parse(fs.readFileSync(cacheFile, 'utf8')).accounts || {}; } catch {}
  }
  const local = value => value?.source === 'codex-session-cache';
  function invalidate() {
    revision++;
    inflight = null;
    checkedAt = 0;
    lastError = '';
  }
  function syncAccount() {
    const id = account();
    const key = id ? createHash('sha256').update(id).digest('hex') : '';
    if (owner === key) return;
    owner = key;
    invalidate();
    const saved = accounts[key];
    cached = saved?.usage?.source === 'ratelimit-headers' ? null : saved?.usage || null;
    if (local(cached) && !config.readLocalCodexCache) cached = null;
    checkedAt = cached?.observedAt || 0;
    runtimeFuseUntil = saved?.cooldown || 0;
    runtimeFuseReason = '';
  }
  syncAccount();

  let tmpSeq = 0;
  function writeAtomicJson(targetFile, data) {
    if (!targetFile) return;
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    const tmp = `${targetFile}.${process.pid}.${++tmpSeq}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, targetFile);
    } catch (err) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }
  function saveConfig() {
    writeAtomicJson(configFile, config);
  }
  function saveQuotaCache() {
    if (owner) accounts[owner] = { usage: cached, cooldown: runtimeFuseUntil };
    if (cacheFile) {
      try { writeAtomicJson(cacheFile, { accounts }); } catch {}
    }
  }

  function mergeQuota(next) {
    if (!next) return;
    const incomingObs = Number(next.observedAt) || now();
    if (local(next)) {
      if (!config.readLocalCodexCache || (cached && !local(cached) && hasLiveWindow(cached))) return;
      if (incomingObs < (cached?.observedAt || 0) && local(cached)) return;
    }
    if (cached?.source !== next.source) cached = null;
    cached = {
      fiveHourPct: next.fiveHourPct ?? cached?.fiveHourPct ?? null,
      fiveHourReset: next.fiveHourPct != null ? next.fiveHourReset ?? null : cached?.fiveHourReset ?? null,
      weeklyPct: next.weeklyPct ?? cached?.weeklyPct ?? null,
      weeklyReset: next.weeklyPct != null ? next.weeklyReset ?? null : cached?.weeklyReset ?? null,
      planType: next.planType || cached?.planType || '',
      source: next.source || cached?.source || 'codex-headers',
      observedAt: incomingObs,
    };
    checkedAt = now();
    lastError = '';
    saveQuotaCache();
  }

  function observeHeaders(headers) {
    syncAccount();
    const parsed = parseCodexRateHeaders(headers, now());
    if (parsed) mergeQuota(parsed);
    return parsed;
  }

  async function refresh({ force = false } = {}) {
    syncAccount();
    if (!force && checkedAt && now() - checkedAt < cacheTtlMs && (!cached || hasLiveWindow(cached))) return cached;
    if (!fetchUsage || !owner) return cached;
    if (inflight) return inflight;
    const version = revision;
    const currentRun = Promise.resolve().then(() => version === revision ? fetchUsage() : null).then(res => {
      syncAccount();
      if (version === revision) {
        checkedAt = now();
        if (res) mergeQuota(res);
        lastError = cached && hasLiveWindow(cached)
          ? (!res ? '本次未取得新额度，显示上次记录' : '')
          : '暂无有效的套餐额度数据';
      }
      return cached;
    }).catch(error => {
      if (version === revision) lastError = error.message || '读取 Codex 套餐额度失败';
      return cached;
    }).finally(() => {
      if (inflight === currentRun) inflight = null;
    });
    inflight = currentRun;
    return currentRun;
  }

  function expired(usage, reset) {
    const deadline = Date.parse(reset);
    return now() >= (Number.isFinite(deadline) ? deadline : usage.observedAt + runtimeCooldownMs);
  }
  function hasLiveWindow(usage) {
    return (usage.fiveHourPct != null && !expired(usage, usage.fiveHourReset))
      || (usage.weeklyPct != null && !expired(usage, usage.weeklyReset));
  }
  function evaluate() {
    syncAccount();
    const reasons = [];
    const details = [];
    const currentNow = now();
    const fiveHourExpired = cached?.fiveHourPct != null && expired(cached, cached.fiveHourReset);
    const weeklyExpired = cached?.weeklyPct != null && expired(cached, cached.weeklyReset);
    const referenceOnly = local(cached);

    if (config.manualFuse) {
      reasons.push('manual');
      details.push('已手动开启 Codex 额度熔断开关');
    }

    if (config.fuseEnabled) {
      if (!referenceOnly && cached && cached.fiveHourPct !== null && !fiveHourExpired && cached.fiveHourPct <= config.fiveHourMinRemainingPct) {
        reasons.push('5h');
        details.push(`5 小时剩余额度 ${cached.fiveHourPct}% ≤ 熔断阈值 ${config.fiveHourMinRemainingPct}%`);
      }
      if (!referenceOnly && cached && cached.weeklyPct !== null && !weeklyExpired && cached.weeklyPct <= config.weeklyMinRemainingPct) {
        reasons.push('weekly');
        details.push(`周剩余额度 ${cached.weeklyPct}% ≤ 熔断阈值 ${config.weeklyMinRemainingPct}%`);
      }
      if (runtimeFuseUntil > currentNow) {
        reasons.push('runtime_limit');
        details.push(runtimeFuseReason || '上游返回 Codex 额度/429 限流，进入自动熔断冷却');
      }
    }

    const tripped = reasons.length > 0;
    return {
      allowed: !tripped,
      tripped,
      referenceOnly,
      reasons,
      fiveHourPct: fiveHourExpired ? null : cached?.fiveHourPct ?? null,
      fiveHourReset: cached?.fiveHourReset ?? null,
      fiveHourExpired,
      weeklyPct: weeklyExpired ? null : cached?.weeklyPct ?? null,
      weeklyReset: cached?.weeklyReset ?? null,
      weeklyExpired,
      planType: cached?.planType || '',
      source: cached?.source || '',
      observedAt: cached?.observedAt || 0,
      summary: tripped ? `Codex 额度熔断生效：${details.join('；')}` : (!cached || !hasLiveWindow(cached)) ? '额度待同步' : referenceOnly ? '本机参考值' : '额度正常',
      checkedAt,
      lastError,
    };
  }

  function assertAllowed({ channel = 'web', kind = 'private' } = {}) {
    if (channel === 'qq' && kind === 'group' && !config.groupEnabled) {
      const err = new Error('已禁止 QQ 群聊消耗 Codex 套餐额度（可在连接页重新开启）。');
      err.statusCode = 429;
      err.fused = true;
      throw err;
    }
    const status = evaluate();
    if (!status.allowed) {
      const err = new Error(status.summary);
      err.statusCode = 429;
      err.fused = true;
      throw err;
    }
    return status;
  }

  function recordRuntimeQuotaError(message = '') {
    syncAccount();
    runtimeFuseUntil = now() + runtimeCooldownMs;
    runtimeFuseReason = String(message || 'Codex 返回额度不足 / 429 限流').slice(0, 200);
    checkedAt = 0;
    saveQuotaCache();
  }

  function clearRuntimeFuse() {
    syncAccount();
    runtimeFuseUntil = 0;
    runtimeFuseReason = '';
    saveQuotaCache();
  }

  function updateConfig(patch = {}) {
    if (typeof patch.fuseEnabled === 'boolean') config.fuseEnabled = patch.fuseEnabled;
    if (typeof patch.manualFuse === 'boolean') {
      config.manualFuse = patch.manualFuse;
      if (!patch.manualFuse) clearRuntimeFuse();
    }
    if (typeof patch.groupEnabled === 'boolean') config.groupEnabled = patch.groupEnabled;
    if (typeof patch.readLocalCodexCache === 'boolean' && patch.readLocalCodexCache !== config.readLocalCodexCache) {
      syncAccount();
      config.readLocalCodexCache = patch.readLocalCodexCache;
      invalidate();
      if (!config.readLocalCodexCache) {
        for (const entry of Object.values(accounts)) if (local(entry.usage)) entry.usage = null;
        if (local(cached)) cached = null;
        saveQuotaCache();
      }
    }
    if (patch.fiveHourMinRemainingPct !== undefined) {
      config.fiveHourMinRemainingPct = clampPct(patch.fiveHourMinRemainingPct, config.fiveHourMinRemainingPct);
    }
    if (patch.weeklyMinRemainingPct !== undefined) {
      config.weeklyMinRemainingPct = clampPct(patch.weeklyMinRemainingPct, config.weeklyMinRemainingPct);
    }
    saveConfig();
    return snapshot();
  }

  function snapshot() {
    syncAccount();
    return {
      config: { ...config },
      checkedAt,
      lastError,
      codex: evaluate(),
      usage: cached,
    };
  }

  return {
    get config() { return { ...config }; },
    observeHeaders,
    refresh,
    evaluate,
    assertAllowed,
    recordRuntimeQuotaError,
    clearRuntimeFuse,
    updateConfig,
    snapshot,
  };
}
