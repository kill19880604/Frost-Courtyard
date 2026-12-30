import { randomUUID } from 'node:crypto';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';

const active = new Set(['queued', 'running', 'cancelling']);
const clean = (value, max = 160) => String(value || '').slice(0, max);

// Shared resource ownership. No QQ, browser or model implementation belongs here.
export class TaskHub {
  constructor({ now = Date.now, leaseMs = 120000, changed = () => {}, onLeaseExpired = null } = {}) {
    this.now = now; this.leaseMs = leaseMs; this.changed = changed; this.onLeaseExpired = onLeaseExpired;
    this.tasks = new Map(); this.seen = new Map(); this.cancelHandlers = new Map(); this.queue = [];
    this.owner = null;
    this.leaseGeneration = 0;
    this.reconciling = null;
  }
  onCancel(id, handler) {
    if (typeof handler === 'function') this.cancelHandlers.set(id, handler);
    else this.cancelHandlers.delete(id);
  }
  create(input = {}) {
    const id = randomUUID(), time = this.now();
    const task = {
      id,
      kind: clean(input.kind, 24),
      label: clean(input.label),
      scope: clean(input.scope),
      channel: input.channel === 'qq' ? 'qq' : 'web',
      status: 'running',
      phase: clean(input.phase || '准备中'),
      created: time,
      updated: time,
      phases: [],
      cancellable: input.cancellable === true,
      ...(input.parentTaskId ? { parentTaskId: clean(input.parentTaskId, 80) } : {}),
      ...(input.retryStepId ? { retryStepId: clean(input.retryStepId, 80) } : {}),
      ...(input.model && typeof input.model === 'object' ? {
        model: {
          source: clean(input.model.source, 32),
          modelId: clean(input.model.modelId, 120),
          effort: clean(input.model.effort, 24),
          ...(input.model.switchReason ? { switchReason: clean(input.model.switchReason, 160) } : {}),
        },
      } : {}),
      ...(input.waitReason ? { waitReason: clean(input.waitReason, 160) } : {}),
      ...(Array.isArray(input.steps) ? { steps: input.steps.map(s => this._normalizeStep(s, time)) } : { steps: [] }),
      artifacts: Array.isArray(input.artifacts) ? input.artifacts.map(a => this._normalizeArtifact(a)) : [],
      ...(Number.isInteger(input.sentCount) ? { sentCount: input.sentCount } : {}),
      ...(Number.isInteger(input.totalSegments) ? { totalSegments: input.totalSegments } : {}),
    };
    if (input.origin?.chatId) task.origin = Object.fromEntries(['chatId', 'avatar', 'groupId', 'name', 'account', 'bindingId'].map(key => [key, input.origin[key] == null ? null : clean(input.origin[key], 500)]));
    this.tasks.set(id, task); this.seen.set(id, time); this.trim(); this.changed(); return task;
  }
  _normalizeArtifact(a = {}) {
    return {
      type: clean(a.type, 24),
      url: clean(a.url, 500),
      ...(a.label ? { label: clean(a.label, 120) } : {}),
      ...(a.stepId ? { stepId: clean(a.stepId, 80) } : {}),
      confirmedSent: a.confirmedSent === true,
    };
  }
  _normalizeStep(s = {}, time = this.now()) {
    return {
      id: clean(s.id || randomUUID(), 80),
      kind: clean(s.kind, 24),
      label: clean(s.label, 120),
      status: ['queued', 'running', 'done', 'failed', 'cancelled'].includes(s.status) ? s.status : 'queued',
      phase: clean(s.phase || '等待中', 120),
      attempt: Math.max(1, Number(s.attempt) || 1),
      retryable: s.retryable !== false,
      confirmedSent: s.confirmedSent === true,
      ...(s.payload && typeof s.payload === 'object' ? { payload: { ...s.payload } } : {}),
      ...(s.artifact ? { artifact: this._normalizeArtifact(s.artifact) } : {}),
      ...(s.error ? { error: clean(s.error, 400) } : {}),
      startedAt: Number(s.startedAt) || time,
      ...(s.finishedAt ? { finishedAt: Number(s.finishedAt) } : {}),
    };
  }
  upsertStep(taskId, stepInput = {}, expectedAttempt = null) {
    const task = this.tasks.get(taskId);
    if (!task) throw Error('任务已不存在。');
    const time = this.now();
    task.steps ??= [];
    const stepId = clean(stepInput.id || randomUUID(), 80);
    const existing = task.steps.find(s => s.id === stepId);
    if (existing) {
      // Stale/cancelled older attempt MUST NEVER overwrite a newer retry attempt (U2).
      const incomingAttempt = Number(stepInput.attempt ?? expectedAttempt ?? existing.attempt);
      if (Number.isFinite(incomingAttempt) && incomingAttempt < existing.attempt) {
        return existing;
      }
      if (existing.status === 'cancelled' && stepInput.status === 'done' && incomingAttempt <= existing.attempt) {
        return existing;
      }
      if (stepInput.status) existing.status = stepInput.status;
      if (stepInput.phase !== undefined) existing.phase = clean(stepInput.phase, 120);
      if (stepInput.error !== undefined) existing.error = clean(stepInput.error, 400);
      if (typeof stepInput.retryable === 'boolean') existing.retryable = stepInput.retryable;
      if (stepInput.attempt !== undefined && Number(stepInput.attempt) >= existing.attempt) existing.attempt = Number(stepInput.attempt);
      if (stepInput.payload && typeof stepInput.payload === 'object') existing.payload = { ...stepInput.payload };
      if (stepInput.artifact) {
        const normalized = this._normalizeArtifact({ ...stepInput.artifact, stepId });
        if (existing.confirmedSent) normalized.confirmedSent = true;
        existing.artifact = normalized;
        task.artifacts ??= [];
        const idx = task.artifacts.findIndex(a => (a.stepId && a.stepId === stepId) || (a.url && a.url === normalized.url));
        if (idx >= 0) task.artifacts[idx] = { ...task.artifacts[idx], ...normalized, confirmedSent: task.artifacts[idx].confirmedSent || normalized.confirmedSent };
        else task.artifacts.push(normalized);
      }
      if (['done', 'failed', 'cancelled'].includes(existing.status)) existing.finishedAt = time;
      this.changed();
      return existing;
    }
    const created = this._normalizeStep({ ...stepInput, id: stepId }, time);
    task.steps.push(created);
    if (created.artifact) {
      task.artifacts ??= [];
      task.artifacts.push(this._normalizeArtifact({ ...created.artifact, stepId }));
    }
    this.changed();
    return created;
  }
  recordStepDelivery(taskId, stepId, artifactUrl = '') {
    const task = this.tasks.get(taskId);
    if (!task) throw Error('任务已不存在。');
    const step = (task.steps || []).find(s => s.id === stepId);
    const art = (task.artifacts || []).find(a => (stepId && a.stepId === stepId) || (artifactUrl && a.url === artifactUrl));
    if (step?.confirmedSent || art?.confirmedSent) {
      return { alreadySent: true, delivered: false };
    }
    if (step) {
      step.confirmedSent = true;
      if (step.artifact) step.artifact.confirmedSent = true;
    }
    if (art) art.confirmedSent = true;
    task.sentCount = (task.sentCount || 0) + 1;
    this.changed();
    return { alreadySent: false, delivered: true };
  }
  async retryStep(parentTaskId, stepId, runner) {
    const parent = this.tasks.get(parentTaskId);
    if (!parent) throw Error('原任务已不存在，无法分步重试。');
    const step = (parent.steps || []).find(s => s.id === stepId);
    if (!step) throw Error('找不到需要重试的步骤。');
    if (step.status === 'done') throw Error('该步骤已完成，不会重复执行。');
    if (step.status === 'running' || step.status === 'queued') throw Error('该步骤仍在执行中，请先等待完成或停止。');
    if (!step.retryable) throw Error('该步骤当前不允许重试，请先核对原因。');
    if (step.confirmedSent) throw Error('该步骤产物已确认发送，禁止重复发送。');
    const nextAttempt = (Number(step.attempt) || 1) + 1;
    step.attempt = nextAttempt;
    step.status = 'running';
    step.phase = `第 ${nextAttempt} 次重试`;
    step.error = '';
    step.startedAt = this.now();
    delete step.finishedAt;
    const child = this.create({
      kind: step.kind || parent.kind,
      label: `${parent.label} · 重试${step.label || step.kind}`,
      scope: parent.scope,
      channel: parent.channel,
      origin: parent.origin,
      parentTaskId: parent.id,
      retryStepId: step.id,
      phase: `重试步骤：${step.label || step.kind}`,
      cancellable: true,
    });
    const attemptController = new AbortController();
    this.onCancel(child.id, () => {
      if (!attemptController.signal.aborted) {
        attemptController.abort(Object.assign(Error('步骤重试已取消。'), { name: 'AbortError' }));
      }
    });
    const releaseChildResources = () => {
      this.onCancel(child.id, null);
      if (this.owner?.id === child.id && !this.isReconciling(this.owner.leaseGeneration)) {
        this.release(child.id, this.owner.leaseGeneration);
      }
    };
    const finalizeAttempt = ({ status, phase, error = '', outcome = null }) => {
      const isCurrentAttempt = step.attempt === nextAttempt;
      const wasCancelled = status === 'cancelled' || child.status === 'cancelling' || child.status === 'cancelled' || attemptController.signal.aborted;
      const finalStatus = wasCancelled ? 'cancelled' : status;
      const finalPhase = wasCancelled ? '已取消' : phase;
      const finalError = wasCancelled ? (error || '步骤重试已取消。') : error;
      if (!isCurrentAttempt) {
        if (active.has(child.status)) {
          this.update(child.id, { status: wasCancelled ? 'cancelled' : 'failed', phase: wasCancelled ? '已取消' : '已被新尝试取代', error: finalError || '旧尝试结果已忽略。' });
        }
        releaseChildResources();
        return { ignored: true, stale: true, cancelled: wasCancelled, childTask: child, step };
      }
      if (wasCancelled) {
        this.upsertStep(parent.id, {
          id: step.id,
          status: 'cancelled',
          phase: '已取消',
          attempt: nextAttempt,
          error: finalError,
        }, nextAttempt);
        if (active.has(child.status)) {
          this.update(child.id, { status: 'cancelled', phase: '已取消', error: finalError });
        }
        releaseChildResources();
        return { ignored: true, stale: false, cancelled: true, childTask: child, step };
      }
      if (finalStatus === 'done') {
        this.upsertStep(parent.id, {
          id: step.id,
          status: 'done',
          phase: '已完成',
          attempt: nextAttempt,
          error: '',
          ...(outcome?.artifact ? { artifact: outcome.artifact } : {}),
        }, nextAttempt);
        this.update(child.id, { status: 'done', phase: '重试完成', ...(outcome?.artifact ? { artifacts: [outcome.artifact] } : {}) });
        if ((parent.steps || []).every(s => s.status === 'done') && parent.status === 'failed') {
          parent.status = 'done';
          parent.error = '';
          parent.finished = this.now();
          parent.duration = parent.finished - parent.created;
          this.changed();
        }
        releaseChildResources();
        return { ignored: false, stale: false, cancelled: false, childTask: child, step, outcome };
      }
      this.upsertStep(parent.id, {
        id: step.id,
        status: 'failed',
        phase: finalPhase || '重试未完成',
        attempt: nextAttempt,
        error: finalError,
      }, nextAttempt);
      if (active.has(child.status)) {
        this.update(child.id, { status: 'failed', phase: finalPhase || '重试未完成', error: finalError });
      }
      releaseChildResources();
      return { ignored: false, stale: false, cancelled: false, childTask: child, step };
    };
    this.changed();
    try {
      const outcome = await runner({ parentTask: parent, step, attempt: nextAttempt, childTask: child, signal: attemptController.signal });
      return finalizeAttempt({ status: 'done', phase: '重试完成', outcome });
    } catch (error) {
      const cancelled = error?.name === 'AbortError' || child.status === 'cancelling' || child.status === 'cancelled' || attemptController.signal.aborted;
      finalizeAttempt({ status: cancelled ? 'cancelled' : 'failed', phase: cancelled ? '已取消' : '重试未完成', error: error?.message || String(error) });
      throw error;
    }
  }
  update(id, input = {}, expectedGeneration = null) {
    const task = this.tasks.get(id); if (!task) throw Error('任务已不存在。');
    if (expectedGeneration != null && this.owner?.id === id && this.owner.leaseGeneration !== expectedGeneration) return task;
    if (!active.has(task.status)) return task;
    const time = this.now();
    this.seen.set(id, time);
    let mutated = false;
    if (input.phase && input.phase !== task.phase) {
      task.phases.push({ name: task.phase, ms: time - task.updated });
      task.phase = clean(input.phase); task.updated = time; mutated = true;
    }
    if (['done', 'failed', 'cancelled'].includes(input.status)) {
      if (task.status === 'cancelling' && input.status === 'done') return task;
      task.phases.push({ name: task.phase, ms: time - task.updated });
      task.status = input.status; task.finished = time; task.duration = time - task.created;
      task.error = clean(input.error, 400); mutated = true;
      this.cancelHandlers.delete(id);
    }
    if (Number.isFinite(input.firstTokenMs) && input.firstTokenMs >= 0 && task.firstTokenMs !== input.firstTokenMs) {
      task.firstTokenMs = input.firstTokenMs; mutated = true;
    }
    if (input.waitReason !== undefined && task.waitReason !== clean(input.waitReason, 160)) {
      task.waitReason = clean(input.waitReason, 160); mutated = true;
    }
    if (input.handoff && expectedGeneration === this.owner?.leaseGeneration && id === this.owner?.id) {
      const { freeBytes, requiredBytes, preferredBytes, constrained, waitMs, switchMs } = input.handoff;
      task.handoff = { freeBytes, requiredBytes, preferredBytes, constrained, waitMs, switchMs };
      mutated = true;
    }
    if (typeof input.voiceTiming === 'string' && /^\d{1,8}(,\d{1,8}){3}$/.test(input.voiceTiming)) {
      const [prepare, load, render, encode] = input.voiceTiming.split(',').map(Number);
      task.speechMs = { prepare, load, render, encode };
      mutated = true;
    }
    if (input.progress && Number.isFinite(input.progress.step) && Number.isFinite(input.progress.total) && input.progress.total > 0) {
      task.progress = { step: Math.max(0, Math.round(input.progress.step)), total: Math.round(input.progress.total) };
      if (Number.isFinite(input.stepMs) && input.stepMs >= 0) task.progress.stepMs = Math.round(input.stepMs);
      mutated = true;
    } else if (input.progress === null && task.progress) {
      delete task.progress; mutated = true;
    }
    if (input.model && typeof input.model === 'object') {
      task.model = {
        source: clean(input.model.source, 32),
        modelId: clean(input.model.modelId, 120),
        effort: clean(input.model.effort, 24),
        ...(input.model.switchReason ? { switchReason: clean(input.model.switchReason, 160) } : {}),
      };
      mutated = true;
    }
    if (Number.isInteger(input.sentCount) && task.sentCount !== input.sentCount) {
      task.sentCount = input.sentCount; mutated = true;
    }
    if (Number.isInteger(input.totalSegments) && task.totalSegments !== input.totalSegments) {
      task.totalSegments = input.totalSegments; mutated = true;
    }
    if (Array.isArray(input.artifacts)) {
      task.artifacts ??= [];
      for (const raw of input.artifacts) {
        const a = this._normalizeArtifact(raw);
        if (!a.url) continue;
        const idx = task.artifacts.findIndex(x => x.url === a.url);
        if (idx >= 0) task.artifacts[idx] = { ...task.artifacts[idx], ...a, confirmedSent: task.artifacts[idx].confirmedSent || a.confirmedSent };
        else task.artifacts.push(a);
      }
      mutated = true;
    }
    if (mutated) this.changed();
    return task;
  }
  acquire(id, { wait = true, signal, engine = null, meta = null } = {}) {
    this.expire();
    const task = this.tasks.get(id);
    if (!task || !['queued', 'running'].includes(task.status)) return Promise.reject(Error('任务已结束或正在停止。'));
    if (this.owner?.id === id && !this.reconciling) return Promise.resolve({ id, leaseGeneration: this.owner.leaseGeneration });
    if (this.queue.some(item => item.id === id)) return Promise.reject(Error('任务已在等待显卡。'));
    if (!wait && (this.owner || this.reconciling)) {
      return Promise.reject(Error(this.reconciling
        ? '显卡正在核对上一轮失联任务状态，请稍候或确认恢复。'
        : '显卡正在使用，请等待当前任务完成。'));
    }
    task.status = 'queued'; this.update(id, { phase: this.reconciling ? '等待显卡核对' : '等待显卡' });
    return new Promise((resolve, reject) => {
      const item = { id, engine, meta: meta ? { ...meta } : null, resolve, reject, cleanup: () => signal?.removeEventListener('abort', abort) };
      const abort = () => { this.queue = this.queue.filter(q => q !== item); item.cleanup(); this.update(id, { status: 'cancelled' }); reject(Error('等待已取消。')); };
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });
      this.queue.push(item); this.drain(); this.changed();
    });
  }
  drain() {
    if (this.owner || this.reconciling) return;
    const item = this.queue.shift(); if (!item) return;
    item.cleanup();
    const leaseGeneration = ++this.leaseGeneration;
    this.owner = { id: item.id, leaseGeneration, until: this.now() + this.leaseMs, engine: item.engine || null, meta: item.meta || {} };
    this.tasks.get(item.id).status = 'running';
    this.update(item.id, { phase: '显卡已就绪' });
    item.resolve({ id: item.id, leaseGeneration });
  }
  setOwnerMeta(id, leaseGeneration, patch = {}) {
    if (!this.owner || this.owner.id !== id) return false;
    if (leaseGeneration != null && this.owner.leaseGeneration !== leaseGeneration) return false;
    this.owner.meta = { ...(this.owner.meta || {}), ...(patch || {}) };
    if (this.reconciling && this.reconciling.leaseGeneration === this.owner.leaseGeneration) {
      this.reconciling.meta = { ...this.owner.meta };
    }
    return true;
  }
  heartbeat(id, leaseGeneration = null) {
    if (!this.owner || this.owner.id !== id) return false;
    if (leaseGeneration != null && this.owner.leaseGeneration !== leaseGeneration) return false;
    if (this.reconciling && this.reconciling.leaseGeneration === this.owner.leaseGeneration) return false;
    this.owner.until = this.now() + this.leaseMs;
    return true;
  }
  isReconciling(leaseGeneration = null) {
    if (!this.reconciling) return false;
    return leaseGeneration == null || this.reconciling.leaseGeneration === leaseGeneration;
  }
  enterReconciling({ id = this.owner?.id || null, leaseGeneration = this.owner?.leaseGeneration || this.leaseGeneration, engine = this.owner?.engine || null, meta = this.owner?.meta || null, reason = 'manual', error = '显卡状态待核对，已暂停新任务派发。' } = {}) {
    // A late callback from an earlier job must not pin (or replace) the next owner's state.
    if (id != null && (!this.owner || this.owner.id !== id || this.owner.leaseGeneration !== leaseGeneration)) return null;
    if (this.reconciling && this.reconciling.leaseGeneration === leaseGeneration) {
      this.reconciling.error = clean(error, 400);
      this.changed();
      return this.reconciling;
    }
    this.reconciling = { id, leaseGeneration, engine, meta: meta ? { ...meta } : {}, reason, since: this.now(), error: clean(error, 400) };
    this.changed();
    return this.reconciling;
  }
  confirmReconciled(expectedGeneration = null) {
    if (!this.reconciling) return false;
    if (expectedGeneration != null && this.reconciling.leaseGeneration !== expectedGeneration) return false;
    const prev = this.reconciling;
    this.reconciling = null;
    if (this.owner && (prev.id == null || this.owner.id === prev.id) && this.owner.leaseGeneration === prev.leaseGeneration) {
      this.owner = null;
    }
    this.drain();
    this.changed();
    return true;
  }
  release(id, leaseGeneration = null) {
    if (!this.owner || this.owner.id !== id) return false;
    if (leaseGeneration != null && this.owner.leaseGeneration !== leaseGeneration) return false;
    // Never let an unverified expired/reconciling task silently release ownership and drain queued GPU jobs.
    if (this.reconciling && this.reconciling.leaseGeneration === this.owner.leaseGeneration) return false;
    this.owner = null;
    this.drain();
    this.changed();
    return true;
  }
  cancel(id) {
    const task = this.tasks.get(id);
    if (!task?.cancellable || !active.has(task.status)) throw Error('这个任务不能从此处停止。');
    if (task.status === 'cancelling') return;
    const item = this.queue.find(q => q.id === id);
    if (item) { this.queue = this.queue.filter(q => q !== item); item.cleanup(); item.reject(Error('等待已取消。')); this.update(id, { status: 'cancelled' }); }
    else {
      task.status = 'cancelling'; task.phase = '正在停止'; this.changed();
      const handler = this.cancelHandlers.get(id);
      if (handler) Promise.resolve().then(() => handler()).catch(() => {});
    }
    // Active ownership is released only by verified completion or reconciled expiry.
  }
  expire() {
    if (!this.tasks.size && !this.owner) return;
    if (this.owner && this.owner.until <= this.now() && !this.isReconciling(this.owner.leaseGeneration)) {
      const expired = { ...this.owner, meta: { ...(this.owner.meta || {}) } };
      const message = '执行端心跳已过期，正在核对显卡与任务真实状态，已暂停发放新任务。';
      this.update(expired.id, { status: 'failed', phase: '心跳超时，待核对', error: message }, expired.leaseGeneration);
      this.reconciling = {
        id: expired.id,
        leaseGeneration: expired.leaseGeneration,
        engine: expired.engine,
        meta: expired.meta,
        reason: 'lease_expired',
        since: this.now(),
        error: message,
      };
      this.changed();
      if (typeof this.onLeaseExpired === 'function') {
        try { this.onLeaseExpired(this.reconciling); } catch {}
      }
    }
    const queued = this.queue.length ? new Set(this.queue.map(q => q.id)) : null;
    for (const task of this.tasks.values()) if (active.has(task.status) && task.id !== this.owner?.id && !queued?.has(task.id) && this.now() - this.seen.get(task.id) > this.leaseMs) this.update(task.id, { status: 'failed', error: '页面或执行端已停止响应，请核对实际生成结果。' });
  }
  trim() {
    const finished = [...this.tasks.values()].filter(t => !active.has(t.status));
    for (const task of finished.slice(0, Math.max(0, finished.length - 100))) { this.tasks.delete(task.id); this.seen.delete(task.id); }
  }
  snapshot() {
    const positions = this.queue.length ? new Map(this.queue.map((item, idx) => [item.id, idx + 1])) : null;
    return [...this.tasks.values()].map(task => ({ ...task, position: positions?.get(task.id) || 0 })).reverse();
  }
}

export function createPerformanceMonitor() {
  const delay = monitorEventLoopDelay({ resolution: 20 }); delay.enable();
  const started = performance.now();
  return {
    snapshot: () => ({ uptimeMs: Math.round(performance.now() - started), eventLoopP95Ms: Math.round(delay.percentile(95) / 1e4) / 100, rssMB: Math.round(process.memoryUsage().rss / 1024 / 1024) }),
    close: () => delay.disable(),
  };
}
