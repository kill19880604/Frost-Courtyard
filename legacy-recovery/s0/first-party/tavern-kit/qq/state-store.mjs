import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { readReplyPreferences } from './reply-preferences.mjs';
import { messageId } from './core.mjs';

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
        fs.writeFileSync(tmp, initialJson, { flag: 'wx' });
        fs.renameSync(tmp, file);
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
      await fs.promises.writeFile(tmp, serialized);
      await fs.promises.rename(tmp, file);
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
  function commitPreference({ immediatePause = null, prepare }) {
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
      try {
        const patch = await prepare();
        const nextReplyPreferences = patch.replyPreferences ?? state.replyPreferences;
        const nextBindings = patch.bindings ?? state.bindings;
        const nextJobs = patch.jobs ?? state.jobs;
        stateVersion += 1;
        const commitVersion = stateVersion;
        const candidate = { ...state, replyPreferences: nextReplyPreferences, bindings: nextBindings, jobs: nextJobs };
        const serialized = JSON.stringify(candidate);
        await writeAtomic(serialized, commitVersion, () => {
          state.replyPreferences = nextReplyPreferences;
          state.bindings = nextBindings;
          patch.onCommitted?.();
          releasePause();
        });
        return patch.result;
      } catch (error) {
        releasePause();
        safeNotify();
        throw error;
      }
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
    if (!pendingPauses.size || !base.account) return base;
    let enabled = base.enabled;
    let sessions = base.sessions;
    let copiedSessions = false;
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
    commitPreference,
    flush,
    markDirty,
    isDirty: () => persistedVersion < stateVersion,
    committedPreferences,
    effectivePreferences,
    get error() { return persistError; },
  };
}
