import { TaskHub, createPerformanceMonitor } from './hub.mjs';
import { gpuBudget } from '../core/model-registry.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';

export function createTaskService({ json, publish, root, getResourceManager = () => null, onRetryStep = null }) {
  const performance = createPerformanceMonitor();
  const hub = new TaskHub({ changed: () => publish('tasks', hub.snapshot()) });
  const implicit = new Set();
  const sweep = setInterval(() => hub.expire(), 5000); sweep.unref();
  let retryHandler = onRetryStep;
  return {
    hub, performance,
    setRetryHandler(fn) { retryHandler = fn; },
    close() { clearInterval(sweep); performance.close(); },
    async handle(req, res, url, body) {
      const route = url.pathname;
      const rm = getResourceManager?.() || null;
      if (route === '/api/tasks' && req.method === 'GET') {
        let startup = null;
        const file = root && path.join(root, 'logs/startup-latest.log');
        if (file) try {
          const [text, stat] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
          startup = { at: stat.mtime.toISOString(), entries: text.split(/\r?\n/).flatMap(line => {
            const match = /^\[([\d.]+)s\] (gateway|sillytavern|comfyui|voice|qq) (is ready\.|is starting in the background\.|HTTP ready\.)$/.exec(line);
            return match ? [{ service: match[2], ms: Math.round(Number(match[1]) * 1000), state: match[3] === 'is ready.' ? 'reused' : match[3].startsWith('HTTP') ? 'ready' : 'starting' }] : [];
          }) };
        } catch { /* Older installations may not have a structured startup log. */ }
        json(res, 200, { tasks: hub.snapshot(), performance: performance.snapshot(), startup, gpu: rm?.snapshot?.() || { reconciling: Boolean(hub.reconciling), reconcilingDetail: hub.reconciling } }); return true;
      }
      if (route === '/api/tasks' && req.method === 'POST') { json(res, 200, hub.create(body)); return true; }
      if (route === '/api/tasks/update' && req.method === 'POST') { json(res, 200, hub.update(body.id, body, body.leaseGeneration)); return true; }
      if (route === '/api/tasks/cancel' && req.method === 'POST') { hub.cancel(body.id); json(res, 200, { ok: true }); return true; }
      if (route === '/api/tasks/retry-step' && req.method === 'POST') {
        if (typeof retryHandler !== 'function') {
          json(res, 501, { ok: false, error: '当前环境未挂载分步重试执行器。' });
          return true;
        }
        const taskId = String(body?.taskId || '').trim();
        const stepId = String(body?.stepId || '').trim();
        if (!taskId || !stepId) {
          json(res, 400, { ok: false, error: '缺少 taskId 或 stepId。' });
          return true;
        }
        const result = await retryHandler({ taskId, stepId });
        json(res, 200, { ok: true, ...result });
        return true;
      }
      if (route === '/api/resources/gpu/reconcile' && req.method === 'POST') {
        if (rm?.reconcileNow) {
          const result = await rm.reconcileNow({ force: body?.force === true });
          json(res, result.ok ? 200 : 409, result);
        } else {
          const reconciled = body?.force === true ? hub.confirmReconciled() : !hub.reconciling;
          json(res, reconciled ? 200 : 409, { ok: reconciled, reconciling: Boolean(hub.reconciling), detail: hub.reconciling });
        }
        return true;
      }
      if (['/api/resources/gpu/acquire', '/api/gpu/acquire'].includes(route) && req.method === 'POST') {
        hub.expire();
        if (route === '/api/gpu/acquire' && (hub.owner || hub.reconciling)) {
          json(res, 409, { error: hub.reconciling ? '显卡正在核对上一轮超时任务，请稍候或确认恢复。' : '另一个绘图或语音任务正在使用显卡，请稍后再试。' });
          return true;
        }
        const engine = ['comfyui', 'voice'].includes(body?.engine) ? body.engine : null;
        const task = body.id ? hub.tasks.get(body.id) : hub.create({ kind: engine === 'voice' ? 'audio' : 'gpu', label: '本机生成', phase: '等待显卡' });
        if (!body.id) implicit.add(task.id);
        const controller = new AbortController();
        const close = () => { if (!res.writableEnded) controller.abort(); };
        res.on('close', close);
        try {
          const lease = await hub.acquire(task?.id, { wait: route !== '/api/gpu/acquire', signal: controller.signal, engine });
          if (engine && rm?.prepareForEngineSwitch) {
            const explicitReq = Number(body?.requiredFreeBytes);
            const budget = gpuBudget(engine, body?.profileId || body?.engineProfile || 'anima-turbo');
            const requiredFreeBytes = Number.isFinite(explicitReq) ? Math.max(explicitReq, budget.requiredFreeBytes) : budget.requiredFreeBytes;
            try {
              await rm.prepareForEngineSwitch(engine, {
                signal: controller.signal,
                task,
                leaseGeneration: lease.leaseGeneration,
                requiredFreeBytes,
                preferredFreeBytes: budget.preferredFreeBytes,
                commitActive: true,
              });
            } catch (switchErr) {
              hub.release(task.id, lease.leaseGeneration);
              throw switchErr;
            }
          }
          json(res, 200, lease);
        } catch (error) {
          if (task) hub.update(task.id, { status: 'failed', error: error.message });
          implicit.delete(task?.id);
          throw error;
        } finally { res.off('close', close); }
        return true;
      }
      if (['/api/resources/gpu/heartbeat', '/api/gpu/heartbeat'].includes(route) && req.method === 'POST') {
        const ok = hub.heartbeat(body.id, body.leaseGeneration);
        json(res, ok ? 200 : 409, { ok, reconciling: Boolean(hub.reconciling) });
        return true;
      }
      if (['/api/resources/gpu/release', '/api/gpu/release'].includes(route) && req.method === 'POST') {
        const legacyImplicit = route === '/api/gpu/release' && implicit.has(body?.id) && body?.leaseGeneration == null;
        const matchesOwner = hub.owner?.id === body?.id && (legacyImplicit || hub.owner?.leaseGeneration === body?.leaseGeneration);
        if (!hub.owner || !matchesOwner) { json(res, 409, { ok:false, reason:'stale_generation' }); return true; }
        if (body?.unconfirmed) {
          hub.enterReconciling({ id: body.id, leaseGeneration: body.leaseGeneration, reason: 'client_unconfirmed', error: body.error || '前端未确认生成任务已停止，正在核对显卡状态。' });
          void rm?.reconcileNow?.();
          json(res, 202, { ok: false, reconciling: true });
          return true;
        }
        const released = hub.release(body.id, body.leaseGeneration);
        if (released) rm?.clientReleased?.(hub.leaseGeneration);
        if (released && implicit.delete(body.id)) hub.update(body.id, { status: 'done' });
        json(res, 200, { ok: released, reconciling: Boolean(hub.reconciling) });
        return true;
      }
      return false;
    },
  };
}
