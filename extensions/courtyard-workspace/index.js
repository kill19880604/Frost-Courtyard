import { getContext } from '/scripts/extensions.js';

// The QQ worker loads generation logic, not the desktop navigation and panels.
const ctx = getContext();
ctx.eventSource.on(ctx.eventTypes.APP_READY, async () => {
    try {
        if (location.port === '8001' && new URLSearchParams(location.search).has('qq-worker')) {
            const { startWorker } = await import('./qq-worker.js');
            void startWorker();
        } else {
            const { observeGeneration } = await import('./task-client.js');
            observeGeneration();
            const { setupApp } = await import('./app.js');
            await setupApp();
        }
    } catch (error) {
        console.error('[霜庭初始化]', error);
        document.getElementById('preloader')?.setAttribute('data-failed', '');
        window.toastr.error('工作台未能载入：' + error.message + '。请刷新页面重试。');
    }
});
