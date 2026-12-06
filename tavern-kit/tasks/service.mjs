import { TaskHub, createPerformanceMonitor } from './hub.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';

export function createTaskService({ json, publish, root }) {
  const performance = createPerformanceMonitor();
  const hub = new TaskHub({ changed: () => publish('tasks', hub.snapshot()) });
  const implicit = new Set();
  const sweep = setInterval(() => hub.expire(), 5000); sweep.unref();
  return {
    hub, performance,
    close() { clearInterval(sweep); performance.close(); },
    async handle(req, res, url, body) {
      const route = url.pathname;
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
        json(res, 200, { tasks: hub.snapshot(), performance: performance.snapshot(), startup }); return true;
      }
      if (route === '/api/tasks' && req.method === 'POST') { json(res, 200, hub.create(body)); return true; }
      if (route === '/api/tasks/update' && req.method === 'POST') { json(res, 200, hub.update(body.id, body)); return true; }
      if (route === '/api/tasks/cancel' && req.method === 'POST') { hub.cancel(body.id); json(res, 200, { ok: true }); return true; }
      if (['/api/resources/gpu/acquire', '/api/gpu/acquire'].includes(route) && req.method === 'POST') {
        hub.expire();
        if (route === '/api/gpu/acquire' && hub.owner) { json(res, 409, { error: '另一个绘图或语音任务正在使用显卡，请稍后再试。' }); return true; }
        const task = body.id ? hub.tasks.get(body.id) : hub.create({ kind: 'gpu', label: '本机生成', phase: '等待显卡' });
        if (!body.id) implicit.add(task.id);
        const controller = new AbortController();
        const close = () => { if (!res.writableEnded) controller.abort(); };
        res.on('close', close);
        try { json(res, 200, await hub.acquire(task?.id, { wait: route !== '/api/gpu/acquire', signal: controller.signal })); }
        catch (error) { if (task) hub.update(task.id, { status: 'failed', error: error.message }); implicit.delete(task?.id); throw error; }
        finally { res.off('close', close); }
        return true;
      }
      if (['/api/resources/gpu/heartbeat', '/api/gpu/heartbeat'].includes(route) && req.method === 'POST') { hub.heartbeat(body.id); json(res, 200, { ok: true }); return true; }
      if (['/api/resources/gpu/release', '/api/gpu/release'].includes(route) && req.method === 'POST') { hub.release(body.id); if (implicit.delete(body.id)) hub.update(body.id, { status: 'done' }); json(res, 200, { ok: true }); return true; }
      return false;
    },
  };
}
