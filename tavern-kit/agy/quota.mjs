import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { managedInstallation, requireManagedEngine, managedChildEnvironment } from '../config/managed-execution.mjs';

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

const POLICY_KEYS=['fuseEnabled','manualFuse','groupEnabled','fiveHourMinRemainingPct','weeklyMinRemainingPct'];
const quotaPolicyError=(statusCode,message)=>Object.assign(Error(message),{statusCode,code:'agy-quota-policy'});
export function validateAgyQuotaPolicy(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==POLICY_KEYS.length||!POLICY_KEYS.every(k=>Object.hasOwn(value,k))||!POLICY_KEYS.slice(0,3).every(k=>typeof value[k]==='boolean')||!POLICY_KEYS.slice(3).every(k=>Number.isInteger(value[k])&&value[k]>=0&&value[k]<=99))throw quotaPolicyError(400,'AGY额度策略必须包含三个开关和两个0–99整数阈值。');
  return Object.fromEntries(POLICY_KEYS.map(k=>[k,value[k]]));
}
const policyOf=config=>Object.fromEntries(POLICY_KEYS.map(k=>[k,config[k]]));
const hashBytes=value=>createHash('sha256').update(value).digest('hex');
function assertConfigParent(file){let p=path.dirname(file);while(!fs.existsSync(p)){const upper=path.dirname(p);if(upper===p)throw quotaPolicyError(409,'AGY配置目录不存在。');p=upper;}const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;if(!fs.lstatSync(p).isDirectory()||!same(fs.realpathSync.native(p),path.resolve(p)))throw quotaPolicyError(409,'AGY原配置目录不属于固定路径。');}
function configSnapshot(file){
  if(!file)return {revision:'unavailable',bytes:null};let s;try{s=fs.lstatSync(file,{bigint:true});}catch(e){if(e.code==='ENOENT')return {revision:'missing',bytes:null};throw e;}
  const eq=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b,stamp=x=>[x.dev,x.ino,x.size,x.mtimeNs,x.ctimeNs,x.nlink].join(':');
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size>1048576n||!eq(fs.realpathSync.native(file),path.resolve(file)))throw quotaPolicyError(409,'AGY原配置文件无法核对，未修改。');
  const fd=fs.openSync(file,'r');try{const before=fs.fstatSync(fd,{bigint:true}),bytes=fs.readFileSync(fd);if(stamp(s)!==stamp(before)||stamp(before)!==stamp(fs.fstatSync(fd,{bigint:true}))||stamp(before)!==stamp(fs.lstatSync(file,{bigint:true})))throw quotaPolicyError(409,'AGY原配置文件读取期间变化，未修改。');return {revision:hashBytes(bytes),bytes};}finally{fs.closeSync(fd);}
}
export function resolveAgyBinary(env = process.env, root) {
  if(managedInstallation(root,env)){
    try{return requireManagedEngine('agy-acp',{root,env,verifyClosure:false}).exe;}catch{return '';}
  }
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
  managedRoot, env=process.env,
  agyBin = resolveAgyBinary(env,managedRoot),
  configFile,
  execUsage,
  signal: lifecycleSignal = null,
  account = () => null,
  cacheTtlMs = 45_000,
  runtimeCooldownMs = 15 * 60_000,
  now = Date.now,
} = {}) {
  let config = { ...DEFAULT_AGY_CONFIG }, savedDocument={}, configDiskRevision='missing', configGeneration=0, invalidConfig=false;
  if (configFile) {
    try {
      const disk=configSnapshot(configFile);configDiskRevision=disk.revision;
      const saved = disk.bytes?JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(disk.bytes).replace(/^\uFEFF/,'')):{};
      if(!saved||typeof saved!=='object'||Array.isArray(saved))throw Error('unknown AGY config');savedDocument=saved;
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
    } catch {invalidConfig=true;}
  }

  let cached = null;
  let checkedAt = 0;
  let lastError = '';
  let inflight = null;
  let accountEpoch = 0, accountKey, accountLifetime = new AbortController();
  function syncAccount(force = false) {
    const key = account?.() ?? null;
    if (!force && key === accountKey) return;
    accountLifetime.abort(Object.assign(Error('AGY 账号已更换，已取消原身份的请求。'),{code:'account_changed',statusCode:409}));
    accountLifetime = new AbortController();
    accountKey = key; accountEpoch++; cached = null; checkedAt = 0; lastError = ''; inflight = null;
    clearRuntimeFuse();
  }
  const runtimeFuseUntil = { gemini: 0, thirdParty: 0 };
  const runtimeFuseReason = { gemini: '', thirdParty: '' };

  let tmpSeq = 0;
  function saveConfig(next,{expectedDisk,policyOnly=false}={}) {
    if (!configFile) return;
    if(expectedDisk!==undefined)assertConfigParent(configFile);fs.mkdirSync(path.dirname(configFile), { recursive: true });if(expectedDisk!==undefined)assertConfigParent(configFile);
    const tmp = `${configFile}.${process.pid}.${++tmpSeq}.tmp`, doc={...savedDocument,...(policyOnly?policyOf(next):next)}, bytes=Buffer.from(JSON.stringify(doc,null,2));let fd;
    try {
      fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
      if(expectedDisk!==undefined&&configSnapshot(configFile).revision!==expectedDisk)throw quotaPolicyError(409,'AGY原配置已更新，请重新读取。');
      fs.renameSync(tmp, configFile);savedDocument=doc;configDiskRevision=hashBytes(bytes);invalidConfig=false;
    } catch (err) {
      if(fd!==undefined)try{fs.closeSync(fd);}catch{}
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }
  function policyRevision(){
    if(!configFile||!path.isAbsolute(configFile))throw quotaPolicyError(503,'未取得AGY本机配置文件。');
    if(invalidConfig)throw quotaPolicyError(409,'原AGY配置无法解析，未覆盖。');assertConfigParent(configFile);
    if(configSnapshot(configFile).revision!==configDiskRevision)throw quotaPolicyError(409,'原AGY配置已在其他位置改变，请先重新启动核对。');
    return hashBytes(JSON.stringify([configDiskRevision,configGeneration,config]));
  }
  function readPolicy(){return {revision:policyRevision(),policy:policyOf(config)};}
  function savePolicy({revision,policy}){
    if(typeof revision!=='string'||revision!==policyRevision())throw quotaPolicyError(409,'AGY策略已变化，请重新读取。');
    const desired=validateAgyQuotaPolicy(policy),next={...config,...desired};
    if(POLICY_KEYS.every(k=>config[k]===next[k]))return readPolicy();
    const clearFuse=config.manualFuse===true&&!next.manualFuse;saveConfig(next,{expectedDisk:configDiskRevision,policyOnly:true});config=next;configGeneration++;if(clearFuse)clearRuntimeFuse();return readPolicy();
  }

  const fetchUsage = execUsage || (async ({ signal } = {}) => {
    const spec=requireManagedEngine('agy-usage',{root:managedRoot,env,requestedExe:agyBin || undefined});
    const { stdout } = await execFileAsync(spec?.exe || agyBin, spec?.args || ['usage', '--json'], {
      ...(spec?{cwd:spec.cwd,env:managedChildEnvironment(spec,env)}:{}),
      windowsHide: true,
      timeout: 20_000,
      maxBuffer: 2 * 1024 * 1024,
      ...(signal ? { signal } : {}),
    });
    return parseAgyUsagePayload(stdout);
  });

  async function refresh({ force = false, signal = null } = {}) {
    syncAccount();
    const epoch = accountEpoch;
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
        syncAccount();
        if (epoch !== accountEpoch) return cached;
        const ts = now(), merged = { ...parsed };
        for (const group of ['gemini','thirdParty']) {
          const next = parsed[group] || {}, prev = cached?.[group] || {};
          const result = { ...prev, ...next };
          for (const w of ['fiveHour','weekly']) {
            const has = next[w+'Pct'] != null;
            result[w+'Pct'] = has ? next[w+'Pct'] : prev[w+'Pct'] ?? null;
            result[w+'Reset'] = has ? next[w+'Reset'] ?? null : prev[w+'Reset'] ?? null;
            result[w+'ObservedAt'] = has ? ts : prev[w+'ObservedAt'] ?? null;
          }
          merged[group] = result;
        }
        cached = merged; checkedAt = ts; lastError = '';
        return cached;
      } catch (error) {
        syncAccount();
        if (epoch !== accountEpoch || combinedSignal?.aborted || error?.name === 'AbortError') return cached;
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
    syncAccount();
    const groupKey = modelGroupFor(modelId);
    const bucket = cached?.[groupKey] || null;
    const expired = w => {
      if (bucket?.[w+'Pct'] == null) return false;
      const deadline = Date.parse(bucket[w+'Reset']);
      return now() >= (Number.isFinite(deadline) ? deadline : bucket[w+'ObservedAt'] + runtimeCooldownMs);
    };
    const fiveHourExpired = expired('fiveHour'), weeklyExpired = expired('weekly');
    const reasons = [];
    const details = [];

    if (config.manualFuse) {
      reasons.push('manual');
      details.push('已手动开启 AGY 额度熔断开关');
    }

    if (config.fuseEnabled) {
      if (bucket?.fiveHourPct != null && !fiveHourExpired && bucket.fiveHourPct <= config.fiveHourMinRemainingPct) {
        reasons.push('5h');
        details.push(`5 小时剩余额度 ${bucket.fiveHourPct}% ≤ 熔断阈值 ${config.fiveHourMinRemainingPct}%`);
      }
      if (bucket?.weeklyPct != null && !weeklyExpired && bucket.weeklyPct <= config.weeklyMinRemainingPct) {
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
      source: 'agy-usage', accountBinding: accountKey == null ? 'cli-session' : 'bound',
      fiveHourExpired, weeklyExpired,
      fiveHourObservedAt: bucket?.fiveHourObservedAt ?? null,
      weeklyObservedAt: bucket?.weeklyObservedAt ?? null,
      fiveHourFreshness: bucket?.fiveHourPct == null ? 'unknown' : fiveHourExpired ? 'expired' : 'observed',
      weeklyFreshness: bucket?.weeklyPct == null ? 'unknown' : weeklyExpired ? 'expired' : 'observed',
      groupName: bucket?.name || (groupKey === 'thirdParty' ? 'Claude and GPT models' : 'Gemini Models'),
      fiveHourPct: fiveHourExpired ? null : bucket?.fiveHourPct ?? null,
      fiveHourReset: bucket?.fiveHourReset ?? null,
      weeklyPct: weeklyExpired ? null : bucket?.weeklyPct ?? null,
      lastKnown: { fiveHourPct: bucket?.fiveHourPct ?? null, weeklyPct: bucket?.weeklyPct ?? null },
      weeklyReset: bucket?.weeklyReset ?? null,
      summary: tripped ? `AGY 额度熔断生效：${details.join('；')}` : (!bucket || fiveHourExpired || weeklyExpired || (bucket.fiveHourPct == null && bucket.weeklyPct == null)) ? '额度待同步' : '额度正常',
      checkedAt,
      lastError,
    };
  }

  function recordRuntimeQuotaError(modelId, message = '') {
    syncAccount();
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
    const next={...config};
    if (typeof patch.fuseEnabled === 'boolean') next.fuseEnabled = patch.fuseEnabled;
    if (typeof patch.manualFuse === 'boolean') next.manualFuse = patch.manualFuse;
    if (typeof patch.groupEnabled === 'boolean') next.groupEnabled = patch.groupEnabled;
    if (patch.fiveHourMinRemainingPct !== undefined) next.fiveHourMinRemainingPct = clampPct(patch.fiveHourMinRemainingPct, config.fiveHourMinRemainingPct);
    if (patch.weeklyMinRemainingPct !== undefined) next.weeklyMinRemainingPct = clampPct(patch.weeklyMinRemainingPct, config.weeklyMinRemainingPct);
    if (typeof patch.defaultModel === 'string' && patch.defaultModel.trim()) next.defaultModel = patch.defaultModel.trim().slice(0, 120);
    if (typeof patch.defaultEffort === 'string' && patch.defaultEffort.trim()) next.defaultEffort = patch.defaultEffort.trim().slice(0, 24);
    saveConfig(next);config=next;configGeneration++;if(patch.manualFuse===false)clearRuntimeFuse();
    return snapshot();
  }

  function snapshot() {
    syncAccount();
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
    invalidateAccount: () => syncAccount(true),
    captureAccount() { syncAccount(); return Object.freeze({generation:accountEpoch, signal:accountLifetime.signal}); },
    get config() { return { ...config }; },
    refresh,
    evaluate,
    recordRuntimeQuotaError,
    clearRuntimeFuse,
    updateConfig,
    readPolicy,savePolicy,
    snapshot,
  };
}
