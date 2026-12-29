import { BRIDGE_URL, bridgeHeaders, friendlyNetworkError, withBridgeToken } from './endpoints.js';
export const BRIDGE = BRIDGE_URL;
export { bridgeHeaders, friendlyNetworkError, withBridgeToken };

// Single source of truth for all bridge SSE topics (fixes P10: includes codex-quota, model-download & resync).
export const SSE_EVENT_NAMES = Object.freeze([
    'qq',
    'history',
    'tasks',
    'memory',
    'media',
    'drawing',
    'drawing-compare',
    'agy-quota',
    'codex-quota',
    'model-download',
    'resync',
]);

const MAX_QUEUED_MEDIA_KEYS = 256;
const SNAPSHOT_TOPICS = new Set(['qq', 'tasks', 'media', 'agy-quota', 'codex-quota', 'drawing', 'drawing-compare', 'model-download']);
const REPLAY_ON_SUBSCRIBE = new Set(['agy-quota', 'codex-quota', 'tasks', 'drawing', 'drawing-compare', 'model-download']);

export async function bridge(route, body, signal = AbortSignal.timeout(10000)) {
    let response;
    try {
        response = await fetch(BRIDGE + route, {
            ...(body === undefined
                ? { headers: bridgeHeaders() }
                : { method: 'POST', headers: bridgeHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) }),
            signal,
        });
    } catch (err) {
        if (err?.name === 'AbortError') throw err;
        throw Error(friendlyNetworkError(err, '本机工作台服务未启动或正在唤醒，请稍候重试。'));
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(result.error || `本机工作台服务未完成请求（HTTP ${response.status}）。`);
    return result;
}

const listeners = new Map();
const queuedMediaKeys = [];
const latestByTopic = new Map();
let stream;
let connected = false;
let lastServerId = '';
let lastSeq = 0;

export function isBridgeConnected() {
    return connected;
}

function enqueueMediaKeys(keys) {
    if (!Array.isArray(keys) || !keys.length) return;
    for (const k of keys) {
        if (queuedMediaKeys.length >= MAX_QUEUED_MEDIA_KEYS) queuedMediaKeys.shift();
        queuedMediaKeys.push(k);
    }
}

export function subscribe(event, callback) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(callback);
    if (event === 'media' && queuedMediaKeys.length) {
        callback({ keys: queuedMediaKeys.splice(0) });
    } else if (REPLAY_ON_SUBSCRIBE.has(event) && latestByTopic.has(event)) {
        const cached = latestByTopic.get(event);
        queueMicrotask(() => {
            if (!listeners.get(event)?.has(callback)) return;
            try { callback(cached); } catch (err) { console.warn('[bridge-client]', event, err); }
        });
    }
    if (!stream) {
        stream = new EventSource(withBridgeToken(BRIDGE + '/api/events'));
        for (const name of SSE_EVENT_NAMES) {
            stream.addEventListener(name, e => {
                // Deduplicate replayed/stale seq within the same server instance.
                // Initial connect snapshots share the same seq across snapshot topics, so only drop strictly older seq for them.
                if (e.lastEventId && e.lastEventId.includes(':')) {
                    const [inst, seqRaw] = e.lastEventId.split(':');
                    const seqNum = Number(seqRaw);
                    if (inst && Number.isInteger(seqNum)) {
                        if (lastServerId && inst !== lastServerId) {
                            lastServerId = inst;
                            lastSeq = seqNum;
                            document.dispatchEvent(new CustomEvent('cw:bridge-restarted', { detail: { serverId: inst } }));
                        } else if (inst === lastServerId) {
                            const isDuplicate = name !== 'resync' && seqNum > 0 && (
                                SNAPSHOT_TOPICS.has(name) ? seqNum < lastSeq : seqNum <= lastSeq
                            );
                            if (isDuplicate) return;
                            if (seqNum > lastSeq) lastSeq = seqNum;
                        } else {
                            lastServerId = inst;
                            lastSeq = seqNum;
                        }
                    }
                }
                let value;
                try { value = JSON.parse(e.data); } catch { return; }
                if (name === 'resync') {
                    document.dispatchEvent(new CustomEvent('cw:bridge-resync', { detail: value }));
                }
                if (name === 'qq' && value?.serverId) {
                    if (lastServerId && lastServerId !== value.serverId) {
                        lastSeq = 0;
                        document.dispatchEvent(new CustomEvent('cw:bridge-restarted', { detail: { serverId: value.serverId } }));
                    }
                    lastServerId = value.serverId;
                }
                if (name === 'media' && !listeners.get(name)?.size) {
                    enqueueMediaKeys(value?.keys);
                }
                latestByTopic.set(name, value);
                for (const fn of listeners.get(name) || []) {
                    try { fn(value); } catch (err) { console.warn('[bridge-client]', name, err); }
                }
            });
        }
        stream.onopen = () => {
            connected = true;
            document.dispatchEvent(new CustomEvent('cw:bridge-connected'));
        };
        stream.onerror = () => {
            connected = false;
            document.dispatchEvent(new CustomEvent('cw:bridge-offline'));
        };
        window.addEventListener('pagehide', event => {
            if (!event.persisted && stream) {
                stream.close();
                stream = null;
                connected = false;
            }
        });
    }
    return () => listeners.get(event)?.delete(callback);
}
