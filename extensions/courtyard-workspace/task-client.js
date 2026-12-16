import { WORKER_PORT } from './endpoints.js';
import { getContext } from '/scripts/extensions.js';
import { bridge, subscribe } from './bridge-client.js';

const cancellations = new Map();
let taskContext = () => ({});
export function setTaskContext(resolver) { taskContext = resolver; }
subscribe('tasks', tasks => {
    for (const task of tasks) if (task.status === 'cancelling' && cancellations.has(task.id)) {
        const stop = cancellations.get(task.id); cancellations.delete(task.id);
        Promise.resolve().then(stop).catch(error => console.warn('[霜庭任务]', error.message));
    }
});
export async function startTask(kind, { label, scope, phase = '准备中', cancel } = {}) {
    const ctx = getContext();
    const info = taskContext(), origin = info.origin || { chatId: ctx.getCurrentChatId(), avatar: ctx.characters[ctx.characterId]?.avatar, groupId: ctx.groupId || null, name: ctx.name2 };
    const task = await bridge('/api/tasks', { kind, label: label || info.label || ctx.name2 || '当前会话', scope: scope || info.scope || ctx.getCurrentChatId() || '', origin, phase, channel: location.port === WORKER_PORT ? 'qq' : 'web', cancellable: !!cancel });
    if (cancel) cancellations.set(task.id, cancel);
    let done = false;
    const timer = setInterval(() => bridge('/api/tasks/update', { id: task.id }).catch(() => {}), 20000);
    return {
        id: task.id,
        update: data => done ? Promise.resolve() : bridge('/api/tasks/update', { ...data, id: task.id }).catch(() => {}),
        phase: phase => done ? Promise.resolve() : bridge('/api/tasks/update', { id: task.id, phase }).catch(() => {}),
        async finish(error, cancelled = false) {
            if (done) return; done = true; clearInterval(timer); cancellations.delete(task.id);
            await bridge('/api/tasks/update', { id: task.id, status: cancelled ? 'cancelled' : error ? 'failed' : 'done', error: error?.message || error || '' }).catch(() => {});
        },
    };
}
export function observeGeneration() {
    const ctx = getContext(), stack = [];
    ctx.eventSource.on(ctx.eventTypes.GENERATION_STARTED, (type, options, dryRun) => {
        if (dryRun) return;
        if (type === 'quiet') { stack.push(null); return; }
        const run = { started: performance.now(), first: false, rendered: false, stopped: false };
        run.task = startTask('text', { phase: '等待文字模型', cancel: () => ctx.stopGeneration() }).catch(() => null);
        stack.push(run);
        if (options?.signal) options.signal.addEventListener('abort', () => { run.stopped = true; }, { once: true });
    });
    ctx.eventSource.on(ctx.eventTypes.STREAM_TOKEN_RECEIVED, () => {
        const run = stack.at(-1); if (!run || run.first) return; run.first = true;
        const firstTokenMs = Math.round(performance.now() - run.started);
        void run.task.then(task => task?.update({ phase: '正在接收文字', firstTokenMs }));
    });
    ctx.eventSource.on(ctx.eventTypes.CHARACTER_MESSAGE_RENDERED, () => { const run = stack.at(-1); if (run) run.rendered = true; });
    ctx.eventSource.on(ctx.eventTypes.GENERATION_STOPPED, () => { for (const run of stack) if (run) run.stopped = true; });
    ctx.eventSource.on(ctx.eventTypes.GENERATION_ENDED, () => {
        const run = stack.pop();
        if (!run) return;
        const completed = [run];
        // Native tool recursion starts several normal generations but ends the chain once.
        while (stack.length && stack.at(-1) !== null) completed.push(stack.pop());
        const output = completed.some(item => item.first || item.rendered), stopped = completed.some(item => item.stopped);
        for (const item of completed) void item.task.then(task => task?.finish(!output && !stopped ? Error('模型未返回新的回复，请检查连接与额度。') : null, stopped));
    });
}
