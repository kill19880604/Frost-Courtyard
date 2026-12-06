import { ENDPOINTS } from '../config/endpoints.mjs';

// Only the local bridge knows this token. The browser uses the existing bridge origin checks.
export async function localConnection(token, route, body, fetcher = fetch, base = ENDPOINTS.controlUrl) {
  const origin = new URL(base).origin;
  const response = await fetcher(`${origin}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, Origin: origin, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(body === undefined ? 6000 : 65000),
  });
  if (!response.ok) { const result = await response.json(); throw Error(result.error || 'QQ 本地连接未就绪。'); }
  if (route === '/qrcode.png') return { pngBase64: Buffer.from(await response.arrayBuffer()).toString('base64') };
  return response.json();
}
