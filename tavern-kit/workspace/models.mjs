import fs from 'node:fs';
import { createGptSovitsClient } from '../voice/engine-client.mjs';
import {managedInstallation,requireManagedEngine,managedChildEnvironment,managedEngineStatus,assertManagedProtocol} from '../config/managed-execution.mjs';
import {resolveTavernPaths} from '../config/paths.mjs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {validateNativeVoiceWav,nativeVoiceProfileView} from '../adapters/native-voice-profile-link.mjs';
import { spawn } from 'node:child_process';
import { querySystemGpu } from '../config/gpu-system-tool.mjs';
import { readJsonRecord, writeJsonRecord } from '../config/versioned-json.mjs';
import { writeCodexPolicy } from '../gateway/quota.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';
import { resolveAgyBinary } from '../agy/quota.mjs';
import { createCredentialObservations, createProviderEvidence, quotaText, classifyCustomEndpoint } from '../core/provider-status.mjs';
import { DEFAULT_MODEL_REGISTRY } from '../core/model-registry.mjs';
import {FIXED_MODEL_SELECTORS} from '../drawing/fixed-model-assets.mjs';
import {installFixedModels} from '../drawing/fixed-model-download.mjs';

const ALLOWED_DOWNLOAD_ASSETS = new Set(FIXED_MODEL_SELECTORS);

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
    // Each read pins the admitted entry files and current signed driver; the complete
    // package closure is verified on installation/startup, not rehashed on telemetry polls.
    const approved=requireManagedEngine('gpu-probe',{root,expected:[],verifyClosure:false});
    if(approved&&!approved.systemTool)throw Error('设备探测器缺少独立系统工具收据。');
    const stdout=await querySystemGpu('hardware',{approval:approved?.systemTool,timeoutMs:4000});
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

  let recommendation = managedInstallation(root)?'本机设备探测尚未通过托管程序来源验证；不据此认定无显卡。':'未检测到 NVIDIA 独立显卡 · 建议以云端聊天模式为主，本地生图可关闭以节省磁盘';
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

async function pingJson(url, timeoutMs = 2000,headers) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs),redirect:'error',...(headers&&{headers}) });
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
  readWebSettings = null, nativeGatewayGrant = null,
  gatewayUrl = ENDPOINTS.gatewayUrl,
  voiceUrl = ENDPOINTS.voiceUrl,
  comfyUrl = ENDPOINTS.comfyUrl,
} = {}) {
  const gatewayOrigin = new URL(gatewayUrl).origin;
  const adminTokenFile = path.join(accountDir, '.gateway-admin.token');
  const codexConfigFile = path.join(accountDir, 'codex-config.json');
  const managed=managedInstallation(root), paths=resolveTavernPaths({root});
  const localReferenceAvailable=!managed&&!paths.managedProfile&&!paths.customDataDir;
  const voiceDataDir = managed && paths.voiceSamplesDir ? paths.voiceSamplesDir : path.join(dataDir, 'voice');
  const voiceSamplesDir = path.join(voiceDataDir, 'samples');
  const voiceProfilesFile = path.join(voiceDataDir, 'profiles.json');
  // Never borrow voice samples or transcripts from the installed program's
  // private reference links when a test/secondary data root was explicitly set.
  const legacyReferenceDir = managed ? paths.voiceSettingsDir || voiceDataDir : process.env.TAVERN_DATA_DIR ? voiceDataDir : path.join(root, 'tavern-kit','voice');
  const legacyRefFile = path.join(legacyReferenceDir, 'reference.json');
  const legacyRefWav = path.join(legacyReferenceDir, 'reference.wav');

  // --- Gateway (Codex) secure local proxy ---
  function readGatewayAdminToken() {
    try {
      return fs.readFileSync(adminTokenFile, 'utf8').trim();
    } catch {
      return '';
    }
  }

  async function callGatewayAdmin(route, { method = 'GET', body } = {}) {
    if(paths.managed&&paths.desktopTopology==='native-no-st'){
      assertManagedProtocol('gateway',gatewayOrigin,{root});
      if(!nativeGatewayGrant)throw Object.assign(Error('未得到本轮订阅网关启动授权。'),{statusCode:503});
      const h=await fetch(gatewayOrigin+'/health',{headers:{'X-Frost-Native-Gateway-Proof':nativeGatewayGrant.proof},signal:AbortSignal.timeout(2000),redirect:'error',cache:'no-store'});const v=h.ok?await h.json():null;
      if(v?.appIdentity!=='frost-native-gateway'||v.protocol!==1||v.runId!==nativeGatewayGrant.runId||v.proof!==nativeGatewayGrant.proof||v.synthetic!==(paths.managedProfile==='synthetic'))throw Object.assign(Error('订阅网关并非本次受管服务。'),{statusCode:503});
    }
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
      signal: AbortSignal.timeout(method === 'POST' && route === '/admin/test' ? 90000 : 25000),redirect:'error',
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
  const credentialObservations=createCredentialObservations();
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
        manualLocalReferenceAvailable:paths.managedProfile==='production',
        seq,
        checkedAt: Number(snap.checkedAt) || 0,
        lastCheckedAt: nowTs,
        lastSuccessAt: lastSuccessCodexQuota?.checkedAt || 0,
        stale: Boolean(snap.lastError),
        lastError: snap.lastError || '',
        ...(lastSuccessCodexQuota ? { lastSuccess: { ...lastSuccessCodexQuota } } : {}),
      };
    } else {
      const rawCfg=configOverride||readLocalCodexConfig();
      const cfg=localReferenceAvailable?rawCfg:{...rawCfg,readLocalCodexCache:false};
      const reason = String(error || '订阅网关未连接');
      unified = {
        config: cfg,localReferenceAvailable,manualLocalReferenceAvailable:paths.managedProfile==='production',
        effective: false, appliedRevision: null, desiredRevision: cfg.policyRevision ?? null,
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
    credentialObservations.invalidate();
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
    // Only the selected web profile owns this connection. Never fall back to another
    // installation's default profile when an isolated or newly created profile has no key.
    const parsed=readJsonRecord(path.join(source,'secrets.json')).value;
    const raw=parsed.api_key_deepseek;
    if(typeof raw==='string')return raw.trim();
    if(Array.isArray(raw)){
      const active=raw.find(item=>item?.active && item?.value) || raw.find(item=>item?.value);
      if(active?.value)return String(active.value).trim();
    }
    return '';
  }

  function maskSecret(key) {
    if (!key) return '';
    if (key.length <= 10) return '****';
    return `${key.slice(0, 5)}…${key.slice(-4)}`;
  }

  const voiceEngine = createGptSovitsClient({ origin: voiceUrl,root });
  // activeId is the last acknowledged profile for legacy readers. desiredId may differ.
  // protectedIds also retains any profile whose change may have reached the engine
  // without a receipt. Subsequent offline choices must not make its sample deletable.
  function canonicalVoiceStore(parsed = {}) {
    const prior = String(parsed.activeId || '');
    return { ...parsed, activeId: String(parsed.appliedId ?? prior), appliedId: String(parsed.appliedId || ''),
      desiredId: String(parsed.desiredId ?? prior), protectedIds: [...new Set(
        Array.isArray(parsed.protectedIds) ? parsed.protectedIds.filter(x=>typeof x==='string') : prior ? [prior] : [])],
      profiles: parsed.profiles || [] };
  }
  async function applyVoiceProfile(store, entry, { allowPending = false, offlineOnly = false, native = false } = {}) {
    const sample = voiceSamplePath(entry);
    if(native) nativeVoicePath(sample,'file',false,15*1024*1024);
    if (!fs.existsSync(sample)) throw Error('音色 WAV 文件缺失。');
    if(offlineOnly){if(!allowPending)throw Object.assign(Error('音色引擎未取得受管许可，原应用音色未更改。'),{statusCode:409});store.desiredId=entry.id;saveVoiceProfiles(store);return {...store,synced:false,activated:false,pending:true};}
    store.desiredId = entry.id;
    store.protectedIds = [...new Set([...store.protectedIds, store.appliedId, store.activeId, entry.id].filter(Boolean))];
    saveVoiceProfiles(store); // write intent first: a lost HTTP receipt is not permission to delete its sample.
    try {
      const result = await voiceEngine.selectProfile({ id:entry.id, audio:fs.readFileSync(sample).toString('base64'), text:entry.text });
      store.activeId = store.appliedId = result.appliedId; store.protectedIds = [result.appliedId];
      saveVoiceProfiles(store);
      return { ...store, synced: true, activated: true, pending: false };
    } catch (err) {
      if (!allowPending) throw err;
      return { ...loadVoiceProfiles(), synced:false, activated:false, pending:true };
    }
  }
  function voiceSamplePath(entry) {
    if (typeof entry.file !== 'string' || path.basename(entry.file) !== entry.file || !/^[\w.-]+\.wav$/i.test(entry.file)) throw Error('音色样本路径异常，原文件已保留。');
    return path.join(voiceSamplesDir,entry.file);
  }
  // --- Multi-voice profile store ---
  function loadVoiceProfiles() {
    fs.mkdirSync(voiceSamplesDir, { recursive: true });
    let store = canonicalVoiceStore();
    if (fs.existsSync(voiceProfilesFile)) {
      let parsed;
      try { parsed = JSON.parse(fs.readFileSync(voiceProfilesFile, 'utf8')); }
      catch { throw Error('音色目录无法读取，未覆盖原件。'); }
      if (!Array.isArray(parsed?.profiles)) throw Error('音色目录格式异常，未覆盖原件。');
      return canonicalVoiceStore(parsed);
    }
    // Only bootstrap a truly new store, never resurrect a deleted or malformed catalog.
    if (fs.existsSync(legacyRefFile) && fs.existsSync(legacyRefWav)) {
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
    return canonicalVoiceStore(store);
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

  // Native calls require an already bound managed root; never resolve a relative
  // path or follow a profile/sample symlink into another account.
  function nativeVoicePath(target,kind,optional=true,max=2*1024*1024){
    const storage=path.resolve(paths.storageRoot),absolute=path.resolve(target),rel=path.relative(storage,absolute);
    if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Object.assign(Error('音色不在当前资料根。'),{statusCode:403});
    function check(p,last){const st=fs.lstatSync(p,{throwIfNoEntry:false});if(!st){if(optional)return false;throw Object.assign(Error('原音色文件缺失。'),{statusCode:404});}
      if(st.isSymbolicLink()||path.relative(p,fs.realpathSync.native(p))!==''||(last&&kind==='file'?(!st.isFile()||st.nlink!==1||st.size>max):!st.isDirectory()))throw Object.assign(Error('原音色资料路径不可信。'),{statusCode:409});return true;}
    if(!check(storage,false))return false;let cur=storage;const pieces=rel.split(path.sep);
    for(let i=0;i<pieces.length;i++){cur=path.join(cur,pieces[i]);if(!check(cur,i===pieces.length-1))return false;}return true;
  }
  function guardNativeVoiceStore(){
    if(!paths.managed||paths.desktopTopology!=='native-no-st'||!paths.storageRoot)throw Object.assign(Error('音色没有已确认的原位账号。'),{statusCode:403});
    nativeVoicePath(voiceDataDir,'dir');
    nativeVoicePath(voiceSamplesDir,'dir');
    nativeVoicePath(voiceProfilesFile,'file');
    nativeVoicePath(legacyRefFile,'file');
    nativeVoicePath(legacyRefWav,'file',true,15*1024*1024);
    if(!fs.existsSync(voiceProfilesFile)&&fs.existsSync(legacyRefFile)&&fs.existsSync(legacyRefWav)&&nativeVoicePath(path.join(voiceSamplesDir,'default-voice.wav'),'file',true,15*1024*1024))throw Object.assign(Error('已有未登记默认音色，原件保留，需先核对目录。'),{statusCode:409});
  }
  function nativeVoiceSample(entry){const f=voiceSamplePath(entry);nativeVoicePath(f,'file',false,15*1024*1024);return f;}
  async function voiceProfileOperation(op,body={},options={}){
    const {native=false,offlineOnly=false}=options;if(native)guardNativeVoiceStore();
    if(op==='list')return loadVoiceProfiles();
    if(op==='audio'){
      const store=loadVoiceProfiles(),entry=store.profiles.find(item=>item.id===String(body?.id||'').trim());if(!entry)throw Object.assign(Error('找不到该音色槽位。'),{statusCode:404});
      const f=native?nativeVoiceSample(entry):voiceSamplePath(entry);
      // Hold the ordinary file descriptor for readback and re-check the path.
      const fd=fs.openSync(f,'r');try{const before=fs.fstatSync(fd,{bigint:true}),bytes=fs.readFileSync(fd);if(native){const after=fs.fstatSync(fd,{bigint:true}),end=fs.lstatSync(f,{bigint:true}),key=x=>[x.dev,x.ino,x.size,x.mtimeNs,x.ctimeNs,x.nlink].join(':');if(key(before)!==key(after)||key(before)!==key(end)||BigInt(bytes.length)!==before.size)throw Object.assign(Error('参考音频正在变化。'),{statusCode:409});nativeVoicePath(f,'file',false,15*1024*1024);}return bytes;}finally{fs.closeSync(fd);}
    }
    if(op==='add'){
      const name=String(body?.name||'').trim().slice(0,60),text=String(body?.text||'').trim().slice(0,400),audio=String(body?.audio||'').trim();
      if(!name||!text||!audio)throw Error('请填写音色名称、参考音频原文并上传 WAV 文件。');
      const bytes=Buffer.from(audio,'base64');if(bytes.length<1024||bytes.length>15*1024*1024)throw Error('参考音频文件大小需在 1 KB 到 15 MB 之间。');
      if(bytes.subarray(0,4).toString('ascii')!=='RIFF')throw Error('请上传标准 WAV 格式音频文件。');
      if(native){if(bytes.toString('base64')!==audio)throw Object.assign(Error('参考音频数据不完整。'),{statusCode:422});validateNativeVoiceWav(bytes);}
      return runVoiceProfileTx(async()=>{
        if(native)guardNativeVoiceStore();const store=loadVoiceProfiles(),id='voice-'+randomUUID().slice(0,8),file=id+'.wav';
        fs.writeFileSync(path.join(voiceSamplesDir,file),bytes,native?{flag:'wx'}:undefined);
        const entry={id,name,text,file,createdAt:Date.now()};store.profiles.push(entry);saveVoiceProfiles(store);
        if(body?.activate!==false)return applyVoiceProfile(store,entry,{allowPending:true,offlineOnly,native});
        return {...store,activated:false,synced:false};
      });
    }
    if(op==='activate'||op==='delete')return runVoiceProfileTx(async()=>{
      if(native)guardNativeVoiceStore();const id=String(body?.id||'').trim(),store=loadVoiceProfiles(),entry=store.profiles.find(item=>item.id===id);
      if(!entry)throw Object.assign(Error('找不到该音色槽位。'),{statusCode:404});
      if(op==='activate')return applyVoiceProfile(store,entry,{allowPending:body?.allowOffline===true,offlineOnly,native});
      const file=native?nativeVoiceSample(entry):voiceSamplePath(entry);
      if(store.protectedIds.includes(id)||store.appliedId===id||store.activeId===id){
        const fallback=store.profiles.find(x=>x.id!==id&&x.id===store.desiredId)||store.profiles.find(x=>x.id!==id);
        if(!fallback)throw Object.assign(Error('这是最后一个可能在用的音色。先添加并启用替代音色，原参考音频会保留。'),{statusCode:409});
        // No unlink, no index removal and no false success without applied receipt.
        await applyVoiceProfile(store,fallback,{offlineOnly,native});
      }
      store.profiles=store.profiles.filter(item=>item.id!==id);if(store.desiredId===id)store.desiredId=store.appliedId||'';saveVoiceProfiles(store);
      if(!store.profiles.some(x=>x.file===entry.file)){try{fs.rmSync(file,{force:true});}catch{return {...store,sampleRetained:true};}}
      return store;
    });
    throw Object.assign(Error('未知音色操作。'),{statusCode:404});
  }
  function nativeVoiceProfiles(op,body,{synthetic}={}){
    guardNativeVoiceStore();
    if(synthetic!==(paths.managedProfile==='synthetic'))throw Object.assign(Error('音色账号环境不匹配。'),{statusCode:403});
    let offlineOnly=true;
    if(!synthetic){try{if(requireManagedEngine('voice',{root})){assertManagedProtocol('voice',new URL(voiceUrl).origin,{root});offlineOnly=false;}}catch{/* absent, not yet owned or denied stays offline; do not touch the engine */}}
    return voiceProfileOperation(op,body,{native:true,offlineOnly});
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
    const settingsFile = path.join(source, 'settings.json');
    const settings = baseUrl ? readJsonRecord(settingsFile) : null;
    const snapshot = readJsonRecord(secretsFile);
    const secrets = snapshot.value;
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
    writeJsonRecord(secretsFile, secrets, snapshot.revision);

    if (settings && settings.revision !== 'missing' && settings.value.oai_settings?.custom_url !== baseUrl) {
      writeJsonRecord(settingsFile, { ...settings.value, oai_settings: { ...settings.value.oai_settings, custom_url: baseUrl } }, settings.revision);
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
    if(managedInstallation(root)){
      if(paths.managedProfile==='synthetic')throw Object.assign(Error('隔离验收不向真实仓库下载大型模型；请使用正式入口明确选择。'),{code:'SYNTHETIC_REMOTE_DISABLED',statusCode:503});
      // The program closure was checked at startup/admission; pin the exact current
      // fixed input modules and held Windows curl again, not the unrelated 11GB media tree.
      const approved=requireManagedEngine('model-download',{root,expected:[],verifyClosure:false});
      const directory=paths.comfyModelsDir;if(!directory||!approved?.systemTool)throw Error('原位 Models 或固定模型安装组件未核准。');
      const controller=new AbortController(),handle={kill:()=>controller.abort()};activeDownload=handle;
      downloadState={running:true,asset,startedAt:Date.now(),finishedAt:0,status:'running',exitCode:null,lines:[`开始原位固定来源直连安装：${asset}（已强制禁用代理）`],error:''};
      emitDownloadImmediate(downloadState.lines[0]);
      function finish(error){if(activeDownload!==handle)return;const cancelled=controller.signal.aborted||downloadState.status==='cancelled';activeDownload=null;downloadState={...downloadState,running:false,finishedAt:Date.now(),status:cancelled?'cancelled':error?'failed':'done',exitCode:cancelled?null:error?1:0,error:cancelled?'已手动取消下载（保存已完成分块的 .part 断点）':error?String(error.message||'固定模型未完成').replaceAll(directory,'<Models/Image>'):''};emitDownloadImmediate();}
      void installFixedModels(asset,directory,{signal:controller.signal,systemApproval:approved.systemTool,onLine:pushDownloadLine}).then(()=>finish(null),finish);
      return snapshotDownload();
    }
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
    const comfyModelsDir = managed ? paths.comfyModelsDir || path.join(dataDir,'unavailable-managed-models') : path.join(root, 'ComfyUI_windows_portable', 'ComfyUI', 'models');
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

  function probeVoiceReadiness({native=false,synthetic=false}={}) {
    const voiceDir = path.join(root, 'tavern-kit', 'voice');
    const voiceProfilePath = path.join(voiceDir, 'profile.json');
    let voiceProfile = null;
    try {
      if (!managed&&fs.existsSync(voiceProfilePath)) voiceProfile = JSON.parse(fs.readFileSync(voiceProfilePath, 'utf8'));
    } catch {}
    const voiceWeights = [];
    const modelDir=managed?paths.voiceSpeakerModelsDir || path.join(dataDir,'unavailable-managed-voice-weights'):path.join(voiceDir,'models');
    if (voiceProfile?.gpt?.file) {
      const st = safeStat(path.join(modelDir, voiceProfile.gpt.file));
      voiceWeights.push({ id: 'gpt', label: `GPT 权重 (${voiceProfile.gpt.file})`, installed: st.exists, bytes: st.bytes, expectedBytes: voiceProfile.gpt.bytes || 0 });
    }
    if (voiceProfile?.sovits?.file) {
      const st = safeStat(path.join(modelDir, voiceProfile.sovits.file));
      voiceWeights.push({ id: 'sovits', label: `SoVITS 权重 (${voiceProfile.sovits.file})`, installed: st.exists, bytes: st.bytes, expectedBytes: voiceProfile.sovits.bytes || 0 });
    }
    let profiles,referenceReady=false,profileError='';
    if(native){
      try{
        guardNativeVoiceStore();
        const raw=loadVoiceProfiles();profiles=nativeVoiceProfileView(raw,synthetic);
        const active=raw.profiles.find(p=>p.id===raw.appliedId)||raw.profiles.find(p=>p.id===raw.activeId)||raw.profiles[0]||null;
        if(active){const f=nativeVoiceSample(active);referenceReady=Boolean(active.text&&safeStat(f).exists);}
      }catch{
        // A bad voice subtree must neither leak a different owner's sample nor
        // make the drawing/provider overview unavailable. Render as unknown,
        // explicitly disabling reference imports instead of showing “no voices”.
        profileError='原位音色资料未通过目录或样本核验，未读取其他目录。请核对原音色库。';
        profiles={profiles:[],activeId:'',appliedId:'',desiredId:'',protectedIds:[],synthetic,unavailable:true};
      }
    }else{
      profiles=loadVoiceProfiles();
      const activeProfile=profiles.profiles.find(p=>p.id===profiles.activeId)||profiles.profiles[0]||null;
      referenceReady=Boolean(activeProfile&&activeProfile.text&&safeStat(path.join(voiceSamplesDir,activeProfile.file)).exists);
    }
    const weightsReady = managed ? false : voiceWeights.length === 0 ? true : voiceWeights.every(w => w.installed);
    return {
      envExists: managed ? managedEngineStatus('voice',{root,verifyClosure:false}).state==='enabled' : fs.existsSync(path.join(root, 'voice-env', 'Scripts', 'python.exe')),
      voiceProfile,
      weights: voiceWeights,
      weightsReady,
      profiles,
      ...(profileError?{profileError}:{}),
      referenceReady,
    };
  }

  async function buildOverview({native=false,synthetic=false}={}) {
    const drawingDisk = probeDrawingReadiness();
    const voiceDisk = probeVoiceReadiness({native,synthetic});
    const [hardware, comfyHealth, voiceHealth] = await Promise.all([
      probeHardware(root),
      (()=>{try{assertManagedProtocol('comfyui',comfyUrl,{root});return pingJson(comfyUrl+'/system_stats',2000);}catch{return null;}})(),
      (()=>{try{assertManagedProtocol('voice',voiceUrl,{root});const tok=String(process.env.TAVERN_VOICE_TOKEN||'').trim();return pingJson(voiceUrl+'/health',2000,tok?{'X-Tavern-Token':tok}:undefined);}catch{return null;}})(),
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
    let dsKey='',dsReadError=false;
    try { dsKey=readDeepSeekKeyFromSecrets(); } catch { dsReadError=true; }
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
    const agyQuotaSummary=agySnap?.checkedAt ? agyPrimaryName+' · '+quotaText(agyPrimaryBucket)
      +(agyAltTripped?' · '+agyAltName+' 组已熔断':'') : '待刷新额度';
    const customSource=oaiSource==='custom'?classifyCustomEndpoint(webSettings?.oai_settings?.custom_url,gatewayOrigin):null;
    const selectedCustom=String(webSettings?.oai_settings?.custom_model || '');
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
        active: !agyActiveModel && customSource==='codex',
        activeModel: customSource==='codex'?selectedCustom:'',
        status: codexTripped ? 'fused' : (codexSnap?.stale ? 'offline' : codexSnap?.checkedAt ? 'ready' : 'idle'),
        statusLabel: codexTripped
          ? (codexSnap.codex.summary || '熔断中')
          : codexSnap?.stale
            ? (codexSnap.lastError || '网关未连接')
            : codexSnap?.checkedAt
              ? quotaText(codexSnap.codex)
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
        status: dsReadError?'error':dsKey ? 'configured' : 'unconfigured',
        statusLabel: dsReadError?'当前用户的连接配置不可读，未采用其他用户密钥。':dsKey ? `已配置密钥（${maskSecret(dsKey)}）` : '未配置密钥',
        lastCheckedAt: 0,
        lastError: '',
        capabilities: ['text', 'tools', 'thinking', 'pay_per_use'],
      },
    ];

    if(customSource && customSource!=='codex') chatProviders.push({
      id:customSource==='local'?'local-compatible':'custom-compatible',
      name:customSource==='local'?'本机兼容端点':'自定义兼容端点',
      active:!agyActiveModel,activeModel:selectedCustom,capabilities:[],status:'configured',
      statusLabel:'按已保存地址路由；没有启动引擎或请求模型。',lastCheckedAt:0,lastError:'',
    });
    for(const item of chatProviders){
      if(item.id==='codex')item.evidence=createProviderEvidence({...credentialObservations.forModel(item.activeModel),
        modelId:item.activeModel,quota:codexSnap?.codex,stale:codexSnap?.stale,source:'gateway-state'});
      else if(item.id==='agy')item.evidence=createProviderEvidence({modelId:item.activeModel,quota:agyPrimaryBucket,stale:Boolean(agySnap?.lastError),
        serviceState:agySnap?.checkedAt && !agySnap?.lastError?'observed':null,checkedAt:agySnap?.checkedAt,source:'cli-usage'});
      else item.evidence=createProviderEvidence({modelId:item.activeModel,authState:item.id==='deepseek'?(dsReadError?'unverified':dsKey?'configured':'unconfigured'):null,
        usageSupported:false,local:item.id==='local-compatible'});
    }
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
        ...(managed&&{modelVerification:voiceHealth?.modelVerification||'not-verified',models:voiceHealth?.models||{preview:false,quality:false}}),
        profiles: voiceDisk.profiles,
        ...(voiceDisk.profileError?{profileError:voiceDisk.profileError}:{}),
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
      const seq = ++codexQuotaSeq,ticket=credentialObservations.ticket();
      try {
        const state = await callGatewayAdmin('/admin/state');
        credentialObservations.setState(ticket,state);
        const { localKey: _hiddenLocalKey, ...publicState } = state || {};
        const quota = state?.quota ? commitCodexSnapshot({ ok: true, snap: state.quota, seq }) : cachedCodexQuota;
        json(res, 200, { online: true, ...publicState, hasLocalKey: Boolean(_hiddenLocalKey), ...(quota ? { quota } : {}) });
      } catch (err) {
        credentialObservations.setState(ticket,null);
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
      if(!localReferenceAvailable&&body?.readLocalCodexCache===true)throw Object.assign(Error('当前资料不读取系统 Codex 会话。'),{statusCode:400});
      const seq = ++codexQuotaSeq;
      try {
        const snap = await callGatewayAdmin('/admin/fuse', { method: 'POST', body: body || {} });
        const committed = commitCodexSnapshot({ ok: true, snap, seq });
        json(res, 200, committed);
      } catch (err) {
        if (err.statusCode >= 400 && err.statusCode < 500) throw err; // policy rejected, not an offline save
        const next = writeCodexPolicy(codexConfigFile, body || {});
        const committed = commitCodexSnapshot({
          ok: false,
          error: err.message,
          seq,
          configOverride: next,
          summaryOverride: '额度策略已保存，尚未收到网关应用回执。',
        });
        json(res, 200, committed);
      }
      return true;
    }
    if (p === '/api/codex/login' && req.method === 'POST') {
      clearAccountSnapshot();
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
      const ticket=credentialObservations.ticket();
      const data = await callGatewayAdmin('/admin/models', { method: 'POST', body: {} });
      credentialObservations.listModels(ticket,data);
      json(res, 200, data);
      return true;
    }
    if (p === '/api/codex/test' && req.method === 'POST') {
      const ticket=credentialObservations.ticket();
      let testModel = String(body?.model || '').trim();
      if (!testModel) {
        const listed = await callGatewayAdmin('/admin/models', { method: 'POST', body: {} });
        const first = Array.isArray(listed?.data) ? listed.data.find(m => m?.id) : null;
        testModel = first?.id || '';
      }
      if (!testModel) throw Object.assign(Error('尚未拉取到可用的 Codex 模型，请先完成登录授权。'), { statusCode: 400 });
      const data = await callGatewayAdmin('/admin/test', { method: 'POST', body: { model: testModel } });
      credentialObservations.successfulCall(ticket,testModel,data);
      const quotaSnap = await warmCodexQuota(false).catch(() => null);
      json(res, 200, { ...data, model: testModel, ...(quotaSnap ? { quota: quotaSnap } : {}) });
      return true;
    }

    // --- AGY CLI Login launcher ---
    if (p === '/api/agy/login' && req.method === 'POST') {
      const approved=requireManagedEngine('agy-login',{root});
      const agyBin=approved?.exe || resolveAgyBinary(process.env,root);
      if(!agyBin)throw Error('本机未找到 Antigravity (agy) CLI，请先安装 Antigravity。');
      const child=spawn(agyBin,approved?.args || ['login'],{cwd:approved?.cwd || root,...(approved?{env:managedChildEnvironment(approved)}:{}),detached:true,stdio:'ignore',windowsHide:false});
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
          assertManagedProtocol('comfyui',comfyUrl,{root});
          const r = await fetch(comfyUrl + '/free', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5000) });
          results.comfy = r.ok;
        }
      } catch {}
      try {
        assertManagedProtocol('voice',voiceUrl,{root});
        const vtok = String(process.env.TAVERN_VOICE_TOKEN || '').trim();
        const r = await fetch(voiceUrl + '/unload', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(vtok ? { 'X-Tavern-Token': vtok } : {}) }, body: '{}', signal: AbortSignal.timeout(5000) });
        results.voice = r.ok;
      } catch {}
      json(res, 200, { ok: true, ...results });
      return true;
    }

    // Legacy and native share the exact same transactional profile manager.
    if(p==='/api/voice/profiles'&&req.method==='GET'){json(res,200,await voiceProfileOperation('list',{}));return true;}
    for(const op of ['add','activate','delete'])if(p==='/api/voice/profiles/'+op&&req.method==='POST'){
      json(res,200,await voiceProfileOperation(op,body));return true;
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
    const wavPath = voiceSamplePath(entry);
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

  // Native model overview is a distinct host-only operation. The legacy ST
  // HTTP route retains its old data shape; the native frontend cannot use it
  // to bypass the voice store's admission/sanitization.
  async function nativeModelOverview({synthetic}={}){
    if(!paths.managed||paths.desktopTopology!=='native-no-st'||typeof synthetic!=='boolean'||synthetic!==(paths.managedProfile==='synthetic'))throw Object.assign(Error('模型总览不属于本轮受管账号。'),{statusCode:403});
    return buildOverview({native:true,synthetic});
  }

  // Host-only Work adapter admission; never serialized by any HTTP route.
  async function nativeWorkGatewayBinding(){
    if(!paths.managed||paths.desktopTopology!=='native-no-st'||paths.managedProfile!=='production'||!nativeGatewayGrant)throw Object.assign(Error('当前资料没有正式 Work 宿主。'),{statusCode:503});
    const state=await callGatewayAdmin('/admin/state');if(!state?.authenticated||typeof state.localKey!=='string'||!state.localKey||typeof state.credentialRevision!=='string'||!state.credentialRevision||state.baseUrl!==gatewayOrigin+'/v1')throw Object.assign(Error('尚未确认当前 Work 账号。'),{statusCode:503});
    return {baseUrl:state.baseUrl,localKey:state.localKey,credentialRevision:state.credentialRevision,proof:nativeGatewayGrant.proof};
  }
  return {
    nativeWorkGatewayBinding,nativeVoiceProfiles,nativeModelOverview,handle,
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
