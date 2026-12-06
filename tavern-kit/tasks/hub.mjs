import { randomUUID } from 'node:crypto';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';

const active = new Set(['queued', 'running', 'cancelling']);
const clean = (value, max = 160) => String(value || '').slice(0, max);

// Shared resource ownership. No QQ, browser or model implementation belongs here.
export class TaskHub {
  constructor({ now = Date.now, leaseMs = 120000, changed = () => {} } = {}) {
    this.now = now; this.leaseMs = leaseMs; this.changed = changed;
    this.tasks = new Map(); this.seen = new Map(); this.cancelHandlers = new Map(); this.queue = []; this.owner = null;
  }
  onCancel(id, handler) {
    if (typeof handler === 'function') this.cancelHandlers.set(id, handler);
    else this.cancelHandlers.delete(id);
  }
  create(input = {}) {
    const id = randomUUID(), time = this.now();
    const task = { id, kind: clean(input.kind, 24), label: clean(input.label), scope: clean(input.scope), channel: input.channel === 'qq' ? 'qq' : 'web', status: 'running', phase: clean(input.phase || '准备中'), created: time, updated: time, phases: [], cancellable: input.cancellable === true };
    if (input.origin?.chatId) task.origin = Object.fromEntries(['chatId', 'avatar', 'groupId', 'name', 'account', 'bindingId'].map(key => [key, input.origin[key] == null ? null : clean(input.origin[key], 500)]));
    this.tasks.set(id, task); this.seen.set(id, time); this.trim(); this.changed(); return task;
  }
  update(id, input = {}) {
    const task = this.tasks.get(id); if (!task) throw Error('任务已不存在。');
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
    if (mutated) this.changed();
    return task;
  }
  acquire(id, { wait = true, signal } = {}) {
    this.expire();
    const task = this.tasks.get(id);
    if (!task || !['queued', 'running'].includes(task.status)) return Promise.reject(Error('任务已结束或正在停止。'));
    if (this.owner?.id === id) return Promise.resolve({ id });
    if (this.queue.some(item => item.id === id)) return Promise.reject(Error('任务已在等待显卡。'));
    if (!wait && this.owner) return Promise.reject(Error('显卡正在使用，请等待当前任务完成。'));
    task.status = 'queued'; this.update(id, { phase: '等待显卡' });
    return new Promise((resolve, reject) => {
      const item = { id, resolve, reject, cleanup: () => signal?.removeEventListener('abort', abort) };
      const abort = () => { this.queue = this.queue.filter(q => q !== item); item.cleanup(); this.update(id, { status: 'cancelled' }); reject(Error('等待已取消。')); };
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });
      this.queue.push(item); this.drain(); this.changed();
    });
  }
  drain() {
    if (this.owner) return;
    const item = this.queue.shift(); if (!item) return;
    item.cleanup(); this.owner = { id: item.id, until: this.now() + this.leaseMs };
    this.tasks.get(item.id).status = 'running';
    this.update(item.id, { phase: '显卡已就绪' }); item.resolve({ id: item.id });
  }
  heartbeat(id) { if (this.owner?.id === id) this.owner.until = this.now() + this.leaseMs; }
  release(id) { if (this.owner?.id === id) { this.owner = null; this.drain(); this.changed(); } }
  cancel(id) {
    const task = this.tasks.get(id);
    if (!task?.cancellable || !active.has(task.status)) throw Error('这个任务不能从此处停止。');
    const item = this.queue.find(q => q.id === id);
    if (item) { this.queue = this.queue.filter(q => q !== item); item.cleanup(); item.reject(Error('等待已取消。')); this.update(id, { status: 'cancelled' }); }
    else {
      task.status = 'cancelling'; task.phase = '正在停止'; this.changed();
      const handler = this.cancelHandlers.get(id);
      if (handler) Promise.resolve().then(() => handler()).catch(() => {});
    }
    // Active ownership is released only by completion/heartbeat expiry.
  }
  expire() {
    if (!this.tasks.size && !this.owner) return;
    if (this.owner && this.owner.until <= this.now()) {
      this.update(this.owner.id, { status: 'failed', error: '执行端心跳已过期，请确认生成服务状态。' });
      this.owner = null; this.drain(); this.changed();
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
