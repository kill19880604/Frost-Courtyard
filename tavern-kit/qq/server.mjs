import { historyJournal } from './history-journal.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { acceptMessage, sessionKey, splitText, validateBinding } from './core.mjs';
import { OneBot } from './onebot.mjs';
import { installSearch } from '../search/broker.mjs';
import { SearchRouter } from '../search/router.mjs';
import { createContactDirectory } from './contacts.mjs';
import { loadBackend, AccountControl } from './backend.mjs';
import { claimNext, queueHead, pendingStatuses, sendSegments, trimJobs, completeReply, createSendPacer } from './queue.mjs';
import { createInterface } from 'node:readline';
import { createTaskService } from '../tasks/service.mjs';
import { createWorkspaceService } from '../workspace/service.mjs';
import { mediaKey } from '../workspace/store.mjs';
import { createHistoryCache, historyPage } from './history.mjs';
import { readQQHistoryImage, saveQQImages } from './incoming-media.mjs';
import { createAgentService } from '../agent/service.mjs';
import { createDiagnostics } from '../agent/diagnostics.mjs';
import { createAgentRoutes } from '../agent/routes.mjs';
import * as liveRuntime from './runtime.mjs';
import { readReplyPreferences, rememberReplyAccount, saveReplyPreference, sessionPreference } from './reply-preferences.mjs';
import { createDrawingService } from '../drawing/service.mjs';
import { createDrawingRoutes } from '../drawing/routes.mjs';
import { createReferenceLibrary, referenceBodyLimit } from '../drawing/references.mjs';
import { createCharacterArchive } from '../drawing/characters.mjs';
import { createK2Library } from '../drawing/k2-library.mjs';
import { createLoraCatalog } from '../drawing/loras.mjs';
import { createGlobalCleanup } from '../workspace/cleanup.mjs';
import { createAgyService } from '../agy/service.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';
import { resolveTavernPaths } from '../config/paths.mjs';

// The fixture uses this same HTTP coordinator with an isolated store and WebSocket.
async function localServiceOnline(address) {
  try {
    const response = await fetch(address, { signal: AbortSignal.timeout(1500) });
    await response.body?.cancel();
    return response.ok;
  } catch { return false; }
}

export function startQQServer({
  runtime = liveRuntime, port = ENDPOINTS.bridgePort, webPort = ENDPOINTS.webPort, backend = loadBackend(runtime.base),
  workspaceFile, charactersFile, k2Dir, oneBotOptions, now = Date.now, monitorMs = 1000,
  pageCloseUnloadMs = 12_000, sendPacing = null, agyOptions = null,
} = {}) {
  const { base, data, root, source, characters, provisionBinding, prepareWorker, prepareAdapter, alive, stopAll, reloadWorker } = runtime;
  const resolvedPaths = resolveTavernPaths({ root });
  const storeDir = runtime === liveRuntime ? resolvedPaths.qqStoreDir : path.join(base, 'store');
  fs.mkdirSync(storeDir, { recursive: true });
  const workerOrigin = ENDPOINTS.workerUrl;
  const webOrigins = new Set([`http://127.0.0.1:${webPort}`, `http://localhost:${webPort}`]);
  const origins = new Set([...webOrigins, workerOrigin]);
  const streams = new Set();
  const webStreams = new Set();
  let pageCloseTimer = null;
  const lifetime = new AbortController();
  const serverId = randomUUID();
  let sequence = 0;
  function publish(event, value) {
    const frame = 'event: ' + event + '\ndata: ' + JSON.stringify(value) + '\n\n';
    for (const res of streams) {
      if (res.destroyed || res.writableEnded) { streams.delete(res); continue; }
      try { res.write(frame); } catch { streams.delete(res); }
    }
  }
  let stateNotify;
  function notifyState() {
    if (lifetime.signal.aborted || !streams.size || stateNotify !== undefined) return;
    stateNotify = setTimeout(() => {
      stateNotify = undefined;
      if (streams.size) publish('qq', snapshot());
    }, 25);
  }
  const tasks = createTaskService({ json, publish, root: resolvedPaths.customDataDir || root });
  const workspace = createWorkspaceService({ root, json, publish, assertMediaIdle, storeFile: workspaceFile || (runtime === liveRuntime ? resolvedPaths.workspaceFile : undefined), webData: source, qqData: data });
  const histories = createHistoryCache();
  const pendingImages = new Map();
  const file = path.join(storeDir, 'state.json');
  const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {
    enabled: false, token: randomBytes(32).toString('hex'), bindings: [], jobs: [], seen: [],
  };
  // Interrupted work needs review. Preferences are independent of the process lifecycle.
  for (const job of state.jobs) if (['queued', 'working', 'sending'].includes(job.status)) { job.status = 'review'; job.error = '服务已重启，请核对原会话后手动处理。'; }
  const persist = () => { fs.writeFileSync(file + '.tmp', JSON.stringify(state)); fs.renameSync(file + '.tmp', file); notifyState(); };
  persist();
  let workerSeen = -Infinity, preparation, workerPreparation, retryPrepareAt = 0, serviceError = '';
  const run = { current: null, manual: false };
  const webSessions = new Map();
  let agent, diagnostics;
  let sdCache = { version: '', value: null };
  function imageDefaults() {
    const file = path.join(source, 'settings.json');
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) return {};
    const version = stat.mtimeMs + ':' + stat.size;
    if (sdCache.version === version && sdCache.value) return sdCache.value;
    const sd = JSON.parse(fs.readFileSync(file, 'utf8')).extension_settings?.sd || {};
    sdCache = { version, value: { width: sd.width, height: sd.height, prefix: sd.prompt_prefix, negative: sd.negative_prompt } };
    return sdCache.value;
  }
  function agentContext(reference, origin) {
    if (reference?.channel === 'qq' && origin === workerOrigin) {
      const job = state.jobs.find(j => j.id === reference.id && j.id === run.current && j.status === 'working');
      if (!job) throw Error('QQ 任务已结束或会话不匹配。');
      job.agent ??= { runs: [] };
      return { key: job.id, channel: 'qq', state: job.agent, config: { ...job.binding, image: imageDefaults() }, origin: { chatId: `QQ-${job.account}-${job.binding.id}`, avatar: job.binding.id + '.png', characterAvatar: job.binding.character || null, groupId: null, name: job.binding.label, account: job.account, bindingId: job.binding.id, ...(job.operation === 'agent-test' ? { diagnostic: true } : {}) } };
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
  const agy = createAgyService({
    root,
    source,
    data,
    workspaceStore: workspace.store,
    json,
    publish,
    port,
    webPort,
    configFile: workspaceFile ? path.join(path.dirname(workspaceFile), 'agy-config.json') : resolvedPaths.agyConfigFile,
    getAgent: () => agent, webImageDefaults: imageDefaults,
    qqContext(job) {
      const binding = state.bindings.find(b => b.id === job.binding.id);
      if (!binding || job.account !== bot.account || !canEnqueue(replyPreferences()) || !sessionPreference(replyPreferences(), binding)) throw Error('会话授权已变更。');
      const ctx = agentContext({ channel: 'qq', id: job.id }, workerOrigin);
      ctx.config.webSearch = binding.webSearch === true && job.binding.webSearch === true;
      return ctx;
    },
    qqHistory(job) {
      const records = history(job.binding.id, job.account);
      const i = records.findIndex(m => m.jobId === job.id);
      return records.slice(Math.max(0, i - 32), Math.max(i, 0)).map(m => m.role + ' ' + (m.text || m.output?.map(v => v.text).join(' ') || '')).join('\n').slice(-12000);
    },
    ...(agyOptions || {}),
  });
  const accountControl = new AccountControl(backend, backendToken, bot, () => alive('qq-adapter'));
  const contacts = createContactDirectory(bot);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const workerReady = () => now() - workerSeen < 12000 && alive('worker-browser');
  const replyPreferences = () => readReplyPreferences(state.replyPreferences, bot.account || state.replyPreferences?.account);
  const hasEnabledBinding = preferences => state.bindings.some(b => sessionPreference(preferences, b));
  const needsWorker = preferences => state.bindings.some(b => sessionPreference(preferences, b) && b.source !== 'agy');
  const canEnqueue = preferences => !lifetime.signal.aborted && bot.online && bot.account === preferences.account && preferences.enabled;
  const canReply = preferences => canEnqueue(preferences) && (workerReady() || !needsWorker(preferences));
  function checkPreferenceWrite(body, allowOfflinePause = false) {
    const preferences = replyPreferences();
    if (!preferences.account || (!bot.online && !allowOfflinePause)) throw Error('请先登录 QQ，确认当前账号。');
    if (body.account !== preferences.account || body.revision !== preferences.revision) {
      throw Object.assign(Error('QQ 账号或设置已变化，请查看最新设置后重试。'), { statusCode: 409 });
    }
    return preferences.account;
  }
  function commitPreference(account, enabled, binding, bindings = state.bindings) {
    const previous = { replyPreferences: state.replyPreferences, bindings: state.bindings };
    state.replyPreferences = saveReplyPreference(state.replyPreferences, account, enabled, binding);
    state.bindings = bindings;
    try { persist(); }
    catch (error) { Object.assign(state, previous); throw error; }
  }
  const journal = historyJournal(storeDir, histories, notifyState);
  function chatFile(id, account) { return path.join(storeDir, `${account}-${id}.json`); }
  function history(id, account) {
    const f = chatFile(id, account);
    return journal.read(f);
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
    persist();
  }
  function receive(event) {
    const preferences = replyPreferences();
    if (!canEnqueue(preferences) || String(event.self_id) !== preferences.account) return;
    if (event.message_type === 'group' && isGroupMuted(event.group_id)) return;
    const msg = acceptMessage(event, { enabled: true, bindings: state.bindings }, binding => sessionPreference(preferences, binding));
    if (!msg || state.seen.includes(msg.eventId)) return;
    state.seen.push(msg.eventId); state.seen = state.seen.slice(-3000);
    if (msg.text.length > 12000) { serviceError = '一条 QQ 消息超过 12000 字，未进入队列。'; persist(); return; }
    const text = msg.kind === 'group' ? `${msg.nickname}（QQ ${msg.sender}）：${msg.text}` : msg.text;
    const { images, ...metadata } = msg;
    const job = { ...metadata, text, rawText: msg.text, id: randomUUID(), status: 'queued', created: Date.now(), output: [], sent: [] };
    state.jobs.push(job); state.jobs = trimJobs(state.jobs); append(job, { role: 'user', text, ...(msg.imageCount && { imageCount: msg.imageCount }) }); persist();
    if (images?.length) pendingImages.set(job.id, storeImages(job, images)
      .catch(error => { serviceError = 'QQ 图片保存失败 ' + error.message; notifyState(); })
      .finally(() => pendingImages.delete(job.id)));
    if (job.binding.source === 'agy') void pumpAgyQueue();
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
  function pauseForRiskControl(reason) {
    const prefs = replyPreferences();
    if (prefs.enabled && prefs.account) {
      state.replyPreferences = saveReplyPreference(state.replyPreferences, prefs.account, false);
    }
    serviceError = `已触发 QQ 风控熔断保护：${reason}`;
    persist();
  }
  async function send(job) {
    const task = tasks.hub.create({ kind: 'send', channel: 'qq', label: job.binding.label, phase: '正在发送', scope: job.binding.id });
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
          tasks.hub.update(task.id, { phase: `防风控节奏缓冲 ${(pauseMs / 1000).toFixed(1)} 秒` });
          await sleep(pauseMs);
        }
      } : undefined,
      segmentWait: pacer ? (item, currentJob) => pacer.nextSegmentDelay(item, currentJob) : undefined,
      onSent: pacer ? currentJob => pacer.recordSent(currentJob) : undefined,
      onRiskControl: error => pauseForRiskControl(error.message),
      async transmit(item) {
        tasks.hub.update(task.id, { phase: (item.type === 'audio' ? '语音编码与发送第 ' : '发送第 ') + (job.sent.length + 1) + ' / ' + job.output.length + ' 段' });
        const message = item.type === 'text' ? [{ type: 'text', data: { text: item.text } }]
          : [{ type: item.type === 'image' ? 'image' : 'record', data: { file: pathToFileURL(mediaPath(item.url)).href } }];
        return bot.call(job.kind === 'group' ? 'send_group_msg' : 'send_private_msg', { [job.kind === 'group' ? 'group_id' : 'user_id']: Number(job.target), message });
      },
    }); } catch (error) { tasks.hub.update(task.id, { status: 'failed', error: error.message }); throw error; }
    finally { tasks.hub.update(task.id, { status: job.status === 'done' ? 'done' : 'failed', error: job.status === 'done' ? '' : (job.error || '发送未全部完成，请在 QQ 消息管理中核对。') }); }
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
    await completeReply(job, body, run, {
      append, persist, send,
      prepareOutput(output) {
        if (!Array.isArray(output) || output.length > 40) throw Error('执行端结果格式无效。');
        return output.flatMap(item => {
          if (item.type === 'text') return (job.binding.split ? splitText(String(item.text), job.binding.segmentLength) : [String(item.text)]).map(text => ({ type: 'text', text }));
          if (!['image', 'audio'].includes(item.type)) throw Error('执行端返回未知媒体。');
          mediaPath(item.url); return [{ type: item.type, url: item.url }];
        });
      },
    });
  }
  let agyPumping = false;
  async function pumpAgyQueue() {
    if (agyPumping || lifetime.signal.aborted || run.current || run.manual) return;
    const head = queueHead(state.jobs);
    if (!head || head.status !== 'queued' || head.operation || head.binding?.source !== 'agy') return;
    const preferences = replyPreferences();
    if (!canEnqueue(preferences)) return;
    const claimed = claimNext(state.jobs, run, {
      enabled: canEnqueue(preferences),
      online: bot.online,
      account: bot.account,
      bindings: state.bindings,
      isEnabled: binding => binding.source === 'agy' && sessionPreference(preferences, binding),
    });
    if (!claimed) return;
    agyPumping = true;
    persist();
    const task = tasks.hub.create({ kind: 'text', channel: 'qq', label: `${claimed.binding.label} · AGY`, phase: 'AGY 生成回复', scope: claimed.binding.id });
    try {
      if (claimed.imageCount) {
        await prepareInputImages(claimed);
        persist();
      }
      const result = await agy.runQQJob(claimed, { signal: lifetime.signal });
      tasks.hub.update(task.id, { status: 'done', phase: '生成完成' });
      await complete({ id: claimed.id, output: result.output });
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
      workerReady: workerReady(), preparing: Boolean(preparation), error: journal.error || serviceError || bot.error,
      queue: { waiting: state.jobs.filter(j => j.status === 'queued').length, active: run.current, blocked },
      jobs: state.jobs.filter(j => pendingStatuses.includes(j.status) || recent.has(j.id)).map(job => ({
        id: job.id, label: job.binding.label, status: job.status, created: job.created, error: job.error,
        uncertain: job.id === blocked && job.inFlight === job.sent.length && job.account === preferences.account,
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
  async function contextInfo(binding, account) {
    const filename = path.join(data, 'chats', binding.id, `QQ-${account}-${binding.id}.jsonl`);
    if (!fs.existsSync(filename)) return { thresholdK: binding.contextK || 256, summary: '', through: 0 };
    const stream = fs.createReadStream(filename, { encoding: 'utf8' }), reader = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of reader) return { thresholdK: binding.contextK || 256, ...JSON.parse(line).chat_metadata?.courtyardCompaction };
    } finally { reader.close(); stream.destroy(); }
  }
  function ensureWorker() {
    return workerPreparation ??= Promise.resolve()
      .then(() => prepareWorker(state.bindings, lifetime.signal))
      .finally(() => { workerPreparation = null; });
  }
  function prepare() {
    if (lifetime.signal.aborted) return;
    return preparation ??= Promise.resolve().then(async () => {
      lifetime.signal.throwIfAborted();
      serviceError = '';
      retryPrepareAt = now() + 15000;
      prepareAdapter(backendToken, backend);
      bot.connect();
      await ensureWorker();
    }).catch(error => { if (!lifetime.signal.aborted) serviceError = error.message; })
      .finally(() => { preparation = null; });
  }
  function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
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
      if (req.method === 'GET' && ['/api/drawing/draft', '/api/library/file', '/api/history/image', '/api/drawing/k2/thumb', '/api/drawing/loras/thumb'].includes(url.pathname)) {
        const referrer = req.headers.referer ? new URL(req.headers.referer).origin : '';
        if (!origins.has(origin || referrer)) return json(res, 403, { error: '请从本机酒馆查看素材。' });
        res.setHeader('Access-Control-Allow-Origin', origin || referrer);
        if (url.pathname === '/api/drawing/draft') {
          if (!webOrigins.has(origin || referrer)) return json(res, 403, { error: '请在主站查看草稿。' });
          const png = await drawing.draft(url.searchParams.get('id'));
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          return res.end(png);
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
      if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Methods', 'GET, POST'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, MCP-Protocol-Version, Mcp-Session-Id'); res.writeHead(204); return res.end(); }
      if (req.method === 'POST' && !req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '请求格式无效。' });
      const isReferenceUpload = url.pathname === '/api/drawing/references/local' && webOrigins.has(origin);
      const body = req.method === 'POST' ? await bodyJson(req, isReferenceUpload ? referenceBodyLimit : ['/api/agy/chat', '/api/agy/drawing'].includes(url.pathname) && webOrigins.has(origin) ? 18 * 1024 * 1024 : undefined) : {};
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
      if (url.pathname === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        streams.add(res);
        const isWeb = webOrigins.has(origin);
        if (isWeb) {
          webStreams.add(res);
          if (pageCloseTimer) { clearTimeout(pageCloseTimer); pageCloseTimer = null; }
        }
        res.write('event: qq\ndata: ' + JSON.stringify(snapshot()) + '\n\nevent: tasks\ndata: ' + JSON.stringify(tasks.hub.snapshot()) + '\n\nevent: media\ndata: ' + JSON.stringify({ keys: workspace.removedKeys() }) + '\n\n');
        req.on('close', () => {
          streams.delete(res);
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
        if (await agy.handleHttp(req, res, url, body, { signal: responseSignal(res) })) return;
      }
      if (url.pathname === '/api/search/status' && req.method === 'GET') return json(res, 200, { ...search.status, extensionPath: path.join(base, '../search/chrome-extension') });
      if (url.pathname === '/api/search' && req.method === 'POST') {
        const controller = new AbortController();
        res.on('close', () => { if (!res.writableEnded) controller.abort(); });
        if (origin === workerOrigin) {
          const active = state.jobs.find(j => j.id === run.current && j.status === 'working');
          if (!active?.binding.webSearch || body.requiresLogin) throw Error('当前 QQ 会话未授权此搜索。');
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
          if (head?.status === 'queued' && !head.operation && head.binding?.source === 'agy') {
            void pumpAgyQueue();
            return json(res, 200, { job: null });
          }
          const preferences = replyPreferences();
          const job = claimNext(state.jobs, run, { enabled: canReply(preferences), online: bot.online, account: bot.account, bindings: state.bindings, isEnabled: binding => binding.source !== 'agy' && sessionPreference(preferences, binding) });
          if (job || head?.status !== oldStatus) persist();
          if (!job) return json(res, 200, { job: null });
          try { runtime.authorizeWorker?.(job.binding); }
          catch (error) {
            job.status = 'held'; job.error = error.message; run.current = null; persist();
            return json(res, 200, { job: null });
          }
          if (job.imageCount) {
            await prepareInputImages(job);
            persist();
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
        const account = checkPreferenceWrite(body, !body.enabled);
        if (body.enabled && !hasEnabledBinding(replyPreferences())) throw Error('请至少保存并允许一个会话自动回复。');
        commitPreference(account, body.enabled);
        if (body.enabled && !workerReady()) void prepare();
        return json(res, 200, snapshot());
      }
      if (url.pathname === '/api/binding' && req.method === 'POST') {
        if (run.current) throw Error('请等待当前任务完成后修改会话。');
        const account = checkPreferenceWrite(body);
        const binding = validateBinding(body);
        const previous = state.bindings.find(b => b.id === binding.id);
        if (previous && previous.character !== binding.character) throw Error('已有会话的角色已固定，本版本不支持更换，以免混入旧记忆。');
        provisionBinding(binding);
        // Keep legacy enabled values as migration evidence. Account preferences own new writes.
        const configuration = { ...binding, enabled: previous?.enabled === true };
        commitPreference(account, undefined, binding, [...state.bindings.filter(b => b.id !== binding.id), configuration]);
        return json(res, 200, { id: binding.id, state: snapshot() });
      }
      if (url.pathname === '/api/context' && req.method === 'GET') {
        const binding = state.bindings.find(b => b.id === url.searchParams.get('id'));
        if (!binding || !bot.account) throw Error('请先登录并选择已配置的会话。');
        return json(res, 200, { ...await contextInfo(binding, bot.account), scope: JSON.stringify(['qq', bot.account, binding.id]), memory: workspace.store.memory(JSON.stringify(['qq', bot.account, binding.id])) });
      }
      if (url.pathname === '/api/compact' && req.method === 'POST') {
        const binding = state.bindings.find(b => b.id === body.id);
        if (!binding || !bot.account || !workerReady()) throw Error('请先连接 QQ、准备执行端并保存此会话。');
        if (state.jobs.some(j => j.binding.id === binding.id && j.operation === 'compact' && pendingStatuses.includes(j.status))) throw Error('此会话已有压缩任务，请等待完成。');
        const job = { id: randomUUID(), binding: { ...binding }, account: bot.account, kind: binding.kind, target: binding.target, operation: 'compact', status: 'queued', created: Date.now(), output: [], sent: [] };
        state.jobs.push(job); state.jobs = trimJobs(state.jobs); persist(); return json(res, 200, { ok: true, id: job.id });
      }
      if (url.pathname === '/api/regenerate' && req.method === 'POST') {
        const item = workspace.store.data.media.find(m => m.id === body.id && m.channel === 'qq');
        const binding = state.bindings.find(b => b.id === item?.origin?.bindingId);
        if (!item?.recipe || !binding || item.origin.account !== bot.account || !workerReady()) throw Error('请连接素材所属的 QQ 账号与执行端，并确认原会话仍然存在。');
        const job = { id: randomUUID(), binding: { ...binding }, account: bot.account, kind: binding.kind, target: binding.target, operation: 'regenerate', mediaType: item.type, recipe: item.recipe, rawText: '', status: 'queued', created: Date.now(), output: [], sent: [] };
        state.jobs.push(job); state.jobs = trimJobs(state.jobs); persist();
        return json(res, 200, { ok: true, id: job.id });
      }
      if (url.pathname === '/api/skip' && req.method === 'POST') {
        const job = state.jobs.find(j => j.id === body.id);
        if (!job || !['queued', 'held', 'review', 'failed'].includes(job.status)) throw Error('只能跳过等待或需要核对的任务。');
        pendingImages.delete(job.id);
        job.status = 'skipped'; job.skippedAt = Date.now(); persist(); return json(res, 200, { ok: true });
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
        const account = checkPreferenceWrite(body);
        commitPreference(account, undefined, { ...binding, enabled: false });
        const message = [{ type: 'text', data: { text: String(body.text).slice(0, 12000) } }];
        run.manual = true;
        try {
          await bot.call(binding.kind === 'group' ? 'send_group_msg' : 'send_private_msg', { [binding.kind === 'group' ? 'group_id' : 'user_id']: Number(binding.target), message });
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
        job.sent.push({ index: job.inFlight, manual: true });
        delete job.inFlight;
        job.status = job.sent.length === job.output.length ? 'done' : 'held';
        job.error = job.status === 'held' ? '已确认这一段送达，剩余部分等待核对。' : '';
        persist();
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
        Object.assign(job, { binding, status: 'queued', error: '' });
        delete job.agent;
        persist();
        if (binding.source === 'agy') void pumpAgyQueue();
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/resend' && req.method === 'POST') {
        const job = state.jobs.find(j => j.id === body.id);
        if (run.current || run.manual || state.jobs.some(j => j.status === 'sending')) throw Error('请等待当前任务完成后重发。');
        if (job && ['compact', 'regenerate', 'agent-test'].includes(job.operation)) throw Error('本机维护任务不向 QQ 发送消息。');
        if (!job || !job.output.length || !['held', 'review'].includes(job.status)) throw Error('没有可重新发送的结果。');
        if (queueHead(state.jobs)?.id !== job.id) throw Error('请先处理队首任务，避免回复顺序改变。');
        if (job.inFlight !== undefined && body.confirmed !== true) throw Error('请先核对 QQ 是否已收到；结果不明时重发可能重复。');
        const preferences = replyPreferences();
        if (job.account !== preferences.account || !(job.binding.source === 'agy' ? canEnqueue(preferences) : canReply(preferences)) || !sessionPreference(preferences, job.binding)) throw Error('请连接原账号和执行端，并确认已为此会话开启自动回复。');
        try { await send(job); } catch (error) { job.status = 'review'; job.error = error.message; persist(); throw error; }
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/shutdown' && req.method === 'POST') {
        if (!webOrigins.has(origin) || (process.env.TAVERN_RUN_ID && body.run !== process.env.TAVERN_RUN_ID)) throw Error('请从本次启动的主窗口退出。');
        const pending = state.jobs.filter(job => job.inFlight !== undefined).length;
        await stopServices();
        const drafts = drawing.drafts().length;
        json(res, 200, { ok: true, pending, drafts }); server.close(); return;
      }
      return json(res, 404, { error: '接口不存在。' });
    } catch (error) { if (!res.destroyed && !res.writableEnded) json(res, error.statusCode || 400, { error: error.message }); }
  });
  const search = new SearchRouter(installSearch(server));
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
  const drawing = createDrawingService({ draftDir: path.join(runtime === liveRuntime ? resolvedPaths.dataDir : storeDir, 'drawing-drafts'), tasks: tasks.hub, publish, root, source, addMedia: input => workspace.store.addMedia(input), signal: lifetime.signal });
  const drawingRoutes = createDrawingRoutes({
    drawing, references, characterArchive, k2Library, loraCatalog, matchAllCharacters, buildInfo, json, responseSignal,
  });
  const agentRoutes = createAgentRoutes({
    root, source, workerOrigin, webSessions, state, tasks, workspace,
    getAgent: () => agent,
    getDiagnostics: () => diagnostics,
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
  agent = createAgentService({ root, tasks: tasks.hub, workspace: workspace.store, search, characterArchive: { matchText: matchAllCharacters }, loraCatalog, resolveContext: agentContext, changed(context) {
    if (context.channel === 'qq') persist();
    else if (context.state.closed && !context.state.runs.some(r => r.status === 'running')) webSessions.delete(context.key);
  } });
  diagnostics = createDiagnostics({ root, data, state, workspace: workspace.store, persist, prepare: ensureWorker });
  server.listen(port, '127.0.0.1');
  const monitor = setInterval(() => {
    if (bot.online && bot.account !== state.replyPreferences?.account) {
      const previous = state.replyPreferences;
      state.replyPreferences = rememberReplyAccount(previous, bot.account);
      if (state.replyPreferences !== previous) {
        try { persist(); } catch (error) { state.replyPreferences = previous; serviceError = error.message; }
      }
    }
    const preferences = replyPreferences();
    if (preferences.enabled && hasEnabledBinding(preferences) && !run.manual && now() >= retryPrepareAt
        && ((needsWorker(preferences) && !alive('worker-browser')) || backend.mode === 'local' && !alive('qq-adapter'))) void prepare();
    if (preferences.enabled && bot.online && !run.current && !run.manual) void pumpAgyQueue();
    const signature = [bot.online, bot.account, workerReady(), Boolean(preparation), serviceError, bot.error].join('|');
    if (signature !== lastStatus) { lastStatus = signature; notifyState(); }
    const job = state.jobs.find(j => j.id === run.current);
    if (job?.status === 'working' && job.binding?.source !== 'agy' && now() - workerSeen > 30000) {
      job.status = 'review'; job.error = '酒馆执行端已离线；未自动重试生成，请核对结果。';
      run.current = null; runtime.releaseWorker?.(); persist();
    }
  }, monitorMs);
  let lastStatus = '';
  const streamKeepalive = setInterval(() => {
    for (const res of streams) {
      if (res.destroyed || res.writableEnded) { streams.delete(res); continue; }
      try { res.write(': keepalive\n\n'); } catch { streams.delete(res); }
    }
  }, 25000);
  streamKeepalive.unref();
  if (backend.mode === 'external' || backend.mode === 'napcat' || replyPreferences().enabled && hasEnabledBinding(replyPreferences())) void prepare();
  let stopping;
  function stopServices() {
    return stopping ??= (async () => {
      for (const job of state.jobs) {
        if (job.status !== 'working') continue;
        job.status = 'review';
        job.error = '上次关闭时生成尚未完成，请核对后继续。';
      }
      const queueSave = Promise.resolve().then(persist);
      lifetime.abort();
      bot.stop(); clearInterval(monitor); clearInterval(streamKeepalive); clearTimeout(stateNotify); clearTimeout(pageCloseTimer); tasks.close();
      for (const stream of streams) stream.end();
      streams.clear(); search.close();
      const results = await Promise.allSettled([queueSave, drawing.close(), agent.close(), agy.close(), preparation, workerPreparation, ...pendingImages.values()]);
      results.push(...await Promise.allSettled([workspace.ready.then(() => workspace.store.writes), journal.flush(), stopAll()]));
      runtime.releaseWorker?.();
      const failure = results.find(r => r.status === 'rejected' && r.reason?.name !== 'AbortError');
      if (failure) throw failure.reason;
    })();
  }
  return { server, async close() { await stopServices(); await new Promise(resolve => server.close(resolve)); } };
}

if (import.meta.main) {
  const coordinator = startQQServer();
  const stop = async () => { await coordinator.close(); process.exit(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
