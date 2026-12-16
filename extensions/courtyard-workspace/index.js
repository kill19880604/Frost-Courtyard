import { getContext } from '/scripts/extensions.js';

// The QQ worker loads generation logic, not the desktop navigation and panels.
const ctx = getContext();
ctx.eventSource.on(ctx.eventTypes.APP_READY, async () => {
    try {
        const ports = await fetch(new URL('./runtime.json', import.meta.url), { cache: 'no-store' })
            .then(r => r.ok ? r.json() : {}).catch(() => ({}));
        const endpoints = {};
        for (const key of ['worker', 'bridge', 'gateway', 'voice', 'comfy', 'onebot']) {
            const port = ports[key];
            if (!Number.isInteger(port) || port < 1024 || port > 65535) continue;
            if (key === 'onebot') endpoints.onebotReverseUrl = 'ws://127.0.0.1:' + port + '/onebot/v11/ws';
            else endpoints[key + 'Url'] = 'http://127.0.0.1:' + port;
        }
        globalThis.COURTYARD_ENDPOINTS = { ...endpoints, ...globalThis.COURTYARD_ENDPOINTS };
        if (location.port === String(ports.worker || 8001) && new URLSearchParams(location.search).has('qq-worker')) {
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
