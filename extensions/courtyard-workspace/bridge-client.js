import { BRIDGE_URL } from './endpoints.js';
export const BRIDGE = BRIDGE_URL;
export async function bridge(route, body, signal = AbortSignal.timeout(10000)) {
    const response = await fetch(BRIDGE + route, { ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), signal });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(result.error || `本机工作台服务未完成请求（HTTP ${response.status}）。`);
    return result;
}
const listeners = new Map();
const queuedMediaKeys = [];
let stream;
export function subscribe(event, callback) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(callback);
    if (event === 'media' && queuedMediaKeys.length) callback({ keys: queuedMediaKeys.splice(0) });
    if (!stream) {
        stream = new EventSource(BRIDGE + '/api/events');
        for (const name of ['qq', 'history', 'tasks', 'memory', 'media', 'drawing', 'agy-quota']) stream.addEventListener(name, e => {
            const value = JSON.parse(e.data);
            // The task stream can connect before the chat workspace mounts.
            if (name === 'media' && !listeners.get(name)?.size) queuedMediaKeys.push(...value.keys);
            for (const fn of listeners.get(name) || []) fn(value);
        });
        stream.onopen = () => document.dispatchEvent(new CustomEvent('cw:bridge-connected'));
        stream.onerror = () => document.dispatchEvent(new CustomEvent('cw:bridge-offline'));
        window.addEventListener('pagehide', event => { if (!event.persisted) stream.close(); });
    }
    return () => listeners.get(event)?.delete(callback);
}
