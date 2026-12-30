import { createOneBotChannel, createQQCorePilot, createScopedToolPort } from './channel.mjs';
import { createNativeTurnAssembler } from '../adapters/native-turn-profile.mjs';
import {applyNativeContext,readNativeContext,runNativeQQCompaction} from './native-context.mjs';
import {provisionNativeQQBinding} from './native-binding.mjs';
import { createNativeConnections, nativeProviderId } from '../adapters/native-connections.mjs';
import { workerRequestAllowed } from './worker-scope.mjs';
import { CHARACTER_CARD_ROUTES, CARD_REQUEST_MAX, characterCardTransfer } from '../characters/card-transfer-routes.mjs';
import { historyJournal } from './history-journal.mjs';
import http from 'node:http';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { bindingId, accountBinding, messageId, sessionKey, splitText, validateBinding } from './core.mjs';
import { formatCompactionResult, isCompactionCommand } from '../../extensions/courtyard-workspace/compaction-core.js';
import { OneBot } from './onebot.mjs';
import { installSearch } from '../search/broker.mjs';
import { SearchRouter } from '../search/router.mjs';
import { createContactDirectory } from './contacts.mjs';
import { loadBackend, AccountControl, disabledSyntheticBackend } from './backend.mjs';
import { claimNext, queueHead, pendingStatuses, sendSegments, trimJobs, completeReply, createSendPacer, confirmedMessageId } from './queue.mjs';
import { createTaskService } from '../tasks/service.mjs';
import { createWorkspaceService } from '../workspace/service.mjs';
import { mediaKey } from '../workspace/store.mjs';
import { createHistoryCache, historyPage } from './history.mjs';
import { readQQHistoryImage, saveQQImages } from './incoming-media.mjs';
import { createAgentService } from '../agent/service.mjs';
import { createDiagnostics } from '../agent/diagnostics.mjs';
import {discardArtifacts} from '../agent/cleanup.mjs';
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
import {createNativeDrawingReferenceBackplane} from '../adapters/native-drawing-reference-backplane.mjs';
import { createCharacterArchive } from '../drawing/characters.mjs';
import {createNativeDrawingArchive} from '../native-workspace/native-drawing-archive.mjs';
import { createK2Library } from '../drawing/k2-library.mjs';
import { createLoraCatalog } from '../drawing/loras.mjs';
import { createNativeLoraCatalog } from '../drawing/native-lora-catalog.mjs';
import { voiceName } from '../voice/profile.mjs';
import { createNativeQQMediaOwner } from './native-media-owner.mjs';
import { createGlobalCleanup } from '../workspace/cleanup.mjs';
import { createLocalDocsStore } from '../workspace/local-docs.mjs';
import { createModelsAndProvidersRoutes } from '../workspace/models.mjs';
import { createEventBus } from '../core/event-bus.mjs';
import { createResourceManager } from '../core/resource-manager.mjs';
import { createAdapterRegistry } from '../core/contracts.mjs';
import { createAgyChatProvider } from '../adapters/agy-chat-provider.mjs';
import { createConversationService } from '../core/conversation.mjs';
import { createGuardedPromptAssembler } from '../core/prompt-compiler.mjs';
import { createTavernAdapter } from '../adapters/tavern-adapter.mjs';
import {createBoundNativePromptAssembler} from '../adapters/native-prompt-boundary.mjs';
import {buildNativeQQHistory,readScopedNativeQQImages} from './native-history.mjs';
import { createAgyService } from '../agy/service.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';
import { resolveTavernPaths } from '../config/paths.mjs';
import {requireManagedEngine,managedEngineStatus} from '../config/managed-execution.mjs';
import {takeNativeGatewayGrant} from '../gateway/server.mjs';
import {takeNativeBackendGrant,createNativeAcpBackplane} from '../adapters/native-acp-link.mjs';
import {createNativeMediaBackplane} from '../adapters/native-media-link.mjs';
import {createNativeMediaTrashBackplane} from '../adapters/native-media-trash-link.mjs';
import {createNativeMaintenanceBackplane,maintenanceTaskVisible,safeMaintenanceTask} from '../adapters/native-maintenance-link.mjs';
import {createNativeVoiceProfileBackplane} from '../adapters/native-voice-profile-link.mjs';
import {createNativeLoraManagementBackplane} from '../adapters/native-lora-management-link.mjs';
import {createNativeMemoryDocsBackplane} from '../adapters/native-memory-docs-link.mjs';
import {createNativeBridgeStorageBinding} from '../workspace/native-bridge-storage.mjs';
import {createNativePresetBackplane} from '../adapters/native-preset-link.mjs';
import {resolveNativePresetSettings} from '../native-workspace/preset-config.mjs';
import {createNativeQQBackplane} from '../adapters/native-qq-link.mjs';
import {nativeQQLogin} from './native-qq-login.mjs';
import {createNativeProviderAdminBackplane} from '../adapters/native-provider-admin-link.mjs';
import {createNativeWorkService,createSyntheticWorkHost} from '../adapters/native-work-service.mjs';
import {createNativeWebToolBackplane} from '../adapters/native-web-tool-link.mjs';
import {createSyntheticWebAgentExecutors} from '../native-workspace/synthetic-agent-tools.mjs';
import {createSyntheticAcpTransport} from '../agy/synthetic-native-acp.mjs';
import {createNativeSettings} from '../native-workspace/native-settings.mjs';
import {assertNativeWebGroup} from '../native-workspace/group-boundary.mjs';
import {resolveS0RoleDataDirectories} from '../core/s0-role-data-roots.mjs';
const processBackendGrant=import.meta.main?takeNativeBackendGrant(process.env):null;
const nativeGatewayGrant=import.meta.main?takeNativeGatewayGrant(process.env):null;

export function startQQServer({
  runtime = liveRuntime, port = ENDPOINTS.bridgePort, webPort = ENDPOINTS.webPort, backend = loadBackend(runtime.base),
  workspaceFile, charactersFile, k2Dir, oneBotOptions, now = Date.now, monitorMs = 1000,
  pageCloseUnloadMs = 12_000, sendPacing = null, agyOptions = null,
  bridgeToken = process.env.TAVERN_BRIDGE_TOKEN || '',
  ensureEngine: injectedEnsureEngine = null, chatProviders: injectedChatProviders = null, qqCorePilot = null,
  agentExecutors: injectedAgentExecutors = null, nativeCandidate = null,
} = {}) {
  const { base, data, root, source, characters, provisionBinding, prepareWorker, prepareAdapter, alive, stopAll, reloadWorker } = runtime;
  const resolvedPaths = resolveTavernPaths({ root });
  const syntheticQQ=resolvedPaths.managed && resolvedPaths.managedProfile==='synthetic';
  const localMediaQualification=syntheticQQ&&runtime===liveRuntime?resolvedPaths.localMediaQualification:null;let qualificationSpeechAgent=null;
  if(syntheticQQ)backend=disabledSyntheticBackend(backend);
  // A signed managed topology selects the real native route. The optional test
  // object can only be supplied by an in-process host using an injected runtime.
  const nativeNoSt=Boolean(resolvedPaths.managed&&resolvedPaths.desktopTopology==='native-no-st'||runtime!==liveRuntime&&nativeCandidate?.owned===true);
  if(nativeNoSt&&qqCorePilot)throw Error('原生桌面不能混用旧固定角色试点。');
  const nativeGrant=nativeNoSt&&(runtime===liveRuntime?processBackendGrant:nativeCandidate?.backendGrant)||null;
  const nativeCold=nativeNoSt&&(resolvedPaths.managed||Boolean(nativeGrant));
  const syntheticAcp=nativeCold&&(syntheticQQ||runtime!==liveRuntime&&nativeCandidate?.syntheticAcp===true);
  // Test-only managed fixture for the same media owner/index/trash services. No browser input or live runtime may supply this option.
  let fixtureMediaPaths=null;if(runtime!==liveRuntime&&nativeCandidate?.owned===true&&nativeCandidate?.syntheticAcp===true&&nativeCandidate.mediaPaths){const p=nativeCandidate.mediaPaths,s=p.storageRoot,eq=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
    if(p.managed!==true||p.managedProfile!=='synthetic'||!path.isAbsolute(s)||!eq(fs.realpathSync.native(s),s)||fs.readFileSync(path.join(s,'.frost-b-synthetic'),'utf8')!=='FROST_SYNTHETIC_B_V2'||!eq(p.webDataDir,source)||!eq(p.qqRuntimeDataDir,data)||!eq(p.qqStoreDir,path.join(s,'Data','QQ','Store'))||!eq(base,path.join(s,'Data','QQ'))||!eq(p.workspaceFile,workspaceFile))throw Error('隔离媒体路径未核验。');fixtureMediaPaths=p;}
  const qqMediaPaths=fixtureMediaPaths||resolvedPaths;
  const memoryBridgeBinding=nativeGrant&&resolvedPaths.managed?createNativeBridgeStorageBinding({paths:resolvedPaths,profileRoot:source,createMissingBridge:true}):undefined;
  const syntheticTransport=syntheticAcp?createSyntheticAcpTransport():null;
  let transportArmed=!nativeCold;
  const hostRoute=Object.freeze({nativeProfile:true,historyImages:true,releaseId:'frost-native-v1',toolContract:'shared-agent-v1'});
  const storeDir = runtime === liveRuntime ? resolvedPaths.qqStoreDir : fixtureMediaPaths?.qqStoreDir||path.join(base, 'store');
  fs.mkdirSync(storeDir, { recursive: true });
  const activeBridgeToken = String(bridgeToken || '').trim() || (runtime === liveRuntime ? randomBytes(32).toString('hex') : '');
  const workerCredential = activeBridgeToken ? randomBytes(32).toString('hex') : '';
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
  const hasValidBridgeToken = (req, url, allowQuery = false, requestOrigin = req.headers.origin) => {
    if (!activeBridgeToken) return true;
    const headerTok = String(req.headers['x-tavern-token'] || '');
    if (requestOrigin === workerOrigin) return tokenEquals(headerTok, workerCredential);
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
  const validOperationId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,95}$/.test(id);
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
    root, json, publish, assertMediaIdle,nativeBinding:memoryBridgeBinding,
    storeFile: workspaceFile || (runtime === liveRuntime ? resolvedPaths.workspaceFile : undefined),
    webData: source, qqData: data,
    getQQScopes: () => {
      const account = bot?.account || stateStore?.committedPreferences?.(bot?.account)?.account || '';
      if (!account) return [];
      return (state?.bindings || []).filter(b => b.account === account).map(b => ({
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
  const accepting = new Set();
  const maxBacklog = 200;
  let refusedAtCapacity = 0;
  const capacityUsed = () => accepting.size + state.jobs.filter(j => pendingStatuses.includes(j.status)).length;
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
  const workerTaskOwners = new Map();
  let workerSeen = -Infinity, preparation, workerPreparation, retryPrepareAt = 0;
  const run = { current: null, manual: false };
  const webSessions = new Map();
  let agent, diagnostics, agy;
  const journal = historyJournal(storeDir, histories, notifyState);
  const directHistoryFile = (id, account) => path.join(storeDir, `${account}-${id}.json`);
  function chatFile(id, account) {
    const binding = accountBinding(state,account,id);
    return directHistoryFile(binding?.legacyHistoryId || binding?.id || id,account);
  }
  function legacyHistoryFor(binding, account) {
    if (!binding || !account || binding.account!==account || binding.legacyHistoryId) return null;
    const legacy=state.bindings.find(b=>b.associationPending && b.kind===binding.kind && b.target===binding.target && b.character===binding.character);
    if (!legacy || !/^[a-f0-9]{20}$/.test(legacy.id) || !fs.existsSync(directHistoryFile(legacy.id,account))) return null;
    return legacy;
  }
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
    workerReady,nativeTopology:nativeNoSt,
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
  const backendToken = syntheticQQ?'':backend.token || state.token;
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
    ...(syntheticQQ?{disabledReason:backend.disabledReason}:{}),
  });
  const qqChannel = createOneBotChannel(bot);
  const corePilot = nativeNoSt ? {config:hostRoute,selects:(binding,account)=>Boolean(binding?.account===account&&account&&binding.character&&['private','group'].includes(binding.kind))} : createQQCorePilot(qqCorePilot);
  let ownedConnections;
  const coreBinding = (binding, account) => Boolean(binding && corePilot?.selects(resolveEffectiveBinding(binding), account));
  const coreHead = job => Boolean(job && (nativeNoSt?(!job.operation||['compact','regenerate'].includes(job.operation)):(!job.operation&&!(corePilot?.config.nativeProfile&&isCompactionCommand(job.rawText||job.text||'')))) && coreBinding(accountBinding(state,job.account,job.binding.id),job.account));
  const queuedWorker = (job, dispatch) => job?.status === 'queued' && dispatch.target === 'worker' && !coreHead(job);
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
    ...(syntheticTransport?{...syntheticTransport,agyBin:'',syntheticSession:true}:{}),
  });
  const nativeFileStamp=(f,isDir=false)=>{const st=fs.lstatSync(f,{throwIfNoEntry:false,bigint:true});
    const actual=st?fs.realpathSync.native(f):'';if(!st||st.isSymbolicLink()||!(isDir?st.isDirectory():st.isFile()&&st.nlink===1n&&st.size<=16n*1024n*1024n)||!(process.platform==='win32'?actual.toLowerCase()===f.toLowerCase():actual===f))throw Object.assign(Error('未核准的会话或角色资料。'),{statusCode:403});
    return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(':');};
  function readCanonicalNativeSelection(scope,presetId){
    const selected=createNativeSettings({settingsFile:()=>path.join(source,'settings.json')})('settings-read');
    if(scope.actorId==='drawing-writer'&&scope.roleId==='frost-native-drawing-writer.png'&&/^drawing-[a-f0-9-]{36}$/.test(scope.conversationId))return selected;
    // The original temporary neutral assistant session has no role/history
    // file. Only the host's exact ephemeral scope may use the selected model;
    // the normal private grant is still checked by the ACP/Work backplane.
    if(scope.channel==='web'&&scope.accountId==='default-user'&&scope.actorId==='frost-native-temporary-chat.png'&&scope.roleId==='frost-native-temporary-chat.png'&&/^temporary-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(scope.conversationId)&&presetId===undefined)return selected;
    const settingsBytes=fs.readFileSync(path.join(source,'settings.json'));if(createHash('sha256').update(settingsBytes).digest('hex')!==selected.revision)throw Object.assign(Error('模型设置版本发生变化。'),{statusCode:409});
    const resolved=resolveNativePresetSettings({settings:JSON.parse(settingsBytes.toString('utf8').replace(/^\uFEFF/,'')),presets:workspace.store.data.presets,scope,turnPresetId:presetId});
    const effective={...selected,...resolved.selection};
    // Both group index/member and single-role chat are independently proved by the Bridge; no user-supplied paths.
    if(scope.actorId.startsWith('group:')){const g=assertNativeWebGroup(source,{groupId:scope.actorId.slice(6),conversationId:scope.conversationId,roleId:scope.roleId});return {...effective,revision:[selected.revision,resolved.roleRevision,g.revision,nativeFileStamp(g.file),nativeFileStamp(path.join(g.dirs.characters,scope.roleId))].join(':')};}
    const d=resolveS0RoleDataDirectories({root:source,chats:path.join(source,'chats'),characters:path.join(source,'characters')},{storageRoot:runtime===liveRuntime?resolvedPaths.storageRoot:undefined,channel:'Web',kinds:['chats','characters']});
    const folder=path.join(d.chats,path.parse(scope.roleId).name);nativeFileStamp(folder,true);
    return {...effective,revision:[selected.revision,resolved.roleRevision,nativeFileStamp(path.join(d.characters,scope.roleId)),nativeFileStamp(path.join(folder,scope.conversationId+'.jsonl'))].join(':')};
  }
  const nativeWebTools=nativeGrant?createNativeWebToolBackplane({grant:nativeGrant,synthetic:syntheticAcp,getAgent:()=>agent,readScope:readCanonicalNativeSelection,lifetimeSignal:lifetime.signal,async verifyVoiceProfile(id){
    const current=await modelsRoutes.nativeVoiceProfiles('list',{},{synthetic:syntheticAcp});
    return current.appliedId===id&&current.profiles.some(p=>p.id===id);
  },contextFor(scope,requestId,config){
    const role=characters().find(c=>c.file===scope.roleId);if(!role)throw Object.assign(Error('工具角色不存在。'),{statusCode:403});const grouped=scope.actorId.startsWith('group:');
    return {key:'native-web:'+JSON.stringify([scope,requestId]),channel:'web',state:{runs:[]},config:{...config,voiceSpeed:config.voiceSpeed??1,image:imageDefaults()},origin:{chatId:scope.conversationId,avatar:grouped?'':scope.roleId,characterAvatar:scope.roleId,groupId:grouped?scope.actorId.slice(6):null,name:role.name}};
  }}):null;
  const nativeBackend=nativeGrant?createNativeAcpBackplane({grant:nativeGrant,synthetic:syntheticAcp,resolveToolPort:(...a)=>nativeWebTools?.resolve(...a),getService:()=>{
    if(syntheticTransport)return agy;
    if(runtime!==liveRuntime)return nativeCandidate?.agyService||(agyOptions?.client&&agyOptions?.quota?agy:null);
    // No adoption of unapproved AGY executable or quota helper, even after model selection.
    if(!requireManagedEngine('agy-acp',{root})||!requireManagedEngine('agy-usage',{root}))return null;
    return agy;
  },readSelected:readCanonicalNativeSelection}):null;
  const syntheticWork=syntheticAcp?createSyntheticWorkHost():null;
  const nativeWork=nativeGrant?createNativeAcpBackplane({grant:nativeGrant,synthetic:syntheticAcp,source:'work',resolveToolPort:(...a)=>nativeWebTools?.resolve(...a),readSelected:readCanonicalNativeSelection,getService:async()=>{
    if(syntheticWork)return syntheticWork.getService();
    if(runtime!==liveRuntime||!nativeGatewayGrant)return null;
    await ensureEngine('gateway',{signal:lifetime.signal});return createNativeWorkService({resolveBinding:modelsRoutes.nativeWorkGatewayBinding});
  }}):null;
  const nativeQQ=nativeGrant?createNativeQQBackplane({grant:nativeGrant,synthetic:syntheticAcp,invoke:invokeNativeQQ}):null;
  const nativeProviders=nativeGrant?createNativeProviderAdminBackplane({grant:nativeGrant,synthetic:syntheticAcp,invoke:invokeNativeProvider}):null;
  const nativeMedia=nativeGrant?createNativeMediaBackplane({grant:nativeGrant,synthetic:syntheticAcp,qualification:localMediaQualification,root,getDrawing:()=>drawing,getComparison:()=>drawingComparison,addMedia:input=>workspace.store.addMedia(input),getAgent:()=>localMediaQualification?qualificationSpeechAgent:agent,taskHub:tasks.hub,getResourceManager:()=>resourceManager,source,lifetimeSignal:lifetime.signal}):null;
  const nativeQQMediaOwner=nativeGrant&&(resolvedPaths.managed&&runtime===liveRuntime||fixtureMediaPaths)?createNativeQQMediaOwner({paths:qqMediaPaths,workspaceStore:workspace.store,getActiveAccount:()=>{const p=committedReplyPreferences();return bot.online&&bot.account===p?.account?bot.account:null;},getBindings:()=>state.bindings,getPendingJobs:()=>state.jobs,getHistoryFile:(id,a)=>chatFile(id,a),peekPending:file=>journal.peekPending(file),getDefaults:b=>{const d=imageDefaults(),l=loraCatalog.getChatBinding(b.character)||loraCatalog.getChatBinding(b.id+'.png');return {prefix:d.prefix||'',negative:d.negative||'',loras:l?.name?[{name:l.name,strength:l.strength??.85,trigger:l.trigger||''}]:[],voiceName};},selectLoras:(engine,rows)=>createNativeLoraCatalog({paths:resolvedPaths,synthetic:syntheticAcp}).select(engine,rows),commitMediaRegeneration:stateStore.commitMediaRegeneration,trimJobs,capacityUsed,maxBacklog,admitEngine:(step,b)=>{if(!coreBinding(b,b.account))throw Object.assign(Error('原会话已未能核准'),{status:409,code:'media-regenerate-scope'});if(syntheticAcp){if(runtime!==liveRuntime&&fixtureMediaPaths&&nativeCandidate?.syntheticMediaReplay===true&&typeof injectedAgentExecutors?.[step]==='function')return;throw Object.assign(Error('合成宿主不启动实际引擎'),{status:503,code:'media-regenerate-runtime'});}if(!requireManagedEngine(step==='image'?'comfyui':'voice',{root}))throw Object.assign(Error('本机原模型未取得独立许可'),{status:503,code:'media-regenerate-runtime'});},launchQueue:()=>void pumpCoreQueue(),lifetimeSignal:lifetime.signal}):null;
  const nativeMediaTrash=nativeGrant?createNativeMediaTrashBackplane({grant:nativeGrant,synthetic:syntheticAcp,paths:qqMediaPaths,store:workspace.store,getQQScopes:nativeQQMediaOwner?.getQQScopes,getQQHistoryRows:nativeQQMediaOwner?.getQQHistoryRows,checkQQRetention:nativeQQMediaOwner?.checkQQRetention,previewRegeneration:nativeQQMediaOwner?.previewRegeneration,regenerateQQ:nativeQQMediaOwner?.regenerateQQ,lifetimeSignal:lifetime.signal}):null;
  const nativeMaintenance=nativeGrant?createNativeMaintenanceBackplane({grant:nativeGrant,synthetic:syntheticAcp,invoke:invokeNativeMaintenance}):null;
  const nativeVoiceProfiles=nativeGrant?createNativeVoiceProfileBackplane({grant:nativeGrant,synthetic:syntheticAcp,invoke:(name,b)=>modelsRoutes.nativeVoiceProfiles(name,b,{synthetic:syntheticAcp}),lifetimeSignal:lifetime.signal}):null;
  const nativeLoraManagement=nativeGrant?createNativeLoraManagementBackplane({grant:nativeGrant,synthetic:syntheticAcp,invoke:(op,b,signal)=>loraCatalog.nativeManagement(op,b,{synthetic:syntheticAcp,signal}),lifetimeSignal:lifetime.signal}):null;
  const nativeMemoryDocs=nativeGrant?createNativeMemoryDocsBackplane({grant:nativeGrant,synthetic:syntheticAcp,paths:resolvedPaths,profileRoot:source,store:workspace.store,bridgeBinding:memoryBridgeBinding,getLocalDocs:()=>localDocs,publish,getQQSelection:()=>{const p=committedReplyPreferences();if(!bot.online||!bot.account||p.account!==bot.account)return null;return {account:p.account,revision:p.revision,bindings:state.bindings.filter(b=>b.account===p.account).map(b=>({id:b.id,account:b.account,kind:b.kind,target:b.target,character:b.character,label:b.label||b.target,bindingVersion:b.bindingVersion??b.version??null,associationPending:b.associationPending}))};},getQQSummary:(binding,account)=>readNativeContext(storeDir,{channel:'qq',accountId:account,conversationId:binding.id,roleId:binding.character}).memory?.summary||''}):null;
  const nativePresets=nativeGrant?createNativePresetBackplane({grant:nativeGrant,synthetic:syntheticAcp,store:workspace.store,roleExists:id=>characters().some(r=>r.file===id),lifetimeSignal:lifetime.signal}):null;
  const accountControl = new AccountControl(backend, backendToken, bot, () => alive('qq-adapter'));
  const contacts = createContactDirectory(bot, { resolveId: (kind, target, account) => accountBinding(state, account, bindingId(kind, target, account))?.id || bindingId(kind, target, account) });
  // sendSegments rechecks ready() after every pause and preserves the unsent tail.
  async function sleep(ms) {
    try { await delay(ms, undefined, { signal: lifetime.signal }); }
    catch (error) { if (error.name !== 'AbortError') throw error; }
  }
  const committedReplyPreferences = () => stateStore.committedPreferences(bot.account);
  const replyPreferences = () => stateStore.effectivePreferences(bot.account);
  const visibleBindings = account => state.bindings.filter(b => b.account === account && Boolean(account));
  const hasEnabledBinding = preferences => visibleBindings(preferences.account).some(b => sessionPreference(preferences, b));
  const hasNonAgySession = preferences => visibleBindings(preferences.account).some(b => sessionPreference(preferences, b) && resolveEffectiveBinding(b).source !== 'agy' && !coreBinding(b, preferences.account));
  const needsWorker = preferences => !nativeNoSt && Boolean(preferences.enabled) && hasNonAgySession(preferences);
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
  function commitPreference(options) {
    return stateStore.commitPreference(options);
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
    if (messages.some(m => m.jobId === job.id && m.role === message.role)) return;
    messages.push({ ...message, ...(nativeNoSt&&message.role==='assistant'&&job.nativeLoreState?{nativeLoreState:job.nativeLoreState}:{}),jobId: job.id, time: new Date().toISOString() });
    writeHistory(job, messages);
  }
  async function prepareInputImages(job) {
    const pending = pendingImages.get(job.id);
    if (pending) await pending;
    const missing = Math.max(0, (job.imageCount || 0) - (job.inputMedia?.length || 0));
    if (missing) throw Error(`QQ 图片缺少 ${missing} / ${job.imageCount}，需要完整图片的任务已暂停；请核对后重新发起。`);
  }
  async function storeImages(job, images) {
    const report = {};
    job.inputMedia = await saveQQImages({ data, job, images, bot, signal: lifetime.signal, report }).catch(() => []);
    job.mediaStatus = { expected: job.imageCount, succeeded: job.inputMedia.length, missing: Math.max(0, job.imageCount - job.inputMedia.length), reasons: report.reasons || [] };
    if (job.mediaStatus.missing && job.status === 'queued') { job.status = 'held'; job.error = `图片不完整（${job.inputMedia.length}/${job.imageCount}），没有开始依赖图片的生成。`; }
    const messages = [...history(job.binding.id, job.account)];
    const index = messages.findIndex(message => message.role === 'user' && message.jobId === job.id);
    if (index < 0) return;
    messages[index] = { ...messages[index], inputMedia: job.inputMedia, mediaStatus: job.mediaStatus };
    writeHistory(job, messages, { index, message: messages[index] });
    persistDeferred();
  }
  function receive(event) {
    const preferences = replyPreferences();
    if (!canEnqueue(preferences) || String(event.self_id) !== preferences.account) return;
    if (event.message_type === 'group' && isGroupMuted(event.group_id)) return;
    const msg = qqChannel.normalizeIncoming(event, { enabled: true, bindings: visibleBindings(preferences.account) }, binding => sessionPreference(preferences, binding));
    if (!msg || accepting.has(msg.eventId) || state.seen.includes(msg.eventId) || state.jobs.some(j => j.eventId === msg.eventId)) return;
    const legacyId = messageId(event.message_id);
    if (legacyId && state.seen.includes(`${msg.account}:${legacyId}`)) return;
    if (msg.text.length > 12000) { serviceError = '一条 QQ 消息超过 12000 字，未进入队列。'; notifyState(); return; }
    if (capacityUsed() >= maxBacklog) { refusedAtCapacity++; serviceError = 'QQ 全局队列已满，新消息未接纳；已接纳的旧任务均保留，请处理队首后重新提交。'; notifyState(); return; }
    const text = msg.kind === 'group' ? `${msg.nickname}（QQ ${msg.sender}）：${msg.text}` : msg.text;
    const { images, ...metadata } = msg;
    const job = { ...metadata, text, rawText: msg.text, receivedWebSearch: msg.binding.webSearch === true, id: createHash('sha256').update(msg.eventId).digest('hex'), status: 'queued', created: Date.now(), output: [], sent: [] };
    const atReceipt = resolveEffectiveBinding(job.binding);
    job.acceptedBinding = { id: job.binding.scopedId || job.binding.id, physicalId: job.binding.id, account: job.account, revision: job.binding.bindingVersion || 1, character: job.binding.character, provider: atReceipt.source, model: atReceipt.model, scope: job.key };
    accepting.add(msg.eventId);
    const commit = stateStore.commitInbound(job, {
      trim: trimJobs,
      beforeCommit() {
        const pref = replyPreferences();
        if (!canEnqueue(pref) || pref.account !== job.account || !sessionPreference(pref, job.binding)) return false;
        append(job, { role: 'user', text, ...(msg.imageCount && { imageCount: msg.imageCount }) });
        return true;
      },
      onStored() {
        accepting.delete(msg.eventId);
        if (images?.length) pendingImages.set(job.id, storeImages(job, images)
          .catch(() => { serviceError = 'QQ 图片或其历史写入失败，需核对。'; notifyState(); })
          .finally(() => pendingImages.delete(job.id)));
      },
    }).then(accepted => {
      if (accepted && coreBinding(job.binding,job.account)) void pumpCoreQueue();
      else if (accepted && resolveEffectiveBinding(job.binding).source === 'agy') void pumpAgyQueue();
    }).catch(() => {
      serviceError = 'QQ 入站历史或队列未持久化，未派发；请检查磁盘并核对该条消息。'; notifyState();
    }).finally(() => accepting.delete(msg.eventId));
    trackMutator(commit);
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
    // Unknown receipts require a fresh, explicit user decision tied to a segment.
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
          const channelReady = job.binding?.source === 'agy' || job.executedBy === 'core' ? canEnqueue(preferences) : canReply(preferences);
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
          return qqChannel.send({ account:job.account, kind:job.kind, target:job.target, segments:message });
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
    if (job.binding.source !== 'agy' && job.executedBy !== 'core') runtime.releaseWorker?.();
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
      if (src==='work'||src==='custom'&&!nativeNoSt) {
        if(src==='work'&&runtime===liveRuntime){try{await ensureEngine('gateway',{signal:lifetime.signal});}catch{return {available:false,reasonCode:'unavailable',reason:'正式 Work 网关未就绪。'};}}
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
  function assertNativeJob(job,scope,chosen){
    lifetime.signal.throwIfAborted();
    const cur=accountBinding(state,job.account,job.binding.id),effective=resolveEffectiveBinding(cur),pref=replyPreferences();
    if(run.current!==job.id||job.status!=='working'||!cur||!bot.online||(!job.operation&&(!canEnqueue(pref)||!sessionPreference(pref,cur)))||bot.account!==scope.accountId||
       scope.conversationId!==cur.id||scope.roleId!==cur.character||String(job.sender||'operator')!==scope.actorId||
       job.nativeSelection?.fingerprint!==bindingPolicyFingerprint(cur,effective)||job.nativeSelection.source!==chosen.source||job.nativeSelection.model!==chosen.model||
       (job.nativeSelection.effort||'auto')!==(chosen.effort||'auto')||cur.bindingVersion!==job.binding.bindingVersion)throw Error('账号、角色、模型或回复开关在本轮已更改，未切换目标。');
  }
  const nativeRawLoreHistory=new Map();
  function ownedQQProfile(args){
    const job=state.jobs.find(j=>j.id===run.current),scope=args.scope;
    if(!job)throw Error('没有当前 OneBot 任务。');
    const chosen=job.nativeSelection;
    assertNativeJob(job,scope,chosen);
    const tokenBudget=Math.max(1024,Math.min(2_000_000,(job.binding.contextK||(job.kind==='group'?64:256))*1024)-4096);
    return {format:'frost-native-v1',scope,providerId:args.providerId,modelId:args.modelId,effort:args.effort,dataRoot:data,storageRoot:resolvedPaths.storageRoot,
      loreClock:{persistWithTurn:true,requestId:job.id,prior:history(job.binding.id,job.account).findLast(x=>x.role==='assistant'&&x.nativeLoreState)?.nativeLoreState},loreScanHistory:nativeRawLoreHistory.get(job.id),
      roleFile:scope.conversationId+'.png',tokenBudget,budgetMode:/^(?:gpt-|chatgpt-4o|o[134](?:$|-))/.test(args.modelId)?'frozen-openai-v1':'portable-native-v1',userName:job.kind==='group'?'群成员':'QQ 用户',
      newChatSeparator:'[Example Chat]',dialogueMarkerEnabled:true,loreOptions:{budgetPercent:25},memoryStore:workspace.store,memoryPolicy:{mode:chosen.source==='agy'?'agy-recalled':'fixed-st'},
      assertCurrent:()=>assertNativeJob(job,scope,chosen)};
  }
  let corePumping = false;
  async function pumpCoreQueue() {
    if (syntheticQQ || !corePilot || corePumping || lifetime.signal.aborted || run.current || run.manual) return;
    const head = queueHead(state.jobs), prefs = replyPreferences();
    if (!head || head.status !== 'queued' || !coreHead(head) || (!head.operation&&!canEnqueue(prefs))) return;
    const current = accountBinding(state, head.account, head.binding.id);
    if (!coreBinding(current,head.account)) return;
    let chosen = resolveEffectiveBinding(current);
    const job = claimNext(state.jobs,run,{ enabled:true,online:bot.online,account:bot.account,bindings:visibleBindings(bot.account),
      isEnabled:b=>sessionPreference(prefs,b),resolveBinding:()=>chosen });
    if (!job) return;
    corePumping=true; job.executedBy='core';job.releaseId=corePilot.config.releaseId;
    let lease;
    let providerId=nativeNoSt?nativeProviderId(chosen.source):corePilot.config.providerId;
    try {
      await persist(); // Freeze actor, model, turn id and history boundary before generation.
      if (job.imageCount) await prepareInputImages(job);
      if(nativeNoSt&&job.operation==='regenerate'){
       if(!nativeQQMediaOwner||!job.nativeMediaReplay)throw Error('旧队列中的素材任务不具备已确认原配方，请从当前素材库重新预览。');
       const {step,args}=nativeQQMediaOwner.verifyRunning(job);
       const ctx={...agentContext({channel:'qq',id:job.id},workerOrigin),nativeMediaReplayApproved:true};
       if((step==='image'&&typeof args.prompt!=='string')||(step==='speech'&&typeof args.text!=='string'))throw Error('旧素材缺少可重建的配方，未尝试生成。');
       const result=await agent.executeSingleStep({context:ctx,step,args,signal:lifetime.signal,stepKey:'native-regenerate-'+job.id});
       if(!result?.artifact||bot.account!==job.account)throw Error('素材未取得本账号实际回执。');
       await complete({id:job.id,output:[result.artifact]});return;
      }
      if(!providerId)throw Error('当前会话的模型来源没有已安装的原生适配器，未降级或启动旧 Worker。');
      const check = nativeNoSt?(runtime!==liveRuntime&&nativeCandidate?.checkEligibility||buildPolicyCandidateChecker(job.kind)):(qqCorePilot.checkEligibility || buildPolicyCandidateChecker(job.kind));
      if(nativeNoSt){
       const fingerprint=bindingPolicyFingerprint(current,chosen);
       // A user-configured fallback is not an implicit downgrade. Reuse a
       // pinned decision on explicit retry; never silently select after a tool.
       let dec=job.nativeSelection;
       if(dec&&dec.fingerprint!==fingerprint)throw Error('原任务绑定策略已改变，未自动重选。');
       if(!dec){dec=await resolvePolicyModel({binding:current,effectiveDefault:chosen,hasImages:Boolean(job.imageCount||job.inputMedia?.length),userText:job.rawText||job.text||'',checkCandidate:check});
        if(dec?.allowed!==true)throw Error(dec?.pauseReason||'本次模型选择未获授权。');
       }else {const ok=await check(dec,{hasImages:Boolean(job.imageCount||job.inputMedia?.length)});if(ok?.available!==true)throw Error(ok?.reason||'上次选择已不可用。');}
       providerId=nativeProviderId(dec.source);if(!providerId||!dec.model)throw Error('所选模型或显式候选没有原生实现。');
       job.nativeSelection={source:dec.source,model:dec.model,effort:dec.effort||'auto',switchReason:dec.switchReason||'',fingerprint};
       chosen={...chosen,...job.nativeSelection};job.binding={...job.binding,source:chosen.source,model:chosen.model,effort:chosen.effort};
       if(normalizeBindingPolicy(current.policy).enabled)job.policyResolved=job.nativeSelection;
       await persist();
      }else{
       const admission=await check({source:chosen.source,model:chosen.model,effort:chosen.effort},{hasImages:Boolean(job.imageCount)});
       if (admission?.available !== true) throw Error(admission?.reason || '独立执行端未确认该账号和模型可用，未切到其他模型。');
       if (normalizeBindingPolicy(current.policy).enabled && (current.policy?.quotaFallbacks?.length || current.policy?.visionFallback)) throw Error('此策略含备用提供方，不在固定来源试点内，请核对后选择已验路径。');
      }
      const historyRows=history(job.binding.id,job.account);
      const at=historyRows.findIndex(r=>r.role==='user'&&r.jobId===job.id);
      const previous=at<0?[]:historyRows.slice(0,at);
      const turnScope={channel:'qq',accountId:job.account,conversationId:job.binding.id,roleId:job.binding.character,actorId:job.sender};
      if((nativeNoSt&&job.operation==='compact')||nativeNoSt&&!job.imageCount&&isCompactionCommand(job.rawText||job.text||'')){
       turnScope.actorId=String(job.sender||'operator');
       const rows=()=>{const historyRows=history(job.binding.id,job.account),shadow={...job,id:'compact:'+job.id};const before=job.operation==='compact'?historyRows:historyRows.slice(0,historyRows.findIndex(r=>r.role==='user'&&r.jobId===job.id));return buildNativeQQHistory({rows:[...before,{role:'user',jobId:shadow.id}],job:shadow,scope:turnScope,dataRoot:data,storageRoot:resolvedPaths.storageRoot,allowHistoryImages:true}).history;};
       const result=await runNativeQQCompaction({connections:ownedConnections,chosen,scope:turnScope,requestId:job.id,kind:job.kind,dir:storeDir,messages:rows(),getCurrentMessages:rows,contextSize:Math.max(1024,(chosen.contextK||64)*1024-4096),signal:lifetime.signal,assertCurrent:()=>assertNativeJob(job,turnScope,chosen)});
       await complete({id:job.id,compaction:result,...(!job.operation?{output:[{type:'text',text:result.changed?'上下文已压缩：本地规划单位 '+result.before+' → '+result.after+'，历史原文保留。':formatCompactionResult(result)}]}:{})});return;
      }
      const selectedProvider=chatProviderAccessor.get(providerId);
      if(!selectedProvider)throw Error('该连接适配器不可用；未切换供应商。');
      const nativeHistory=corePilot.config.nativeProfile?buildNativeQQHistory({rows:historyRows,job,scope:turnScope,dataRoot:data,storageRoot:resolvedPaths.storageRoot,allowHistoryImages:corePilot.config.historyImages&&selectedProvider.supportsImages===true}):null;
      let prior=nativeHistory?.history||previous.map(r=>({role:r.role==='user'?'user':'assistant',content:r.text||r.output?.map(it=>it.text||'').filter(Boolean).join('\n')||''})).filter(r=>r.content);
      if(nativeNoSt){
        nativeRawLoreHistory.set(job.id,prior);
        const fresh=()=>buildNativeQQHistory({rows:history(job.binding.id,job.account),job,scope:turnScope,dataRoot:data,storageRoot:resolvedPaths.storageRoot,allowHistoryImages:selectedProvider.supportsImages===true}).history;
        if(prior.length>=3){const automatic=await runNativeQQCompaction({connections:ownedConnections,chosen,scope:turnScope,requestId:job.id+'-auto',kind:job.kind,dir:storeDir,messages:prior,getCurrentMessages:fresh,contextSize:Math.max(1024,Math.min(2_000_000,(job.binding.contextK||(job.kind==='group'?64:256))*1024)-4096),force:false,signal:lifetime.signal,assertCurrent:()=>assertNativeJob(job,turnScope,chosen)});
          if(automatic.changed)job.compaction={...automatic,automatic:true};else if(automatic.reason==='retained-vision-history')job.compactionNotice='保留原图片历史，未进行只读文字自动摘要。';}
        prior=await applyNativeContext(storeDir,turnScope,prior);
      }
      const inputImages=corePilot.config.nativeProfile?readScopedNativeQQImages({dataRoot:data,storageRoot:resolvedPaths.storageRoot,scope:turnScope,items:job.inputMedia||[],expected:Number(job.imageCount||0)}):loadQQJobImages(job.inputMedia);
      if(nativeHistory)job.nativeHistoryMedia=nativeHistory.mediaEvidence;
      const useSharedTools=corePilot.config.toolContract==='shared-agent-v1'&&(!nativeNoSt||job.binding.webSearch===true||job.binding.imageMode!=='off'||job.binding.voiceMode!=='off');
      if(useSharedTools && !selectedProvider.describe?.().capabilities?.includes('tavern-tools-v1'))throw Error('所选提供方尚未通过共享工具合同；没有开始生成。');
      if(nativeNoSt)lease=ownedConnections.allocate({scope:turnScope,kind:job.kind,source:chosen.source,modelId:chosen.model,...(chosen.source!=='agy'?{requestParams:{max_tokens:4096}}:{}),assertCurrent:()=>assertNativeJob(job,turnScope,chosen)});
      const accountRef=nativeNoSt?lease.accountRef:corePilot.config.nativeProfile?await qqCorePilot.resolveAccountRef({scope:turnScope,source:chosen.source,modelId:chosen.model,effort:chosen.effort,providerId}):undefined;
      if(corePilot.config.nativeProfile && (typeof accountRef!=='string'||!accountRef||accountRef.length>128))throw Error('未取得当前资料的已核验提供方账号引用。');
      const toolPort=useSharedTools?createScopedToolPort({agent,resolveContext:()=>resolveQQToolContext(job),signal:lifetime.signal,scope:turnScope}):null;
      const result=await pilotConversationService.executeTurn({requestId:'qq-'+job.id,scope:turnScope,
        providerId,accountRef,modelId:chosen.model,effort:chosen.effort,kind:job.kind,characterId:job.binding.character,
        contextK:job.binding.contextK,history:prior,historyText:buildQQHistoryText(job),images:inputImages,
        userText:corePilot.config.nativeProfile&&job.kind==='group'?job.text:job.rawText||job.text||'',webSearch:job.binding.webSearch===true,allowOwnerMemory:false,
        metadata:{ releaseId:job.releaseId,...(toolPort && {toolPort}),scope:job.key },signal:lifetime.signal});
      if(lifetime.signal.aborted||bot.account!==job.account) throw Error('原账号已变化或程序关闭，结果未外发。');
      if(!toolPort && result.output.some(o=>o.type!=='text'))throw Error('普通文字试点不能发布未经本轮工具核验的产物。');
      const output=toolPort?toolPort.finalize(result.output):result.output;
      if(nativeNoSt&&result.loreState)job.nativeLoreState=result.loreState;
      await complete({id:job.id,output});
    } catch (error) {
      if (run.current===job.id) {job.status='review';job.error=String(error.message).slice(0,450);run.current=null;await persist().catch(()=>{});}
    } finally { nativeRawLoreHistory.delete(job.id);lease?.release?.();corePumping=false;if(!lifetime.signal.aborted)setImmediate(()=>{void pumpCoreQueue();}); }
  }
  let agyPumping = false;
  async function pumpAgyQueue() {
    if (nativeNoSt || syntheticQQ || agyPumping || lifetime.signal.aborted || run.current || run.manual) return;
    const head = queueHead(state.jobs);
    if (!head || head.status !== 'queued') return;
    if (head.operation && head.operation !== 'compact') return;
    const dispatch = resolveQueueDispatch(head);
    if (coreHead(head) || dispatch.target !== 'agy') return;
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
    try { await persist(); } catch { agyPumping = false; claimed.status = 'review'; claimed.error = '任务状态未能持久化，没有开始生成。'; run.current = null; notifyState(); return; }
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
        modelId: resolvedModel || agy.quota.config.defaultModel,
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
  function nativePolicyDisclosure(binding,revision){
    const policy=normalizeBindingPolicy(binding.policy), effective=resolveEffectiveBinding(binding), base={source:effective.source,model:effective.model||'',effort:effective.effort||'auto'};
    const providers=listPolicyProviders(binding,effective);
    const policyReceipt=createHash('sha256').update(JSON.stringify([binding.account,revision,binding.kind,binding.target,binding.character,base,policy,providers])).digest('hex');
    return {policy,default:base,providers,policyReceipt};
  }
  const injectedDiagnostic=()=>runtime!==liveRuntime&&nativeCandidate?.owned===true&&nativeCandidate?.syntheticAcp===true&&!!nativeCandidate.connections&&!!injectedAgentExecutors;
  const canNativeDiagnostic=()=>nativeNoSt&&(runtime===liveRuntime?!syntheticQQ:injectedDiagnostic());
  function budgetReviews(account, privateTokens=false) {
    if (!bot.online || !account || account!==bot.account) return [];
    const list=[];
    for(const [key,bucket] of Object.entries(state.policyBudgets || {})) {
      const [owner,bindingId,date]=key.split(':');
      if(owner!==account || !accountBinding(state,account,bindingId))continue;
      for(const [token,r] of Object.entries(bucket?.reserved || {})) {
        if(r.status!=='review' || !['image','voice'].includes(r.kind))continue;
        const receipt=createHash('sha256').update(JSON.stringify([key,token,r.at])).digest('hex').slice(0,32);
        list.push({bindingId,date,kind:r.kind,at:r.at,receipt,...(privateTokens && {key,token})});
      }
    }
    return list.sort((a,b)=>a.at-b.at);
  }
  function snapshot() {
    const head = queueHead(state.jobs), recent = new Set(state.jobs.slice(-20).map(j => j.id));
    const preferences = replyPreferences();
    const blocked = head && ['held', 'review'].includes(head.status) ? head.id : null;
    const replyStatus = !preferences.enabled ? 'paused' : !bot.online ? 'offline' : (!workerReady() && needsWorker(preferences)) ? 'worker' : blocked ? 'review' : 'ready';
    return {
      serverId, sequence: ++sequence, preferenceAccount: preferences.account, revision: preferences.revision, enabled: preferences.enabled, replyStatus,
      desiredEnabled: committedReplyPreferences().enabled,
      pauseHolds: stateStore.holdReasons(preferences.account),
      manualReview: Object.entries(state.manualDelivery || {}).filter(([,m]) => m.account === preferences.account && m.status === 'uncertain').map(([k,{ bindingId, at, status }]) => ({ operationId:k.slice(k.indexOf(':')+1), bindingId, at, status })),
      budgetReview: budgetReviews(preferences.account),
      ...(nativeNoSt?{selfTest:{available:canNativeDiagnostic(),deepSeekConfigured:!syntheticAcp&&modelsRoutes.hasDeepSeekKey?.()===true,synthetic:syntheticAcp}}:{}),
      unassignedBindingCount: state.bindings.filter(b => b.associationPending).length,
      bindings: visibleBindings(preferences.account).map(binding => ({
        ...binding,
        enabled: sessionPreference(preferences, binding),
        canAssociateLegacyHistory: Boolean(legacyHistoryFor(binding,preferences.account)),
        needsConfirmation: binding.enabled && !Object.hasOwn(preferences.sessions, sessionKey(preferences.account, binding.kind, binding.target)),
        policyProviders: listPolicyProviders(binding, resolveEffectiveBinding(binding)),
        ...(nativeNoSt?{effectiveSource:resolveEffectiveBinding(binding).source,effectiveModel:resolveEffectiveBinding(binding).model,effectiveEffort:resolveEffectiveBinding(binding).effort}:{}),
      })), characters: characters(), backend: {
        mode: backend.mode,
        provider: backend.provider,
        transport: backend.transport,
        onebotUrl: backend.onebotUrl,
        webuiUrl: backend.launcher?.webuiUrl || '',
        ...(syntheticQQ?{transportEnabled:false,disabledReason:backend.disabledReason}:{}),
      },
      mutedGroups: [...mutedGroups.entries()].filter(([, until]) => until > now()).map(([groupId, until]) => ({ groupId, until })),
      agyQuota: agy.quota.snapshot(),
      adapterRunning: alive('qq-adapter'), online: bot.online, account: bot.account,
      workerReady: workerReady(), preparing: Boolean(preparation), error: stateStore.error || journal.error || serviceError || bot.error,
      queue: { limit: maxBacklog, used: capacityUsed(), refused: refusedAtCapacity, waiting: state.jobs.filter(j => j.status === 'queued' && j.account === preferences.account).length,
        active: state.jobs.find(j => j.id === run.current)?.account === preferences.account ? run.current : null,
        blocked: head?.account === preferences.account ? blocked : null, foreignHead: Boolean(head && head.account !== preferences.account && !head.operation) },
      jobs: state.jobs.filter(j => (j.operation==='agent-test'&&nativeNoSt?j.diagnosticOwner===preferences.account&&Boolean(preferences.account):(j.account === preferences.account || j.operation === 'agent-test')) && (pendingStatuses.includes(j.status) || recent.has(j.id))).map(job => ({
        id: job.id, label: job.binding.label, status: job.status, created: job.created, error: job.error,
        uncertain: job.id === blocked && job.inFlight === job.sent.length && job.account === preferences.account,
        ...(job.id === blocked && job.account === preferences.account && !job.operation && job.output[job.sent.length] && {
          delivery: { revision: job.deliveryRevision || 'initial', index: job.sent.length, type: job.output[job.sent.length].type },
        }),
        canResume: job.id === blocked && !job.output.length && !job.operation && !job.sent.length && job.inFlight === undefined,
        sent: job.sent.length, total: job.output.length, operation: job.operation, diagnosticBindingId:job.diagnosticBindingId, compaction: job.compaction, toolWarning: job.toolWarning,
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
    if(syntheticQQ||nativeNoSt)return Promise.reject(Error(syntheticQQ?backend.disabledReason:'当前安装不含旧浏览器执行端。'));
    return workerPreparation ??= Promise.resolve()
      .then(() => prepareWorker(visibleBindings(replyPreferences().account), lifetime.signal, workerCredential))
      .finally(() => { workerPreparation = null; });
  }
  function prepareTransport({ forceWorker = false } = {}) {
    if (lifetime.signal.aborted || !transportArmed) return Promise.resolve();
    if(syntheticQQ){serviceError=backend.disabledReason;retryPrepareAt=now()+15000;return Promise.resolve();}
    return preparation ??= Promise.resolve().then(async () => {
      lifetime.signal.throwIfAborted();
      serviceError = '';
      retryPrepareAt = now() + 15000;
      prepareAdapter(backendToken, backend);
      qqChannel.connect();
      // Only spin up the secondary SillyTavern + headless Edge worker when explicitly requested or an enabled non-AGY binding needs it (fixes P04).
      if (!nativeNoSt && (forceWorker || needsWorker(replyPreferences()))) {
        await ensureWorker();
      }
    }).catch(error => { if (!lifetime.signal.aborted) serviceError = error.message; })
      .finally(() => { preparation = null; });
  }
  function prepare() {
    transportArmed=true;
    return prepareTransport({ forceWorker: !corePilot });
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
  // Invoke the existing canonical JSON routes in memory. Neither browser nor a
  // second loopback listener receives the legacy Bridge/Worker credential.
  async function localQQJson(method,url,body={}){
    const localPort=server.address().port,bytes=Buffer.from(JSON.stringify(body),'utf8'),req=Readable.from(method==='POST'?[bytes]:[]);
    Object.assign(req,{method,url,socket:{localPort,remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:'+localPort,origin:'http://127.0.0.1:'+webPort,'content-type':'application/json','x-tavern-token':activeBridgeToken}});
    const res=new EventEmitter();let output='',status=0;Object.assign(res,{destroyed:false,writableEnded:false,setHeader(){},writeHead(code){status=code;},end(b=''){output+=String(b);this.writableEnded=true;}});
    await handleRequest(req,res);let result;try{result=JSON.parse(output);}catch{throw Object.assign(Error('QQ 协调器未完成操作。'),{statusCode:503});}
    if(status!==200||result.ok===false)throw Object.assign(Error('QQ 协调器拒绝本次操作。'),{statusCode:status||503});return result;
  }
  // Reuse the existing owner workbench domains. Native requests choose named
  // operations only, never HTTP paths, provider endpoints, credentials or users.
  async function invokeNativeMaintenance(op,b){
    const refuse=(statusCode,message)=>{throw Object.assign(Error(message),{statusCode});};
    if(lifetime.signal.aborted||!resolvedPaths.managed)refuse(503,'本机后台在结束或未完成受管安装。');
    const p=committedReplyPreferences(),currentQQ=bot.online&&bot.account===p?.account?bot.account:null;
    const canSee=t=>maintenanceTaskVisible(t,currentQQ);
    const visible=id=>{if(typeof id!=='string'||!canSee(tasks.hub.tasks.get(id)))refuse(403,'任务不在当前Web账号或现已核定的QQ账号。');return tasks.hub.tasks.get(id);};
    const confirmed=()=>{if(b.confirmed!==true)refuse(400,'需要明确确认维护操作。');};
    if(op==='task-list'){const r=await localQQJson('GET','/api/tasks');return {...r,tasks:r.tasks.filter(canSee).map(safeMaintenanceTask)};}
    if(op==='task-cancel'){confirmed();visible(b.id);return localQQJson('POST','/api/tasks/cancel',{id:b.id});}
    if(op==='task-retry'){confirmed();const t=visible(b.taskId);if(!t.steps?.some(s=>s.id===b.stepId&&s.retryable!==false&&!s.confirmedSent&&['failed','cancelled'].includes(s.status)))refuse(409,'当前任务步骤不能重试。');if(syntheticAcp&&t.channel==='qq')refuse(403,'合成任务不得发送实际QQ。');return localQQJson('POST','/api/tasks/retry-step',{taskId:b.taskId,stepId:b.stepId});}
    if(op==='runtime-info')return localQQJson('GET','/api/desktop?main=');
    if(op==='diagnose'){
      if(!['all','voice','drawing','qq','chat'].includes(b.symptom??'all'))refuse(400,'诊断类型无效。');if(b.taskId!==undefined)visible(b.taskId);if(b.jobId!==undefined&&!state.jobs.some(j=>j.id===b.jobId&&j.account===currentQQ))refuse(403,'QQ任务不在当前账号。');
      if(syntheticAcp)return runReadOnlyDiagnostics({symptom:b.symptom||'all',context:b,probes:{getGpuSnapshot:()=>null,probeVoice:async()=>({online:false,envExists:false,weightsReady:false,referenceReady:false}),probeDrawing:async()=>({online:false,readyGroups:0,totalGroups:0}),probeQQ:async()=>({online:false,job:null}),probeChat:async()=>({agyTripped:false,codexTripped:false})}});
      return localQQJson('POST','/api/diagnostics/check',b);
    }
    if(op==='model-overview')return modelsRoutes.nativeModelOverview({synthetic:syntheticAcp});
    if(op==='model-download-status')return localQQJson('GET','/api/models/download/status');
    if(op==='space-list')return localQQJson('GET','/api/cleanup');
    if(op==='space-remove'){confirmed();if(!Array.isArray(b.ids)||!b.ids.length||b.ids.length>400||b.ids.some(x=>typeof x!=='string'||!/^[a-f0-9]{64}$/.test(x)))refuse(400,'请选择最新清理清单中的文件。');return localQQJson('POST','/api/cleanup',{ids:b.ids});}
    confirmed();if(syntheticAcp)refuse(403,'合成环境不能下载模型或改变真实显存。');
    if(op==='model-download')return localQQJson('POST','/api/models/download',{asset:b.asset});
    if(op==='model-download-cancel')return localQQJson('POST','/api/models/download/cancel',{});
    if(op==='model-unload')return localQQJson('POST','/api/models/unload-vram',{});
    if(op==='gpu-reconcile')return localQQJson('POST','/api/resources/gpu/reconcile',{force:false});
    refuse(404,'维护操作不存在。');
  }
  async function invokeNativeQQ(op,b){
    if(lifetime.signal.aborted)throw Object.assign(Error('协调器正在停止。'),{statusCode:503});
    if(op==='state')return snapshot();
    if(op==='connection')return localQQJson('GET','/api/connection');
    if(op==='prepare')return localQQJson('POST','/api/prepare',{});
    if(op==='login-state'||op==='login-action')return nativeQQLogin({backend,bot,preference:committedReplyPreferences(),synthetic:syntheticAcp,request:b,open:op==='login-action'});
    const owner=checkPreferenceWrite(b,['history','history-media','history-output','test-start','test-clear','test-media','diagnose','context','manual-status','binding-presets'].includes(op)||op==='job'&&b.action==='skip'||op==='enabled'&&b.enabled===false);
    if(bot.online&&bot.account!==owner)throw Object.assign(Error('当前 QQ 账号已变化。'),{statusCode:409});
    if(op==='history'||op==='history-media'||op==='history-output'){
      if(bot.online&&bot.account!==owner)throw Object.assign(Error('活动 QQ 账号已变化，未读取旧历史。'),{statusCode:409});
      const binding=accountBinding(state,owner,b.id);
      if(!binding||binding.account!==owner||!(/^[a-f0-9]{20}$/).test(binding.id)||
        binding.legacyHistoryId!==undefined&&binding.legacyHistoryId!==null&&binding.legacyHistoryId!==''&&!(/^[a-f0-9]{20}$/).test(binding.legacyHistoryId))
        throw Object.assign(Error('历史不属于当前已核验的绑定或既有关联。'),{statusCode:403});
      const actualId=binding.legacyHistoryId||binding.id,sourceFile=directHistoryFile(actualId,owner);
      const physical=p=>fs.realpathSync.native(p),same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
      if(!same(physical(storeDir),path.resolve(storeDir)))throw Object.assign(Error('QQ 资料根未知。'),{statusCode:403});
      const st=fs.lstatSync(sourceFile,{throwIfNoEntry:false});if(st&&(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>32*1024*1024||!same(physical(sourceFile),path.resolve(sourceFile))))throw Object.assign(Error('QQ 历史文件未核验。'),{statusCode:403});
      // Read canonical live journal projection without workspace registerHistory
      // or migrations; neither showing nor opening a row writes media/QQ records.
      const rows=history(binding.id,owner);
      if(!Array.isArray(rows)||rows.length>100000)throw Object.assign(Error('QQ 原历史超出当前读取边界。'),{statusCode:413});
      const historyRevision=createHash('sha256').update(JSON.stringify(rows)).digest('hex');
      checkPreferenceWrite(b,true);
      if(b.historyRevision!==undefined&&b.historyRevision!==historyRevision)throw Object.assign(Error('QQ 原历史已改变，请刷新。'),{statusCode:409});
      const refs=row=>Array.isArray(row?.inputMedia)?row.inputMedia.filter(x=>x?.type==='image').slice(0,4):[];
      function chosenRef(row,index){
        const item=refs(row)[index];if(!item||typeof item.url!=='string'||item.source!=='upload'||item.vision_input!==true)return null;
        const choices=[binding.id,...(binding.legacyHistoryId?[binding.legacyHistoryId]:[])];
        for(const conversationId of choices){const prefix='/user/images/qq-incoming/'+owner+'/'+conversationId+'/';if(item.url.startsWith(prefix)&&/^[a-f0-9-]{36}\.(?:jpeg|png|webp|gif)$/.test(item.url.slice(prefix.length)))return {conversationId,item};}
        return null;
      }
      if(op==='history-output'){
        if(!nativeQQMediaOwner||!nativeMediaTrash||!bot.online||bot.account!==owner)throw Object.assign(Error('原 QQ 素材需要已核当前账号与本机素材服务。'),{statusCode:503});
        const row=rows[b.index],item=row?.role==='assistant'?row.output?.[b.outputIndex]:null;if(!item||!['image','audio'].includes(item.type)||typeof item.url!=='string'||!/^\/user\/(images|files)\//.test(item.url))throw Object.assign(Error('原角色输出素材不存在。'),{statusCode:404});
        const target={account:owner,bindingId:binding.id,url:item.url,type:item.type},assertCurrent=()=>{checkPreferenceWrite(b,true);if(!bot.online||bot.account!==owner||createHash('sha256').update(JSON.stringify(history(binding.id,owner))).digest('hex')!==historyRevision)throw Object.assign(Error('原 QQ 会话已变化。'),{statusCode:409});};
        let asset=await nativeMediaTrash.historyAsset(target);assertCurrent();
        if(asset.status==='unindexed'&&b.action==='view'){await workspace.registerHistory(binding,owner,[{...row,output:[item]}],b.index);assertCurrent();asset=await nativeMediaTrash.historyAsset(target);assertCurrent();}
        if(b.action==='remove'){
         if(asset.status!=='active')throw Object.assign(Error('原素材不在当前已核索引。'),{statusCode:409});
         try{await nativeMediaTrash.historyRemove({id:asset.id,revision:asset.revision,requestId:b.requestId,confirmed:true},{...target,rowIndex:b.index,outputIndex:b.outputIndex,revision:historyRevision});}catch(e){throw Object.assign(e,{statusCode:e.status||409});}
         assertCurrent();asset=await nativeMediaTrash.historyAsset(target);
        }else if(b.action==='restore'){
         if(asset.status!=='trashed')throw Object.assign(Error('原素材没有本账号可恢复回执。'),{statusCode:409});
         try{await nativeMediaTrash.historyRestore({trashId:asset.trashId,revision:asset.revision,requestId:b.requestId,confirmed:true});}catch(e){throw Object.assign(e,{statusCode:e.status||409});}
         assertCurrent();asset=await nativeMediaTrash.historyAsset(target);
        }
        if(b.action==='view'&&asset.status==='active'){const media=await nativeMediaTrash.historyBytes({id:asset.id,revision:asset.revision});assertCurrent();return {status:'active',type:item.type,mime:media.mime,data:media.bytes.toString('base64'),canTrash:true,canRestore:false};}
        assertCurrent();return {status:asset.status,type:item.type,canTrash:asset.status==='active',canRestore:asset.status==='trashed'};
      }
      if(op==='history-media'){
        const ref=chosenRef(rows[b.index],b.attachment);if(!ref)throw Object.assign(Error('选定历史附件不存在或没有已核定的本机映射。'),{statusCode:404});
        const [img]=readScopedNativeQQImages({dataRoot:data,storageRoot:resolvedPaths.managed?resolvedPaths.storageRoot:undefined,scope:{channel:'qq',accountId:owner,conversationId:ref.conversationId,roleId:binding.character,actorId:binding.target},items:[ref.item],expected:1});
        checkPreferenceWrite(b,true);const seen=history(binding.id,owner);if(createHash('sha256').update(JSON.stringify(seen)).digest('hex')!==historyRevision)throw Object.assign(Error('QQ 历史已更新。'),{statusCode:409});
        return {mime:img.mimeType,data:img.data};
      }
      const end=b.end===undefined?rows.length:Math.min(rows.length,b.end),start=Math.max(0,end-50);
      return {account:owner,id:binding.id,historyRevision,start,end,total:rows.length,hasOlder:start>0,associated:!!binding.legacyHistoryId,rows:rows.slice(start,end).map((row,k)=>{
        const content=typeof row.text==='string'?row.text:Array.isArray(row.output)?row.output.filter(x=>x?.type==='text'&&typeof x.text==='string').map(x=>x.text).join('\n'):'';
        return {index:start+k,role:['user','assistant','manual'].includes(row.role)?row.role:'unknown',time:Number.isFinite(row.time)?row.time:typeof row.time==='string'?row.time.slice(0,40):null,text:content.slice(0,12000),truncated:content.length>12000,imageCount:Number.isInteger(row.imageCount)?row.imageCount:0,attachments:refs(row).map((_,index)=>({index,kind:'image',title:'收到的 QQ 图片 '+(index+1),available:!!chosenRef(row,index)})),generated:row.role==='assistant'&&Array.isArray(row.output)?row.output.flatMap((item,index)=>['image','audio'].includes(item?.type)&&typeof item.url==='string'&&/^\/user\/(images|files)\//.test(item.url)?[{index,type:item.type,title:item.type==='image'?'角色生成的配图':'角色生成的语音',available:!!nativeQQMediaOwner&&!!nativeMediaTrash&&bot.online&&bot.account===owner}]:[]).slice(0,40):[]};
      })};
    }
    if(op==='contacts'){const r=await localQQJson('GET','/api/contacts?refresh='+(b.refresh?'1':'0'));checkPreferenceWrite(b);if(r.account!==owner)throw Object.assign(Error('联系人账号发生变化。'),{statusCode:409});return r;}
    if(op==='bind'||op==='policy-preview'){
      if(!characters().some(r=>r.file===b.character))throw Object.assign(Error('角色不属于当前 Web 资料。'),{statusCode:422});
      const prior=visibleBindings(owner).find(r=>r.kind===b.kind&&r.target===b.target);
      if(op==='policy-preview')return nativePolicyDisclosure(validateBinding({...prior,...b}),b.revision);
      if(b.policy!==undefined&&nativePolicyDisclosure(validateBinding({...prior,...b}),b.revision).policyReceipt!==b.policyReceipt)throw Object.assign(Error('模型接收方已变化，请重新确认。'),{statusCode:409});
      // Preserve old policy and fields the new UI does not change. No implicit
      // role replacement, history association, preference enablement or send.
      return localQQJson('POST','/api/binding',{...prior,...b});
    }
    if(op==='enabled')return localQQJson('POST','/api/enabled',b);
    if(op==='binding-presets'){
      if(!characters().some(c=>c.file===b.character))throw Object.assign(Error('角色不属于当前原资料。'),{statusCode:403});
      if(workspace.store.nativeBinding)workspace.store.assertNativeFile();return {character:b.character,presets:(workspace.store.data.presets||[]).filter(p=>p.character===b.character)};
    }
    if(['associate-history','context','compact','manual-start','manual-status'].includes(op)){
      const binding=accountBinding(state,owner,b.id);if(!binding||binding.account!==owner)throw Object.assign(Error('会话不属于当前账号。'),{statusCode:403});
      if(op==='associate-history')return localQQJson('POST','/api/binding/associate-history',b);
      if(op==='context'){const out=await localQQJson('GET','/api/context?id='+encodeURIComponent(b.id));checkPreferenceWrite(b,true);return {...out,canCompact:out.canCompact===true&&(!syntheticAcp||injectedDiagnostic()),...(syntheticAcp&&!injectedDiagnostic()?{unavailableReason:'本机隔离资料没有批准的合成摘要模型，不会调用外部连接。'}:{})};}
      if(op==='compact'){if(syntheticAcp&&!injectedDiagnostic())throw Object.assign(Error('本次隔离没有已核验合成模型。'),{statusCode:503});return localQQJson('POST','/api/compact',b);}
      const prior=state.manualDelivery?.[owner+':'+b.operationId];
      if(op==='manual-status'){if(prior&&prior.bindingId!==binding.id)throw Object.assign(Error('人工操作属于另一会话。'),{statusCode:403});return {status:prior?.status||'absent',operationId:b.operationId};}
      if(syntheticAcp&&runtime===liveRuntime)throw Object.assign(Error('隔离程序不能向真实QQ发送。'),{statusCode:503});
      if(Object.values(state.manualDelivery||{}).some(m=>m.account===owner&&m.bindingId===binding.id&&m.status==='uncertain'))throw Object.assign(Error('该会话仍有人工送达结果待核对。'),{statusCode:409});
      return localQQJson('POST','/api/manual',b);
    }
    if(op==='test-start'){
      if(!canNativeDiagnostic())throw Object.assign(Error('本次宿主不提供已核验的工具自检。'),{statusCode:503});
      const binding=accountBinding(state,owner,b.id);if(!binding||binding.account!==owner)throw Object.assign(Error('自检会话不属于当前账号。'),{statusCode:403});
      const selected=b.testModel==='deepseek-flash'?{...binding,source:'deepseek',model:'deepseek-flash',effort:'auto'}:resolveEffectiveBinding(binding);
      if(b.testModel==='deepseek-flash'&&(syntheticAcp||!modelsRoutes.hasDeepSeekKey?.())||selected.source==='agy')throw Object.assign(Error('当前自检模型不可用，请选择已配置的 DeepSeek Flash 或支持工具的已保存会话。'),{statusCode:422});
      return diagnostics.start(selected);
    }
    if(op==='diagnose'){
      const job=state.jobs.find(j=>j.id===b.id&&(j.operation==='agent-test'?j.diagnosticOwner===owner:j.account===owner));if(!job)throw Object.assign(Error('本账号没有该任务。'),{statusCode:403});
      const head=queueHead(state.jobs);
      return runReadOnlyDiagnostics({symptom:'qq',probes:{probeQQ:async()=>({online:bot.online&&bot.account===owner,job:{status:job.status,uncertain:job.id===head?.id&&job.inFlight===job.sent.length&&job.account===owner,error:job.error}})}});
    }
    if(op==='test-media'){
      const job=state.jobs.find(j=>j.id===b.id&&j.operation==='agent-test'&&j.diagnosticOwner===owner),item=job?.output.filter(x=>['image','audio'].includes(x.type))[b.index];
      if(!item||typeof item.url!=='string')throw Object.assign(Error('本机自检产物不存在。'),{statusCode:404});
      const m=/^\/user\/(images|files)\/(agent-[a-f0-9-]{36}\.(png|wav))$/.exec(item.url);if(!m||(m[1]==='images'?(item.type!=='image'||m[3]!=='png'):(item.type!=='audio'||m[3]!=='wav')))throw Object.assign(Error('未确认自检产物类型。'),{statusCode:422});
      const logical=path.join(data,'user',m[1]),target=runtime===liveRuntime&&resolvedPaths.managed?path.join(resolvedPaths.storageRoot,'Library',m[1]==='images'?'Images':'Audio','QQ'):path.resolve(logical),same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
      if(!same(fs.realpathSync.native(logical),target)||!same(fs.realpathSync.native(target),target)||!fs.lstatSync(target).isDirectory())throw Object.assign(Error('自检产物目录未核验。'),{statusCode:403});
      const filename=path.join(target,m[2]),s=fs.lstatSync(filename,{bigint:true});if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size>6291456n||!same(fs.realpathSync.native(filename),filename))throw Object.assign(Error('自检产物未核验。'),{statusCode:403});
      const fd=fs.openSync(filename,'r');let bytes;try{const tag=x=>[x.dev,x.ino,x.size,x.mtimeNs,x.ctimeNs].join(':'),before=fs.fstatSync(fd,{bigint:true});bytes=fs.readFileSync(fd);if(tag(s)!==tag(before)||tag(before)!==tag(fs.fstatSync(fd,{bigint:true}))||tag(before)!==tag(fs.lstatSync(filename,{bigint:true})))throw Object.assign(Error('自检产物已变化。'),{statusCode:409});}finally{fs.closeSync(fd);}
      if(m[3]==='png'?!bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')):bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE')throw Object.assign(Error('自检产物格式不符。'),{statusCode:422});
      checkPreferenceWrite(b,true);return {mime:m[3]==='png'?'image/png':'audio/wav',data:bytes.toString('base64')};
    }
    if(op==='test-clear'){
      const job=state.jobs.find(j=>j.id===b.id&&j.operation==='agent-test'&&j.diagnosticOwner===owner);if(!job)throw Object.assign(Error('本账号没有这份自检结果。'),{statusCode:403});
      await diagnostics.clear(job);return snapshot();
    }
    if(op==='budget-reconcile'||op==='manual-reconcile'){
      await localQQJson('POST',op==='budget-reconcile'?'/api/budgets/reconcile':'/api/manual/reconcile',b);return snapshot();
    }
    if(op==='job'){
      const j=state.jobs.find(x=>x.id===b.id&&x.account===owner);if(!j)throw Object.assign(Error('任务不属于当前账号。'),{statusCode:403});
      if(b.action==='continue-delivery'&&j.inFlight!==undefined||['resend','confirm-delivery'].includes(b.action)&&j.inFlight===undefined)throw Object.assign(Error('请重新读取该段实际送达状态。'),{statusCode:409});
      const route={skip:'/api/skip',resume:'/api/resume','confirm-delivery':'/api/confirm-delivery',resend:'/api/resend','continue-delivery':'/api/resend'}[b.action];
      await localQQJson('POST',route,b);return snapshot();
    }
    throw Object.assign(Error('未知 QQ 管理操作。'),{statusCode:404});
  }
  async function invokeNativeProvider(op,b){
    if(lifetime.signal.aborted||!resolvedPaths.managed||resolvedPaths.managedProfile!=='production')throw Object.assign(Error('模型账号只接受已批准正式宿主。'),{statusCode:503});
    if(b.provider==='agy'){
      const status=()=>{const d=agy.directory(),approved=managedEngineStatus('agy-acp',{root,verifyClosure:false});return {installed:approved.verified===true,acpAlive:agy.acp.alive===true,online:agy.acp.alive===true,models:d.models,modelsVerified:d.observed===true,quota:agy.quota.snapshot()};};
      if(op==='status')return status();
      if(op==='quota-policy')return agy.quota.readPolicy();
      if(op==='quota-policy-save'){const saved=agy.quota.savePolicy({revision:b.revision,policy:b.policy});publish('agy-quota',agy.quota.snapshot());return saved;}
      if(b.action==='login'){requireManagedEngine('agy-login',{root});await localQQJson('POST','/api/agy/login',{});return {ok:true};}
      if(b.action==='select'){requireManagedEngine('agy-acp',{root});const r=await localQQJson('POST','/api/agy/select',{modelId:b.modelId,effort:b.effort});return {ok:true,...r,...status()};}
      if(b.action==='refresh'){requireManagedEngine('agy-usage',{root});await agy.quota.refresh({force:true});return status();}
      throw Object.assign(Error('AGY 无已核准退出授权入口。'),{statusCode:503});
    }
    if(op==='status')return localQQJson('GET','/api/codex/status');
    if(!nativeGatewayGrant)throw Object.assign(Error('本机 Work 启动授权缺失。'),{statusCode:503});
    await ensureEngine('gateway',{signal:lifetime.signal});
    if(b.action==='login')return localQQJson('POST','/api/codex/login',{clientId:b.clientId||''});
    if(b.action==='select')return localQQJson('POST','/api/codex/select',{clientId:b.clientId});
    if(b.action==='logout')return localQQJson('POST','/api/codex/logout',{});
    if(b.action==='refresh'){await localQQJson('GET','/api/codex/quota?refresh=1');return localQQJson('GET','/api/codex/status');}
    throw Object.assign(Error('未知模型账号操作。'),{statusCode:400});
  }
  async function handleRequest(req, res) {
    try {
      if(req.url==='/_native-acp-tool/v1'){
        if(req.method!=='POST'||req.headers.host!=='127.0.0.1:'+req.socket.localPort||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)||!req.headers['content-type']?.startsWith('application/json'))return json(res,403,{error:'仅允许当前 ACP 本机工具会话。'});
        await agy.handleNativeTool(req,res,await bodyJson(req,64*1024),{signal:responseSignal(res)});return;
      }
      if(String(req.url||'').startsWith('/_native-backend/')){
        if(lifetime.signal.aborted||!nativeBackend)return json(res,503,{error:'当前安装没有已授权的原生后台。'});
        if(await nativeQQ?.handle(req,res))return;
        if(await nativeProviders?.handle(req,res))return;
        if(await nativeWebTools?.handle(req,res))return;
        if(await nativeWork?.handle(req,res))return;
        if(await nativeMedia?.handle(req,res))return;
        if(await nativeMediaTrash?.handle(req,res))return;
        if(await nativeMaintenance?.handle(req,res))return;
        if(await nativeVoiceProfiles?.handle(req,res))return;
        if(await nativeLoraManagement?.handle(req,res))return;
        if(await nativeDrawingReferences?.handle(req,res))return;
        if(await nativeMemoryDocs?.handle(req,res))return;
        if(await nativePresets?.handle(req,res))return;
        if(await nativeBackend.handle(req,res))return;
        return json(res,404,{error:'未知原生后台版本。'});
      }
      if (!['127.0.0.1', 'localhost'].some(host => req.headers.host === `${host}:${req.socket.localPort}`)) return json(res, 403, { error: '仅允许本机访问。' });
      const url = new URL(req.url, 'http://127.0.0.1');
      if(localMediaQualification&&/^(?:\/api\/(?:drawing|agent|voice|models|service|services|search|codex|deepseek)(?:\/|$))/.test(url.pathname))return json(res,403,{error:'本机媒体实测只接受当前窗口独立的单次工具台回执。'});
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
        if (effectiveOrigin === workerOrigin) return json(res, 403, { error: '请通过当前任务的素材合同读取。' });
        if (!hasValidBridgeToken(req, url, true, effectiveOrigin)) return json(res, 401, { error: '缺少或无效的本机工作台鉴权令牌。' });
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
          const owned = accountBinding(state,account,id);
          let media = owned && await readQQHistoryImage(data,account,owned.id,url.searchParams.get('file'));
          if (!media && owned?.legacyHistoryId) media = await readQQHistoryImage(data,account,owned.legacyHistoryId,url.searchParams.get('file'));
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
      const isCharacterCard = CHARACTER_CARD_ROUTES.has(url.pathname) && webOrigins.has(origin);
      const bodyLimit = isCharacterCard ? CARD_REQUEST_MAX : isReferenceUpload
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
      if (origin === workerOrigin) {
        const job = state.jobs.find(j => j.id === run.current && j.status === 'working' && (j.operation === 'agent-test' || j.account === bot.account));
        if (!workerRequestAllowed({ method: req.method, path: url.pathname, query: url.searchParams, body, job, now: now(), activeId: run.current, taskOwner: id => workerTaskOwners.get(id) })) return json(res, 403, { error: '当前执行任务没有此操作的授权。' });
      }
      if (CHARACTER_CARD_ROUTES.has(url.pathname)) {
        if (req.method!=='POST'||!webOrigins.has(origin)) return json(res,403,{error:'请从已认证的本机主角色工作台操作。'});
        return json(res,200,characterCardTransfer(url.pathname,body));
      }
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
          revision: body.revision ?? null, operationId: body.operationId,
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
          eventBus.sendFrame(res, `id: ${snapId}\nevent: resync\ndata: ${JSON.stringify({ reason: replay.reason, instanceId: serverId, seq: eventBus.seq, topics: ['qq', 'tasks', 'media', 'drawing', 'drawing-compare', 'agy-quota', 'codex-quota', 'model-download'] })}\n\n`);
        }
        const latestDraw = drawing.latest();
        const latestCompare = drawingComparison.latest?.();
        const dlSnap = modelsRoutes.snapshotDownload?.();
        const codexSnap = modelsRoutes.snapshotCodexQuota?.();
        if (!replay.resyncRequired) {
          for (const missed of replay.events) {
            if (!['qq', 'tasks', 'media', 'agy-quota', 'codex-quota'].includes(missed.topic)
                && !(latestCompare && missed.topic === 'drawing-compare')) {
              eventBus.sendFrame(res, `id: ${missed.instanceId}:${missed.seq}\nevent: ${missed.topic}\ndata: ${JSON.stringify(missed.payload)}\n\n`);
            }
          }
        }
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
        eventBus.sendFrame(res, frames.join(''));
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
      if (origin === workerOrigin && url.pathname === '/api/tasks' && req.method === 'POST') {
        const task = tasks.hub.create(body); workerTaskOwners.set(task.id, run.current); return json(res, 200, task);
      }
      if (await tasks.handle(req, res, url, body)) return;
      if (await workspace.handle(req, res, url, body)) return;
      if (url.pathname.startsWith('/api/agy/')) {
        if(nativeNoSt&&runtime===liveRuntime&&url.pathname==='/api/agy/tool')return json(res,410,{error:'原生 ACP 工具必须通过本轮专用授权。'});
        if(nativeCold&&['/api/agy/chat'].includes(url.pathname))return json(res,410,{error:'原生主站对话必须通过已授权后台会话。'});
        if(syntheticAcp&&['/api/agy/login','/api/agy/drawing'].includes(url.pathname))return json(res,503,{error:'隔离合成资料不能登录或调用真实引擎。'});
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请在网页酒馆操作反重力通道。' });
        if (url.pathname === '/api/agy/login' && req.method === 'POST') {
          // Explicit authenticated login attempt may switch accounts asynchronously. No old account data during it, even on failure.
          agy.quota.invalidateAccount?.();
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
        if(nativeNoSt)return json(res,410,{error:'当前安装没有旧的 ST Worker。'});
        if (origin !== workerOrigin) return json(res, 403, { error: '执行端来源无效。' });
        workerSeen = now();
        if (url.pathname === '/worker/next' && req.method === 'POST') {
          const head = queueHead(state.jobs), oldStatus = head?.status;
          if (head && !head.operation && coreBinding(accountBinding(state,head.account,head.binding.id),head.account)) { void pumpCoreQueue(); return json(res,200,{job:null}); }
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
                try { await prepareInputImages(job); } catch (error) { job.status = 'held'; job.error = error.message; run.current = null; await persist(); return json(res, 200, { job: null }); }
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
          try { runtime.authorizeWorker?.(job.binding); job.expires = now() + 600000; workerTaskOwners.clear(); }
          catch (error) {
            job.status = 'held'; job.error = error.message; run.current = null; await persist();
            return json(res, 200, { job: null });
          }
          if (job.imageCount) {
            try { await prepareInputImages(job); } catch (error) { job.status = 'held'; job.error = error.message; run.current = null; await persist(); return json(res, 200, { job: null }); }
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
      if (url.pathname === '/api/prepare' && req.method === 'POST') { if(syntheticQQ)return json(res,503,{ok:false,error:backend.disabledReason}); void prepare(); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/reload-worker' && req.method === 'POST') {
        if(nativeNoSt)return json(res,410,{error:'此安装没有旧 ST Worker。'});
        if(syntheticQQ)return json(res,503,{ok:false,error:backend.disabledReason});
        if (run.current || run.manual || preparation || workerPreparation || state.jobs.some(j => j.status === 'sending')) throw Error('请等待当前任务完成后刷新执行端。');
        run.manual = true;
        try { workerSeen = -Infinity; await reloadWorker(visibleBindings(replyPreferences().account), workerCredential); return json(res, 200, { ok: true }); }
        finally { run.manual = false; }
      }
      if (url.pathname === '/api/enabled' && req.method === 'POST') {
        if (typeof body.enabled !== 'boolean') throw Error('请选择开启或暂停自动回复。');
        const immediatePause = maybeImmediatePause(body, { globalFalse: !body.enabled, allowOfflinePause: !body.enabled });
        await commitPreference({
          immediatePause, confirmation: { account: body.account },
          prepare: () => {
            const account = checkPreferenceWrite(body, !body.enabled);
            if (body.enabled && !hasEnabledBinding(committedReplyPreferences())) throw Error('请至少保存并允许一个会话自动回复。');
            return { replyPreferences: saveReplyPreference(state.replyPreferences, account, body.enabled) };
          },
        });
        const nextPrefs = replyPreferences();
        if (body.enabled) {
          transportArmed=true;
          const nextHead = queueHead(state.jobs);
          const nextDispatch = resolveQueueDispatch(nextHead);
          if (nextHead?.status === 'queued' && coreHead(nextHead)) { void pumpCoreQueue(); }
          else if (nextHead?.status === 'queued' && nextDispatch.target === 'agy') {
            void pumpAgyQueue();
          }
          if ((needsWorker(nextPrefs) && !workerReady()) || !bot.online || (queuedWorker(nextHead,nextDispatch) && !workerReady())) {
            void prepareTransport({ forceWorker: queuedWorker(nextHead,nextDispatch) });
          }
        }
        return json(res, 200, snapshot());
      }
      if (url.pathname === '/api/binding' && req.method === 'POST') {
        if (run.current) throw Error('请等待当前任务完成后修改会话。');
        const binding = validateBinding(body);
        if(binding.source==='work'&&!nativeNoSt)throw Error('旧兼容安装不接管原生 Work 来源。');
        const immediatePause = maybeImmediatePause(body, { binding });
        await commitPreference({
          immediatePause, confirmation: { account: body.account, sessionKey: sessionKey(body.account, binding.kind, binding.target) },
          prepare: () => {
            if (run.current) throw Error('请等待当前任务完成后修改会话。');
            const account = checkPreferenceWrite(body);
            const previous = accountBinding(state, account, binding.id);
            if(nativeNoSt&&body.policyReceipt!==undefined&&nativePolicyDisclosure(binding,body.revision).policyReceipt!==body.policyReceipt)throw Object.assign(Error('模型接收方已变化，请重新确认。'),{statusCode:409});
            binding.scopedId = binding.id;
            if (previous) binding.id = previous.id;
            if(previous?.legacyHistoryId!==undefined&&previous.legacyHistoryId!==null&&previous.legacyHistoryId!==''){
              if(!/^[a-f0-9]{20}$/.test(previous.legacyHistoryId)||previous.account!==account)throw Object.assign(Error('原历史关联记录不完整，未覆盖绑定。'),{statusCode:409});
              binding.legacyHistoryId=previous.legacyHistoryId;
            }
            binding.bindingVersion = (previous?.bindingVersion || 0) + 1;
            if (previous && previous.character !== binding.character) throw Error('已有会话的角色已固定，本版本不支持更换，以免混入旧记忆。');
            if(nativeNoSt&&runtime===liveRuntime)provisionNativeQQBinding({webRoot:source,qqRoot:data,storageRoot:resolvedPaths.storageRoot,binding});else provisionBinding(binding);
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
        if (nextHead?.status === 'queued' && coreHead(nextHead)) { void pumpCoreQueue(); }
          else if (nextHead?.status === 'queued' && nextDispatch.target === 'agy') {
          void pumpAgyQueue();
        } else if (nextPrefs.enabled && (needsWorker(nextPrefs) || (queuedWorker(nextHead,nextDispatch))) && !workerReady()) {
          void prepareTransport({ forceWorker: queuedWorker(nextHead,nextDispatch) });
        }
        return json(res, 200, { id: binding.id, state: snapshot() });
      }
      if (url.pathname === '/api/binding/associate-history' && req.method === 'POST') {
        if(!webOrigins.has(origin) || body.confirmed!==true) throw Error('请在主程序中明确确认历史关联。');
        await commitPreference({ prepare() {
          const account=checkPreferenceWrite(body), b=accountBinding(state,account,body.id), legacy=legacyHistoryFor(b,account);
          if(!legacy) throw Error('没有可确认归属本账号、联系人和同一角色的旧历史。');
          if(run.current || accepting.size || state.jobs.some(j=>j.account===account && j.binding?.id===b.id && pendingStatuses.includes(j.status)) || history(b.id,account).length)
            throw Error('当前会话不为空或仍有待处理任务，拒绝覆盖或自动合并；请先核对两份记录。');
          return { bindings: state.bindings.map(old=>old===b?{...b,legacyHistoryId:legacy.id}:old),
            replyPreferences: { ...state.replyPreferences, revision: (state.replyPreferences?.revision || 0)+1 } };
        }}); return json(res,200,snapshot());
      }
      if (url.pathname === '/api/context' && req.method === 'GET') {
        const binding = accountBinding(state, replyPreferences().account, url.searchParams.get('id'));
        const activeAccount = bot.account || committedReplyPreferences().account;
        if (!binding || !activeAccount) throw Error('请先登录并选择已配置的会话。');
        const scope = JSON.stringify(['qq', activeAccount, binding.id]);
        if(nativeNoSt){const snap=readNativeContext(storeDir,{channel:'qq',accountId:activeAccount,conversationId:binding.id,roleId:binding.character}),effective=resolveEffectiveBinding(binding),thresholdK=binding.contextK||(binding.kind==='group'?64:256),canCompact=Boolean(bot.online&&bot.account===activeAccount&&nativeProviderId(effective.source));return json(res,200,{contextK:thresholdK,thresholdK,effectiveBudgetK:Math.max(1,thresholdK-4),canCompact,provider:effective.source,unavailableReason:canCompact?'':'请先确认 QQ 当前账号和已选模型；未将任务投入不能执行的队列。',route:'frost-native-v1',...snap.memory,scope,memory:workspace.store.memory(scope)});}
        return json(res, 200, { ...await contextInfo(binding, activeAccount), scope, memory: workspace.store.memory(scope) });
      }
      if (url.pathname === '/api/compact' && req.method === 'POST') {
        const binding = accountBinding(state, replyPreferences().account, body.id);
        const activeAccount = bot.account || committedReplyPreferences().account;
        if (!binding || !activeAccount) throw Error('请先连接 QQ 并保存此会话。');
        const effective = resolveEffectiveBinding(binding);
        if(nativeNoSt&&(!bot.online||bot.account!==activeAccount||!nativeProviderId(effective.source)))throw Error('请先确认 QQ 当前账号和已选模型，未加入无法执行的队列。');
        if (!nativeNoSt&&effective.source !== 'agy' && !workerReady()) throw Error('请先连接 QQ、准备执行端并保存此会话。');
        if (capacityUsed() >= maxBacklog) throw Error('QQ 队列已满。');
        if (state.jobs.some(j => j.binding.id === binding.id && j.operation === 'compact' && pendingStatuses.includes(j.status))) throw Error('此会话已有压缩任务，请等待完成。');
        const job = { id: randomUUID(), binding: { ...binding, source: effective.source, model: effective.model, effort: effective.effort }, account: activeAccount, kind: binding.kind, target: binding.target, operation: 'compact', status: 'queued', created: Date.now(), output: [], sent: [] };
        state.jobs.push(job); state.jobs = trimJobs(state.jobs); await persist();
        if(nativeNoSt)void pumpCoreQueue();else if (effective.source === 'agy') void pumpAgyQueue();
        return json(res, 200, { ok: true, id: job.id });
      }
      if (url.pathname === '/api/regenerate' && req.method === 'POST') {
        if(nativeNoSt)return json(res,409,{error:'原生素材重新生成需从当前素材库预览并明确确认原配方，未加入队列。'});
        const item = workspace.store.data.media.find(m => m.id === body.id && m.channel === 'qq');
        const binding = accountBinding(state, bot.account, item?.origin?.bindingId);
        if (!item?.recipe || !binding || item.origin.account !== bot.account || (!nativeNoSt&&!workerReady())) throw Error('请连接素材所属的 QQ 账号与执行端，并确认原会话仍然存在。');
        if (capacityUsed() >= maxBacklog) throw Error('QQ 队列已满。');
        const job = { id: randomUUID(), binding: { ...binding }, account: bot.account, kind: binding.kind, target: binding.target, operation: 'regenerate', mediaType: item.type, recipe: item.recipe, rawText: '', status: 'queued', created: Date.now(), output: [], sent: [] };
        state.jobs.push(job); state.jobs = trimJobs(state.jobs); await persist();if(nativeNoSt)void pumpCoreQueue();
        return json(res, 200, { ok: true, id: job.id });
      }
      if (url.pathname === '/api/skip' && req.method === 'POST') {
        const job = state.jobs.find(j => j.id === body.id);
        if (!job || (job.operation !== 'agent-test' && job.account !== replyPreferences().account) || !['queued', 'held', 'review', 'failed'].includes(job.status)) throw Error('只能跳过本账号等待或需要核对的任务。');
        pendingImages.delete(job.id);
        job.status = 'skipped'; job.skippedAt = Date.now(); await persist(); return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/history' && req.method === 'GET') {
        const { account } = replyPreferences();
        const binding = accountBinding(state, account, url.searchParams.get('id'));
        if (!binding) return json(res, 200, { messages: [], total: 0, start: 0 });
        const id = binding.id;
        const page = historyPage(account ? history(id, account) : [], url.searchParams);
        if (account) await workspace.registerHistory(binding, account, page.messages, page.start);
        return json(res, 200, { ...page, messages: workspace.visibleHistory(page.messages) });
      }
      if (url.pathname === '/api/budgets/review' && req.method === 'GET') {
        if (!webOrigins.has(origin) || !bot.online || url.searchParams.get('account')!==bot.account) return json(res,403,{error:'请在已登录的原账号核对额度。'});
        return json(res,200,{entries:budgetReviews(bot.account)});
      }
      if (url.pathname === '/api/budgets/reconcile' && req.method === 'POST') {
        if (!webOrigins.has(origin) || !bot.online || body.account!==bot.account || !['generated','not-generated'].includes(body.decision)) return json(res,403,{error:'请明确核对原账号与实际工具结果。'});
        const row=budgetReviews(bot.account,true).find(r=>r.bindingId===body.id && r.receipt===body.receipt);
        if(!row) return json(res,409,{error:'找不到待核对的额度，请刷新。'});
        await stateStore.commitBudgetReview({...row,generated:body.decision==='generated'});
        return json(res,200,{ok:true});
      }
      if (url.pathname === '/api/manual/status' && req.method === 'GET') {
        if (!webOrigins.has(origin) || !bot.online || url.searchParams.get('account') !== bot.account) return json(res,403,{error:'请在已登录的原账号核对操作。'});
        const op=url.searchParams.get('operationId');
        if(!validOperationId(op)) throw Error('发送操作编号无效。');
        const entry=state.manualDelivery?.[bot.account+':'+op];
        return json(res,200,{status:entry?.status || 'absent',operationId:op});
      }
      if (url.pathname === '/api/manual/reconcile' && req.method === 'POST') {
        if (!webOrigins.has(origin) || !bot.online || body.account !== bot.account || !validOperationId(body.operationId) || !['seen','not-seen'].includes(body.decision)) return json(res,403,{error:'请在原账号明确核对当前操作。'});
        const entry=state.manualDelivery?.[bot.account+':'+body.operationId];
        if(!entry || entry.bindingId!==body.id || entry.status!=='uncertain') return json(res,409,{error:'该操作已变化，请刷新后核对。'});
        entry.status = body.decision==='seen'?'confirmed-by-owner':'not-delivered-by-owner'; entry.reviewedAt=Date.now();
        await persist(); return json(res,200,{status:entry.status});
      }
      if (url.pathname === '/api/manual' && req.method === 'POST') {
        if (!webOrigins.has(origin)) return json(res, 403, { error: '请在主页面发送人工消息。' });
        if (!validOperationId(body.operationId)) throw Object.assign(Error('缺少稳定的人工发送编号，请刷新主程序后重新输入。'), { statusCode: 409 });
        if (!bot.online || body.account !== bot.account) throw Error('请确认当前 QQ 账号。');
        const opKey = body.account + ':' + body.operationId, fingerprint = createHash('sha256').update(JSON.stringify([body.id, String(body.text || '').slice(0, 12000)])).digest('hex');
        state.manualDelivery ??= {};
        const prior = state.manualDelivery[opKey];
        if (prior) {
          if (prior.fingerprint === fingerprint && ['confirmed','confirmed-by-owner'].includes(prior.status)) return json(res, 200, snapshot());
          throw Object.assign(Error('该人工发送操作已登记，未重新发送；请先在 QQ 核对送达状态。'), { statusCode: 409 });
        }
        const binding = accountBinding(state, replyPreferences().account, body.id);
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
          state.manualDelivery[opKey] = { account, bindingId: binding.id, fingerprint, status: 'uncertain', at: Date.now() };
          await persist();
          if (!bot.online || bot.account !== account) throw Error('账号已切换，已取消本次发送。');
          const receipt = await qqChannel.send({ account, kind:binding.kind, target:binding.target, segments:message });
          const messageId = confirmedMessageId(receipt);
          append({ binding, account, id: body.operationId }, { role: 'manual', text: String(body.text).slice(0, 12000) });
          Object.assign(state.manualDelivery[opKey], { status: 'confirmed', messageId }); await persist();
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
        if(job.executedBy==='core' && job.agent?.runs?.some(r=>r.tool!=='tavern_plan'))throw Error('本轮已经启动过工具；请核对已有产物并另起新请求，不会重复生成。');
        if (job.imageCount) {
          if (job.inputMedia?.length !== job.imageCount) throw Error('原图片不完整，请跳过并重新发送。');
          for (const item of job.inputMedia) mediaPath(item.url);
        }
        Object.assign(job, { binding: { ...binding, webSearch: Boolean((job.receivedWebSearch ?? job.binding.webSearch) && binding.webSearch) }, status: 'queued', error: '' });
        delete job.agent;
        delete job.policyResolved;
        await persist();
        const resumedDispatch = resolveQueueDispatch(job);
        if (coreHead(job)) void pumpCoreQueue();
        else if (resumedDispatch.target === 'agy') void pumpAgyQueue();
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
        if (job.inFlight !== undefined) {
          if (!body.delivery || body.confirmed !== true || body.decision !== 'verified-not-delivered' || !validOperationId(body.operationId)) {
            throw Object.assign(Error('发送结果未知，未重发。请先在 QQ 明确核对，确认未收到后再创建新的发送操作。'), { statusCode: 409 });
          }
          job.resendIntents ??= {};
          if (job.resendIntents[body.operationId]) throw Object.assign(Error('该人工新发操作已登记，不会重试。请刷新并核对状态。'), { statusCode: 409 });
        }
        const preferences = replyPreferences();
        if (job.account !== preferences.account || !(job.binding.source === 'agy' ? canEnqueue(preferences) : canReply(preferences)) || !sessionPreference(preferences, job.binding)) throw Error('请连接原账号和执行端，并确认已为此会话开启自动回复。');
        if (job.inFlight !== undefined) {
          const work = { index: job.inFlight, after: job.deliveryRevision, at: Date.now() };
          job.resendIntents[body.operationId] = work;
          // Pin the queue head immediately while the durable intent is being written.
          job.status = 'sending';
          try { await persist(); } catch (error) { job.status = 'review'; throw error; }
        }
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
  }
  const server=http.createServer(handleRequest);
  const search = new SearchRouter(installSearch(server));
  const localDocs = createLocalDocsStore({
    file: workspaceFile ? path.join(path.dirname(workspaceFile), 'local-docs.json') : path.join(resolvedPaths.dataDir, 'local-docs.json'),nativeBinding:memoryBridgeBinding,
  });
  const references = createReferenceLibrary({ root, search, directory: path.join(resolvedPaths.dataDir, 'drawing-references') });
  const nativeDrawingReferences=nativeGrant?createNativeDrawingReferenceBackplane({grant:nativeGrant,synthetic:syntheticAcp,root,paths:resolvedPaths,lifetimeSignal:lifetime.signal}):null;
  const characterArchive = resolvedPaths.managed&&nativeNoSt?createNativeDrawingArchive({storageRoot:resolvedPaths.storageRoot,charactersFile:resolvedPaths.charactersFile}).archive:createCharacterArchive({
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
    endpoints: ENDPOINTS,root,
    lifetimeSignal: lifetime.signal,
    injectedEnsureEngine,
  });

  // --- Production TavernAdapter + ConversationService (A2: full explicit inputs, zero reverse job lookup) ---
  const tavernAdapter = createTavernAdapter({ webDataDir: source, dataDir: resolvedPaths.dataDir });
  if(nativeNoSt)ownedConnections=runtime!==liveRuntime&&nativeCandidate?.connections||createNativeConnections({dataRoot:source,synthetic:syntheticQQ,agyService:agy,workBindingResolver:runtime!==liveRuntime?nativeCandidate?.workBindingResolver:async()=>{if(!nativeGatewayGrant)throw Object.assign(Error('正式 Work 服务未获本次授权。'),{statusCode:503});await ensureEngine('gateway',{signal:lifetime.signal});return modelsRoutes.nativeWorkGatewayBinding();}});
  const chatProviderRegistry = injectedChatProviders || (() => {
    const reg = createAdapterRegistry({ kind: 'chat-provider' });
    reg.register(createAgyChatProvider({ service:agy }));
    if(corePilot?.config.nativeProfile&&corePilot.config.source==='agy')reg.register(createAgyChatProvider({service:agy,id:'agy-native',nativePlan:true}));
    return reg;
  })();

  const chatProviderAccessor = {
    get(id) {
      if(nativeNoSt&&['agy-native','custom-native','deepseek-native','work-native'].includes(id))return ownedConnections.get(id);
      if (id && typeof chatProviderRegistry.get === 'function') {
        return chatProviderRegistry.get(id);
      }
      if (id) throw Error('所选模型提供方不可用：' + id);
      return chatProviderRegistry.current();
    },
    current: () => chatProviderRegistry.current(),
  };
  const conversationService = createConversationService({
    tavernAdapter,
    chatProviders: chatProviderAccessor,
  });

  // A host-supplied parity stamp is necessary but not sufficient. Compare this
  // exact scoped turn against the pinned, read-only formatter before a model call.
  const pilotConversationService = corePilot ? (() => {
    if(corePilot.config.nativeProfile){
      const nativeAssembler=nativeNoSt?createNativeTurnAssembler({resolveProfile:ownedQQProfile}):createBoundNativePromptAssembler({resolveProfile:qqCorePilot.nativeProfileResolver,referencePlan:qqCorePilot.referencePlan});
      const pinNativeAdmission=async({scope,providerId,modelId,identity})=>{
        const job=state.jobs.find(j=>j.id===run.current&&j.status==='working');
        if(!job||String(job.account)!==scope.accountId||job.binding.id!==scope.conversationId||job.binding.character!==scope.roleId||String(job.sender)!==scope.actorId||providerId!==(nativeNoSt?nativeProviderId(job.binding.source):corePilot.config.providerId)||!identity||identity.providerId!==providerId||identity.credentialRevision==null&&identity.generation==null)throw Error('独立提供方尚未确认本轮账号和凭据代次。');
        const safe={providerId,modelId,effort:job.binding.effort||'auto',...(identity.accountId!=null?{accountId:identity.accountId}:{}),...(identity.credentialRevision!=null?{credentialRevision:identity.credentialRevision}:{}),...(identity.generation!=null?{generation:identity.generation}:{})};
        if(job.providerAdmission&&JSON.stringify(job.providerAdmission)!==JSON.stringify(safe))throw Error('原任务的提供方账号、模型或凭据代次发生变化，请核对后重新发起。');
        job.providerAdmission=safe;await persist();return {allowed:true};
      };
      return createConversationService({tavernAdapter:{assemblePrompt:nativeAssembler},chatProviders:chatProviderAccessor,quotaCheck:pinNativeAdmission});
    }
    const compare = createGuardedPromptAssembler({referencePlan:qqCorePilot.referencePlan,resolveInput:qqCorePilot.resolveInput,
      enabledFor:()=>true});
    const promptAssembler=async args=>{
      // QQ storage supplies ACP-compatible {mimeType,data}. The cold compiler
      // compares ordered Chat Completions image parts, without mutating the
      // original bytes handed to the selected provider.
      const comparableImages=(args.images || []).map(im=>im?.mimeType && im?.data ? {type:'image_url',image_url:{url:'data:'+im.mimeType+';base64,'+im.data}} : im);
      const matched=await compare({...args,images:comparableImages});
      if (matched.promptRoute!=='candidate' || !matched.comparison?.equivalent) {
        throw Error('本次提示与冻结版不等价，未调用模型。需核对：'+(matched.comparison?.differences || ['prompt']).join('、'));
      }
      return matched;
    };
    return createConversationService({tavernAdapter:createTavernAdapter({webDataDir:source,dataDir:resolvedPaths.dataDir,promptAssembler}),chatProviders:chatProviderAccessor});
  })() : null;

  resourceManager = createResourceManager({
    taskHub: tasks.hub,
    ensureEngine,
    unloadOppositeOnColdStart: true,
    ...createEngineResourceHandlers({
      endpoints: ENDPOINTS,root,
      probeDeviceVram: runtime === liveRuntime ? createNvidiaSmiProbe({root}) : null,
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
    getAgyQuota: () => agy.quota.snapshot(), nativeGatewayGrant,
    getSearchStatus: () => search.status,
    readWebSettings,
  });
  const agentRoutes = createAgentRoutes({
    root, source, workerOrigin, webSessions, state, tasks, workspace,
    getAgent: () => agent,
    getDiagnostics: () => diagnostics, nativeDiagnostics: nativeNoSt,
    resolveEffectiveBinding, hasDeepSeekKey: modelsRoutes.hasDeepSeekKey,
    agentContext, imageDefaults, persist, json,
  });
  if(localMediaQualification){
    const service=createAgentService({root,tasks:tasks.hub,resourceManager,ensureEngine,workspace:workspace.store,search:null,characterArchive:{matchText:()=>[]},loraCatalog:null,resolveContext:()=>{throw Error('资格仅允许单次独立语音。');}});
    qualificationSpeechAgent={executeSingleStep(input){if(input?.step!=='speech'||input.context?.channel!=='web')throw Error('资格只允许独立本机语音。');return service.executeSingleStep(input);},close:()=>service.close?.()};
  }
  const cleanup = createGlobalCleanup({ root, source, resolvedPaths, getProtected: () => {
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
    resourceManager: (runtime!==liveRuntime && injectedAgentExecutors)||syntheticQQ?null:resourceManager,
    ensureEngine,
    ...(runtime!==liveRuntime && injectedAgentExecutors ? {executors:injectedAgentExecutors}:syntheticQQ?{executors:createSyntheticWebAgentExecutors({source,storageRoot:resolvedPaths.storageRoot})}:{}),
    workspace: workspace.store,
    search,
    characterArchive: { matchText: matchAllCharacters },
    loraCatalog,
    resolveContext: agentContext,
    async beforeStep({ step, context, run: stepRun }) {
      if (context?.channel !== 'qq' || !['image', 'speech'].includes(step)) return;
      const bindingId = context.origin?.bindingId;
      const account = context.origin?.account;
      const binding = bindingId ? state.bindings.find(b => b.id === bindingId) : null;
      const policy = normalizeBindingPolicy(binding?.policy);
      if (!policy.enabled || !account || !binding) return;
      const kind = step === 'speech' ? 'voice' : 'image';
      const limit = kind === 'voice' ? policy.dailyVoiceLimit : policy.dailyImageLimit;
      const verdict = dailyBudgets.reserve({ account, bindingId: binding.id, kind, limit, stepKey: `${context.key}:${stepRun.id}` });
      if (!verdict.allowed) {
        throw Object.assign(Error(verdict.reason), { code: 'BUDGET_EXCEEDED', retryable: false });
      }
      stepRun.budgetReservation = { account, bindingId: binding.id, date: verdict.date, token: verdict.token };
      await persist();
    },
    async afterStep({ step, context, run: stepRun }) {
      if (stepRun.budgetReservation && dailyBudgets.settle({ ...stepRun.budgetReservation, success: true })) await persist();
    },
    async failedStep({ run: stepRun, error, outputObserved }) {
      if (stepRun.budgetReservation && dailyBudgets.settle({ ...stepRun.budgetReservation, uncertain: outputObserved || error?.resourceUnconfirmed })) await persist();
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
  diagnostics = nativeNoSt?{
    async start(binding){
      if(!canNativeDiagnostic())throw Object.assign(Error('合成隔离资料不能使用真实模型或设备执行工具自检。'),{statusCode:503});
      if(run.current||run.manual||state.jobs.some(j=>j.operation==='agent-test'&&['queued','working'].includes(j.status)))throw Error('已有任务或自检在运行。');
      const owner=replyPreferences().account;
      if(!owner||!accountBinding(state,owner,binding.id)||binding.account!==owner)throw Error('当前已选择账号没有此 QQ 会话。');
      if(!nativeProviderId(binding.source)||typeof binding.model!=='string'||!binding.model)throw Error('自检需已明确选择的原生模型。');
      // No production role card, notes, avatar, memories or history enter this diagnostic turn.
      const id=randomUUID(),temp=randomBytes(10).toString('hex'),character='diagnostic.png';
      const scope={channel:'qq',accountId:'diagnostic',conversationId:temp,roleId:character,actorId:'diagnostic'};
      const text='这是本机工具自检，不向 QQ 发消息。请提交计划并依次执行：公开检索浏览器官方帮助，快速模式绘制一朵白色玫瑰（512×768），快速语音说这是酒馆工具链验收。完成后给出简短结论。';
      const job={id,operation:'agent-test',diagnosticOwner:owner,diagnosticBindingId:binding.id,executedBy:'core',releaseId:'frost-native-v1',status:'working',created:now(),account:'diagnostic',kind:'private',nickname:'本机自检',text,rawText:text,
        binding:{id:temp,character,label:'本机工具自检',source:binding.source,model:binding.model,effort:binding.effort||'auto',webSearch:true,imageMode:'preview',voiceMode:'preview',enabled:false},output:[],sent:[]};
      state.jobs.push(job);run.current=id;try{await persist();}catch(e){state.jobs=state.jobs.filter(j=>j!==job);run.current=null;throw e;}
      void trackMutator((async()=>{
        let lease;
        const assertCurrent=()=>{lifetime.signal.throwIfAborted();if(run.current!==id||job.status!=='working'||replyPreferences().account!==owner||!accountBinding(state,owner,binding.id))throw Error('原自检授权已变化，不重新执行。');};
        try{
          const chosen={...job.binding};
          lease=ownedConnections.allocate({scope,source:chosen.source,modelId:chosen.model,assertCurrent,...(chosen.source==='agy'?{}:{requestParams:{max_tokens:2048}})});
          const provider=ownedConnections.get(lease.providerId);
          if(!provider?.describe?.().capabilities?.includes('tavern-tools-v1'))throw Error('所选模型没有共享工具合同。');
          const port=createScopedToolPort({agent,resolveContext:()=>{assertCurrent();return agentContext({channel:'qq',id},workerOrigin);},signal:lifetime.signal,scope});
          const service=createConversationService({chatProviders:ownedConnections,tavernAdapter:{assemblePrompt:()=>({messages:[{role:'system',content:'固定合成自检；没有真实角色、资料或对话记忆。'+agent.catalog().policy},{role:'user',content:text}],promptRoute:'frost-native-v1',currentMessageIndex:1,assertCurrent})}});
          const r=await service.executeTurn({scope,requestId:'diagnostic-'+id,providerId:lease.providerId,accountRef:lease.accountRef,modelId:chosen.model,effort:chosen.effort,userText:text,kind:'private',webSearch:true,metadata:{toolPort:port},signal:lifetime.signal});
          assertCurrent();await complete({id,output:port.finalize(r.output)});
        }catch(e){if(run.current===id)await complete({id,error:'本机工具自检未全部完成：'+String(e.message).slice(0,300),output:[]}).catch(()=>{});}
        finally{lease?.release?.();}
      })());return {id};
    },
    async clear(job){
      if(!job||job.operation!=='agent-test'||['queued','working','sending'].includes(job.status))throw Error('自检任务不存在或尚未结束。');
      const artifacts=(job.agent?.runs||[]).filter(r=>r.result?.artifact).map(r=>r.result.artifact);
      await discardArtifacts(root,'qq',workspace.store,artifacts,runtime!==liveRuntime&&injectedDiagnostic()?{qqRuntimeDataDir:data}:undefined);state.jobs=state.jobs.filter(j=>j.id!==job.id);await persist();return {ok:true};
    }
  }:createDiagnostics({ root, data, state, workspace: workspace.store, persist, prepare: ensureWorker });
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
    if (transportArmed&&preferences.enabled && hasEnabledBinding(preferences) && !run.manual && now() >= retryPrepareAt
        && ((needsWorker(preferences) && !alive('worker-browser')) || backend.mode === 'local' && !alive('qq-adapter'))) void prepareTransport({ forceWorker: false });
    if (transportArmed&&preferences.enabled && bot.online && !run.current && !run.manual) { void pumpCoreQueue(); void pumpAgyQueue(); }
    else if (!run.current && !run.manual && queueHead(state.jobs)?.operation === 'compact' && resolveQueueDispatch(queueHead(state.jobs)).target === 'agy') void pumpAgyQueue();
    const signature = [bot.online, bot.account, workerReady(), Boolean(preparation), serviceError, bot.error].join('|');
    if (signature !== lastStatus) { lastStatus = signature; notifyState(); }
    const job = state.jobs.find(j => j.id === run.current);
    if (job?.status === 'working' && job.executedBy !== 'core' && job.binding?.source !== 'agy' && (now() - workerSeen > 30000 || (job.expires && job.expires <= now()) || (bot.online && job.account !== bot.account && job.operation !== 'agent-test'))) {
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
  if (runtime === liveRuntime && !syntheticQQ && !nativeCold) {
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
  if (transportArmed&&(backend.mode === 'external' || backend.mode === 'napcat' || replyPreferences().enabled && hasEnabledBinding(replyPreferences()))) void prepareTransport();
  let stopping;
  function stopServices() {
    return stopping ??= (async () => {
      // 1. Stop accepting new messages, dispatching, waits, timers, and SSE immediately.
      lifetime.abort();
      nativeBackend?.close();nativeWork?.close();nativeWebTools?.close();syntheticWork?.close();
      modelsRoutes.cancelModelDownload();
      resourceManager.close();
      qqChannel.disconnect();
      clearInterval(monitor); clearInterval(streamKeepalive); clearTimeout(stateNotify); clearTimeout(pageCloseTimer); clearTimeout(quotaWarmup);
      tasks.close();
      eventBus.closeAll();
      search.close();
      // 2. Drain all callbacks that can still mutate QQ state or history (images, sends, agent/agy).
      const results = await Promise.allSettled([
        drawingComparison.close(), drawing.close(), agent.close(), agy.close(), ...(qualificationSpeechAgent?[qualificationSpeechAgent.close()]:[]),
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
      await stateStore.closeClean();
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
