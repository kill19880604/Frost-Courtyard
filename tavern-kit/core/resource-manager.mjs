import { setTimeout as delay } from 'node:timers/promises';
import { createContractError, ERROR_CODES } from './contracts.mjs';

function normalizeUnloadResult(engine, raw, reason) {
  if (raw && typeof raw === 'object' && typeof raw.status === 'string') {
    const status = raw.status;
    return {
      engine,
      status,
      unloaded: status === 'unloaded',
      skipped: status === 'skipped_external' || status === 'not_needed',
      reason: raw.reason || reason,
      ...(raw.error ? { error: String(raw.error) } : {}),
    };
  }
  if (raw === true) {
    return { engine, status: 'unloaded', unloaded: true, skipped: false, reason };
  }
  return {
    engine,
    status: 'failed',
    unloaded: false,
    skipped: false,
    reason,
    error: `${engine === 'voice' ? '语音' : '绘图'}显存卸载未确认成功。`,
  };
}

/**
 * Centralized GPU/VRAM resource coordinator (§9.1, fixes P08 & 6.2 lease expiry race).
 * Works strictly on top of TaskHub (single GPU FIFO owner) without creating a competing lock.
 * Coordinates engine switching (ComfyUI <-> GPT-SoVITS), lease expiry reconciliation,
 * external/shared engine protection, and truthful unload accounting.
 */
export function createResourceManager({
  taskHub,
  ensureEngine = null,
  unloadComfy = async () => ({ status: 'not_needed' }),
  unloadVoice = async () => ({ status: 'not_needed' }),
  probeComfyVram = null,
  verifyComfyIdle = null,
  verifyVoiceIdle = null,
  sharedComfy = () => process.env.TAVERN_SHARED_COMFY === '1',
  sharedVoice = () => process.env.TAVERN_SHARED_VOICE === '1',
  heartbeatIntervalMs = 15000,
  idleMs = 10 * 60 * 1000,
  handoffPollMs = 250,
  handoffTimeoutMs = 8000,
  settleMs = 1250,
  defaultVoiceVramBytes = Math.round(1.5 * 1024 ** 3),
  defaultComfyVramBytes = 2 * 1024 ** 3,
  unloadOppositeOnColdStart = false,
  now = Date.now,
} = {}) {
  let activeEngine = null; // 'comfyui' | 'voice' | null
  let leaseGeneration = 0;
  let manualReconciling = false;
  let lastReconcileError = '';
  let lastHandoff = null;
  let idleTimer = null;
  let reconcileInFlight = null;
  let maintenanceOwner = null;
  const metrics = [];

  const isReconciling = () => Boolean(manualReconciling || taskHub?.reconciling);

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function scheduleIdleUnload(expectedGen) {
    clearIdleTimer();
    if (!idleMs || idleMs <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (leaseGeneration !== expectedGen || taskHub?.owner || isReconciling()) return;
      void unloadAll('idle');
    }, idleMs);
    idleTimer.unref?.();
  }

  async function verifyEngineIdle(engine, meta = {}) {
    if (engine === 'comfyui' && typeof verifyComfyIdle === 'function') {
      return Promise.resolve(verifyComfyIdle(meta)).catch(err => ({ idle: false, reason: 'probe_error', error: err.message }));
    }
    if (engine === 'voice' && typeof verifyVoiceIdle === 'function') {
      return Promise.resolve(verifyVoiceIdle(meta)).catch(err => ({ idle: false, reason: 'probe_error', error: err.message }));
    }
    // Without an engine verifier, never assume an expired GPU task has finished safely.
    return { idle: false, reason: 'verifier_unavailable', error: '缺少引擎实查器，需人工确认后恢复。' };
  }

  async function reconcileNow({ expectedGeneration = null, force = false } = {}) {
    const rec = taskHub?.reconciling;
    if (!rec && !manualReconciling) return { ok: true, reconciled: true, reconciling: false };
    if (expectedGeneration != null && rec && rec.leaseGeneration !== expectedGeneration) {
      return { ok: false, reconciled: false, reconciling: isReconciling(), reason: 'stale_generation' };
    }
    if (force) {
      manualReconciling = false;
      lastReconcileError = '';
      if (rec) taskHub.confirmReconciled(rec.leaseGeneration);
      return { ok: true, reconciled: true, reconciling: isReconciling(), forced: true };
    }
    return reconcileInFlight ??= (async () => {
      const targetEngine = rec?.engine || activeEngine;
      const check = await verifyEngineIdle(targetEngine, rec?.meta || {});
      if (check?.idle === true) {
        manualReconciling = false;
        lastReconcileError = '';
        if (rec) taskHub.confirmReconciled(rec.leaseGeneration);
        return { ok: true, reconciled: true, reconciling: isReconciling(), detail: check };
      }
      lastReconcileError = check?.error || '未能确认上一轮显卡任务已停止，已保持暂停派发。';
      if (rec && taskHub?.reconciling?.leaseGeneration === rec.leaseGeneration) {
        taskHub.enterReconciling({ ...rec, error: lastReconcileError });
      }
      return { ok: false, reconciled: false, reconciling: isReconciling(), error: lastReconcileError, detail: check };
    })().finally(() => {
      reconcileInFlight = null;
    });
  }

  if (taskHub) {
    const prevHook = taskHub.onLeaseExpired;
    taskHub.onLeaseExpired = rec => {
      lastReconcileError = rec?.error || '任务心跳已超时，正在核对显卡状态。';
      prevHook?.(rec);
      // Only auto-probe if a real verifier is wired; otherwise hold reconciling until explicitly verified.
      if (typeof verifyComfyIdle === 'function' || typeof verifyVoiceIdle === 'function') {
        void reconcileNow({ expectedGeneration: rec.leaseGeneration });
      }
    };
  }

  async function unloadEngine(engine, reason = 'switch') {
    if (engine !== 'comfyui' && engine !== 'voice') {
      return { engine, status: 'not_needed', unloaded: false, skipped: true, reason };
    }
    if (engine === 'comfyui' && sharedComfy()) {
      return { engine, status: 'skipped_external', unloaded: false, skipped: true, reason: 'shared_external' };
    }
    if (engine === 'voice' && sharedVoice()) {
      return { engine, status: 'skipped_external', unloaded: false, skipped: true, reason: 'shared_external' };
    }
    if (reason === 'manual' && taskHub?.owner && taskHub.owner.id !== maintenanceOwner && (!taskHub.owner.engine || taskHub.owner.engine === engine)) {
      return {
        engine,
        status: 'failed',
        unloaded: false,
        skipped: false,
        reason: 'busy',
        error: `${engine === 'voice' ? '语音' : '绘图'}任务正在占用显卡，请先停止当前任务后再卸载。`,
      };
    }
    try {
      const raw = engine === 'comfyui' ? await unloadComfy(reason) : await unloadVoice(reason);
      const outcome = normalizeUnloadResult(engine, raw, reason);
      if ((outcome.status === 'unloaded' || outcome.status === 'not_needed') && activeEngine === engine) {
        activeEngine = null;
      }
      return outcome;
    } catch (err) {
      return {
        engine,
        status: 'failed',
        unloaded: false,
        skipped: false,
        reason,
        error: err?.message || '显存卸载请求异常。',
      };
    }
  }

  // Idle/manual unloading is itself a GPU operation; reserve the same FIFO used by all callers.
  // The lease covers the complete asynchronous /free request, not just its scheduling.
  async function withUnloadLease(reason, fn) {
    clearIdleTimer();
    const busy = () => ({ status: 'failed', reason: 'busy', error: '显卡正在执行、卸载或核对任务。', unloaded: false, skipped: false });
    if (!taskHub) return fn(null);
    if (taskHub.owner || isReconciling()) return fn(busy());
    const task = taskHub.create({ kind: 'maintenance', phase: '正在卸载显存', label: '显存维护' });
    const lease = await taskHub.acquire(task.id, { wait: false, engine: 'maintenance' });
    maintenanceOwner = task.id;
    const heartbeat = setInterval(() => taskHub.heartbeat(task.id,lease.leaseGeneration), 10000);
    heartbeat.unref?.();
    try { const result = await fn(null); taskHub.update(task.id,{ status: result?.ok === false || result?.status === 'failed' ? 'failed' : 'done' },lease.leaseGeneration); return result; }
    finally { clearInterval(heartbeat); maintenanceOwner = null; taskHub.release(task.id,lease.leaseGeneration); }
  }

  function unloadAll(reason = 'manual') {
    return withUnloadLease(reason, blocked => blocked
      ? { ok: false, reason, comfy: { ...blocked, engine:'comfyui' }, voice: { ...blocked, engine:'voice' }, activeEngine, error: blocked.error }
      : performUnloadAll(reason));
  }
  async function performUnloadAll(reason) {
    clearIdleTimer();
    const [comfy, voice] = await Promise.all([
      unloadEngine('comfyui', reason),
      unloadEngine('voice', reason),
    ]);
    const ok = comfy.status !== 'failed' && voice.status !== 'failed';
    if (comfy.status === 'failed' && activeEngine === null) activeEngine = 'comfyui';
    else if (voice.status === 'failed' && activeEngine === null) activeEngine = 'voice';
    else if (ok && comfy.status !== 'skipped_external' && voice.status !== 'skipped_external') activeEngine = null;
    const errors = [comfy.error, voice.error].filter(Boolean);
    return {
      ok,
      reason,
      comfy,
      voice,
      activeEngine,
      ...(errors.length ? { error: errors.join('；') } : {}),
    };
  }

  function normalizeVramSample(raw) {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, status: 'probe_unavailable', reason: 'probe_unavailable' };
    }
    if (raw.status === 'engine_offline' || raw.status === 'probe_unavailable') {
      return { ok: false, status: raw.status, reason: raw.reason || raw.status };
    }
    const freeBytes = Number(raw.freeBytes);
    if (!Number.isFinite(freeBytes) || freeBytes < 0 || freeBytes >= Number.MAX_SAFE_INTEGER) {
      return { ok: false, status: 'probe_unavailable', reason: 'invalid_sample' };
    }
    const totalBytes = Number.isFinite(Number(raw.totalBytes)) && Number(raw.totalBytes) > 0 ? Number(raw.totalBytes) : 0;
    return {
      ok: true,
      status: 'ready',
      source: String(raw.source || 'comfyui'),
      device: String(raw.device || 'cuda:0'),
      freeBytes,
      totalBytes,
    };
  }

  async function awaitComfyVramHandoff(targetEngine, { signal, requiredFreeBytes = null, preferredFreeBytes, sourceEngine = 'comfyui' } = {}) {
    const defaultBudget = targetEngine === 'voice' ? defaultVoiceVramBytes : defaultComfyVramBytes;
    const explicitBudget = Number.isFinite(requiredFreeBytes) && requiredFreeBytes > 0 ? requiredFreeBytes : null;
    if (typeof probeComfyVram !== 'function') {
      lastHandoff = {
        engine: sourceEngine,
        target: targetEngine,
        handoff: 'vram_unknown',
        status: 'probe_unconfigured',
        reason: 'probe_unconfigured',
        ...(explicitBudget ? { requiredBytes: explicitBudget } : {}),
        at: now(),
      };
      if (explicitBudget !== null) {
        throw createContractError(
          ERROR_CODES.RESOURCE_BUSY,
          `缺少显存探针，无法确认是否满足下一任务所需的 ${(explicitBudget / (1024 ** 3)).toFixed(2)} GiB 显存，已暂停启动，请稍候重试。`,
          { source: 'resource-manager', phase: 'vram-handoff', retryable: true, statusCode: 409 },
        );
      }
      return lastHandoff;
    }
    const started = now();
    const deadline = started + Math.max(20, handoffTimeoutMs);
    const settleUntil = Math.min(deadline, started + settleMs);
    let lastSample = null;
    let lastUnknownStatus = 'probe_unavailable';
    let lastProbeReason = 'probe_unavailable';
    while (true) {
      signal?.throwIfAborted();
      let rawSample = null;
      try {
        rawSample = await probeComfyVram(signal, targetEngine);
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        rawSample = { status: 'probe_unavailable', reason: err?.message || 'probe_failed' };
      }
      const parsed = normalizeVramSample(rawSample);
      if (!parsed.ok) {
        lastUnknownStatus = parsed.status;
        lastProbeReason = parsed.reason || parsed.status;
        if (now() >= deadline) {
          lastHandoff = {
            engine: sourceEngine,
            target: targetEngine,
            handoff: 'vram_unknown',
            status: lastUnknownStatus,
            reason: lastUnknownStatus === 'engine_offline' ? 'engine_offline' : lastProbeReason,
            requiredBytes: explicitBudget ?? defaultBudget,
            at: now(),
          };
          if (sourceEngine === 'comfyui' && !sharedComfy()) activeEngine = 'comfyui';
          else if (sourceEngine === 'voice' && !sharedVoice()) activeEngine = 'voice';
          const detailLabel = lastUnknownStatus === 'engine_offline' ? '显存探针服务离线' : '显存探针暂不可用';
          throw createContractError(
            ERROR_CODES.RESOURCE_BUSY,
            `未能确认当前显卡可用显存（${detailLabel}），已保持未知状态暂停启动下一任务，请稍候重试。`,
            { source: 'resource-manager', phase: 'vram-handoff', retryable: true, statusCode: 409 },
          );
        }
        await delay(Math.min(handoffPollMs, Math.max(5, deadline - now())), undefined, { signal });
        continue;
      }
      const totalBytes = parsed.totalBytes;
      const requiredBytes = explicitBudget
        ?? (totalBytes > 0 ? Math.min(defaultBudget, Math.floor(totalBytes * 0.45)) : defaultBudget);
      const preferredBytes = Math.max(requiredBytes, preferredFreeBytes || 0);
      lastSample = {
        source: parsed.source,
        device: parsed.device,
        freeBytes: parsed.freeBytes,
        totalBytes,
        requiredBytes,
        preferredBytes,
        constrained: parsed.freeBytes < preferredBytes,
        waitMs: now() - started,
        sufficient: parsed.freeBytes >= requiredBytes,
      };
      if (lastSample.sufficient && (!lastSample.constrained || started + lastSample.waitMs >= settleUntil)) {
        lastHandoff = { engine: sourceEngine, target: targetEngine, handoff: 'vram_ready', vram: lastSample, at: now() };
        return lastHandoff;
      }
      if (now() >= deadline) {
        lastHandoff = { engine: sourceEngine, target: targetEngine, handoff: 'vram_insufficient', vram: lastSample, at: now() };
        if (sourceEngine === 'comfyui' && !sharedComfy()) activeEngine = 'comfyui';
        else if (sourceEngine === 'voice' && !sharedVoice()) activeEngine = 'voice';
        throw createContractError(
          ERROR_CODES.RESOURCE_BUSY,
          `显存尚未释放到足以启动下一任务（当前可用 ${(lastSample.freeBytes / (1024 ** 3)).toFixed(2)} GiB / 需要 ${(requiredBytes / (1024 ** 3)).toFixed(2)} GiB），请稍候重试。`,
          { source: 'resource-manager', phase: 'vram-handoff', retryable: true, statusCode: 409 },
        );
      }
      await delay(Math.min(handoffPollMs, Math.max(5, deadline - now())), undefined, { signal });
    }
  }

  async function prepareForEngineSwitch(engine, { signal, task = null, leaseGeneration: myGen = null, requiredFreeBytes = null, preferredFreeBytes, commitActive = false } = {}) {
    const opposite = engine === 'voice' ? 'comfyui' : engine === 'comfyui' ? 'voice' : null;
    if (!opposite) return null;
    if (commitActive) clearIdleTimer();
    // Same-engine consecutive tasks reuse loaded weights without unloading or re-probing.
    if (activeEngine && activeEngine === engine) return null;
    const switchStarted = now();
    const needUnload = (activeEngine && activeEngine !== engine) || (activeEngine === null && unloadOppositeOnColdStart);
    const targetToUnload = activeEngine && activeEngine !== engine ? activeEngine : opposite;
    let outcome = null;
    if (needUnload) {
      if (targetToUnload === 'comfyui' && task && taskHub) {
        taskHub.update(task.id, { phase: sharedComfy() ? '正在检查显卡可用显存' : '正在释放绘图显存' }, myGen);
      } else if (targetToUnload === 'voice' && task && taskHub) {
        taskHub.update(task.id, { phase: sharedVoice() ? '正在检查显卡可用显存' : '正在释放语音显存' }, myGen);
      }
      outcome = await unloadEngine(targetToUnload, 'switch');
      if (outcome.status === 'failed') {
        throw createContractError(
          ERROR_CODES.RESOURCE_BUSY,
          outcome.error || `切换至${engine === 'voice' ? '语音' : '绘图'}前未能释放上一引擎显存。`,
          { source: 'resource-manager', phase: 'unload-switch', retryable: true, statusCode: 409 },
        );
      }
    }
    const explicitBudget = Number.isFinite(requiredFreeBytes) && requiredFreeBytes > 0;
    const hasProbe = typeof probeComfyVram === 'function';
    const switchingFromComfy = targetToUnload === 'comfyui' && outcome && (outcome.status === 'unloaded' || outcome.status === 'skipped_external');
    const coldExternalComfy = engine === 'voice' && activeEngine === null && sharedComfy();
    const coldExternalVoice = engine === 'comfyui' && activeEngine === null && sharedVoice();
    const switchingFromVoice = targetToUnload === 'voice' && outcome && (outcome.status === 'skipped_external' || outcome.status === 'unloaded');
    const firstDrawing = engine === 'comfyui' && unloadOppositeOnColdStart && preferredFreeBytes && hasProbe;
    const shouldCheckVram = firstDrawing || ((switchingFromComfy || coldExternalComfy || coldExternalVoice || switchingFromVoice) && (hasProbe || explicitBudget));
    if (shouldCheckVram) {
      if (task && taskHub) {
        taskHub.update(task.id, { phase: '正在检查显卡可用显存' }, myGen);
      }
      const handoff = await awaitComfyVramHandoff(engine, { signal, requiredFreeBytes, preferredFreeBytes, sourceEngine: targetToUnload });
      if (task && handoff.vram) {
        taskHub?.update(task.id, { phase: '显卡已就绪', handoff: { ...handoff.vram, switchMs: now() - switchStarted } }, myGen);
      }
      if (commitActive) activeEngine = engine;
      const baseOutcome = outcome || { engine: targetToUnload, status: 'skipped_external', unloaded: false, skipped: true, reason: 'shared_external' };
      return { ...baseOutcome, handoff: handoff.handoff, ...(handoff.vram ? { vram: handoff.vram } : {}) };
    }
    if (commitActive) activeEngine = engine;
    return outcome;
  }

  /**
   * Acquires the single TaskHub GPU lease (reusing existingTask if provided so callers never double-lock),
   * optionally wakes the target runtime outside the GPU lock, unloads the conflicting managed engine,
   * maintains automatic server-side heartbeat renewal, and blocks subsequent dispatches if lease expires or fails unconfirmed.
   */
  async function withGpuLease({
    engine,
    owner,
    label,
    channel = 'web',
    signal,
    existingTask = null,
    meta = null,
    requiredFreeBytes = null,
    preferredFreeBytes,
    ensureReady = false,
    autoHeartbeat = true,
    wait = true,
  }, fn) {
    if (isReconciling()) {
      throw createContractError(
        ERROR_CODES.RESOURCE_BUSY,
        lastReconcileError || taskHub?.reconciling?.error || '显卡资源正在核对上一轮任务状态，请稍后重试。',
        { source: 'resource-manager', phase: 'reconciling', retryable: true, statusCode: 409 },
      );
    }
    if (!taskHub) {
      throw createContractError(ERROR_CODES.OFFLINE, 'TaskHub 未初始化。', { statusCode: 503 });
    }
    // Wake CPU/HTTP runtime before entering the GPU lock so slow process startup never stalls active VRAM leases.
    if (ensureReady && typeof ensureEngine === 'function' && engine) {
      await ensureEngine(engine, { signal });
    }
    clearIdleTimer();
    const tQueue = now();
    const ownsTaskLifecycle = !existingTask;
    const task = existingTask || taskHub.create({
      kind: engine === 'voice' ? 'audio' : 'image',
      label: label || owner || engine,
      channel,
      phase: '等待显卡',
      cancellable: true,
    });
    const lease = await taskHub.acquire(task.id, { wait, signal, engine, meta });
    const myGen = lease.leaseGeneration || ++leaseGeneration;
    leaseGeneration = Math.max(leaseGeneration, myGen);
    const queueMs = now() - tQueue;

    let hbTimer = null;
    if (autoHeartbeat && heartbeatIntervalMs > 0) {
      hbTimer = setInterval(() => {
        taskHub.heartbeat(task.id, myGen);
      }, heartbeatIntervalMs);
      hbTimer.unref?.();
    }

    try {
      const handoff = await prepareForEngineSwitch(engine, { signal, task, leaseGeneration: myGen, requiredFreeBytes, preferredFreeBytes });
      activeEngine = engine;
      const tExec = now();
      const result = await fn({
        task,
        handoffVram: handoff?.vram,
        leaseId: task.id,
        leaseGeneration: myGen,
        setMeta: patch => taskHub.setOwnerMeta(task.id, myGen, patch),
        heartbeat: () => taskHub.heartbeat(task.id, myGen),
        isCurrentLease: () => taskHub.owner?.id === task.id && taskHub.owner?.leaseGeneration === myGen && !taskHub.isReconciling(myGen),
      });
      const execMs = now() - tExec;
      if (ownsTaskLifecycle && !taskHub.isReconciling(myGen)) {
        taskHub.update(task.id, { status: 'done', phase: '已完成' }, myGen);
      }
      if (metrics.length >= 64) metrics.shift();
      metrics.push({ engine, queueMs, execMs, at: now(), ok: true });
      return result;
    } catch (err) {
      if (err?.resourceUnconfirmed) {
        lastReconcileError = err.message || '未能确认显卡生成任务已停止，已暂停派发。';
        taskHub.enterReconciling({
          id: task.id,
          leaseGeneration: myGen,
          engine,
          meta: taskHub.owner?.meta || meta,
          reason: 'resource_unconfirmed',
          error: lastReconcileError,
        });
      }
      if (ownsTaskLifecycle) {
        taskHub.update(task.id, { status: signal?.aborted ? 'cancelled' : 'failed', error: err.message }, myGen);
      }
      if (metrics.length >= 64) metrics.shift();
      metrics.push({ engine, queueMs, execMs: 0, at: now(), ok: false, error: err.message });
      throw err;
    } finally {
      clearInterval(hbTimer);
      // Only release if this exact generation is still the active non-reconciling owner.
      if (!taskHub.isReconciling(myGen)) {
        taskHub.release(task.id, myGen);
        if (leaseGeneration === myGen && !taskHub.owner) {
          scheduleIdleUnload(myGen);
        }
      }
    }
  }

  function enterReconciling(reason = 'manual', error = '显卡状态待核对，已暂停新任务派发。') {
    manualReconciling = true;
    lastReconcileError = error;
    taskHub?.enterReconciling({ reason, error });
  }

  function exitReconciling(expectedGeneration = null) {
    manualReconciling = false;
    lastReconcileError = '';
    taskHub?.confirmReconciled(expectedGeneration);
  }

  function snapshot() {
    return {
      activeEngine,
      leaseGeneration: Math.max(leaseGeneration, taskHub?.leaseGeneration || 0),
      reconciling: isReconciling(),
      reconcilingDetail: taskHub?.reconciling || (manualReconciling ? { reason: 'manual', error: lastReconcileError } : null),
      sharedComfy: sharedComfy(),
      sharedVoice: sharedVoice(),
      lastHandoff,
      recentMetrics: metrics.slice(-12),
    };
  }

  function close() {
    clearIdleTimer();
  }

  function clientReleased(generation) {
    if (taskHub.owner || isReconciling()) return;
    leaseGeneration = Math.max(leaseGeneration, generation);
    scheduleIdleUnload(leaseGeneration);
  }

  return {
    withGpuLease,
    clientReleased,
    prepareForEngineSwitch,
    unloadEngine: (engine, reason = 'manual') => withUnloadLease(reason, blocked => blocked ? { ...blocked, engine } : unloadEngine(engine,reason)),
    unloadAll,
    reconcileNow,
    enterReconciling,
    exitReconciling,
    snapshot,
    close,
  };
}
