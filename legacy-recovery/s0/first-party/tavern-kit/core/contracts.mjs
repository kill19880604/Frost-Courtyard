// Versioned internal contracts, error taxonomy, scope validation, and atomic hot-swap adapter registry.
// Strict boundary: tavern-kit/core/* MUST NOT import concrete QQ / SillyTavern / ComfyUI / LLBot implementations.

export const CONTRACT_API_MAJOR = 1;

export const ERROR_CODES = Object.freeze({
  OFFLINE: 'offline',
  AUTH_REQUIRED: 'auth_required',
  QUOTA_BLOCKED: 'quota_blocked',
  UNSUPPORTED: 'unsupported',
  TIMEOUT: 'timeout',
  CONFLICT: 'conflict',
  CANCELLED: 'cancelled',
  RESOURCE_BUSY: 'resource_busy',
  FAILED: 'failed',
});

export function createContractError(code, message, {
  source = 'core',
  phase = 'execute',
  retryable = false,
  statusCode = 500,
} = {}) {
  const validCode = Object.values(ERROR_CODES).includes(code) ? code : ERROR_CODES.FAILED;
  const err = new Error(String(message || validCode));
  err.code = validCode;
  err.source = String(source);
  err.phase = String(phase);
  err.retryable = Boolean(retryable);
  err.statusCode = Number.isInteger(statusCode) ? statusCode : 500;
  return err;
}

export function validateScope(scope) {
  if (!scope || typeof scope !== 'object') {
    throw createContractError(ERROR_CODES.CONFLICT, '无效的会话范围（Scope）。', { statusCode: 400 });
  }
  const channel = scope.channel;
  if (channel !== 'web' && channel !== 'qq') {
    throw createContractError(ERROR_CODES.UNSUPPORTED, `不支持的频道类型：${String(channel)}`, { statusCode: 400 });
  }
  const conversationId = String(scope.conversationId || '').trim();
  if (!conversationId || conversationId.length > 256) {
    throw createContractError(ERROR_CODES.CONFLICT, '会话标识（conversationId）缺失或越界。', { statusCode: 400 });
  }
  const normalized = {
    channel,
    conversationId,
    ...(scope.accountId ? { accountId: String(scope.accountId).trim().slice(0, 128) } : {}),
    ...(scope.actorId ? { actorId: String(scope.actorId).trim().slice(0, 128) } : {}),
    ...(scope.roleId ? { roleId: String(scope.roleId).trim().slice(0, 128) } : {}),
  };
  if (channel === 'qq' && !normalized.accountId) {
    throw createContractError(ERROR_CODES.AUTH_REQUIRED, 'QQ 频道必须绑定已验证的账号 ID。', { statusCode: 403 });
  }
  return Object.freeze(normalized);
}

export function createDescriptor({
  id,
  apiMajor = CONTRACT_API_MAJOR,
  version = '1.0.0',
  capabilities = [],
  configSchema = 'v1',
} = {}) {
  const cleanId = String(id || '').trim();
  if (!cleanId) {
    throw createContractError(ERROR_CODES.CONFLICT, '适配器必须提供稳定的 id。', { statusCode: 400 });
  }
  return Object.freeze({
    id: cleanId,
    apiMajor: Number(apiMajor),
    version: String(version),
    capabilities: Object.freeze([...new Set(capabilities.map(String))]),
    configSchema: String(configSchema),
  });
}

export function assertCompatibleMajor(descriptor, expectedMajor = CONTRACT_API_MAJOR) {
  if (!descriptor || descriptor.apiMajor !== expectedMajor) {
    throw createContractError(
      ERROR_CODES.UNSUPPORTED,
      `适配器 ${descriptor?.id || 'unknown'} 主版本不兼容（需要 v${expectedMajor}，实际 v${descriptor?.apiMajor}）。`,
      { phase: 'compatibility', retryable: false, statusCode: 409 },
    );
  }
}

export function createChangeEnvelope({
  instanceId,
  seq,
  topic,
  entityId = 'global',
  revision = 0,
  requestId,
  payload,
}) {
  return {
    version: 1,
    instanceId: String(instanceId || ''),
    seq: Number(seq) || 0,
    topic: String(topic || ''),
    entityId: String(entityId || 'global'),
    revision: Number(revision) || 0,
    ...(requestId ? { requestId: String(requestId) } : {}),
    payload,
  };
}

/**
 * Atomic hot-swappable adapter registry (§5.2):
 * - Rejects incompatible apiMajor and preserves previous working implementation.
 * - Preflights health() before swapping active pointer.
 * - In-flight callers retain their pinned snapshot; rollback restores previous pointer cleanly.
 */
export function createAdapterRegistry({ kind, expectedMajor = CONTRACT_API_MAJOR } = {}) {
  const adapters = new Map();
  let activeId = '';
  let previousId = '';

  function register(adapter) {
    if (!adapter || typeof adapter.describe !== 'function') {
      throw createContractError(ERROR_CODES.CONFLICT, `${kind}: 适配器缺少 describe() 方法。`, { statusCode: 400 });
    }
    const desc = createDescriptor(adapter.describe());
    assertCompatibleMajor(desc, expectedMajor);
    adapters.set(desc.id, { adapter, descriptor: desc });
    if (!activeId) activeId = desc.id;
    return desc;
  }

  async function activate(id, { signal = AbortSignal.timeout(5000), skipHealth = false } = {}) {
    const target = adapters.get(id);
    if (!target) {
      throw createContractError(ERROR_CODES.UNSUPPORTED, `${kind}: 未找到适配器 ${id}。`, { statusCode: 404 });
    }
    assertCompatibleMajor(target.descriptor, expectedMajor);
    if (!skipHealth && typeof target.adapter.health === 'function') {
      const h = await target.adapter.health(signal);
      if (h && h.ok === false) {
        throw createContractError(
          ERROR_CODES.OFFLINE,
          `${kind}: 适配器 ${id} 自检未通过（${h.reason || 'unhealthy'}），已保留当前实现。`,
          { phase: 'preflight', retryable: true, statusCode: 503 },
        );
      }
    }
    if (activeId && activeId !== id) previousId = activeId;
    activeId = id;
    return target.descriptor;
  }

  function rollback() {
    if (!previousId || !adapters.has(previousId)) {
      throw createContractError(ERROR_CODES.CONFLICT, `${kind}: 没有可回退的上一版本适配器。`, { statusCode: 409 });
    }
    const restored = previousId;
    previousId = activeId;
    activeId = restored;
    return adapters.get(activeId).descriptor;
  }

  function get(id) {
    const entry = adapters.get(id);
    if (!entry) {
      throw createContractError(ERROR_CODES.UNSUPPORTED, `${kind}: 未找到适配器 ${id}。`, { statusCode: 404 });
    }
    return entry.adapter;
  }

  function current() {
    const entry = adapters.get(activeId);
    if (!entry) {
      throw createContractError(ERROR_CODES.OFFLINE, `${kind}: 当前没有已激活的适配器。`, { statusCode: 503 });
    }
    return entry.adapter;
  }

  function list() {
    return [...adapters.values()].map(({ descriptor }) => ({
      ...descriptor,
      active: descriptor.id === activeId,
    }));
  }

  async function disposeAll() {
    for (const { adapter } of adapters.values()) {
      if (typeof adapter.dispose === 'function') {
        await Promise.resolve(adapter.dispose()).catch(() => {});
      }
    }
  }

  return { register, activate, rollback, get, current, list, disposeAll, get activeId() { return activeId; } };
}
