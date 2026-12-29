// Single-flight on-demand heavy-engine wakeup (ComfyUI / Voice) shared across Drawing, Voice, QQ, and Agent routes (R3 / A1).
import {managedInstallation,managedSupervisor,recordManagedEngineGrant,assertManagedProtocol} from '../config/managed-execution.mjs';

export async function localServiceOnline(address) {
  try {
    if(managedInstallation()){const target=new URL(address);assertManagedProtocol(target.pathname==='/health'?'voice':'comfyui',target.origin); }
    const target=new URL(address),voice=target.pathname==='/health'&&target.origin===('http://127.0.0.1:'+String(process.env.TAVERN_VOICE_PORT||''));
    const token=voice?String(process.env.TAVERN_VOICE_TOKEN||'').trim():'';
    const response = await fetch(address, { signal: AbortSignal.timeout(1500),redirect:'error',...(token&&{headers:{'X-Tavern-Token':token}}) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      signal.reason || Object.assign(Error('已取消唤醒等待。'), { name: 'AbortError', code: 'CANCELLED', statusCode: 499 }),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(
      signal.reason || Object.assign(Error('已取消唤醒等待。'), { name: 'AbortError', code: 'CANCELLED', statusCode: 499 }),
    );
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

export function createEngineEnsurer({
  endpoints,
  root,
  lifetimeSignal,
  injectedEnsureEngine = null,
  env = process.env,
  probeOnline = localServiceOnline,
  fetcher = fetch,
} = {}) {
  const ensureFlights = new Map();

  async function defaultEnsureEngine(serviceId, { signal, timeoutMs = 90000 } = {}) {
    if (!['comfyui', 'voice','gateway'].includes(serviceId)) {
      return { ok: false, status: 'unsupported', error: `不支持按需唤醒服务：${serviceId}` };
    }
    const endpoint=serviceId==='gateway'?endpoints.gatewayUrl:serviceId==='voice'?endpoints.voiceUrl:endpoints.comfyUrl;
    const approved=managedSupervisor(serviceId,endpoint,{root,env});
    const probeUrl = serviceId === 'voice'||serviceId==='gateway' ? endpoint + '/health' : endpoint + '/system_stats';
    if(serviceId==='gateway'&&!approved)throw Object.assign(Error('订阅网关只能通过已批准的宿主管理。'),{statusCode:503});
    if (!approved && await probeOnline(probeUrl)) {
      return { ok: true, status: 'ready', ownership: 'online' };
    }
    const supervisorUrl = approved?.supervisor || env.TAVERN_SUPERVISOR_URL || '';
    const supervisorToken = approved?.token || env.TAVERN_SUPERVISOR_TOKEN || '';
    if (!supervisorUrl || !supervisorToken) {
      return {
        ok: false,
        status: 'offline',
        ownership: 'none',
        error: serviceId === 'voice'
          ? '本机语音服务未运行，请通过桌面应用「Frost Courtyard.exe」启动后重试。'
          : '本机绘图服务未运行，请通过桌面应用「Frost Courtyard.exe」启动后重试。',
      };
    }
    const runSignal = AbortSignal.any([lifetimeSignal, signal, AbortSignal.timeout(timeoutMs + 5000)].filter(Boolean));
    const res = await fetcher(`${supervisorUrl}/internal/services/ensure`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${supervisorToken}`,
        ...(approved&&env.TAVERN_RUN_ID?{'X-Frost-Supervisor-Run':env.TAVERN_RUN_ID}:{}),
      },
      body: JSON.stringify({ serviceId, waitReady: true, timeoutMs }),
      signal: runSignal,redirect:'error',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.status !== 'ready') {
      return {
        ok: false,
        status: data.status || 'failed',
        ownership: data.ownership || 'none',
        error: data.error || `按需启动 ${serviceId} 未就绪（HTTP ${res.status}）。`,
      };
    }
    recordManagedEngineGrant(serviceId,approved,data,{root});
    return { ok: true, status: 'ready', ownership: data.ownership || 'owned', port: data.port };
  }

  return function ensureEngine(serviceId, opts = {}) {
    const impl = managedInstallation(root,env) ? defaultEnsureEngine : injectedEnsureEngine || defaultEnsureEngine;
    const timeoutMs = Math.min(180000, Math.max(5000, Number(opts.timeoutMs) || 90000));
    let flight = ensureFlights.get(serviceId);
    if (!flight) {
      // Shared wake uses service lifetime + bounded timeout; individual waiter signals only abort their own wait.
      const sharedSignal = AbortSignal.any([lifetimeSignal, AbortSignal.timeout(timeoutMs + 5000)].filter(Boolean));
      flight = Promise.resolve()
        .then(async () => {
          const result = await impl(serviceId, { signal: sharedSignal, timeoutMs });
          if (result && result.ok === false) {
            const status = result.status || 'offline';
            const statusCode = status === 'unsupported' ? 400 : status === 'timeout' ? 504 : 503;
            throw Object.assign(Error(result.error || `无法唤醒 ${serviceId} 服务。`), {
              statusCode,
              code: status === 'timeout' ? 'TIMEOUT' : 'SERVICE_UNAVAILABLE',
              ensureResult: result,
            });
          }
          return result || { ok: true, status: 'ready' };
        })
        .catch(error => {
          if (!error?.statusCode) {
            if (error?.name === 'AbortError' && lifetimeSignal?.aborted) {
              error.statusCode = 503;
            } else if (error?.name === 'TimeoutError' || error?.code === 'TIMEOUT') {
              error.statusCode = 504;
            } else {
              error.statusCode = 503;
            }
          }
          throw error;
        })
        .finally(() => {
          if (ensureFlights.get(serviceId) === flight) ensureFlights.delete(serviceId);
        });
      // Prevent unhandled rejection if all waiters aborted before the shared wake settled.
      flight.catch(() => {});
      ensureFlights.set(serviceId, flight);
    }
    return waitWithSignal(flight, opts.signal);
  };
}
