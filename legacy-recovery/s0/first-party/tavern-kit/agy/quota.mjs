import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_AGY_CONFIG = Object.freeze({
  fuseEnabled: true,
  fiveHourMinRemainingPct: 10,
  weeklyMinRemainingPct: 15,
  manualFuse: false,
  groupEnabled: false,
  defaultModel: 'gemini-4-neon-high',
  defaultEffort: 'high',
});

export function resolveAgyBinary(env = process.env) {
  if (env.TAVERN_AGY_BIN && fs.existsSync(env.TAVERN_AGY_BIN)) return env.TAVERN_AGY_BIN;
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = process.platform === 'win32'
    ? [path.join(localAppData, 'agy', 'bin', 'agy.exe'), 'agy.exe', 'agy']
    : [path.join(os.homedir(), '.local', 'bin', 'agy'), 'agy'];
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate) && fs.existsSync(candidate)) return candidate;
  }
  return candidates.at(-1);
}

export function modelGroupFor(modelId) {
  const id = String(modelId || '').toLowerCase();
  if (id.includes('claude') || id.includes('gpt') || id.startsWith('3p-')) return 'thirdParty';
  return 'gemini';
}

function clampPct(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(99, Math.round(n)));
}

function toPct(fraction) {
  if (fraction == null || fraction === '') return null;
  const n = Number(fraction);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Number((n * 100).toFixed(2))));
}

function parseGroup(group) {
  const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
  const fiveHour = buckets.find(b => b.window === '5h' || /5h/i.test(b.id || ''));
  const weekly = buckets.find(b => b.window === 'weekly' || /weekly/i.test(b.id || ''));
  return {
    name: String(group?.name || ''),
    description: String(group?.description || ''),
    fiveHourPct: fiveHour ? toPct(fiveHour.remaining_fraction) : null,
    fiveHourReset: fiveHour?.reset_time && !String(fiveHour.reset_time).startsWith('1970-') ? fiveHour.reset_time : null,
    weeklyPct: weekly ? toPct(weekly.remaining_fraction) : null,
    weeklyReset: weekly?.reset_time && !String(weekly.reset_time).startsWith('1970-') ? weekly.reset_time : null,
  };
}

export function parseAgyUsagePayload(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const groups = data?.command?.data?.groups || data?.groups || [];
  const matches = (g, re) => re.test(g?.name || '') || g?.buckets?.some(b => re.test(b.id || ''));
  const geminiRaw = groups.find(g => matches(g, /gemini/i));
  const thirdRaw = groups.find(g => matches(g, /claude|gpt|^3p-/i));
  const gemini = parseGroup(geminiRaw), thirdParty = parseGroup(thirdRaw);
  if (![gemini, thirdParty].some(g => g.fiveHourPct != null || g.weeklyPct != null)) {
    throw Error('未读取到有效的 AGY 额度分组');
  }
  return {
    status: data?.status || 'SUCCESS',
    description: String(data?.command?.data?.description || ''),
    gemini, thirdParty,
  };
}

export function isAgyQuotaError(error) {
  const msg = String(error?.message || error || '');
  return /(quota|resource_exhausted|rate.?limit|429|five.?hour|weekly.?limit|limit.?exceeded|capacity.?exhausted)/i.test(msg);
}

export function createAgyQuotaGuard({
  agyBin = resolveAgyBinary(),
  configFile,
  execUsage,
  signal: lifecycleSignal = null,
  cacheTtlMs = 45_000,
  runtimeCooldownMs = 15 * 60_000,
  now = Date.now,
} = {}) {
  let config = { ...DEFAULT_AGY_CONFIG };
  if (configFile && fs.existsSync(configFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      config = {
        ...config,
        ...(typeof saved.fuseEnabled === 'boolean' ? { fuseEnabled: saved.fuseEnabled } : {}),
        ...(typeof saved.manualFuse === 'boolean' ? { manualFuse: saved.manualFuse } : {}),
        ...(typeof saved.groupEnabled === 'boolean' ? { groupEnabled: saved.groupEnabled } : {}),
        fiveHourMinRemainingPct: clampPct(saved.fiveHourMinRemainingPct, config.fiveHourMinRemainingPct),
        weeklyMinRemainingPct: clampPct(saved.weeklyMinRemainingPct, config.weeklyMinRemainingPct),
        ...(saved.defaultModel ? { defaultModel: String(saved.defaultModel).slice(0, 120) } : {}),
        ...(saved.defaultEffort ? { defaultEffort: String(saved.defaultEffort).slice(0, 24) } : {}),
      };
    } catch {}
  }

  let cached = null;
  let checkedAt = 0;
  let lastError = '';
  let inflight = null;
  const runtimeFuseUntil = { gemini: 0, thirdParty: 0 };
  const runtimeFuseReason = { gemini: '', thirdParty: '' };

  let tmpSeq = 0;
  function saveConfig() {
    if (!configFile) return;
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    const tmp = `${configFile}.${process.pid}.${++tmpSeq}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
      fs.renameSync(tmp, configFile);
    } catch (err) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  const fetchUsage = execUsage || (async ({ signal } = {}) => {
    const { stdout } = await execFileAsync(agyBin, ['usage', '--json'], {
      windowsHide: true,
      timeout: 20_000,
      maxBuffer: 2 * 1024 * 1024,
      ...(signal ? { signal } : {}),
    });
    return parseAgyUsagePayload(stdout);
  });

  async function refresh({ force = false, signal = null } = {}) {
    const crossedReset = [cached?.gemini, cached?.thirdParty].some(group =>
      [group?.fiveHourReset, group?.weeklyReset].some(reset => Date.parse(reset) > checkedAt && Date.parse(reset) <= now()));
    if (!force && cached && !crossedReset && !lastError && now() - checkedAt < cacheTtlMs) return cached;
    const runSignal = [lifecycleSignal, signal].filter(Boolean);
    const combinedSignal = runSignal.length > 1 ? AbortSignal.any(runSignal) : (runSignal[0] || null);
    if (combinedSignal?.aborted) return cached;
    while (inflight) {
      if (!force) return inflight;
      await inflight.catch(() => {});
      if (combinedSignal?.aborted) return cached;
    }
    const currentRun = (async () => {
      try {
        const parsed = await fetchUsage({ signal: combinedSignal });
        if (parsed.status && !/^(success|ok)$/i.test(parsed.status)) throw Error('AGY 额度查询未成功');
        cached = parsed;
        checkedAt = now();
        lastError = '';
        return parsed;
      } catch (error) {
        if (combinedSignal?.aborted || error?.name === 'AbortError') return cached;
        lastError = error.message || '读取 AGY 额度失败';
        return cached;
      } finally {
        if (inflight === currentRun) inflight = null;
      }
    })();
    inflight = currentRun;
    return currentRun;
  }

  function evaluate(modelId = config.defaultModel) {
    const groupKey = modelGroupFor(modelId);
    const bucket = cached?.[groupKey] || null;
    const reasons = [];
    const details = [];

    if (config.manualFuse) {
      reasons.push('manual');
      details.push('已手动开启 AGY 额度熔断开关');
    }

    if (config.fuseEnabled) {
      if (bucket && bucket.fiveHourPct !== null && bucket.fiveHourPct <= config.fiveHourMinRemainingPct) {
        reasons.push('5h');
        details.push(`5 小时剩余额度 ${bucket.fiveHourPct}% ≤ 熔断阈值 ${config.fiveHourMinRemainingPct}%`);
      }
      if (bucket && bucket.weeklyPct !== null && bucket.weeklyPct <= config.weeklyMinRemainingPct) {
        reasons.push('weekly');
        details.push(`周剩余额度 ${bucket.weeklyPct}% ≤ 熔断阈值 ${config.weeklyMinRemainingPct}%`);
      }
      if (runtimeFuseUntil[groupKey] > now()) {
        reasons.push('runtime_limit');
        details.push(runtimeFuseReason[groupKey] || '上游返回额度/限流错误，进入自动熔断冷却');
      }
    }

    const tripped = reasons.length > 0;
    return {
      allowed: !tripped,
      tripped,
      reasons,
      group: groupKey,
      groupName: bucket?.name || (groupKey === 'thirdParty' ? 'Claude and GPT models' : 'Gemini Models'),
      fiveHourPct: bucket?.fiveHourPct ?? null,
      fiveHourReset: bucket?.fiveHourReset ?? null,
      weeklyPct: bucket?.weeklyPct ?? null,
      weeklyReset: bucket?.weeklyReset ?? null,
      summary: tripped ? `AGY 额度熔断生效：${details.join('；')}` : '额度正常',
      checkedAt,
      lastError,
    };
  }

  function recordRuntimeQuotaError(modelId, message = '') {
    const groupKey = modelGroupFor(modelId);
    runtimeFuseUntil[groupKey] = now() + runtimeCooldownMs;
    runtimeFuseReason[groupKey] = String(message || 'AGY 返回额度不足/429 限流').slice(0, 200);
    checkedAt = 0; // force next check to re-query official agy usage
  }

  function clearRuntimeFuse() {
    runtimeFuseUntil.gemini = 0;
    runtimeFuseUntil.thirdParty = 0;
    runtimeFuseReason.gemini = '';
    runtimeFuseReason.thirdParty = '';
  }

  function updateConfig(patch = {}) {
    if (typeof patch.fuseEnabled === 'boolean') config.fuseEnabled = patch.fuseEnabled;
    if (typeof patch.manualFuse === 'boolean') {
      config.manualFuse = patch.manualFuse;
      if (!patch.manualFuse) clearRuntimeFuse();
    }
    if (typeof patch.groupEnabled === 'boolean') config.groupEnabled = patch.groupEnabled;
    if (patch.fiveHourMinRemainingPct !== undefined) {
      config.fiveHourMinRemainingPct = clampPct(patch.fiveHourMinRemainingPct, config.fiveHourMinRemainingPct);
    }
    if (patch.weeklyMinRemainingPct !== undefined) {
      config.weeklyMinRemainingPct = clampPct(patch.weeklyMinRemainingPct, config.weeklyMinRemainingPct);
    }
    if (typeof patch.defaultModel === 'string' && patch.defaultModel.trim()) {
      config.defaultModel = patch.defaultModel.trim().slice(0, 120);
    }
    if (typeof patch.defaultEffort === 'string' && patch.defaultEffort.trim()) {
      config.defaultEffort = patch.defaultEffort.trim().slice(0, 24);
    }
    saveConfig();
    return snapshot();
  }

  function snapshot() {
    return {
      config: { ...config },
      checkedAt,
      lastError,
      gemini: evaluate('gemini-4-neon-high'),
      thirdParty: evaluate('claude-opus-5-5-medium'),
      usage: cached,
    };
  }

  return {
    get config() { return { ...config }; },
    refresh,
    evaluate,
    recordRuntimeQuotaError,
    clearRuntimeFuse,
    updateConfig,
    snapshot,
  };
}
