import { bridge } from './bridge-client.js';
import { startTask } from './task-client.js';

export async function acquireGpu(taskOrWait, options = {}) {
    const own = typeof taskOrWait !== 'object';
    const task = own ? await startTask('gpu', { phase: '等待显卡' }) : taskOrWait;
    await task.phase('等待显卡');
    try { await bridge('/api/resources/gpu/acquire', { id: task.id }, options.signal || AbortSignal.timeout(900000)); }
    catch (error) { await task.finish(error); throw error; }
    const timer = setInterval(() => bridge('/api/resources/gpu/heartbeat', { id: task.id }).catch(() => {}), 15000);
    return async () => {
        clearInterval(timer);
        await bridge('/api/resources/gpu/release', { id: task.id }).catch(() => {});
        if (own) await task.finish();
    };
}
