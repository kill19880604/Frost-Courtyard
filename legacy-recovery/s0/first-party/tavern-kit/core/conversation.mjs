import { randomUUID } from 'node:crypto';
import { createContractError, ERROR_CODES, validateScope } from './contracts.mjs';

function buildBoundaryKey(boundScope, requestId) {
  return JSON.stringify([
    boundScope.channel,
    boundScope.accountId || '',
    boundScope.conversationId,
    boundScope.roleId || '',
    String(requestId),
  ]);
}

/**
 * Channel-agnostic ConversationService (A2 / §5.3 & §10.1):
 * Fixed execution path:
 *   validateScope -> boundary dedup -> checkQuota -> resolve provider & capabilities
 *   -> assemblePrompt -> provider.generate (full explicit turn input, streaming + cancel)
 *   -> validateArtifacts -> optional persist -> optional deliver.
 * In-flight and completed dedup keys always include full trusted conversation boundaries
 * so different channels/accounts using the same short requestId never collide.
 */
export function createConversationService({
  tavernAdapter,
  chatProviders,
  quotaCheck = async () => ({ allowed: true }),
  persistTurn = async () => {},
  deliverTurn = async () => {},
  maxCompletedCache = 256,
} = {}) {
  const inFlight = new Map();
  const completed = new Map();

  async function executeTurn({
    requestId = randomUUID(),
    scope,
    userText = '',
    history = [],
    historyText = '',
    images = [],
    providerId,
    modelId,
    effort = 'auto',
    characterId,
    webSearch = false,
    allowOwnerMemory = false,
    contextK,
    kind = 'private',
    metadata = null,
    signal,
    onChunk,
  } = {}) {
    const boundScope = validateScope(scope);
    const key = buildBoundaryKey(boundScope, requestId);
    if (inFlight.has(key)) {
      return inFlight.get(key);
    }
    if (completed.has(key)) {
      return completed.get(key);
    }

    const work = (async () => {
      if (signal?.aborted) {
        throw createContractError(ERROR_CODES.CANCELLED, '对话生成已停止。', {
          source: providerId || 'conversation',
          phase: 'preflight',
          statusCode: 499,
        });
      }

      const quota = await quotaCheck({ scope: boundScope, providerId, modelId, kind });
      if (quota && quota.allowed === false) {
        throw createContractError(
          ERROR_CODES.QUOTA_BLOCKED,
          quota.reason || '当前通道额度熔断已触发，已阻止发送。',
          { source: providerId || 'quota', phase: 'preflight', retryable: false, statusCode: 429 },
        );
      }

      const provider = providerId && typeof chatProviders?.get === 'function'
        ? chatProviders.get(providerId)
        : chatProviders?.current?.();
      if (!provider || typeof provider.generate !== 'function') {
        throw createContractError(
          ERROR_CODES.OFFLINE,
          `对话提供方未就绪：${providerId || 'default'}`,
          { source: 'conversation', phase: 'resolve', statusCode: 503 },
        );
      }

      const safeImages = Array.isArray(images) ? images : [];
      if (safeImages.length > 0 && provider.supportsImages === false) {
        throw createContractError(
          ERROR_CODES.UNSUPPORTED,
          `当前所选模型（${modelId || providerId || 'default'}）不支持图片输入。`,
          { source: providerId || 'provider', phase: 'preflight', retryable: false, statusCode: 400 },
        );
      }

      const contextPack = tavernAdapter
        ? await tavernAdapter.assemblePrompt({ scope: boundScope, characterId, history, userText, images: safeImages, webSearch })
        : { messages: [...history, { role: 'user', content: userText }], character: null };

      const toolPermissions = Object.freeze({
        webSearch: Boolean(webSearch),
        allowOwnerMemory: Boolean(allowOwnerMemory),
      });

      let text = '';
      let usage = null;
      let compacted = false;
      const artifacts = [];
      for await (const ev of provider.generate({
        requestId,
        scope: boundScope,
        providerId,
        modelId,
        effort,
        characterId,
        character: contextPack.character || null,
        history,
        historyText,
        messages: contextPack.messages,
        userText,
        images: safeImages,
        webSearch: toolPermissions.webSearch,
        toolPermissions,
        contextK,
        kind,
        metadata,
        signal,
      })) {
        if (signal?.aborted) {
          throw createContractError(ERROR_CODES.CANCELLED, '对话生成已停止。', { source: providerId || 'provider', phase: 'stream', statusCode: 499 });
        }
        if (ev?.type === 'chunk' && ev.delta) {
          text += ev.delta;
          onChunk?.(ev.delta, text);
        } else if (ev?.type === 'artifact' && ev.artifact) {
          artifacts.push(ev.artifact);
        } else if (ev?.type === 'done') {
          if (typeof ev.text === 'string' && ev.text.length >= text.length) text = ev.text;
          if (ev.usage !== undefined) usage = ev.usage;
          if (ev.compacted !== undefined) compacted = Boolean(ev.compacted);
          if (Array.isArray(ev.artifacts)) {
            for (const a of ev.artifacts) {
              if (!artifacts.some(x => x.url && x.url === a.url)) artifacts.push(a);
            }
          }
        }
      }
      if (signal?.aborted) {
        throw createContractError(ERROR_CODES.CANCELLED, '对话生成已停止。', { source: providerId || 'provider', phase: 'stream', statusCode: 499 });
      }

      const output = [];
      if (text.trim()) output.push({ type: 'text', text: text.trim() });
      for (const a of artifacts) {
        if (['image', 'audio'].includes(a.type) && a.url) output.push({ type: a.type, url: a.url });
      }

      const record = {
        requestId,
        scope: boundScope,
        providerId: providerId || null,
        modelId,
        effort,
        text: text.trim(),
        output,
        usage,
        compacted,
      };
      await persistTurn(record);
      await deliverTurn(record);
      if (completed.size >= maxCompletedCache) {
        completed.delete(completed.keys().next().value);
      }
      completed.set(key, record);
      return record;
    })();

    inFlight.set(key, work);
    try {
      return await work;
    } finally {
      inFlight.delete(key);
    }
  }

  function hasCompleted(id, scope = null) {
    if (scope) {
      return completed.has(buildBoundaryKey(validateScope(scope), id));
    }
    for (const rec of completed.values()) {
      if (rec.requestId === id) return true;
    }
    return false;
  }

  return { executeTurn, hasCompleted };
}
