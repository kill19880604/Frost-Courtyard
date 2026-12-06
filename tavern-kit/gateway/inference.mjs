import { setTimeout as wait } from 'node:timers/promises';
import { consumeResponse } from './core.mjs';

// Only an inference that exposed no content can be repeated automatically.
export async function inferWithRetry(store, payload, { signal, onDelta = () => {}, pause = ms => wait(ms, undefined, { signal }) } = {}) {
  let exposed = false;
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await store.api('/responses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal });
      return await consumeResponse(response.body, async delta => { if (delta) exposed = true; await onDelta(delta); });
    } catch (error) {
      if (exposed || signal?.aborted || attempt >= 2 || !/server_is_overloaded|server_error|HTTP 50[234]|ECONNRESET|UND_ERR_CONNECT_TIMEOUT/.test(error.message + ' ' + error.cause?.code)) throw error;
      await pause(700 * (attempt + 1));
    }
  }
}
