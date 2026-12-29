import { historyJournal } from './history-journal.mjs';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { acceptMessage, messageId, sessionKey, splitText, validateBinding } from './core.mjs';
import { formatCompactionResult, isCompactionCommand } from '../../extensions/courtyard-workspace/compaction-core.js';
import { OneBot } from './onebot.mjs';
import { installSearch } from '../search/broker.mjs';
import { SearchRouter } from '../search/router.mjs';
import { createContactDirectory } from './contacts.mjs';
import { loadBackend, AccountControl } from './backend.mjs';
import { claimNext, queueHead, pendingStatuses, sendSegments, trimJobs, completeReply, createSendPacer, confirmedMessageId } from './queue.mjs';
import { createTaskService } from '../tasks/service.mjs';
import { createWorkspaceService } from '../workspace/service.mjs';
import { mediaKey } from '../workspace/store.mjs';
import { createHistoryCache, historyPage } from './history.mjs';
import { readQQHistoryImage, saveQQImages } from './incoming-media.mjs';
import { createAgentService } from '../agent/service.mjs';
import { createDiagnostics } from '../agent/diagnostics.mjs';
import { runReadOnlyDiagnostics } from '../agent/read-only-diagnostics.mjs';
import { createAgentRoutes } from '../agent/routes.mjs';
import * as liveRuntime from './runtime.mjs';
import { readReplyPreferences, rememberReplyAccount, saveReplyPreference, sessionPreference } from './reply-preferences.mjs';
import { createQQStateStore } from './state-store.mjs';
import { createEngineEnsurer, localServiceOnline } from './engine-ensure.mjs';
import { createEngineResourceHandlers, createNvidiaSmiProbe } from './resource-probes.mjs';
import { createQQDispatch } from './dispatch.mjs';
import { createDailyBudgetTracker, listPolicyProviders, normalizeBindingPolicy, resolvePolicyModel } from './policy.mjs';
import { createDrawingService } from '../drawing/service.mjs';
import { createDrawingComparisonService } from '../drawing/comparison.mjs';
import { createDrawingRoutes } from '../drawing/routes.mjs';
import { createReferenceLibrary, referenceBodyLimit } from '../drawing/references.mjs';
import { createCharacterArchive } from '../drawing/characters.mjs';
import { createK2Library } from '../drawing/k2-library.mjs';
import { createLoraCatalog } from '../drawing/loras.mjs';
import { createGlobalCleanup } from '../workspace/cleanup.mjs';
import { createLocalDocsStore } from '../workspace/local-docs.mjs';
import { createModelsAndProvidersRoutes } from '../workspace/models.mjs';
import { createEventBus } from '../core/event-bus.mjs';
import { createResourceManager } from '../core/resource-manager.mjs';
import { createAdapterRegistry, CONTRACT_API_MAJOR, createDescriptor } from '../core/contracts.mjs';
import { createConversationService } from '../core/conversation.mjs';
import { createTavernAdapter } from '../adapters/tavern-adapter.mjs';
import { createAgyService } from '../agy/service.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';
import { resolveTavernPaths } from '../config/paths.mjs';

export function startQQServer({
  runtime = liveRuntime, port = ENDPOINTS.bridgePort, webPort = ENDPOINTS.webPort, backend = loadBackend(runtime.base),
  workspaceFile, charactersFile, k2Dir, oneBotOptions, now = Date.now, monitorMs = 1000,
  pageCloseUnloadMs = 12_000, sendPacing = null, agyOptions = null,
  bridgeToken = process.env.TAVERN_BRIDGE_TOKEN || '',
  ensureEngine: injectedEnsureEngine = null, chatProviders: injectedChatProviders = null,
} = {}) {
  const { base, data, root, source, characters, provisionBinding, prepareWorker, prepareAdapter, alive, stopAll, reloadWorker } = runtime;
  const resolvedPaths = resolveTavernPaths({ root });
  const storeDir = runtime === liveRuntime ? resolvedPaths.qqStoreDir : path.join(base, 'store');
  fs.mkdirSync(storeDir, { recursive: true });
  const activeBridgeToken = String(bridgeToken || '').trim();
  const bridgeTokenFile = activeBridgeToken && runtime === liveRuntime ? path.join(resolvedPaths.dataDir, '.bridge-session.token') : '';
  if (bridgeTokenFile) {
    try {
      fs.mkdirSync(path.dirname(bridgeTokenFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(bridgeTokenFile, activeBridgeToken, { mode: 0o600 });
    } catch {}
  }
  const tokenEquals = (a, b) => {
    const x = Buffer.from(String(a || ''));
    const y = Buffer.from(String(b || ''));
    return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
  };
  const hasValidBridgeToken = (req, url, allowQuery = false) => {
    if (!activeBridgeToken) return true;
    const headerTok = String(req.headers['x-tavern-token'] || '');
    if (tokenEquals(headerTok, activeBridgeToken)) return true;
    if (allowQuery && tokenEquals(url.searchParams.get('token') || '', activeBridgeToken)) return true;
    const shutdownTok = process.env.TAVERN_SHUTDOWN_TOKEN || '';
    if (url.pathname === '/api/shutdown' && shutdownTok && tokenEquals(req.headers['x-tavern-shutdown-token'] || '', shutdownTok)) return true;
    return false;
  };
  const workerOrigin = ENDPOINTS.workerUrl;
  const webOrigins = new Set([
    `http://127.0.0.1:${webPort}`,
    `http://localhost:${webPort}`,
  ]);
  const origins = new Set([...webOrigins, workerOrigin]);
  const webStreams = new Set();
  let pageCloseTimer = null;
  const lifetime = new AbortController();
  const serverId = randomUUID();
  const eventBus = createEventBus({ instanceId: serverId });
  let sequence = 0;
  function publish(event, value) {
    eventBus.publish(event, value);
  }
  let stateNotify;
  function notifyState() {
    if (lifetime.signal.aborted || !eventBus.size || stateNotify !== undefined) return;
    stateNotify = setTimeout(() => {
      stateNotify = undefined;
      if (eventBus.size) publish('qq', snapshot());
    }, 25);
  }
  let resourceManager = null;
  const tasks = createTaskService({ json, publish, root: resolvedPaths.customDataDir || root, getResourceManager: () => resourceManager });
  const workspace = createWorkspaceService({
    root, json, publish, assertMediaIdle,
    storeFile: workspaceFile || (runtime === liveRuntime ? resolvedPaths.workspaceFile : undefined),
    webData: source, qqData: data,
    getQQScopes: () => {
      const account = bot?.account || stateStore?.committedPreferences?.(bot?.account)?.account || '';
      if (!account) return [];
      return (state?.bindings || []).map(b => ({
        scope: JSON.stringify(['qq', account, b.id]),
        label: b.label || b.target,
        kind: b.kind || 'private',
        account,
        bindingId: b.id,
      }));
    },
  });
  const histories = createHistoryCache();
  const pendingImages = new Map();
  const activeMutators = new Set();
  const trackMutator = promise => {
    const settled = promise.catch(() => {}).finally(() => activeMutators.delete(settled));
    activeMutators.add(settled);
    return promise;
  };
  let serviceError = '';
  const file = path.join(storeDir, 'state.json');
  const stateStore = createQQStateStore({
    file,
    onNotify: notifyState,
    onError: (_error, message) => { serviceError = message; },
    isClosed: () => lifetime.signal.aborted,
  });
  const { state } = stateStore;
  const dailyBudgets = createDailyBudgetTracker(state, { now });
  const persist = () => stateStore.saveNow();
  const persistDeferred = () => stateStore.saveDeferred();
  const flushPersist = () => stateStore.flush();
  let workerSeen = -Infinity, preparation, workerPreparation, retryPrepareAt = 0;
  const run = { current: null, manual: false };
  const webSessions = new Map();
  let agent, diagnostics, agy;
  const journal = historyJournal(storeDir, histories, notifyState);
  function chatFile(id, account) { return path.join(storeDir, `${account}-${id}.json`); }
  function history(id, account) {
    const f = chatFile(id, account);
    return journal.read(f);
  }
  const workerReady = () => now() - workerSeen < 12000 && alive('worker-browser');
  const {
    readWebSettings,
    imageDefaults,
    resolveEffectiveBinding,
    bindingPolicyFingerprint,
    isPolicyDecisionValid,
    resolveQueueDispatch,
    buildQQHistoryText,
    buildQQCompactionHistory,
    loadQQJobImages,
    contextInfo,
  } = createQQDispatch({
    source,
    data,
    state,
    history,
    getAgy: () => agy,
    workerReady,
  });
  function agentContext(reference, origin) {
    if (reference?.channel === 'qq' && origin === workerOrigin) {
      const job = state.jobs.find(j => j.id === reference.id && j.id === run.current && j.status === 'working');
      if (!job) throw Error('QQ 任务已结束或会话不匹配。');
      const currentBinding = state.bindings.find(b => b.id === job.binding.id);
      const effectiveWebSearch = job.operation === 'agent-test'
        ? true
        : (job.binding.webSearch === true && currentBinding?.webSearch === true);
      const effectiveImageMode = job.operation === 'agent-test'
        ? job.binding.imageMode
        : (currentBinding?.imageMode === 'off' ? 'off' : job.binding.imageMode);
      const effectiveVoiceMode = job.operation === 'agent-test'
        ? job.binding.voiceMode
        : (currentBinding?.voiceMode === 'off' ? 'off' : job.binding.voiceMode);
      job.agent ??= { runs: [] };
      return { key: job.id, channel: 'qq', state: job.agent, config: { ...job.binding, webSearch: effectiveWebSearch, imageMode: effectiveImageMode, voiceMode: effectiveVoiceMode, image: imageDefaults() }, origin: { chatId: `QQ-${job.account}-${job.binding.id}`, avatar: job.binding.id + '.png', characterAvatar: job.binding.character || null, groupId: null, name: job.binding.label, account: job.account, bindingId: job.binding.id, ...(job.operation === 'agent-test' ? { diagnostic: true } : {}) } };
    }
    const session = reference?.channel === 'web' && webSessions.get(reference.id);
    if (!session || !webOrigins.has(origin)) throw Error('工具会话已过期，请重新发送本轮请求。');
    session.seen = Date.now(); return session;
  }
  const backendToken = backend.token || state.token;
  const mutedGroups = new Map();
  const isGroupMuted = groupId => {
    const until = mutedGroups.get(String(groupId || ''));
    if (!until) return false;
    if (until <= now()) { mutedGroups.delete(String(groupId)); return false; }
    return true;
  };
  function handleNotice(event) {
    if (event?.notice_type !== 'group_ban') return;
    const groupId = String(event.group_id || '');
    if (!groupId) return;
    const selfMatch = String(event.user_id) === String(event.self_id || bot.account) || Number(event.user_id) === 0;
    if (!selfMatch) return;
    if (event.sub_type === 'ban') {
      const durationSec = Math.max(60, Number(event.duration) || 3600);
      mutedGroups.set(groupId, now() + durationSec * 1000);
      serviceError = `群 ${groupId} 当前处于禁言状态，已自动暂停向该群发送。`;
      notifyState();
    } else if (event.sub_type === 'lift_ban') {
      mutedGroups.delete(groupId);
      if (serviceError.includes(`群 ${groupId}`)) serviceError = '';
      notifyState();
    }
  }
  const bot = new OneBot(backendToken, receive, {
    url: backend.onebotUrl,
    transport: backend.transport,
    onNotice: handleNotice,
    ...oneBotOptions,
  });
  function resolveQQToolContext(job) {
    const binding = state.bindings.find(b => b.id === job.binding.id);
    if (!binding || job.account !== bot.account || !canEnqueue(replyPreferences()) || !sessionPreference(replyPreferences(), binding)) throw Error('会话授权已变更。');
    const ctx = agentContext({ channel: 'qq', id: job.id }, workerOrigin);
    ctx.config.webSearch = binding.webSearch === true && job.binding.webSearch === true;
    if (job.taskId) ctx.parentTaskId = job.taskId;
    return ctx;
  }
  agy = createAgyService({
    root,
    source,
    data,
    workspaceStore: workspace.store,
    json,
    publish,
    port,
    webPort,
    configFile: workspaceFile ? path.join(path.dirname(workspaceFile), 'agy-config.json') : resolvedPaths.agyConfigFile,
    signal: lifetime.signal,
    getAgent: () => agent, webImageDefaults: imageDefaults,
    qqContext: resolveQQToolContext,
    qqHistory: buildQQHistoryText,
    ...(agyOptions || {}),
  });
  const accountControl = new AccountControl(backend, backendToken, bot, () => alive('qq-adapter'));
  const contacts = createContactDirectory(bot);
  // sendSegments rechecks ready() after every pause and preserves the unsent tail.
  async function sleep(ms) {
    try { await delay(ms, undefined, { signal: lifetime.signal }); }
    catch (error) { if (error.name !== 'AbortError') throw error; }
  }
  const committedReplyPreferences = () => stateStore.committedPreferences(bot.account);
  const replyPreferences = () => stateStore.effectivePreferences(bot.account);
  const hasEnabledBinding = preferences => state.bindings.some(b => sessionPreference(preferences, b));
  const hasNonAgySession = preferences => state.bindings.some(b => sessionPreference(preferences, b) && resolveEffectiveBinding(b).source !== 'agy');
  const needsWorker = preferences => Boolean(preferences.enabled) && hasNonAgySession(preferences);
  const canEnqueue = preferences => !lifetime.signal.aborted && bot.online && bot.account === preferences.account && preferences.enabled;
  const canReply = preferences => canEnqueue(preferences) && (workerReady() || !needsWorker(preferences));
  function checkPreferenceWrite(body, allowOfflinePause = false) {
    const preferences = committedReplyPreferences();
    if (!preferences.account || (!bot.online && !allowOfflinePause)) throw Error('请先登录 QQ，确认当前账号。');
    if (body.account !== preferences.account || body.revision !== preferences.revision) {
      throw Object.assign(Error('QQ 账号或设置已变化，请查看最新设置后重试。'), { statusCode: 409 });
    }
    return preferences.account;
  }
  function maybeImmediatePause(body, { globalFalse = false, binding = null, allowOfflinePause = false } = {}) {
    if (!globalFalse && binding?.enabled !== false) return null;
    const preferences = committedReplyPreferences();
    if (!preferences.account || (!bot.online && !allowOfflinePause)) return null;
    if (body.account !== preferences.account || body.revision !== preferences.revision) return null;
    return globalFalse
      ? { account: preferences.account, globalFalse: true }
      : { account: preferences.account, sessionKey: sessionKey(preferences.account, binding.kind, binding.target) };
  }
  function commitPreference({ immediatePause = null, prepare }) {
    return stateStore.commitPreference({ immediatePause, prepare });
  }
  function assertMediaIdle(item) {
    if (item.channel !== 'qq') return;
    const key = mediaKey('qq', item.url), matches = media => media?.url && mediaKey('qq', media.url) === key;
    const pending = state.jobs.some(job => pendingStatuses.includes(job.status) && (job.output.slice(job.sent.length).some(matches)
      || (job.status === 'working' && job.agent?.runs?.some(run => matches(run.result?.artifact)))));
    if (pending) throw Error('这份素材正在生成或等待 QQ 发送。请在消息管理中完成或跳过该任务后再删除。');
  }
  function writeHistory(job, messages, update) {
    const f = chatFile(job.binding.id, job.account);
    journal.write(f, messages, update?.index);
    publish('history', { id: job.binding.id, account: job.account, total: messages.length, ...update });
  }
  function append(job, message) {
    const messages = [...history(job.binding.id, job.account)];
    messages.push({ ...message, jobId: job.id, time: new Date().toISOString() });
    writeHistory(job, messages);
  }
  async function prepareInputImages(job) {
    if (job.inputMedia?.length) return;
    const pending = pendingImages.get(job.id);
    if (!pending) return;
    await pending;
  }
  async function storeImages(job, images) {
    job.inputMedia = await saveQQImages({ data, job, images, bot, signal: lifetime.signal }).catch(() => []);
    const messages = [...history(job.binding.id, job.account)];
    const index = messages.findIndex(message => message.role === 'user' && message.jobId === job.id);
    if (index < 0) return;
    messages[index] = { ...messages[index], inputMedia: job.inputMedia };
    writeHistory(job, messages, { index, message: messages[index] });
    persistDeferred();
  }
  function receive(event) {
    const preferences = replyPreferences();
    if (!canEnqueue(preferences) || String(event.self_id) !== preferences.account) return;
    if (event.message_type === 'group' && isGroupMuted(event.group_id)) return;
    const msg = acceptMessage(event, { enabled: true, bindings: state.bindings }, binding => sessionPreference(preferences, binding));
    if (!msg || state.seen.includes(msg.eventId)) return;
    const legacyId = messageId(event.message_id);
    if (legacyId && state.seen.includes(`${msg.account}:${legacyId}`)) return;
    state.seen.push(msg.eventId); state.seen = state.seen.slice(-3000);
    if (msg.text.length > 12000) { serviceError = '一条 QQ 消息超过 12000 字，未进入队列。'; void persist().catch(() => {}); return; }
    const text = msg.kind === 'group' ? `${msg.nickname}（QQ ${msg.sender}）：${msg.text}` : msg.text;
    const { images, ...metadata } = msg;
    const job = { ...metadata, text, rawText: msg.text, receivedWebSearch: msg.binding.webSearch === true, id: randomUUID(), status: 'queued', created: Date.now(), output: [], sent: [] };
    state.jobs.push(job); state.jobs = trimJobs(state.jobs); append(job, { role: 'user', text, ...(msg.imageCount && { imageCount: msg.imageCount }) }); void persist().catch(() => {});
    if (images?.length) pendingImages.set(job.id, storeImages(job, images)
      .catch(error => { serviceError = 'QQ 图片保存失败 ' + error.message; notifyState(); })
      .finally(() => pendingImages.delete(job.id)));
    if (resolveEffectiveBinding(job.binding).source === 'agy') void pumpAgyQueue();
  }
  function mediaPath(url) {
    let folder, tail;
    if (url.startsWith('/user/images/')) { folder = path.join(data, 'user/images'); tail = url.slice('/user/images/'.length); }
    else if (url.startsWith('/user/files/')) { folder = path.join(data, 'user/files'); tail = url.slice('/user/files/'.length); }
    else throw Error('媒体不在 QQ 酒馆生成目录中。');
    const dest = path.resolve(folder, decodeURIComponent(tail));
    if (!dest.startsWith(path.resolve(folder) + path.sep) || !fs.existsSync(dest)) throw Error('生成文件不存在。');
    return dest;
  }
  const pacer = sendPacing === false
    ? null
    : createSendPacer({ now, ...(sendPacing && typeof sendPacing === 'object' ? sendPacing : {}) });
  async function pauseForRiskControl(reason) {
    const prefs = committedReplyPreferences();
    serviceError = `已触发 QQ 风控熔断保护：${reason}`;
    if (prefs.enabled && prefs.account) {
      await commitPreference({
        immediatePause: { account: prefs.account, globalFalse: true },
        prepare: () => {
          const latest = committedReplyPreferences();
          return {
            replyPreferences: latest.enabled && latest.account
              ? saveReplyPreference(state.replyPreferences, latest.account, false)
              : state.replyPreferences,
          };
        },
      }).catch(() => {});
    } else {
      await persist().catch(() => {});
    }
  }
  function checkDelivery(job, { delivery }) {
    // Older clients send just the job id. Current dialogs pin both segment and attempt.
    if (delivery !== undefined && (delivery?.index !== job.sent.length || delivery.revision !== (job.deliveryRevision || 'initial'))) {
      throw Object.assign(Error('送达状态已更新，请重新核对当前段。'), { statusCode: 409 });
    }
  }
  async function send(job) {
    const task = tasks.hub.create({
      kind: 'send',
      channel: 'qq',
      label: job.binding.label,
      phase: '正在发送',
      scope: job.binding.id,
      parentTaskId: job.taskId || undefined,
      sentCount: job.sent.length,
      totalSegments: job.output.length,
    });
    return trackMutator((async () => {
      try { return await sendSegments(job, {
        ready: () => {
          const preferences = replyPreferences();
          if (job.kind === 'group' && isGroupMuted(job.target)) return false;
          const channelReady = job.binding?.source === 'agy' ? canEnqueue(preferences) : canReply(preferences);
          return job.account === preferences.account && channelReady && sessionPreference(preferences, job.binding);
        },
        persist, wait: sleep,
        beforeSend: pacer ? async (currentJob) => {
          const pauseMs = pacer.nextBeforeSendDelay(currentJob);
          if (pauseMs > 0) {
            tasks.hub.update(task.id, { phase: `防风控节奏缓冲 ${(pauseMs / 1000).toFixed(1)} 秒`, waitReason: `防风控节奏缓冲 ${(pauseMs / 1000).toFixed(1)} 秒` });
            await sleep(pauseMs);
          }
        } : undefined,
        segmentWait: pacer ? (item, currentJob) => pacer.nextSegmentDelay(item, currentJob) : undefined,
        onRiskControl: error => pauseForRiskControl(error.message),
        prepare(item) {
          return item.type === 'text' ? [{ type: 'text', data: { text: item.text } }]
            : [{ type: item.type === 'image' ? 'image' : 'record', data: { file: pathToFileURL(mediaPath(item.url)).href } }];
        },
        transmit(message) {
          tasks.hub.update(task.id, { phase: '发送第 ' + (job.sent.length + 1) + ' / ' + job.output.length + ' 段', waitReason: '' });
          return bot.call(job.kind === 'group' ? 'send_group_msg' : 'send_private_msg', { [job.kind === 'group' ? 'group_id' : 'user_id']: Number(job.target), message });
        },
        onSent(currentJob, item) {
          pacer?.recordSent(currentJob);
          const deliveredCount = job.sent.length;
          tasks.hub.update(task.id, { sentCount: deliveredCount, totalSegments: job.output.length });
          if (job.taskId && tasks.hub.tasks.has(job.taskId)) {
            const parent = tasks.hub.tasks.get(job.taskId);
            parent.totalSegments = job.output.length;
            if (item.url) {
              const step = (parent.steps || []).find(s => s.artifact?.url === item.url);
              tasks.hub.recordStepDelivery(job.taskId, step?.id || '', item.url);
            } else {
              parent.sentCount = deliveredCount;
              tasks.hub.changed();
            }
          }
        },
      }); } catch (error) { tasks.hub.update(task.id, { status: 'failed', error: error.message }); throw error; }
      finally { tasks.hub.update(task.id, { status: job.status === 'done' ? 'done' : 'failed', sentCount: job.sent.length, totalSegments: job.output.length, error: job.status === 'done' ? '' : (job.error || '发送未全部完成，请在 QQ 消息管理中核对。') }); }
    })());
  }
  async function complete(body) {
    const job = state.jobs.find(j => j.id === body.id);
    // A lost HTTP response may be retried; completed or expired jobs must never send twice.
    if (!job || job.id !== run.current || job.status !== 'working') return;
    if (job.operation === 'agent-test' && !body.error) {
      const verified = new Set((job.agent?.runs || []).filter(r => r.status === 'done').map(r => r.tool));
      if (['tavern_search', 'tavern_image', 'tavern_speech'].some(tool => !verified.has(tool))) body.error = body.toolWarning || '自检未完成全部三项工具，请查看执行记录。';
    }
    if (job.binding.source !== 'agy') runtime.releaseWorker?.();
    await trackMutator(completeReply(job, body, run, {
      append, persist, send,
      prepareOutput(output) {
        if (!Array.isArray(output) || output.length > 40) throw Error('执行端结果格式无效。');
        return output.flatMap(item => {
          if (item.type === 'text') return (job.binding.split ? splitText(String(item.text), job.binding.segmentLength) : [String(item.text)]).map(text => ({ type: 'text', text }));
          if (!['image', 'audio'].includes(item.type)) throw Error('执行端返回未知媒体。');
          mediaPath(item.url); return [{ type: item.type, url: item.url }];
        });
      },
    }));
  }
  function buildPolicyCandidateChecker(kind) {
    return async (candidate, { hasImages = false } = {}) => {
      const src = String(candidate?.source || '');
      if (hasImages && src === 'deepseek') {
        return { available: false, reasonCode: 'image_unsupported', reason: 'DeepSeek 对话模型暂不支持图片消息。' };
      }
      if (src === 'agy') {
        if (kind === 'group' && agy.quota.config.groupEnabled === false) {
          return { available: false, reasonCode: 'quota_exceeded', reason: '当前已关闭 QQ 群聊的 AGY 额度通道。' };
        }
        await agy.quota.refresh().catch(() => {});
        const verdict = agy.quota.evaluate(candidate.model || agy.quota.config.defaultModel);
        if (!verdict.allowed) {
          return { available: false, reasonCode: 'quota_exceeded', reason: verdict.summary };
        }
        return { available: true };
      }
      if (src === 'custom') {
        if (kind === 'group') {
          const gate = await modelsRoutes.isCodexGroupAllowed();
          if (!gate.allowed) return { available: false, reasonCode: 'quota_exceeded', reason: gate.reason };
        } else {
          const snap = modelsRoutes.snapshotCodexQuota?.();
          if (snap?.codex?.tripped) return { available: false, reasonCode: 'quota_exceeded', reason: snap.codex.summary };
        }
        return { available: true };
      }
      if (src === 'deepseek') {
        if (!modelsRoutes.hasDeepSeekKey?.()) {
          return { available: false, reasonCode: 'unavailable', reason: '尚未配置 DeepSeek API Key。' };
        }
        return { available: true };
      }
      return { available: true };
    };
  }
  let agyPumping = false;
  async function pumpAgyQueue() {
    if (agyPumping || lifetime.signal.aborted || run.current || run.manual) return;
    const head = queueHead(state.jobs);
    if (!head || head.status !== 'queued') return;
    if (head.operation && head.operation !== 'compact') return;
    const dispatch = resolveQueueDispatch(head);
    if (dispatch.target !== 'agy') return;
    const preferences = replyPreferences();
    const isLocalCompact = head.operation === 'compact';
    if (!isLocalCompact && !canEnqueue(preferences)) return;
    const activeAccount = bot.account || committedReplyPreferences().account;
    const claimed = claimNext(state.jobs, run, {
      enabled: canEnqueue(preferences),
      online: bot.online,
      account: activeAccount,
      bindings: state.bindings,
      resolveBinding: () => dispatch.effective,
      isEnabled: binding => dispatch.effective?.source === 'agy' && sessionPreference(preferences, binding),
    });
    if (!claimed) {
      if (head.status !== 'queued') await persist().catch(() => {});
      return;
    }
    if (!dispatch.policyDecision && claimed.policyResolved) delete claimed.policyResolved;
    agyPumping = true;
    await persist();
    const isCompactCommand = !isLocalCompact && !claimed.imageCount && isCompactionCommand(claimed.rawText || '');
    const task = tasks.hub.create({
      kind: isLocalCompact || isCompactCommand ? 'compact' : 'text',
      channel: 'qq',
      label: `${claimed.binding.label} · AGY`,
      phase: isLocalCompact || isCompactCommand ? 'AGY 压缩上下文' : 'AGY 生成回复',
      scope: claimed.binding.id,
    });
    claimed.taskId = task.id;
    try {
      if (isLocalCompact || isCompactCommand) {
        const hist = buildQQCompactionHistory(claimed);
        const compaction = await agy.compactSession({
          sessionKey: `qq:${claimed.account}:${claimed.binding.id}`,
          modelId: claimed.binding.model || undefined,
          effort: claimed.binding.effort || 'auto',
          characterFile: claimed.binding.character,
          scope: JSON.stringify(['qq', claimed.account, claimed.binding.id]),
          contextK: claimed.binding.contextK || (claimed.kind === 'group' ? 64 : 256),
          channel: 'qq',
          kind: claimed.kind,
          history: hist.text,
          historyTotal: hist.total,
          historyIncluded: hist.included,
          force: true,
          signal: lifetime.signal,
        });
        tasks.hub.update(task.id, { status: 'done', phase: '压缩完成' });
        if (isLocalCompact) {
          await complete({ id: claimed.id, compaction });
        } else {
          await complete({ id: claimed.id, compaction, output: [{ type: 'text', text: formatCompactionResult(compaction) }] });
        }
        return;
      }
      if (claimed.imageCount) {
        await prepareInputImages(claimed);
        persistDeferred();
      }
      const images = loadQQJobImages(claimed.inputMedia);
      let resolvedModel = claimed.policyResolved?.model || claimed.binding.model || undefined;
      let resolvedEffort = claimed.policyResolved?.effort || claimed.binding.effort || 'auto';
      let switchReason = claimed.policyResolved?.switchReason || '';
      const currentBinding = state.bindings.find(b => b.id === claimed.binding.id) || claimed.binding;
      const effectiveBase = resolveEffectiveBinding(currentBinding);
      const bindingPolicy = normalizeBindingPolicy(currentBinding?.policy);
      const hasValidPolicyDecision = isPolicyDecisionValid(claimed, currentBinding, effectiveBase);
      if (!hasValidPolicyDecision && claimed.policyResolved) delete claimed.policyResolved;
      if (bindingPolicy.enabled && !hasValidPolicyDecision) {
        const decision = await resolvePolicyModel({
          binding: currentBinding,
          effectiveDefault: { source: 'agy', model: resolvedModel || agy.quota.config.defaultModel, effort: resolvedEffort },
          hasImages: Boolean(claimed.imageCount || images.length),
          userText: claimed.rawText || claimed.text || '',
          checkCandidate: buildPolicyCandidateChecker(claimed.kind),
        });
        if (!decision.allowed) {
          tasks.hub.update(task.id, { status: 'failed', error: decision.pauseReason });
          claimed.status = 'held';
          claimed.error = decision.pauseReason;
          run.current = null;
          await persist();
          return;
        }
        const fp = bindingPolicyFingerprint(currentBinding, effectiveBase);
        if (decision.source !== 'agy') {
          claimed.binding = { ...claimed.binding, source: decision.source, model: decision.model, effort: decision.effort };
          claimed.policyResolved = { source: decision.source, model: decision.model, effort: decision.effort, switchReason: decision.switchReason, fingerprint: fp };
          claimed.status = 'queued';
          run.current = null;
          tasks.hub.update(task.id, {
            status: 'done',
            phase: '按策略切换至其他通道',
            model: { source: decision.source, modelId: decision.model, effort: decision.effort, switchReason: decision.switchReason },
          });
          await persist();
          if (!workerReady() || !bot.online) void prepareTransport({ forceWorker: true });
          return;
        }
        claimed.policyResolved = { source: 'agy', model: decision.model || resolvedModel, effort: decision.effort || resolvedEffort, switchReason: decision.switchReason || '', fingerprint: fp };
        resolvedModel = decision.model || resolvedModel;
        resolvedEffort = decision.effort || resolvedEffort;
        switchReason = decision.switchReason || '';
      }
      tasks.hub.update(task.id, {
        model: {
          source: 'agy',
          modelId: resolvedModel || agy.quota.config.defaultModel,
          effort: resolvedEffort,
          ...(switchReason ? { switchReason } : {}),
        },
      });
      const historyText = buildQQHistoryText(claimed);
      const accountId = String(claimed.account || bot.account || 'unknown');
      const turn = await conversationService.executeTurn({
        requestId: `qq-${claimed.id}`,
        scope: {
          channel: 'qq',
          accountId,
          conversationId: claimed.binding.id,
          roleId: claimed.binding.character || undefined,
          ...(claimed.sender ? { actorId: String(claimed.sender) } : {}),
        },
        providerId: 'agy-qq',
        modelId: resolvedModel,
        effort: resolvedEffort,
        characterId: claimed.binding.character || undefined,
        userText: claimed.text || (images.length ? '用户发送了图片，请查看并自然回复。' : ''),
        historyText,
        images,
        webSearch: claimed.binding.webSearch === true,
        allowOwnerMemory: false,
        contextK: claimed.binding.contextK || (claimed.kind === 'group' ? 64 : 256),
        kind: claimed.kind,
        metadata: {
          sessionKey: `qq:${accountId}:${claimed.binding.id}`,
          diskScope: JSON.stringify(['qq', accountId, claimed.binding.id]),
          speaker: claimed.nickname ? { id: claimed.sender, name: claimed.nickname } : null,
          resolveToolContext: () => resolveQQToolContext(claimed),
        },
        signal: lifetime.signal,
      });
      tasks.hub.update(task.id, { status: 'done', phase: '生成完成' });
      await complete({ id: claimed.id, output: turn.output });
    } catch (error) {
      tasks.hub.update(task.id, { status: 'failed', error: error.message });
      if (error.fused) serviceError = error.message;
      await complete({ id: claimed.id, output: [], error: error.message });
    } finally {
      agyPumping = false;
      setImmediate(() => { void pumpAgyQueue(); });
    }
  }
  function snapshot() {
    const head = queueHead(state.jobs), recent = new Set(state.jobs.slice(-20).map(j => j.id));
    const preferences = replyPreferences();
    const blocked = head && ['held', 'review'].includes(head.status) ? head.id : null;
    const replyStatus = !preferences.enabled ? 'paused' : !bot.online ? 'offline' : (!workerReady() && needsWorker(preferences)) ? 'worker' : blocked ? 'review' : 'ready';
    return {
      serverId, sequence: ++sequence, preferenceAccount: preferences.account, revision: preferences.revision, enabled: preferences.enabled, replyStatus,
      bindings: state.bindings.map(binding => ({
        ...binding,
        enabled: sessionPreference(preferences, binding),
        needsConfirmation: binding.enabled && !Object.hasOwn(preferences.sessions, sessionKey(preferences.account, binding.kind, binding.target)),
        policyProviders: listPolicyProviders(binding, resolveEffectiveBinding(binding)),
      })), characters: characters(), backend: {
        mode: backend.mode,
        provider: backend.provider,
        transport: backend.transport,
        onebotUrl: backend.onebotUrl,
        webuiUrl: backend.launcher?.webuiUrl || '',
      },
      mutedGroups: [...mutedGroups.entries()].filter(([, until]) => until > now()).map(([groupId, until]) => ({ groupId, until })),
      agyQuota: agy.quota.snapshot(),
      adapterRunning: alive('qq-adapter'), online: bot.online, account: bot.account,
      workerReady: workerReady(), preparing: Boolean(preparation), error: stateStore.error || journal.error || serviceError || bot.error,
      queue: { waiting: state.jobs.filter(j => j.status === 'queued').length, active: run.current, blocked },
      jobs: state.jobs.filter(j => pendingStatuses.includes(j.status) || recent.has(j.id)).map(job => ({
        id: job.id, label: job.binding.label, status: job.status, created: job.created, error: job.error,
        uncertain: job.id === blocked && job.inFlight === job.sent.length && job.account === preferences.account,
        ...(job.id === blocked && job.account === preferences.account && !job.operation && job.output[job.sent.length] && {
          delivery: { revision: job.deliveryRevision || 'initial', index: job.sent.length, type: job.output[job.sent.length].type },
        }),
        canResume: job.id === blocked && !job.output.length && !job.operation && !job.sent.length && job.inFlight === undefined,
        sent: job.sent.length, total: job.output.length, operation: job.operation, compaction: job.compaction, toolWarning: job.toolWarning,
        diagnosticMedia: job.operation === 'agent-test' ? job.output.filter(item => ['image', 'audio'].includes(item.type)) : undefined,
        toolRuns: job.agent?.runs?.map(({ tool, status, phase, started, finished, error, result }) => ({
          tool, status, phase, started, finished, error,
          sources: tool === 'tavern_search' && status === 'done'
            ? result?.sources?.slice(0, 6).map(({ title, url }) => ({ title, url }))
            : undefined,
        })),
      })),
    };
  }
  function ensureWorker() {
    return workerPreparation ??= Promise.resolve()
      .then(() => prepareWorker(state.bindings, lifetime.signal))
      .finally(() => { workerPreparation = null; });
  }
  function prepareTransport({ forceWorker = false } = {}) {
    if (lifetime.signal.aborted) return;
    return preparation ??= Promise.resolve().then(async () => {
      lifetime.signal.throwIfAborted();
      serviceError = '';
      retryPrepareAt = now() + 15000;
      prepareAdapter(backendToken, backend);
      bot.connect();
      // Only spin up the secondary SillyTavern + headless Edge worker when explicitly requested or an enabled non-AGY binding needs it (fixes P04).
      if (forceWorker || needsWorker(replyPreferences())) {
        await ensureWorker();
      }
    }).catch(error => { if (!lifetime.signal.aborted) serviceError = error.message; })
      .finally(() => { preparation = null; });
  }
  function prepare() {
    return prepareTransport({ forceWorker: true });
  }
  function json(res, status, value) {
    // A late reply must drain normally without reopening a keep-alive wait during shutdown.
    if (lifetime.signal.aborted) res.shouldKeepAlive = false;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  }
  async function bodyJson(req, limit = 200000) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw Object.assign(Error('请求太大。'), { statusCode: 413 });
      chunks.push(chunk);
    }
    return size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  }
  function responseSignal(res) {
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    return AbortSignal.any([controller.signal, lifetime.signal]);
  }
  const buildDirs = ['qq', 'agy', 'agent', 'config', 'drawing', 'search', 'tasks', 'workspace', 'gateway', 'voice']
    .map(dir => path.join(root, 'tavern-kit', dir)).concat(path.join(root, 'extensions/courtyard-workspace'));
  function computeBuildId() {
    const hash = createHash('sha256');
    for (const dir of buildDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const file of fs.readdirSync(dir).filter(f => /\.(?:m?js|css|py)$/.test(f)).sort()) {
        const stat = fs.statSync(path.join(dir, file), { throwIfNoEntry: false });
        if (stat) hash.update([path.basename(dir), file, stat.size, stat.mtimeMs].join(':'));
      }
    }
    return hash.digest('hex').slice(0, 24);
  }
  const bootBuildId = computeBuildId();
  const buildInfo = () => {
    const diskBuildId = computeBuildId();
    return { buildId: bootBuildId, diskBuildId, staleDisk: bootBuildId !== diskBuildId };
  };
  const server = http.createServer(async (req, res) => {
    try {
      if (!['127.0.0.1', 'localhost'].some(host => req.headers.host === `${host}:${req.socket.localPort}`)) return json(res, 403, { error: '仅允许本机访问。' });
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { status: 'ok', ...buildInfo() });
      if (req.method === 'GET' && url.pathname === '/api/config') {
        return json(res, 200, {
          version: '6.0.0-beta.4',
          endpoints: { ...ENDPOINTS, bridgePort: req.socket.localPort || port, webPort },
          modules: {
            comfyui: fs.existsSync(resolvedPaths.comfyDir),
            voice: fs.existsSync(resolvedPaths.voiceEnvDir),
            agy: Boolean(agy),
            qq: true,
          },
          customDataDir: Boolean(resolvedPaths.customDataDir),
        });
      }
      const origin = req.headers.origin;
      const MEDIA_QUERY_TOKEN_PATHS = [
        '/api/drawing/draft',
        '/api/drawing/preview',
        '/api/drawing/references/file',
        '/api/drawing/references/preview',
        '/api/library/file',
        '/api/history/image',
        '/api/drawing/k2/thumb',
        '/api/drawing/loras/thumb',
        '/api/voice/profiles/audio',
      ];
      if (req.method === 'GET' && MEDIA_QUERY_TOKEN_PATHS.includes(url.pathname)) {
        let referrer = '';
        if (req.headers.referer) {
          try { referrer = new URL(req.headers.referer).origin; } catch { referrer = ''; }
        }
        const effectiveOrigin = origin || referrer;
        if (!origins.has(effectiveOrigin)) return json(res, 403, { error: '请从本机酒馆查看素材。' });
        res.setHeader('Access-Control-Allow-Origin', effectiveOrigin);
        res.setHeader('Vary', 'Origin');
        if (!hasValidBridgeToken(req, url, true)) return json(res, 401, { error: '缺少或无效的本机工作台鉴权令牌。' });
        if (url.pathname === '/api/voice/profiles/audio') {
          if (!webOrigins.has(effectiveOrigin)) return json(res, 403, { error: '请在主站试听音色。' });
          if (modelsRoutes.handleAudioStream(req, res, url)) return;
        }
        if (url.pathname === '/api/drawing/draft') {
          if (!webOrigins.has(effectiveOrigin)) return json(res, 403, { error: '请在主站查看草稿。' });
          const png = await drawing.draft(url.searchParams.get('id'));
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          return res.end(png);
        }
        if (['/api/drawing/preview', '/api/drawing/references/file', '/api/drawing/references/preview'].includes(url.pathname)) {
          if (!webOrigins.has(effectiveOrigin)) return json(res, 403, { error: '请在主站查看绘图参考或预览。' });
          if (await drawingRoutes.handle(req, res, url, {})) return;
        }
        if (drawingRoutes.handleThumb(res, url)) return;
        if (url.pathname === '/api/history/image') {
          const id = url.searchParams.get('id'), { account } = replyPreferences();
          const media = state.bindings.some(binding => binding.id === id) && await readQQHistoryImage(data, account, id, url.searchParams.get('file'));
          if (!media) return json(res, 404, { error: '找不到这张 QQ 图片。' });
          res.writeHead(200, { 'Content-Type': media.mime, 'Content-Length': media.image.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          return res.end(media.image);
        }
        await workspace.media(req, res, url); return;
      }
      if (!origins.has(origin)) return json(res, 403, { error: '请从酒馆 QQ 页面操作。' });
      res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Methods', 'GET, POST'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, MCP-Protocol-Version, Mcp-Session-Id, X-Tavern-Token'); res.writeHead(204); return res.end(); }
      const allowQueryToken = req.method === 'GET' && url.pathname === '/api/events';
      if (!hasValidBridgeToken(req, url, allowQueryToken)) return json(res, 401, { error: '缺少或无效的本机工作台鉴权令牌。' });
      if (req.method === 'POST' && !req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '请求格式无效。' });
      const isReferenceUpload = url.pathname === '/api/drawing/references/local' && webOrigins.has(origin);
      const isVoiceUpload = url.pathname === '/api/voice/profiles/add' && webOrigins.has(origin);
      const isDocsUpload = url.pathname === '/api/docs/upload' && webOrigins.has(origin);
      const bodyLimit = isReferenceUpload
        ? referenceBodyLimit
        : isVoiceUpload
          ? 22 * 1024 * 1024
          : isDocsUpload
            ? 3 * 1024 * 1024
            : ['/api/agy/chat', '/api/agy/drawing'].includes(url.pathname) && webOrigins.has(origin)
              ? 18 * 1024 * 1024
              : undefined;
      const body = req.method === 'POST' ? await bodyJson(req, bodyLimit) : {};
      if (lifetime.signal.aborted) return json(res, 503, { error: '酒馆正在停止。' });
      if (url.pathname === '/api/cleanup') {
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请在网页酒馆管理空间。' });
        if (req.method === 'GET') return json(res, 200, await cleanup.scan());
        if (req.method === 'POST') return json(res, 200, await cleanup.remove(body.ids));
      }
      if (url.pathname.startsWith('/api/drawing/')) {
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请在网页酒馆操作绘图工作台。' });
        if (req.method === 'GET' && url.pathname === '/api/drawing/health') {
          const online = await localServiceOnline(ENDPOINTS.comfyUrl + '/queue');
          return json(res, 200, { online });
        }
        if (await drawingRoutes.handle(req, res, url, body)) return;
      }
      if (await agentRoutes.handle(req, res, url, body, origin)) return;
      if (url.pathname === '/api/diagnostics/check' && req.method === 'POST') {
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请从本机酒馆执行只读诊断。' });
        const symptom = String(body?.symptom || 'all');
        const result = await runReadOnlyDiagnostics({
          symptom,
          context: body || {},
          probes: {
            getGpuSnapshot: () => resourceManager?.snapshot?.() || null,
            probeVoice: async () => {
              const [online, disk] = await Promise.all([
                localServiceOnline(ENDPOINTS.voiceUrl + '/health'),
                Promise.resolve(modelsRoutes.probeVoiceReadiness()),
              ]);
              return { online, envExists: disk.envExists, weightsReady: disk.weightsReady, referenceReady: disk.referenceReady };
            },
            probeDrawing: async () => {
              const [online, disk] = await Promise.all([
                localServiceOnline(ENDPOINTS.comfyUrl + '/system_stats'),
                Promise.resolve(modelsRoutes.probeDrawingReadiness()),
              ]);
              return { online, readyGroups: disk.readyGroups, totalGroups: disk.totalGroups, missingSummary: disk.missingSummary };
            },
            probeQQ: async ctx => {
              const preferences = replyPreferences();
              const head = queueHead(state.jobs);
              const targetJob = (ctx?.jobId ? state.jobs.find(j => j.id === ctx.jobId) : null) || head;
              const blocked = head && ['held', 'review'].includes(head.status) ? head.id : null;
              return {
                online: bot.online,
                job: targetJob ? {
                  status: targetJob.status,
                  uncertain: targetJob.id === blocked && targetJob.inFlight === targetJob.sent.length && targetJob.account === preferences.account,
                  error: targetJob.error || '',
                } : null,
              };
            },
            probeChat: async () => {
              const agySnap = agy.quota.snapshot();
              const codexSnap = modelsRoutes.snapshotCodexQuota?.();
              return {
                agyTripped: Boolean(agySnap?.gemini?.tripped || agySnap?.thirdParty?.tripped),
                agySummary: agySnap?.gemini?.tripped ? agySnap.gemini.summary : (agySnap?.thirdParty?.summary || ''),
                codexTripped: Boolean(codexSnap?.codex?.tripped),
                codexSummary: codexSnap?.codex?.summary || '',
              };
            },
          },
        });
        return json(res, 200, result);
      }
      if (url.pathname.startsWith('/api/docs/')) {
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请在网页酒馆管理与查询本地资料。' });
        if (url.pathname === '/api/docs/collections' && req.method === 'GET') return json(res, 200, { collections: localDocs.listCollections() });
        if (url.pathname === '/api/docs/collections' && req.method === 'POST') return json(res, 200, { collection: localDocs.upsertCollection(body) });
        if (url.pathname === '/api/docs/collections/delete' && req.method === 'POST') return json(res, 200, localDocs.removeCollection(body?.id));
        if (url.pathname === '/api/docs/upload' && req.method === 'POST') return json(res, 200, { document: localDocs.upsertDocument(body) });
        if (url.pathname === '/api/docs/delete' && req.method === 'POST') return json(res, 200, localDocs.removeDocument(body?.id));
        if (url.pathname === '/api/docs/document' && req.method === 'GET') return json(res, 200, localDocs.getDocument(url.searchParams.get('id')));
        if (url.pathname === '/api/docs/query' && req.method === 'POST') return json(res, 200, localDocs.query({ ...body, channel: 'web' }));
      }
      if (url.pathname === '/api/chat/branch' && req.method === 'POST') {
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请在网页酒馆创建聊天分支。' });
        const characterFolder = String(body?.characterFolder || '').trim();
        const chatFile = String(body?.chatFile || '').trim();
        const result = await tavernAdapter.createChatBranch({
          characterFolder,
          chatFile: chatFile.endsWith('.jsonl') ? chatFile : `${chatFile}.jsonl`,
          messageIndex: body?.messageIndex,
          branchName: body?.branchName || '',
        });
        return json(res, 200, { ok: true, ...result });
      }
      if (url.pathname === '/api/services/ensure' && req.method === 'POST') {
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请从本机酒馆唤醒本地服务。' });
        const serviceId = String(body?.serviceId || '').trim();
        if (!['comfyui', 'voice'].includes(serviceId)) return json(res, 400, { error: '仅支持按需唤醒 comfyui 或 voice 服务。' });
        const timeoutMs = Math.min(180000, Math.max(5000, Number(body?.timeoutMs) || 90000));
        const ensured = await ensureEngine(serviceId, { signal: responseSignal(res), timeoutMs });
        return json(res, ensured?.ok === false ? 503 : 200, ensured);
      }
      if (url.pathname === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        const removeStream = eventBus.addStream(res);
        const isWeb = webOrigins.has(origin);
        if (isWeb) {
          webStreams.add(res);
          if (pageCloseTimer) { clearTimeout(pageCloseTimer); pageCloseTimer = null; }
        }
        const lastEventId = req.headers['last-event-id'];
        const replay = eventBus.replaySince(lastEventId);
        const snapId = `${serverId}:${eventBus.seq}`;
        if (replay.resyncRequired) {
          res.write(`id: ${snapId}\nevent: resync\ndata: ${JSON.stringify({ reason: replay.reason, instanceId: serverId, seq: eventBus.seq, topics: ['qq', 'tasks', 'media', 'drawing', 'drawing-compare', 'agy-quota', 'codex-quota', 'model-download'] })}\n\n`);
        }
        const latestDraw = drawing.latest();
        const latestCompare = drawingComparison.latest?.();
        const dlSnap = modelsRoutes.snapshotDownload?.();
        const codexSnap = modelsRoutes.snapshotCodexQuota?.();
        const frames = [
          `id: ${snapId}\nevent: qq\ndata: ${JSON.stringify(snapshot())}\n\n`,
          `id: ${snapId}\nevent: tasks\ndata: ${JSON.stringify(tasks.hub.snapshot())}\n\n`,
          `id: ${snapId}\nevent: media\ndata: ${JSON.stringify({ keys: workspace.removedKeys() })}\n\n`,
          `id: ${snapId}\nevent: agy-quota\ndata: ${JSON.stringify(agy.quota.snapshot())}\n\n`,
        ];
        if (codexSnap) frames.push(`id: ${snapId}\nevent: codex-quota\ndata: ${JSON.stringify(codexSnap)}\n\n`);
        if (latestDraw) frames.push(`id: ${snapId}\nevent: drawing\ndata: ${JSON.stringify(latestDraw)}\n\n`);
        if (latestCompare) frames.push(`id: ${snapId}\nevent: drawing-compare\ndata: ${JSON.stringify(latestCompare)}\n\n`);
        if (dlSnap && dlSnap.status !== 'idle') frames.push(`id: ${snapId}\nevent: model-download\ndata: ${JSON.stringify(dlSnap)}\n\n`);
        res.write(frames.join(''));
        if (!replay.resyncRequired) {
          for (const missed of replay.events) {
            if (!['qq', 'tasks', 'media', 'agy-quota', 'codex-quota'].includes(missed.topic)
                && !(latestCompare && missed.topic === 'drawing-compare')) {
              res.write(`id: ${missed.instanceId}:${missed.seq}\nevent: ${missed.topic}\ndata: ${JSON.stringify(missed.payload)}\n\n`);
            }
          }
        }
        req.on('close', () => {
          removeStream();
          if (isWeb) {
            webStreams.delete(res);
            if (webStreams.size === 0 && pageCloseUnloadMs > 0 && !lifetime.signal.aborted) {
              if (pageCloseTimer) clearTimeout(pageCloseTimer);
              pageCloseTimer = setTimeout(() => {
                pageCloseTimer = null;
                if (webStreams.size === 0 && !lifetime.signal.aborted) {
                  void drawing.unloadIfIdle({ unloadVoice: true });
                }
              }, pageCloseUnloadMs);
              pageCloseTimer.unref();
            }
          }
        });
        return;
      }
      if (await tasks.handle(req, res, url, body)) return;
      if (await workspace.handle(req, res, url, body)) return;
      if (url.pathname.startsWith('/api/agy/')) {
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请在网页酒馆操作反重力通道。' });
        if (url.pathname === '/api/agy/login' && req.method === 'POST') {
          if (await modelsRoutes.handle(req, res, url, body)) return;
        }
        if (await agy.handleHttp(req, res, url, body, { signal: responseSignal(res) })) return;
      }
      if (['/api/codex/', '/api/deepseek/', '/api/models/', '/api/voice/'].some(prefix => url.pathname.startsWith(prefix))) {
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请在网页酒馆管理通道与模型。' });
        if (await modelsRoutes.handle(req, res, url, body)) return;
      }
      if (url.pathname === '/api/search/status' && req.method === 'GET') return json(res, 200, { ...search.status, extensionPath: path.join(base, '../search/chrome-extension') });
      if (url.pathname === '/api/search' && req.method === 'POST') {
        const controller = new AbortController();
        res.on('close', () => { if (!res.writableEnded) controller.abort(); });
        if (origin === workerOrigin) {
          const active = state.jobs.find(j => j.id === run.current && j.status === 'working');
          const currentBinding = active && state.bindings.find(b => b.id === active.binding.id);
          if (!active?.binding.webSearch || !currentBinding?.webSearch || body.requiresLogin) throw Error('当前 QQ 会话未授权此搜索。');
          return json(res, 200, await search.search({ ...body, provider: 'exa', fallbackToChrome: false, allowChrome: false }, controller.signal));
        }
        const fallbackToChrome = body?.fallbackToChrome ?? (body?.provider !== 'exa');
        return json(res, 200, await search.search({ ...body, fallbackToChrome }, controller.signal));
      }
      if (url.pathname.startsWith('/worker/')) {
        if (origin !== workerOrigin) return json(res, 403, { error: '执行端来源无效。' });
        workerSeen = now();
        if (url.pathname === '/worker/next' && req.method === 'POST') {
          const head = queueHead(state.jobs), oldStatus = head?.status;
          const dispatch = resolveQueueDispatch(head);
          if (head?.status === 'queued' && dispatch.target === 'agy' && (!head.operation || head.operation === 'compact')) {
            void pumpAgyQueue();
            return json(res, 200, { job: null });
          }
          const preferences = replyPreferences();
          const job = claimNext(state.jobs, run, {
            enabled: canReply(preferences),
            online: bot.online,
            account: bot.account,
            bindings: state.bindings,
            resolveBinding: () => dispatch.effective,
            isEnabled: binding => dispatch.effective?.source !== 'agy' && sessionPreference(preferences, binding),
          });
          if (job && !dispatch.policyDecision && job.policyResolved) delete job.policyResolved;
          if (job || head?.status !== oldStatus) await persist();
          if (!job) return json(res, 200, { job: null });
          if (!job.operation) {
            const currentBinding = state.bindings.find(b => b.id === job.binding?.id) || job.binding;
            const effectiveBase = resolveEffectiveBinding(currentBinding);
            const hasValidPolicyDecision = isPolicyDecisionValid(job, currentBinding, effectiveBase);
            if (!hasValidPolicyDecision && job.policyResolved) delete job.policyResolved;
            if (!hasValidPolicyDecision && normalizeBindingPolicy(currentBinding?.policy).enabled) {
              if (job.imageCount) {
                await prepareInputImages(job);
                await persist();
              }
              const decision = await resolvePolicyModel({
                binding: currentBinding,
                effectiveDefault: effectiveBase,
                hasImages: Boolean(job.imageCount || job.inputMedia?.length),
                userText: job.rawText || job.text || '',
                checkCandidate: buildPolicyCandidateChecker(job.kind),
              });
              if (!decision.allowed) {
                job.status = 'held'; job.error = decision.pauseReason; run.current = null; await persist();
                return json(res, 200, { job: null });
              }
              const fp = bindingPolicyFingerprint(currentBinding, effectiveBase);
              if (decision.source === 'agy') {
                job.binding = { ...job.binding, source: 'agy', model: decision.model, effort: decision.effort };
                job.policyResolved = { source: 'agy', model: decision.model, effort: decision.effort, switchReason: decision.switchReason, fingerprint: fp };
                job.status = 'queued'; run.current = null; await persist();
                void pumpAgyQueue();
                return json(res, 200, { job: null });
              }
              job.binding = { ...job.binding, source: decision.source, model: decision.model, effort: decision.effort };
              job.policyResolved = { source: decision.source, model: decision.model, effort: decision.effort, switchReason: decision.switchReason, fingerprint: fp };
              await persist();
            }
          }
          if (job.binding?.source === 'custom' && job.kind === 'group') {
            const codexGate = await modelsRoutes.isCodexGroupAllowed();
            if (!codexGate.allowed) {
              job.status = 'held'; job.error = codexGate.reason; run.current = null; await persist();
              return json(res, 200, { job: null });
            }
          }
          try { runtime.authorizeWorker?.(job.binding); }
          catch (error) {
            job.status = 'held'; job.error = error.message; run.current = null; await persist();
            return json(res, 200, { job: null });
          }
          if (job.imageCount) {
            await prepareInputImages(job);
            await persist();
            if (job.id !== run.current || job.status !== 'working') return json(res, 200, { job: null });
          }
          const manual = history(job.binding.id, job.account).filter(m => m.role === 'manual');
          return json(res, 200, { job: { ...job, manual } });
        }
        if (url.pathname === '/worker/heartbeat' && req.method === 'POST') return json(res, 200, { ok: true });
        if (url.pathname === '/worker/complete' && req.method === 'POST') { await complete(body); return json(res, 200, { ok: true }); }
        return json(res, 404, { error: '执行端接口不存在。' });
      }
      if (url.pathname === '/api/desktop' && webOrigins.has(origin)) {
        const run = process.env.TAVERN_RUN_ID;
        if (req.method === 'POST') {
          if (!run || body.action !== 'focus') throw Error('未找到桌面主窗口。');
          fs.writeFileSync(path.join(resolvedPaths.logsDir, 'focus-' + run), '');
          return json(res, 200, { ok: true });
        }
        const exit = path.join(resolvedPaths.logsDir, 'last-exit.json');
        const last = fs.existsSync(exit) ? JSON.parse(fs.readFileSync(exit, 'utf8')) : null;
        const [drawingOnline, voiceOnline] = await Promise.all([ENDPOINTS.comfyUrl + '/queue', ENDPOINTS.voiceUrl + '/health'].map(localServiceOnline));
        return json(res, 200, { drawingOnline, voiceOnline, managed: Boolean(run), main: Boolean(run && url.searchParams.get('main') === run),
          last: last ? { failed: Boolean(last.error || last.remaining?.length), pending: last.pending, drafts: last.drafts, durationMs: last.durationMs } : null,
          qq: bot.online ? '在线' : backend.mode === 'external' ? '外部 QQ 未连接，请检查程序和登录状态' : '离线' });
      }
      if (url.pathname === '/api/tray-status' && req.method === 'GET') {
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请从本机桌面端读取托盘状态。' });
        const preferences = replyPreferences();
        const agySnap = agy.quota.snapshot();
        const codexCfg = modelsRoutes.readCodexConfig?.() || {};
        return json(res, 200, {
          enabled: preferences.enabled,
          preferenceAccount: preferences.account,
          revision: preferences.revision,
          qqOnline: bot.online,
          agyManualFuse: Boolean(agySnap?.config?.manualFuse),
          codexManualFuse: Boolean(codexCfg?.manualFuse),
        });
      }
      if (url.pathname === '/api/state' && req.method === 'GET') return json(res, 200, snapshot());
      if (url.pathname === '/api/contacts' && req.method === 'GET') return json(res, 200, await contacts(url.searchParams.get('refresh') === '1'));
      if (url.pathname === '/api/connection' && req.method === 'GET') {
        return json(res, 200, await accountControl.request('/api/status'));
      }
      if (url.pathname === '/api/qrcode' && req.method === 'GET') return json(res, 200, await accountControl.request('/qrcode.png'));
      if (url.pathname === '/api/login' && req.method === 'POST') {
        if (!['qr', 'restore'].includes(body.method)) throw Error('登录方式无效。');
        return json(res, 200, await accountControl.request('/api/login', { method: body.method, refresh: true }));
      }
      if (url.pathname === '/api/prepare' && req.method === 'POST') { void prepare(); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/reload-worker' && req.method === 'POST') {
        if (run.current || run.manual || preparation || workerPreparation || state.jobs.some(j => j.status === 'sending')) throw Error('请等待当前任务完成后刷新执行端。');
        run.manual = true;
        try { workerSeen = -Infinity; await reloadWorker(state.bindings); return json(res, 200, { ok: true }); }
        finally { run.manual = false; }
      }
      if (url.pathname === '/api/enabled' && req.method === 'POST') {
        if (typeof body.enabled !== 'boolean') throw Error('请选择开启或暂停自动回复。');
        const immediatePause = maybeImmediatePause(body, { globalFalse: !body.enabled, allowOfflinePause: !body.enabled });
        await commitPreference({
          immediatePause,
          prepare: () => {
            const account = checkPreferenceWrite(body, !body.enabled);
            if (body.enabled && !hasEnabledBinding(committedReplyPreferences())) throw Error('请至少保存并允许一个会话自动回复。');
            return { replyPreferences: saveReplyPreference(state.replyPreferences, account, body.enabled) };
          },
        });
        const nextPrefs = replyPreferences();
        if (body.enabled) {
          const nextHead = queueHead(state.jobs);
          const nextDispatch = resolveQueueDispatch(nextHead);
          if (nextHead?.status === 'queued' && nextDispatch.target === 'agy') {
            void pumpAgyQueue();
          }
          if ((needsWorker(nextPrefs) && !workerReady()) || !bot.online || (nextHead?.status === 'queued' && nextDispatch.target === 'worker' && !workerReady())) {
            void prepareTransport({ forceWorker: nextHead?.status === 'queued' && nextDispatch.target === 'worker' });
          }
        }
        return json(res, 200, snapshot());
      }
      if (url.pathname === '/api/binding' && req.method === 'POST') {
        if (run.current) throw Error('请等待当前任务完成后修改会话。');
        const binding = validateBinding(body);
        const immediatePause = maybeImmediatePause(body, { binding });
        await commitPreference({
          immediatePause,
          prepare: () => {
            if (run.current) throw Error('请等待当前任务完成后修改会话。');
            const account = checkPreferenceWrite(body);
            const previous = state.bindings.find(b => b.id === binding.id);
            if (previous && previous.character !== binding.character) throw Error('已有会话的角色已固定，本版本不支持更换，以免混入旧记忆。');
            provisionBinding(binding);
            // Keep legacy enabled values as migration evidence. Account preferences own new writes.
            const configuration = { ...binding, enabled: previous?.enabled === true };
            // Prepare atomic invalidation of stale policyResolved on unstarted queued ordinary jobs (D1).
            // Never mutate live state.jobs before atomic rename succeeds so monitor/pumpAgyQueue cannot observe
            // half-applied state between deleting policyResolved and committing the new binding.
            const nextEffective = resolveEffectiveBinding(configuration);
            const staleJobIds = new Set();
            const candidateJobs = state.jobs.map(qJob => {
              if (qJob.status === 'queued' && !qJob.operation && qJob.binding?.id === binding.id
                  && !qJob.output?.length && !qJob.sent?.length && qJob.inFlight === undefined
                  && qJob.policyResolved && !isPolicyDecisionValid(qJob, configuration, nextEffective)) {
                staleJobIds.add(qJob.id);
                const { policyResolved: _dropped, ...rest } = qJob;
                return rest;
              }
              return qJob;
            });
            return {
              replyPreferences: saveReplyPreference(state.replyPreferences, account, undefined, binding),
              bindings: [...state.bindings.filter(b => b.id !== binding.id), configuration],
              jobs: staleJobIds.size ? candidateJobs : state.jobs,
              onCommitted: staleJobIds.size ? () => {
                for (const qJob of state.jobs) {
                  if (staleJobIds.has(qJob.id)) delete qJob.policyResolved;
                }
              } : null,
            };
          },
        });
        const nextHead = queueHead(state.jobs);
        const nextPrefs = replyPreferences();
        const nextDispatch = resolveQueueDispatch(nextHead);
        if (nextHead?.status === 'queued' && nextDispatch.target === 'agy') {
          void pumpAgyQueue();
        } else if (nextPrefs.enabled && (needsWorker(nextPrefs) || (nextHead?.status === 'queued' && nextDispatch.target === 'worker')) && !workerReady()) {
          void prepareTransport({ forceWorker: nextHead?.status === 'queued' && nextDispatch.target === 'worker' });
        }
        return json(res, 200, { id: binding.id, state: snapshot() });
      }
      if (url.pathname === '/api/context' && req.method === 'GET') {
        const binding = state.bindings.find(b => b.id === url.searchParams.get('id'));
        const activeAccount = bot.account || committedReplyPreferences().account;
        if (!binding || !activeAccount) throw Error('请先登录并选择已配置的会话。');
        const scope = JSON.stringify(['qq', activeAccount, binding.id]);
        return json(res, 200, { ...await contextInfo(binding, activeAccount), scope, memory: workspace.store.memory(scope) });
      }
      if (url.pathname === '/api/compact' && req.method === 'POST') {
        const binding = state.bindings.find(b => b.id === body.id);
        const activeAccount = bot.account || committedReplyPreferences().account;
        if (!binding || !activeAccount) throw Error('请先连接 QQ 并保存此会话。');
        const effective = resolveEffectiveBinding(binding);
        if (effective.source !== 'agy' && !workerReady()) throw Error('请先连接 QQ、准备执行端并保存此会话。');
        if (state.jobs.some(j => j.binding.id === binding.id && j.operation === 'compact' && pendingStatuses.includes(j.status))) throw Error('此会话已有压缩任务，请等待完成。');
        const job = { id: randomUUID(), binding: { ...binding, source: effective.source, model: effective.model, effort: effective.effort }, account: activeAccount, kind: binding.kind, target: binding.target, operation: 'compact', status: 'queued', created: Date.now(), output: [], sent: [] };
        state.jobs.push(job); state.jobs = trimJobs(state.jobs); await persist();
        if (effective.source === 'agy') void pumpAgyQueue();
        return json(res, 200, { ok: true, id: job.id });
      }
      if (url.pathname === '/api/regenerate' && req.method === 'POST') {
        const item = workspace.store.data.media.find(m => m.id === body.id && m.channel === 'qq');
        const binding = state.bindings.find(b => b.id === item?.origin?.bindingId);
        if (!item?.recipe || !binding || item.origin.account !== bot.account || !workerReady()) throw Error('请连接素材所属的 QQ 账号与执行端，并确认原会话仍然存在。');
        const job = { id: randomUUID(), binding: { ...binding }, account: bot.account, kind: binding.kind, target: binding.target, operation: 'regenerate', mediaType: item.type, recipe: item.recipe, rawText: '', status: 'queued', created: Date.now(), output: [], sent: [] };
        state.jobs.push(job); state.jobs = trimJobs(state.jobs); await persist();
        return json(res, 200, { ok: true, id: job.id });
      }
      if (url.pathname === '/api/skip' && req.method === 'POST') {
        const job = state.jobs.find(j => j.id === body.id);
        if (!job || !['queued', 'held', 'review', 'failed'].includes(job.status)) throw Error('只能跳过等待或需要核对的任务。');
        pendingImages.delete(job.id);
        job.status = 'skipped'; job.skippedAt = Date.now(); await persist(); return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/history' && req.method === 'GET') {
        const id = url.searchParams.get('id'); if (!state.bindings.some(b => b.id === id)) throw Error('会话不存在。');
        const { account } = replyPreferences();
        const page = historyPage(account ? history(id, account) : [], url.searchParams);
        if (account) await workspace.registerHistory(state.bindings.find(b => b.id === id), account, page.messages, page.start);
        return json(res, 200, { ...page, messages: workspace.visibleHistory(page.messages) });
      }
      if (url.pathname === '/api/manual' && req.method === 'POST') {
        const binding = state.bindings.find(b => b.id === body.id);
        if (!binding || !bot.online || !String(body.text || '').trim()) throw Error('请选择已连接的会话并填写消息。');
        if (run.current || run.manual || state.jobs.some(j => j.status === 'sending')) throw Error('请等待当前回复完成，再人工接管。');
        const pausedBinding = { ...binding, enabled: false };
        const account = await commitPreference({
          immediatePause: maybeImmediatePause(body, { binding: pausedBinding }),
          prepare: () => {
            if (run.current || run.manual || state.jobs.some(j => j.status === 'sending')) throw Error('请等待当前回复完成，再人工接管。');
            const verifiedAccount = checkPreferenceWrite(body);
            return {
              replyPreferences: saveReplyPreference(state.replyPreferences, verifiedAccount, undefined, pausedBinding),
              result: verifiedAccount,
            };
          },
        });
        const message = [{ type: 'text', data: { text: String(body.text).slice(0, 12000) } }];
        run.manual = true;
        try {
          if (!bot.online || bot.account !== account) throw Error('QQ 账号已变化，人工消息未发送。');
          const receipt = await bot.call(binding.kind === 'group' ? 'send_group_msg' : 'send_private_msg', { [binding.kind === 'group' ? 'group_id' : 'user_id']: Number(binding.target), message });
          confirmedMessageId(receipt);
          append({ binding, account, id: randomUUID() }, { role: 'manual', text: String(body.text).slice(0, 12000) });
        } finally { run.manual = false; }
        return json(res, 200, snapshot());
      }
      if (url.pathname === '/api/confirm-delivery' && req.method === 'POST') {
        const job = queueHead(state.jobs);
        if (!webOrigins.has(origin) || !job || body.id !== job.id || body.confirmed !== true || job.account !== bot.account
            || !bot.online || !['review','held'].includes(job.status) || job.inFlight !== job.sent.length || !job.output[job.inFlight]) {
          throw Error('请使用原账号核对当前未确认的消息。');
        }
        checkDelivery(job, body);
        job.sent.push({ index: job.inFlight, manual: true });
        delete job.inFlight;
        job.status = job.sent.length === job.output.length ? 'done' : 'held';
        job.error = job.status === 'held' ? '已确认这一段送达，剩余部分等待核对。' : '';
        await persist();
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/resume' && req.method === 'POST') {
        const job = queueHead(state.jobs);
        if (!job || job.id !== body.id || run.current || run.manual || !['held', 'review'].includes(job.status)
          || job.operation || job.output.length || job.sent.length || job.inFlight !== undefined) throw Error('只能继续尚未发送、没有结果的队首任务。');
        const preferences = replyPreferences();
        const binding = state.bindings.find(b => b.id === job.binding.id);
        if (!binding || !canEnqueue(preferences) || job.account !== preferences.account || !sessionPreference(preferences, binding)
          || ['kind','target','character'].some(k => binding[k] !== job.binding[k])) throw Error('请先确认原账号、角色与会话授权。');
        if (!job.created || Date.now() - job.created > 86400000) throw Error('原消息已超过 24 小时，请跳过并重新发起。');
        if (job.imageCount) {
          if (job.inputMedia?.length !== job.imageCount) throw Error('原图片不完整，请跳过并重新发送。');
          for (const item of job.inputMedia) mediaPath(item.url);
        }
        Object.assign(job, { binding: { ...binding, webSearch: Boolean((job.receivedWebSearch ?? job.binding.webSearch) && binding.webSearch) }, status: 'queued', error: '' });
        delete job.agent;
        delete job.policyResolved;
        await persist();
        const resumedDispatch = resolveQueueDispatch(job);
        if (resumedDispatch.target === 'agy') void pumpAgyQueue();
        else if (resumedDispatch.target === 'worker' && !workerReady()) void prepareTransport({ forceWorker: true });
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/resend' && req.method === 'POST') {
        const job = state.jobs.find(j => j.id === body.id);
        if (run.current || run.manual || state.jobs.some(j => j.status === 'sending')) throw Error('请等待当前任务完成后重发。');
        if (job && ['compact', 'regenerate', 'agent-test'].includes(job.operation)) throw Error('本机维护任务不向 QQ 发送消息。');
        if (!job || !job.output.length || !['held', 'review'].includes(job.status)) throw Error('没有可重新发送的结果。');
        if (job.sent.length >= job.output.length) throw Error('所有分段均已送达。');
        if (queueHead(state.jobs)?.id !== job.id) throw Error('请先处理队首任务，避免回复顺序改变。');
        checkDelivery(job, body);
        if (job.inFlight !== undefined && body.confirmed !== true) throw Error('请先核对 QQ 是否已收到；结果不明时重发可能重复。');
        const preferences = replyPreferences();
        if (job.account !== preferences.account || !(job.binding.source === 'agy' ? canEnqueue(preferences) : canReply(preferences)) || !sessionPreference(preferences, job.binding)) throw Error('请连接原账号和执行端，并确认已为此会话开启自动回复。');
        try { await send(job); } catch (error) { job.status = job.inFlight === undefined ? 'held' : 'review'; job.error = error.message; await persist(); throw error; }
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/shutdown' && req.method === 'POST') {
        if (!webOrigins.has(origin) || (process.env.TAVERN_RUN_ID && body.run !== process.env.TAVERN_RUN_ID)) throw Error('请从本次启动的主窗口退出。');
        const pending = state.jobs.filter(job => job.inFlight !== undefined).length;
        await stopServices();
        const drafts = drawing.drafts().length;
        const pendingWrites = stateStore.isDirty() ? 1 : 0;
        res.once('finish', () => {
          server.close();
          server.closeAllConnections?.();
        });
        json(res, 200, { ok: true, pending, drafts, pendingWrites });
        return;
      }
      return json(res, 404, { error: '接口不存在。' });
    } catch (error) {
      if (!res.destroyed && !res.writableEnded) {
        const cancelled = error?.name === 'AbortError' || error?.code === 'CANCELLED';
        const code = error?.code || (cancelled ? 'CANCELLED' : undefined);
        const status = error?.statusCode || (cancelled ? 499 : 400);
        json(res, status, {
          ok: false,
          error: error?.message || String(error),
          ...(code ? { code } : {}),
          ...(cancelled ? { cancelled: true } : {}),
          ...(error?.corruptedLines ? { corruptedLines: error.corruptedLines } : {}),
        });
      }
    }
  });
  const search = new SearchRouter(installSearch(server));
  const localDocs = createLocalDocsStore({
    file: workspaceFile ? path.join(path.dirname(workspaceFile), 'local-docs.json') : path.join(resolvedPaths.dataDir, 'local-docs.json'),
  });
  const references = createReferenceLibrary({ root, search, directory: path.join(resolvedPaths.dataDir, 'drawing-references') });
  const characterArchive = createCharacterArchive({
    file: charactersFile || (workspaceFile
      ? path.join(path.dirname(workspaceFile), 'drawing-characters.json')
      : resolvedPaths.charactersFile),
  });
  const k2Library = createK2Library({
    dir: k2Dir || resolvedPaths.k2Dir,
  });
  const loraCatalog = createLoraCatalog({
    root,
    storeFile: workspaceFile ? path.join(path.dirname(workspaceFile), 'drawing-loras.json') : resolvedPaths.lorasFile,
  });
  function matchAllCharacters(text) {
    const custom = characterArchive.matchText(text);
    const seen = new Set(custom.map(c => c.booruTag || c.name.toLowerCase()));
    const fromK2 = k2Library.matchText(text).filter(c => !seen.has(c.booruTag || c.name.toLowerCase()));
    return [...custom, ...fromK2].slice(0, 4);
  }
  // --- Unified single-flight on-demand engine wakeup (R3 / A1) ---
  const ensureEngine = createEngineEnsurer({
    endpoints: ENDPOINTS,
    lifetimeSignal: lifetime.signal,
    injectedEnsureEngine,
  });

  // --- Production TavernAdapter + ConversationService (A2: full explicit inputs, zero reverse job lookup) ---
  const tavernAdapter = createTavernAdapter({ webDataDir: source, dataDir: resolvedPaths.dataDir });
  const chatProviderRegistry = injectedChatProviders || (() => {
    const reg = createAdapterRegistry({ kind: 'chat-provider' });
    reg.register({
      describe: () => createDescriptor({ id: 'agy-qq', apiMajor: CONTRACT_API_MAJOR, version: '1.0.0', capabilities: ['text', 'vision', 'tools', 'qq'] }),
      health: async () => ({ ok: Boolean(agy), reason: agy ? 'ready' : 'agy unavailable' }),
      async *generate({
        scope,
        modelId,
        effort,
        characterId,
        userText,
        historyText,
        images,
        toolPermissions,
        contextK,
        kind,
        metadata,
        signal,
      }) {
        const diskScope = metadata?.diskScope || JSON.stringify([scope.channel, scope.accountId || '', scope.conversationId]);
        const sessionKey = metadata?.sessionKey || `${scope.channel}:${scope.accountId || 'web'}:${scope.conversationId}`;
        const result = await agy.runTurn({
          sessionKey,
          text: userText || (images?.length ? '用户发送了图片，请查看并自然回复。' : ''),
          history: historyText || '',
          images: Array.isArray(images) ? images : [],
          modelId: modelId || agy.quota.config.defaultModel,
          effort: effort || 'auto',
          characterFile: characterId || scope.roleId || '',
          scope: diskScope,
          allowOwner: Boolean(toolPermissions?.allowOwnerMemory),
          contextK: contextK || (kind === 'group' ? 64 : 256),
          channel: scope.channel,
          kind: kind || 'private',
          resolveToolContext: metadata?.resolveToolContext,
          signal,
        });
        if (!result.text && !result.artifacts?.length) {
          throw Error('AGY 没有返回文本回复。');
        }
        yield {
          type: 'done',
          text: result.text || '',
          artifacts: (result.artifacts || []).map(({ type, url }) => ({ type, url })),
          usage: result.usage,
          compacted: result.compacted,
        };
      },
      dispose: async () => {},
    });
    return reg;
  })();

  const chatProviderAccessor = {
    get(id) {
      if (id && typeof chatProviderRegistry.get === 'function') {
        try { return chatProviderRegistry.get(id); } catch {}
      }
      return chatProviderRegistry.current();
    },
    current: () => chatProviderRegistry.current(),
  };
  const conversationService = createConversationService({
    tavernAdapter,
    chatProviders: chatProviderAccessor,
  });

  resourceManager = createResourceManager({
    taskHub: tasks.hub,
    ensureEngine,
    unloadOppositeOnColdStart: true,
    ...createEngineResourceHandlers({
      endpoints: ENDPOINTS,
      probeDeviceVram: runtime === liveRuntime ? createNvidiaSmiProbe() : null,
    }),
  });
  const drawing = createDrawingService({
    draftDir: path.join(runtime === liveRuntime ? resolvedPaths.dataDir : storeDir, 'drawing-drafts'),
    tasks: tasks.hub,
    resourceManager,
    ensureEngine,
    publish,
    root,
    source,
    addMedia: input => workspace.store.addMedia(input),
    signal: lifetime.signal,
  });
  const drawingComparison = createDrawingComparisonService({ drawing, publish });
  const drawingRoutes = createDrawingRoutes({
    drawing, drawingComparison, references, characterArchive, k2Library, loraCatalog, matchAllCharacters, buildInfo, json, responseSignal,
  });
  const modelsRoutes = createModelsAndProvidersRoutes({
    root,
    source,
    accountDir: runtime === liveRuntime ? resolvedPaths.accountDir : storeDir,
    dataDir: runtime === liveRuntime ? resolvedPaths.dataDir : storeDir,
    json,
    publish,
    drawing,
    k2Library,
    loraCatalog,
    backend,
    resourceManager,
    getAgyQuota: () => agy.quota.snapshot(),
    getSearchStatus: () => search.status,
    readWebSettings,
  });
  const agentRoutes = createAgentRoutes({
    root, source, workerOrigin, webSessions, state, tasks, workspace,
    getAgent: () => agent,
    getDiagnostics: () => diagnostics,
    resolveEffectiveBinding, hasDeepSeekKey: modelsRoutes.hasDeepSeekKey,
    agentContext, imageDefaults, persist, json,
  });
  const cleanup = createGlobalCleanup({ root, source, getProtected: () => {
    const recent = drawing.protectedFiles();
    return {
      preview: new Set(recent.preview),
      references: new Set([...recent.references, ...references.activeIds(),
        ...workspace.store.data.media.flatMap(media => Array.isArray(media.recipe?.references) ? media.recipe.references.map(row => row?.id) : [])]),
    };
  } });
  agent = createAgentService({
    root,
    tasks: tasks.hub,
    resourceManager,
    ensureEngine,
    workspace: workspace.store,
    search,
    characterArchive: { matchText: matchAllCharacters },
    loraCatalog,
    resolveContext: agentContext,
    async beforeStep({ step, context }) {
      if (context?.channel !== 'qq' || !['image', 'speech'].includes(step)) return;
      const bindingId = context.origin?.bindingId;
      const account = context.origin?.account;
      const binding = bindingId ? state.bindings.find(b => b.id === bindingId) : null;
      const policy = normalizeBindingPolicy(binding?.policy);
      if (!policy.enabled || !account || !binding) return;
      const kind = step === 'speech' ? 'voice' : 'image';
      const limit = kind === 'voice' ? policy.dailyVoiceLimit : policy.dailyImageLimit;
      const verdict = dailyBudgets.checkBudget({ account, bindingId: binding.id, kind, limit });
      if (!verdict.allowed) {
        throw Object.assign(Error(verdict.reason), { code: 'BUDGET_EXCEEDED', retryable: false });
      }
    },
    async afterStep({ step, context, run: stepRun }) {
      if (context?.channel !== 'qq' || !['image', 'speech'].includes(step)) return;
      const bindingId = context.origin?.bindingId;
      const account = context.origin?.account;
      const binding = bindingId ? state.bindings.find(b => b.id === bindingId) : null;
      const policy = normalizeBindingPolicy(binding?.policy);
      if (!policy.enabled || !account || !binding) return;
      const kind = step === 'speech' ? 'voice' : 'image';
      const res = dailyBudgets.recordSuccess({ account, bindingId: binding.id, kind, stepKey: `${context.key}:${stepRun?.id || ''}` });
      if (res.recorded) persistDeferred();
    },
    changed(context) {
      if (context.channel === 'qq') persistDeferred();
      else if (context.state.closed && !context.state.runs.some(r => r.status === 'running')) webSessions.delete(context.key);
    },
  });
  tasks.setRetryHandler(async ({ taskId, stepId }) => {
    const out = await tasks.hub.retryStep(taskId, stepId, async ({ parentTask, step, attempt, childTask, signal: attemptSignal }) => {
      const payload = step.payload || {};
      const toolStep = payload.step || (step.kind === 'audio' ? 'speech' : step.kind);
      if (!['search', 'image', 'speech'].includes(toolStep)) {
        throw Error('该步骤不支持直接分步重试。');
      }
      const channel = payload.channel || parentTask.channel || 'web';
      const origin = payload.origin || parentTask.origin || { name: parentTask.label };
      let effectiveConfig = payload.config ? { ...payload.config } : { image: imageDefaults() };
      if (channel === 'qq') {
        const bindingId = origin?.bindingId || parentTask.scope;
        const binding = state.bindings.find(b => b.id === bindingId);
        const prefs = replyPreferences();
        if (!binding || !canEnqueue(prefs) || !sessionPreference(prefs, binding)) {
          throw Error('当前 QQ 会话已暂停或授权已变更，无法重试该步骤。');
        }
        effectiveConfig = { ...effectiveConfig, ...binding, webSearch: binding.webSearch === true, image: imageDefaults() };
      }
      const signal = attemptSignal ? AbortSignal.any([lifetime.signal, attemptSignal]) : lifetime.signal;
      const result = await agent.executeSingleStep({
        step: toolStep,
        args: payload.args || {},
        context: { key: `${parentTask.id}:${step.id}:${attempt}`, channel, origin, config: effectiveConfig, state: {} },
        task: childTask,
        signal,
        stepKey: `${parentTask.id}:${step.id}`,
      });
      return { artifact: result?.artifact || null, result };
    });
    return {
      ignored: out.ignored,
      cancelled: out.cancelled === true,
      childTaskId: out.childTask?.id || null,
      step: out.step,
    };
  });
  diagnostics = createDiagnostics({ root, data, state, workspace: workspace.store, persist, prepare: ensureWorker });
  server.listen(port, '127.0.0.1');
  const monitor = setInterval(() => {
    if (bot.online && bot.account !== state.replyPreferences?.account) {
      const previous = state.replyPreferences;
      state.replyPreferences = rememberReplyAccount(previous, bot.account);
      if (state.replyPreferences !== previous) {
        persistDeferred();
      }
    }
    const preferences = replyPreferences();
    if (preferences.enabled && hasEnabledBinding(preferences) && !run.manual && now() >= retryPrepareAt
        && ((needsWorker(preferences) && !alive('worker-browser')) || backend.mode === 'local' && !alive('qq-adapter'))) void prepareTransport({ forceWorker: false });
    if (preferences.enabled && bot.online && !run.current && !run.manual) void pumpAgyQueue();
    else if (!run.current && !run.manual && queueHead(state.jobs)?.operation === 'compact' && resolveQueueDispatch(queueHead(state.jobs)).target === 'agy') void pumpAgyQueue();
    const signature = [bot.online, bot.account, workerReady(), Boolean(preparation), serviceError, bot.error].join('|');
    if (signature !== lastStatus) { lastStatus = signature; notifyState(); }
    const job = state.jobs.find(j => j.id === run.current);
    if (job?.status === 'working' && job.binding?.source !== 'agy' && now() - workerSeen > 30000) {
      job.status = 'review'; job.error = '酒馆执行端已离线；未自动重试生成，请核对结果。';
      run.current = null; runtime.releaseWorker?.(); void persist().catch(() => {});
    }
  }, monitorMs);
  let lastStatus = '';
  const streamKeepalive = setInterval(() => {
    eventBus.keepalive();
  }, 25000);
  streamKeepalive.unref();
  let quotaWarmup = null;
  if (runtime === liveRuntime) {
    quotaWarmup = setTimeout(() => {
      quotaWarmup = null;
      if (lifetime.signal.aborted) return;
      void agy.quota.refresh().then(() => {
        if (!lifetime.signal.aborted) publish('agy-quota', agy.quota.snapshot());
      }).catch(() => {});
      void modelsRoutes.warmCodexQuota?.(false).catch(() => {});
    }, 1200);
    quotaWarmup.unref();
  }
  if (backend.mode === 'external' || backend.mode === 'napcat' || replyPreferences().enabled && hasEnabledBinding(replyPreferences())) void prepareTransport();
  let stopping;
  function stopServices() {
    return stopping ??= (async () => {
      // 1. Stop accepting new messages, dispatching, waits, timers, and SSE immediately.
      lifetime.abort();
      modelsRoutes.cancelModelDownload();
      resourceManager.close();
      bot.stop();
      clearInterval(monitor); clearInterval(streamKeepalive); clearTimeout(stateNotify); clearTimeout(pageCloseTimer); clearTimeout(quotaWarmup);
      tasks.close();
      eventBus.closeAll();
      search.close();
      // 2. Drain all callbacks that can still mutate QQ state or history (images, sends, agent/agy).
      const results = await Promise.allSettled([
        drawingComparison.close(), drawing.close(), agent.close(), agy.close(),
        preparation, workerPreparation,
        ...pendingImages.values(), ...activeMutators,
      ]);
      // 3. Mark any still-working jobs as review before the final authoritative state flush.
      let mutated = false;
      for (const job of state.jobs) {
        if (job.status !== 'working') continue;
        job.status = 'review';
        job.error = '上次关闭时生成尚未完成，请核对后继续。';
        mutated = true;
      }
      if (mutated) stateStore.markDirty();
      // 4. Final single-chain state flush, then workspace/history journal flush and child teardown.
      results.push(...await Promise.allSettled([flushPersist()]));
      results.push(...await Promise.allSettled([workspace.close ? workspace.close() : workspace.ready.then(() => workspace.store.writes), journal.flush(), stopAll()]));
      runtime.releaseWorker?.();
      if (bridgeTokenFile) { try { fs.unlinkSync(bridgeTokenFile); } catch {} }
      const failure = results.find(r => r.status === 'rejected' && r.reason?.name !== 'AbortError');
      if (failure) throw failure.reason;
    })();
  }
  return {
    server,
    async close() {
      await stopServices();
      await new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
    },
  };
}

if (import.meta.main) {
  const coordinator = startQQServer();
  const stop = async () => { await coordinator.close(); process.exit(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
