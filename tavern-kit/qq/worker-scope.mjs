// Authorization for the coordinator's QQ worker actor. The actor must already be
// authenticated with its own launch credential. A browser Origin is not an identity.
export function workerRequestAllowed({ method, path, query, body = {}, job, now = Date.now(), taskOwner, activeId = null }) {
  if (method === 'GET' && path === '/api/agent/catalog') return true;
  if (method === 'POST' && ['/worker/heartbeat','/worker/next'].includes(path)) return true;
  if (method === 'POST' && path === '/worker/complete') return activeId !== body.id || Boolean(job && job.id === body.id && job.status === 'working' && job.expires > now);
  if (method === 'POST' && path === '/mcp' && ['initialize','notifications/initialized','tools/list','resources/list','resources/read','ping'].includes(body.method)) return true;
  if (!job || job.status !== 'working' || !(job.expires > now)) return false;
  const scope = JSON.stringify(['qq', job.account, job.binding.id]);
  const isReference = ref => ref?.channel === 'qq' && ref.id === job.id;
  const isOrigin = o => o?.account === job.account && o?.bindingId === job.binding.id;
  if (method === 'GET' && ['/api/memory','/api/memory/recall'].includes(path)) return query?.get('scope') === scope && query.get('includeOwner') !== '1';
  if (method === 'GET' && path === '/api/context') return query?.get('id') === job.binding.id;
  if (method !== 'POST') return false;
  if (path === '/mcp') return body.method === 'tools/call' && isReference(body.params?._meta?.['local.tavern/context']);
  if (['/api/agent/status','/api/agent/cancel'].includes(path)) return isReference(body);
  if (path === '/api/search') return job.binding.webSearch === true && body.requiresLogin !== true;
  if (path === '/api/tasks') return body.channel === 'qq' && body.scope === job.binding.id && isOrigin(body.origin);
  if (path === '/api/tasks/update') return taskOwner?.(body.id) === job.id;
  if (path === '/api/library') return body.channel === 'qq' && isOrigin(body.origin) && typeof body.url === 'string' && /^\/user\/(images|files)\//.test(body.url);
  return false;
}
