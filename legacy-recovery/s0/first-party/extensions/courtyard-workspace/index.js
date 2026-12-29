import { getContext } from '/scripts/extensions.js';
import { isStandaloneWebBlocked, renderDesktopOnlyGate } from './desktop-shell.js';

// The QQ worker loads generation logic, not the desktop navigation and panels.
const ctx = getContext();
const isWorkerQuery = new URLSearchParams(location.search).has('qq-worker');
const blockedStandaloneWeb = isStandaloneWebBlocked(window);

if (blockedStandaloneWeb) {
    const mountGate = () => renderDesktopOnlyGate(document);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountGate, { once: true });
    else mountGate();
} else {

// Present the Frost-owned first-run UI before APP_READY. No worker/standalone registration
// and no extra module load on a normal returning-user launch.
if (!isWorkerQuery && typeof window.__TAURI_INTERNALS__?.invoke === 'function') {
    globalThis[Symbol.for('frost-courtyard/desktop-first-run/v1')] = () => import('./first-run.js').then(module => module.openFirstRun);
}

if (!isWorkerQuery) {
    globalThis.__cwBootMarks = {
        scriptStartMs: Math.round(performance.now() * 10) / 10,
        panels: {},
    };
}

// Stage 1: only preload chat-core modules needed for immediate first-screen readiness.
// Heavy panels (qq.js, workbench.js, drawing-workbench.js, model-manager.js) load on first open.
if (!isWorkerQuery && document.head) {
    for (const rel of ['./task-client.js', './desktop-shell.js', './app.js', './compaction.js', './search.js', './agy-chat.js', './liquid-controls.js', './vendor/liquid-glass.js']) {
        const link = document.createElement('link');
        link.rel = 'modulepreload';
        link.href = new URL(rel, import.meta.url).href;
        document.head.appendChild(link);
    }
}

// Resolve runtime ports and preload Stage 1 ES modules while SillyTavern
// finishes getCharacters()/initPersonas() so APP_READY mounts with zero import waterfall.
const runtimePortsPromise = (async () => {
    let ports = {};
    if (window.__TAURI_INTERNALS__?.invoke) {
        const ipcPorts = await window.__TAURI_INTERNALS__.invoke('get_runtime_endpoints').catch(() => null);
        if (ipcPorts && typeof ipcPorts === 'object' && Object.keys(ipcPorts).length) {
            ports = ipcPorts;
        }
    }
    if (!Object.keys(ports).length) {
        const filePorts = await fetch(new URL('./runtime.json', import.meta.url), { cache: 'no-store' })
            .then(r => r.ok ? r.json() : {}).catch(() => ({}));
        ports = { ...filePorts };
    }
    const endpoints = {};
    for (const key of ['worker', 'bridge', 'gateway', 'voice', 'comfy', 'onebot']) {
        const port = ports[key];
        if (!Number.isInteger(port) || port < 1024 || port > 65535) continue;
        if (key === 'onebot') endpoints.onebotReverseUrl = 'ws://127.0.0.1:' + port + '/onebot/v11/ws';
        else endpoints[key + 'Url'] = 'http://127.0.0.1:' + port;
    }
    if (typeof ports.bridgeToken === 'string' && ports.bridgeToken) endpoints.bridgeToken = ports.bridgeToken;
    if (typeof ports.voiceToken === 'string' && ports.voiceToken) endpoints.voiceToken = ports.voiceToken;
    if (isWorkerQuery) {
        const params = new URLSearchParams(location.search);
        const workerToken = params.get('bridgeToken');
        if (workerToken) {
            endpoints.bridgeToken = workerToken;
            params.delete('bridgeToken');
            try { history.replaceState(null, '', `${location.pathname}?${params.toString()}`); } catch {}
        }
    }
    globalThis.COURTYARD_ENDPOINTS = { ...endpoints, ...globalThis.COURTYARD_ENDPOINTS };
    return ports;
})();

const preloadDesktopPromise = isWorkerQuery
    ? null
    : runtimePortsPromise.then(async ports => {
        if (location.port === String(ports.worker || 8001) && isWorkerQuery) return null;
        const [taskClientMod, desktopShellMod, appMod, compactionMod, searchMod, agyChatMod] = await Promise.all([
            import('./task-client.js'),
            import('./desktop-shell.js'),
            import('./app.js'),
            import('./compaction.js'),
            import('./search.js'),
            import('./agy-chat.js'),
        ]);
        return { taskClientMod, desktopShellMod, appMod, compactionMod, searchMod, agyChatMod };
    });

ctx.eventSource.on(ctx.eventTypes.APP_READY, async () => {
    try {
        if (globalThis.__cwBootMarks) {
            globalThis.__cwBootMarks.appReadyMs = Math.round(performance.now() * 10) / 10;
        }
        const ports = await runtimePortsPromise;
        if (location.port === String(ports.worker || 8001) && isWorkerQuery) {
            const { startWorker } = await import('./qq-worker.js');
            void startWorker();
        } else {
            const mods = preloadDesktopPromise ? await preloadDesktopPromise : null;
            const taskClientMod = mods?.taskClientMod || await import('./task-client.js');
            taskClientMod.observeGeneration();
            const appMod = mods?.appMod || await import('./app.js');
            await appMod.setupApp(mods || {});
        }
    } catch (error) {
        console.error('[霜庭初始化]', error);
        document.getElementById('preloader')?.setAttribute('data-failed', '');
        window.toastr.error('工作台未能载入：' + error.message + '。请刷新页面重试。');
    }
});

}
