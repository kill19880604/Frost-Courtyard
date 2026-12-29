// Single-flight on-demand heavy-engine wakeup (ComfyUI / Voice) shared across Drawing, Voice, QQ, and Agent routes (R3 / A1).

export async function localServiceOnline(address) {
  try {
    const response = await fetch(address, { signal: AbortSignal.timeout(1500) });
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
  lifetimeSignal,
  injectedEnsureEngine = null,
  env = process.env,
  probeOnline = localServiceOnline,
  fetcher = fetch,
} = {}) {
  const ensureFlights = new Map();

  async function defaultEnsureEngine(serviceId, { signal, timeoutMs = 90000 } = {}) {
    if (!['comfyui', 'voice'].includes(serviceId)) {
      return { ok: false, status: 'unsupported', error: `不支持按需唤醒服务：${serviceId}` };
    }
    const probeUrl = serviceId === 'voice' ? endpoints.voiceUrl + '/health' : endpoints.comfyUrl + '/system_stats';
    if (await probeOnline(probeUrl)) {
      return { ok: true, status: 'ready', ownership: 'online' };
    }
    const supervisorUrl = env.TAVERN_SUPERVISOR_URL || '';
    const supervisorToken = env.TAVERN_SUPERVISOR_TOKEN || '';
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
      },
      body: JSON.stringify({ serviceId, waitReady: true, timeoutMs }),
      signal: runSignal,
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
    return { ok: true, status: 'ready', ownership: data.ownership || 'owned', port: data.port };
  }

  return function ensureEngine(serviceId, opts = {}) {
    const impl = injectedEnsureEngine || defaultEnsureEngine;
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
