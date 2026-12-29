// Single frontend source of truth for local Frost Courtyard service URLs.
// Supports optional runtime overrides via globalThis.COURTYARD_ENDPOINTS.
const overrides = globalThis.COURTYARD_ENDPOINTS || {};

export const BRIDGE_URL = overrides.bridgeUrl || 'http://127.0.0.1:9190';
export const VOICE_URL = overrides.voiceUrl || 'http://127.0.0.1:9880';
export const COMFY_URL = overrides.comfyUrl || 'http://127.0.0.1:8188';
export const GATEWAY_URL = overrides.gatewayUrl || 'http://127.0.0.1:9090';
export const DEFAULT_ONEBOT_REVERSE_URL = overrides.onebotReverseUrl || 'ws://127.0.0.1:9192/onebot/v11/ws';
export const WORKER_PORT = new URL(overrides.workerUrl || 'http://127.0.0.1:8001').port;

export const getBridgeToken = () => String(globalThis.COURTYARD_ENDPOINTS?.bridgeToken || overrides.bridgeToken || '').trim();
export const getVoiceToken = () => String(globalThis.COURTYARD_ENDPOINTS?.voiceToken || overrides.voiceToken || '').trim();

export function bridgeHeaders(extra = {}) {
  const token = getBridgeToken();
  return token ? { 'X-Tavern-Token': token, ...extra } : { ...extra };
}

export function voiceHeaders(extra = {}) {
  const token = getVoiceToken();
  return token ? { 'X-Tavern-Token': token, ...extra } : { ...extra };
}

export function withBridgeToken(url) {
  const raw = String(url || '');
  const token = getBridgeToken();
  if (!token || !raw) return raw;
  if (!raw.startsWith(BRIDGE_URL) && !raw.startsWith('/api/')) return raw;
  if (/[?&]token=/.test(raw)) return raw;
  return `${raw}${raw.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

export function friendlyNetworkError(error, fallback = '本机服务暂未启动或正在唤醒，请稍候重试。') {
  const msg = String(error?.message || error || '');
  if (!msg || /Failed to fetch|NetworkError|Load failed|fetch failed|ECONNREFUSED/i.test(msg)) {
    return fallback;
  }
  return msg;
}
