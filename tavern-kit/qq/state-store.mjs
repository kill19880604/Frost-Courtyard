import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { readReplyPreferences } from './reply-preferences.mjs';
import { messageId, assignLegacyBindingOwners } from './core.mjs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Windows replacement can transiently fail when another legitimate reader has
// the target open (e.g. antivirus). Retry ONLY the same prepared rename, never
// broaden filesystem permissions, delete the target, or suppress final failure.
const sharingDelay=[15,35,80,160,320];
function retryableRename(error){return process.platform==='win32' && ['EPERM','EBUSY'].includes(error?.code) && (!error.syscall || error.syscall==='rename');}
async function renamePrepared(from,to){
  for(let i=0;;i++){
    try{await fs.promises.rename(from,to);return;}
    catch(error){if(i===sharingDelay.length || !retryableRename(error))throw error;await delay(sharingDelay[i]);}
  }
}
function renamePreparedSync(from,to){
  const waitBuffer=new Int32Array(new SharedArrayBuffer(4));
  for(let i=0;;i++){
    try{fs.renameSync(from,to);return;}
    catch(error){if(i===sharingDelay.length || !retryableRename(error))throw error;Atomics.wait(waitBuffer,0,0,sharingDelay[i]);}
  }
}

// Single serialized commit chain for QQ coordinator state.json.
// Separates monotonic disk-commit version from UI preference revision, ensures only one
// writer ever writes/renames state.json at a time, enforces immediate pause intent while
// deferring enable until disk commit succeeds, and preserves concurrent state mutations.
export function createQQStateStore({
  file,
  onNotify = () => {},
  onError = () => {},
  isClosed = () => false,
  deferredMs = 50,
} = {}) {
  let persisted;
  try { persisted = fs.readFileSync(file, 'utf8'); }
  catch (err) {
    if (err.code !== 'ENOENT') throw Error('QQ 会话状态不可读，请检查 state.json 的当前用户访问权限（' + err.code + '）', { cause: err });
  }
  const state = persisted !== undefined
    ? JSON.parse(persisted)
    : { enabled: false, token: randomBytes(32).toString('hex'), bindings: [], jobs: [], seen: [] };

  assignLegacyBindingOwners(state, fs.readdirSync(path.dirname(file)));
  // Commit a dirty run flag before connecting; a failed pause write followed by a
  // crash cannot silently restore an old send permission on restart.
  const previousRun = state.runGuard;
  const holds = state.pauseHolds ??= {};
  if (previousRun?.clean === false || (!previousRun && state.replyPreferences)) {
    for (const [account, prefs] of Object.entries(state.replyPreferences?.accounts || {})) {
      if (prefs.enabled) (holds[account] ??= {}).global = '上次运行没有已确认的正常退出；请核对后重新开启。';
    }
  }
  state.runGuard = { version: 1, clean: false };
  // An interrupted tool reservation may already have created output. Never
  // release it or charge again automatically, even if last shutdown was clean.
  for(const bucket of Object.values(state.policyBudgets || {})) {
    for(const item of Object.values(bucket?.reserved || {})) if(item) item.status='review';
  }

  // Scope legacy receipt keys where the original conversation is still known.
  const scoped = new Map();
  for (const job of state.jobs) {
    const prefix = job.account + ':';
    if (job.eventId?.startsWith(prefix) && job.key && !job.eventId.startsWith(job.key + ':')) {
      const old = job.eventId;
      job.eventId = job.key + ':id:' + old.slice(prefix.length);
      scoped.set(old, job.eventId);
    }
    if (['queued', 'working', 'sending'].includes(job.status)) {
      if (job.status === 'sending' && job.output?.length && job.sent?.length === job.output.length
          && job.inFlight === undefined && job.sent.every((s, i) => s.index === i && (s.manual === true || messageId(s.messageId)))) {
        job.status = 'done';
        job.error = '';
        continue;
      }
      job.status = 'review';
      job.error = '服务已重启，请核对原会话后手动处理。';
    }
  }
  state.seen = state.seen.map(id => scoped.get(id) ?? id);

  let stateVersion = 1;
  let persistedVersion = 0;
  let lastPersistedJson = '';
  let tmpSeq = 0;
  let persistError = '';
  let deferredTimer = null;
  let writeChain = Promise.resolve();
  let nextPauseId = 0;
  const pendingPauses = new Map();

  const uniqueTmpFile = () => `${file}.${process.pid}.${++tmpSeq}.tmp`;
  const safeNotify = () => {
    if (!isClosed()) onNotify();
  };

  // Synchronous initial bootstrap write before server/socket startup so state.json exists immediately.
  {
    const initialJson = JSON.stringify(state);
    const tmp = uniqueTmpFile();
    try {
      if (initialJson !== persisted) {
        fs.writeFileSync(tmp, initialJson, { flag: 'wx', flush: true });
        renamePreparedSync(tmp, file);
      }
      lastPersistedJson = initialJson;
      persistedVersion = stateVersion;
    } catch (error) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      persistError = '状态保存失败：' + error.message;
      throw error;
    }
  }

  function enqueue(task) {
    const next = writeChain.then(task, task);
    writeChain = next.catch(() => {});
    return next;
  }

  async function writeAtomic(serialized, targetVersion, applyAfterCommit = null) {
    if (!applyAfterCommit && serialized === lastPersistedJson) {
      persistedVersion = targetVersion;
      persistError = '';
      safeNotify();
      return;
    }
    const tmp = uniqueTmpFile();
    try {
      await fs.promises.writeFile(tmp, serialized, { flag: 'wx', flush: true });
      await renamePrepared(tmp, file);
    } catch (error) {
      await fs.promises.unlink(tmp).catch(() => {});
      persistError = '状态保存失败：' + error.message;
      onError(error, persistError);
      safeNotify();
      throw error;
    }
    if (applyAfterCommit) applyAfterCommit();
    lastPersistedJson = serialized;
    persistedVersion = targetVersion;
    persistError = '';
    safeNotify();
  }

  function clearDeferredTimer() {
    if (deferredTimer) {
      clearTimeout(deferredTimer);
      deferredTimer = null;
    }
  }

  function saveNow() {
    clearDeferredTimer();
    stateVersion += 1;
    const requestedVersion = stateVersion;
    safeNotify();
    return enqueue(async () => {
      if (persistedVersion >= requestedVersion && persistedVersion >= stateVersion) return;
      const commitVersion = stateVersion;
      const serialized = JSON.stringify(state);
      await writeAtomic(serialized, commitVersion);
    });
  }

  function saveDeferred() {
    stateVersion += 1;
    safeNotify();
    if (deferredTimer) return;
    deferredTimer = setTimeout(() => {
      deferredTimer = null;
      void enqueue(async () => {
        if (persistedVersion >= stateVersion) return;
        const commitVersion = stateVersion;
        const serialized = JSON.stringify(state);
        try {
          await writeAtomic(serialized, commitVersion);
        } catch {
          // Deferred errors are already recorded in persistError and reported via onError.
        }
      });
    }, deferredMs);
    deferredTimer.unref?.();
  }

  // Serialized preference commit: pause intent takes effect immediately to intercept sends,
  // while enable/binding changes only enter committed live state after atomic rename succeeds.
  function commitPreference({ immediatePause = null, confirmation = immediatePause, prepare }) {
    clearDeferredTimer();
    let pauseId = null;
    if (immediatePause) {
      pauseId = ++nextPauseId;
      pendingPauses.set(pauseId, immediatePause);
      safeNotify();
    }
    const releasePause = () => {
      if (pauseId !== null) {
        pendingPauses.delete(pauseId);
        pauseId = null;
      }
    };
    return enqueue(async () => {
      let writing = false;
      try {
        const patch = await prepare();
        const nextReplyPreferences = patch.replyPreferences ?? state.replyPreferences;
        const nextBindings = patch.bindings ?? state.bindings;
        const nextJobs = patch.jobs ?? state.jobs;
        stateVersion += 1;
        const commitVersion = stateVersion;
        const nextHolds = structuredClone(holds);
        if (confirmation?.account && nextHolds[confirmation.account]) {
          delete nextHolds[confirmation.account][confirmation.sessionKey || 'global'];
          if (!Object.keys(nextHolds[confirmation.account]).length) delete nextHolds[confirmation.account];
        }
        const candidate = { ...state, replyPreferences: nextReplyPreferences, bindings: nextBindings, jobs: nextJobs, pauseHolds: nextHolds };
        const serialized = JSON.stringify(candidate);
        writing = true;
        await writeAtomic(serialized, commitVersion, () => {
          state.replyPreferences = nextReplyPreferences;
          state.bindings = nextBindings;
          if (confirmation?.account) {
            if (nextHolds[confirmation.account]) holds[confirmation.account] = nextHolds[confirmation.account];
            else delete holds[confirmation.account];
          }
          patch.onCommitted?.();
          releasePause();
        });
        return patch.result;
      } catch (error) {
        if (immediatePause && writing && pauseId !== null) {
          (holds[immediatePause.account] ??= {})[immediatePause.sessionKey || 'global'] = '本次已阻止发送，但暂停未保存。修复磁盘后请明确重试。';
          stateVersion++;
        }
        releasePause();
        safeNotify();
        throw error;
      }
    });
  }

  // The event is not visible to any consumer until both the history WAL and
  // state.json have accepted it. Replay uses the same deterministic event job ID.
  function commitInbound(job, { beforeCommit, trim, onStored }) {
    return enqueue(async () => {
      if (state.seen.includes(job.eventId) || state.jobs.some(j => j.eventId === job.eventId)) return false;
      if (!beforeCommit()) return false;
      const id = job.eventId, nextSeen = [...state.seen, id].slice(-3000);
      const commit = ++stateVersion;
      const candidate = { ...state, seen: nextSeen, jobs: trim([...state.jobs, job]) };
      await writeAtomic(JSON.stringify(candidate), commit, () => {
        state.seen = [...state.seen, id].slice(-3000);
        state.jobs = trim([...state.jobs, job]);
        onStored?.();
      });
      return true;
    });
  }

  // Native media request identity stays durable even after completed jobs are trimmed.
  // Only the coordinator's current account+binding callback can admit the queued job.
  // A lost response may read the same receipt; it must never create another inference.
  function commitMediaRegeneration({requestId,signature,job,beforeCommit,trim}){
    return enqueue(async()=>{
      const reject=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'media-regenerate-state'});};
      if(typeof requestId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(requestId)||typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature)||job?.id!==requestId||job?.operation!=='regenerate'||typeof beforeCommit!=='function'||typeof trim!=='function')reject(400,'重新生成请求编号或本机任务无效。');
      const receipts=state.nativeMediaRegenerationReceipts??{};
      if(!receipts||typeof receipts!=='object'||Array.isArray(receipts))reject(409,'原重新生成回执无法核对；不重复提交。');
      const prior=receipts[requestId];
      if(prior){
        if(prior.signature!==signature||prior.account!==job.account||prior.bindingId!==job.binding?.id)reject(409,'同一重新生成编号已用于另一份配方或会话。');
        if(!await beforeCommit({existing:true}))reject(403,'当前账号或原会话授权已经变化。');
        return {id:requestId,existing:true};
      }
      if(Object.keys(receipts).length>=10000)reject(429,'原重新生成回执已达到安全上限，需要先核对维护记录；未重复提交。');
      if(state.jobs.some(x=>x.id===requestId))reject(409,'任务编号已被其他任务使用。');
      if(!await beforeCommit({existing:false}))reject(409,'当前账号、原会话或媒体配方已变化；未加入队列。');
      const receipt={signature,account:job.account,bindingId:job.binding.id,created:job.created};
      const next={...state,jobs:trim([...state.jobs,job]),nativeMediaRegenerationReceipts:{...receipts,[requestId]:receipt}};
      const commit=++stateVersion;
      await writeAtomic(JSON.stringify(next),commit,()=>{
        state.nativeMediaRegenerationReceipts={...(state.nativeMediaRegenerationReceipts||{}),[requestId]:receipt};
        state.jobs=trim([...state.jobs,job]);
      });
      return {id:requestId,existing:false};
    });
  }

  // Publish owner-confirmed budget changes only after their receipt is durable.
  // Apply the single row, not a stale copy of other concurrent reservations.
  function commitBudgetReview({key,token,generated}) {
    return enqueue(async()=>{
      const bucket=state.policyBudgets?.[key], row=bucket?.reserved?.[token];
      if(row?.status!=='review') throw Object.assign(Error('工具额度记录已变化，请刷新后核对。'),{statusCode:409});
      function apply(b) {
        if(generated && !b.steps.includes(token)) { b[row.kind]=Number(b[row.kind] || 0)+1;b.steps.push(token); }
        delete b.reserved[token];
      }
      const candidate=structuredClone(bucket);apply(candidate);
      const next={...state,policyBudgets:{...state.policyBudgets,[key]:candidate}};
      const commit=++stateVersion;await writeAtomic(JSON.stringify(next),commit,()=>apply(bucket));
    });
  }

  async function flush() {
    clearDeferredTimer();
    await writeChain;
    if (persistedVersion < stateVersion) {
      await saveNow();
    }
  }

  function markDirty() {
    stateVersion += 1;
  }

  function committedPreferences(account) {
    return readReplyPreferences(state.replyPreferences, account || state.replyPreferences?.account);
  }

  function effectivePreferences(account) {
    const base = committedPreferences(account);
    if (!base.account) return base;
    let enabled = base.enabled;
    let sessions = base.sessions;
    let copiedSessions = false;
    for (const key of Object.keys(holds[base.account] || {})) {
      if (key === 'global') enabled = false;
      else { if (!copiedSessions) { sessions = { ...sessions }; copiedSessions = true; } sessions[key] = false; }
    }
    for (const pause of pendingPauses.values()) {
      if (pause.account !== base.account) continue;
      if (pause.globalFalse) enabled = false;
      if (pause.sessionKey) {
        if (!copiedSessions) {
          sessions = { ...sessions };
          copiedSessions = true;
        }
        sessions[pause.sessionKey] = false;
      }
    }
    return enabled === base.enabled && !copiedSessions ? base : { ...base, enabled, sessions };
  }

  return {
    state,
    saveNow,
    saveDeferred,
    commitPreference, commitInbound, commitBudgetReview, commitMediaRegeneration,
    flush,
    markDirty,
    isDirty: () => persistedVersion < stateVersion,
    committedPreferences,
    effectivePreferences,
    holdReasons: account => ({ ...(holds[account] || {}) }),
    async closeClean() {
      await flush(); state.runGuard.clean = true;
      try { await saveNow(); } catch (err) { state.runGuard.clean = false; throw err; }
    },
    get error() { return persistError; },
  };
}
