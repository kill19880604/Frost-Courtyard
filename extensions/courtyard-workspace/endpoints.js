// Single frontend source of truth for local Frost Courtyard service URLs.
// Supports optional runtime overrides via globalThis.COURTYARD_ENDPOINTS.
const overrides = globalThis.COURTYARD_ENDPOINTS || {};

export const BRIDGE_URL = overrides.bridgeUrl || 'http://127.0.0.1:9190';
export const VOICE_URL = overrides.voiceUrl || 'http://127.0.0.1:9880';
export const COMFY_URL = overrides.comfyUrl || 'http://127.0.0.1:8188';
export const GATEWAY_URL = overrides.gatewayUrl || 'http://127.0.0.1:9090';
export const DEFAULT_ONEBOT_REVERSE_URL = overrides.onebotReverseUrl || 'ws://127.0.0.1:9192/onebot/v11/ws';
export const WORKER_PORT = new URL(overrides.workerUrl || 'http://127.0.0.1:8001').port;
