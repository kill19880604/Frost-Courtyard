// Single source of truth for all loopback service ports and URLs in Frost Courtyard.
// Override any port or URL in the legacy development layout. Managed slots use fixed host ports.
import {managedInstallation} from './managed-execution.mjs';

function parsePort(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : fallback;
}

export function resolveEndpoints(env = process.env) {
  const managed=managedInstallation(undefined,env);
  const webPort = parsePort(env.TAVERN_WEB_PORT, 8000);
  const workerPort = parsePort(env.TAVERN_WORKER_PORT, 8001);
  const comfyPort = parsePort(env.TAVERN_COMFY_PORT, 8188);
  const gatewayPort = parsePort(env.TAVERN_GATEWAY_PORT, 9090);
  const bridgePort = parsePort(env.TAVERN_BRIDGE_PORT, 9190);
  const controlPort = parsePort(env.TAVERN_CONTROL_PORT, 9191);
  const onebotPort = parsePort(env.TAVERN_ONEBOT_PORT, 9192);
  const voicePort = parsePort(env.TAVERN_VOICE_PORT, 9880);

  return {
    webPort,
    workerPort,
    comfyPort,
    gatewayPort,
    bridgePort,
    controlPort,
    onebotPort,
    voicePort,
    webUrl: (!managed && env.TAVERN_WEB_URL) || `http://127.0.0.1:${webPort}`,
    workerUrl: (!managed && env.TAVERN_WORKER_URL) || `http://127.0.0.1:${workerPort}`,
    comfyUrl: (!managed && env.TAVERN_COMFY_URL) || `http://127.0.0.1:${comfyPort}`,
    gatewayUrl: (!managed && env.TAVERN_GATEWAY_URL) || `http://127.0.0.1:${gatewayPort}`,
    bridgeUrl: (!managed && env.TAVERN_BRIDGE_URL) || `http://127.0.0.1:${bridgePort}`,
    controlUrl: (!managed && env.TAVERN_CONTROL_URL) || `http://127.0.0.1:${controlPort}`,
    onebotForwardUrl: `ws://127.0.0.1:${onebotPort}/`,
    onebotReverseUrl: `ws://127.0.0.1:${onebotPort}/onebot/v11/ws`,
    voiceUrl: (!managed && env.TAVERN_VOICE_URL) || `http://127.0.0.1:${voicePort}`,
  };
}

export const ENDPOINTS = Object.freeze(resolveEndpoints());
