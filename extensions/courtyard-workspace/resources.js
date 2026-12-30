import { bridge } from './bridge-client.js';
import { startTask } from './task-client.js';

export async function acquireGpu(taskOrWait, options = {}) {
    const own = typeof taskOrWait !== 'object';
    const task = own ? await startTask('gpu', { phase: '等待显卡' }) : taskOrWait;
    await task.phase('等待显卡');
    let lease;
    try {
        lease = await bridge(
            '/api/resources/gpu/acquire',
            { id: task.id, engine: options.engine, profileId: options.profileId },
            options.signal || AbortSignal.timeout(900000),
        );
    } catch (error) {
        await task.finish(error);
        throw error;
    }
    const leaseGeneration = lease?.leaseGeneration;
    const timer = setInterval(
        () => bridge('/api/resources/gpu/heartbeat', { id: task.id, leaseGeneration }).catch(() => {}),
        15000,
    );
    return async ({ unconfirmed = false, error = '' } = {}) => {
        clearInterval(timer);
        await bridge('/api/resources/gpu/release', {
            id: task.id,
            leaseGeneration,
            ...(unconfirmed ? { unconfirmed: true, error } : {}),
        }).catch(() => {});
        if (own) await task.finish();
    };
}
