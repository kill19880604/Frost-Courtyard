import {qualificationComfyHeaders} from '../config/local-media-qualification.mjs';
import { drawingDrafts,validNativeDrawingOwner,sameNativeDrawingOwner } from './drafts.mjs';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { DRAWING_ENGINES, frostedWorkflowAdapter } from './workflow.mjs';
import { createComfyDrawingAdapter, requireDrawingEngine } from './engine-adapter.mjs';
export { nativePreview } from './engine-adapter.mjs';
import { saveDrawingImage } from './save.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';
import {assertManagedProtocol} from '../config/managed-execution.mjs';
import { DEFAULT_MODEL_REGISTRY, gpuBudget } from '../core/model-registry.mjs';

const COMFY = ENDPOINTS.comfyUrl, VOICE = ENDPOINTS.voiceUrl;
const finished = new Set(['done', 'failed', 'cancelled']);
const isConnRefused = error => error?.code === 'ECONNREFUSED' || error?.cause?.code === 'ECONNREFUSED' || error?.cause?.cause?.code === 'ECONNREFUSED';

async function request(base, route, { body, signal, binary = false, fetcher = fetch } = {}) {
  const voiceTok = base === VOICE && process.env.TAVERN_VOICE_TOKEN ? String(process.env.TAVERN_VOICE_TOKEN).trim() : '';
  const ownerHeaders=base===COMFY?qualificationComfyHeaders():{};
  const headers = {
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(voiceTok ? { 'X-Tavern-Token': voiceTok } : {}),
    ...ownerHeaders,
  };
  const res = await fetcher(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal || AbortSignal.timeout(10000),
    ...(Object.keys(ownerHeaders).length?{redirect:'error'}:{}),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    const nodeIssue = Object.values(detail.node_errors || {}).flatMap(node => node.errors || [])[0];
    throw Object.assign(Error(String(nodeIssue?.details || detail.error?.message || detail.detail || `服务 ${new URL(base).port} 返回 HTTP ${res.status}。`)), { definitiveRejection: [400,401,403,404,422].includes(res.status) });
  }
  return binary ? res : res.json();
}

export function createDrawingService({ tasks, resourceManager = null, registry = DEFAULT_MODEL_REGISTRY, ensureEngine = null, engineAdapter = null, workflowAdapter = frostedWorkflowAdapter, publish, root, source, addMedia, signal, draftDir, bridgeUrl = ENDPOINTS.bridgeUrl, fetcher = fetch, createSocket = url => new WebSocket(url, { handshakeTimeout: 6000, maxPayload: 4_000_000 }), idleUnloadMs = 10 * 60 * 1000 }) {
  const jobs = new Map();
  const store = draftDir && drawingDrafts(draftDir);
  const draftUrl = id => bridgeUrl + '/api/drawing/draft?id=' + id;
  for (const job of store?.list() || []) {
    job.result.url = draftUrl(job.id);
    jobs.set(job.id, job);
  }
  for (const job of store?.confirmed() || []) {
    // A closed/reopened desktop can show a confirmed image from its own archive
    // without contacting an inference server. Do not resurrect externally removed images.
    if (typeof source === 'string' && fs.existsSync(path.join(source,job.result.mediaUrl.slice(1)))) {
      job.result.url=job.result.mediaUrl; jobs.set(job.id,job);
    }
  }
  let idleTimer = null;
  const req = (base,route,opts={})=>{assertManagedProtocol(base===VOICE?'voice':'comfyui',base,{root});return request(base,route,{...opts,fetcher});};
  const engine = requireDrawingEngine(engineAdapter || createComfyDrawingAdapter({
    origin:COMFY,root,request:(route,opts)=>req(COMFY,route,opts), createSocket,
  }));
  if (workflowAdapter?.contractMajor !== 1 || !workflowAdapter.id || typeof workflowAdapter.prepare !== 'function' || typeof workflowAdapter.build !== 'function') throw Error('缺少匹配的绘图工作流适配器。');
  async function requestCancellation(job) {
    const externalId = job.engineId || job.id;
    const receipt = await engine.cancel(externalId).catch(()=>null);
    if (receipt?.acknowledged===true) job.cancelAck=true;
  }
  async function unloadIfIdle({ unloadVoice = false } = {}) {
    if ([...jobs.values()].some(j => !finished.has(j.status))) return false;
    if (tasks?.owner || tasks?.queue?.length) return false;
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (resourceManager) {
      if (unloadVoice) return (await resourceManager.unloadAll('manual')).ok;
      return (await resourceManager.unloadEngine(engine.resourceKey, 'manual')).status !== 'failed';
    }
    if (process.env.TAVERN_SHARED_COMFY !== '1') await engine.free().catch(() => {});
    if (unloadVoice && process.env.TAVERN_SHARED_VOICE !== '1') {
      await req(VOICE, '/unload', { body: {}, binary: true }).catch(() => {});
    }
    return true;
  }
  function scheduleIdleUnload() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (!idleUnloadMs || idleUnloadMs <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      void unloadIfIdle();
    }, idleUnloadMs);
    idleTimer.unref();
  }
  function trimJobs() {
    const removable = [...jobs.values()].filter(j => finished.has(j.status) && (j.status !== 'done' || j.result?.saved));
    for (const old of removable.slice(0, Math.max(0, removable.length - 20))) jobs.delete(old.id);
  }
  const snapshot = job => {
    const { id, engine, width, height, phase, status, step, total, stepMs, handoffFreeBytes, previewVersion, result, error, submittedAt, elapsedMs, seed, origin } = job;
    return { id, engine, width, height, phase, status, step, total, stepMs, handoffFreeBytes, previewVersion, result, error, submittedAt, elapsedMs, seed, origin };
  };
  const find = id => {
    if (!jobs.has(id)) throw Error('这个绘图任务已不存在。');
    return jobs.get(id);
  };
  function update(job, values) {
    if (Object.entries(values).every(([key, value]) => job[key] === value)) return;
    Object.assign(job, values);
    if (finished.has(job.status)) {
      job.preview = undefined;
      trimJobs();
    }
    publish('drawing', snapshot(job));
  }
  async function run(job, parameters, task) {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    const abort = AbortSignal.any([signal, AbortSignal.timeout(45 * 60 * 1000), job.cancel.signal]);
    const client = randomUUID();
    let socket, timer, ownsGpu = false, executionError;
    let submissionStarted = false, terminal = false;
    const engineId = () => job.engineId || job.id;
    let lastStepAt;
    const phase = name => {
      if (job.phase === name) return;
      lastStepAt = undefined;
      update(job, { phase: name, step: undefined, total: undefined, stepMs: undefined });
      tasks.update(task.id, { phase: name, progress: null });
    };
    const executeInGpu = async ({ setMeta, handoffVram } = {}) => {
      if (handoffVram) job.handoffFreeBytes = handoffVram.freeBytes;
      if (!resourceManager) {
        phase('释放语音显存');
        await req(VOICE, '/unload', { body: {} }).catch(error => {
          if (!isConnRefused(error)) throw error;
        });
      }
      socket = engine.openEvents({clientId:client, currentId:engineId, signal:abort, emit(event) {
        if (event.type==='start') { update(job,{status:'running'}); phase('加载绘图模型'); }
        else if (event.type==='phase') phase(event.phase);
        else if (event.type==='preview') { job.preview=event.frame; update(job,{previewVersion:job.previewVersion+1}); }
        else if (event.type==='terminal') { terminal=true; if(event.error)executionError=event.error; }
        else if (event.type==='progress') {
          const {phase:stageName,step,total}=event;
          if(job.phase===stageName && job.step===step)return;
          const now=performance.now(),stepMs=job.phase===stageName && lastStepAt!==undefined && step===job.step+1 ? Math.round(now-lastStepAt) : undefined;
          lastStepAt=now;
          update(job,{step,total,stepMs,phase:stageName});
          tasks.update(task.id,{phase:stageName,progress:{step,total},stepMs});
        }
      }});
      await socket.ready;
      phase(engine.label + ' 排队');
      const workflow = workflowAdapter.build(parameters);
      job.submitting = true; submissionStarted = true;
      setMeta?.({ promptId: job.id, submission: 'awaiting_receipt' });
      let submitted;
      try {
        submitted = await engine.submit({workflow,clientId:client,requestedId:job.id,signal:abort});
      } catch (error) { if (error.definitiveRejection) submissionStarted = false; throw error; }
      finally { job.submitting = false; }
      if (!submitted?.externalId) throw Error('引擎未确认绘图任务编号。');
      job.submittedAt = Date.now(); job.engineId = String(submitted.externalId);
      setMeta?.({ promptId: engineId(), submission: 'accepted' });
      if (job.cancelRequested || task.status === 'cancelling') {
        await requestCancellation(job);
        throw Error('已停止生成。');
      }
      for (;;) {
        abort.throwIfAborted();
        if (executionError) throw executionError;
        const item = await engine.query(engineId(),abort);
        if (item && item.state !== 'running') {
          terminal = item.terminal === true;
          if (!terminal) throw Error('引擎无法确认作业终态。');
          if (item.state === 'failed') throw item.error || Error('绘图作业失败。');
          if (item.state === 'cancelled' || job.cancelRequested || task.status === 'cancelling') throw Error('绘图引擎已停止采样。');
          const preview = item.output;
          if (!preview) throw Error('绘图已结束，但 ComfyUI 没有返回预览图。');
          job.previewOutput = preview;
          const outWidth = Number(preview.metadata?.width) || (parameters.hiresFix ? Math.round(parameters.width * parameters.hiresScale) : parameters.width);
          const outHeight = Number(preview.metadata?.height) || (parameters.hiresFix ? Math.round(parameters.height * parameters.hiresScale) : parameters.height);
          const done = {
            status: 'done', phase: '预览完成，待确认保存', elapsedMs: Date.now() - job.startedAt,
            result: { width: outWidth, height: outHeight, saved: false, url: engine.imageURL(preview) },
          };
          if (store) {
            const png = await engine.readImage(preview, abort);
            if (job.cancelRequested) throw Error('已停止生成。');
            done.result.width = png.readUInt32BE(16);
            done.result.height = png.readUInt32BE(20);
            await store.write({ ...snapshot(job), ...done, previewOutput: preview, recipe: job.recipe, startedAt: job.startedAt,...(job.nativeOwner?{nativeOwner:job.nativeOwner}:{}) }, png);
            done.result.url = draftUrl(job.id);
          }
          update(job, done);
          tasks.update(task.id, {
            status: 'done',
            phase: '待确认保存',
            artifacts: [{ type: 'image', url: done.result.url, label: DRAWING_ENGINES[parameters.engine]?.label || '绘图预览' }],
          });
          return;
        }
        if (job.cancelRequested || task.status === 'cancelling') {
          const stillQueued = await engine.queued(engineId(),abort).catch(()=>undefined);
          if (stillQueued === false && job.cancelAck) { terminal = true; throw Error('已停止生成。'); }
        }
        await new Promise(resolve => setTimeout(resolve, 650));
      }
    };
    try {
      // Wake dormant ComfyUI process outside the GPU lock so slow Python cold boot never stalls active VRAM leases.
      if (ensureEngine) {
        phase('唤醒本机绘图服务');
        await ensureEngine(engine.resourceKey, { signal: abort });
      }
      if (resourceManager) {
        await resourceManager.withGpuLease({
          engine: engine.resourceKey,
          existingTask: task,
          signal: abort,
          meta: { promptId: job.id, profileId: parameters.engine },
          ...gpuBudget(engine.resourceKey, parameters.engine, registry),
          autoHeartbeat: true,
        }, async lease => {
          try {
            await executeInGpu(lease);
          } catch (err) {
            if (submissionStarted && !terminal) err.resourceUnconfirmed = true;
            if (job.submittedAt && !terminal && (job.cancel.signal.aborted || abort.aborted || job.cancelRequested || task.status === 'cancelling')) {
              await requestCancellation(job);
              let confirmed = false;
              for (let attempt = 0; attempt < 20; attempt++) {
                const stillQueued=await engine.queued(engineId(),AbortSignal.timeout(3000)).catch(()=>undefined);
                if (job.cancelAck && stillQueued === false) {
                  confirmed = true;
                  break;
                }
                await new Promise(resolve => setTimeout(resolve, 400));
              }
              err.resourceUnconfirmed = !confirmed;
            }
            throw err;
          }
        });
      } else {
        await tasks.acquire(task.id, { signal: abort, engine: engine.resourceKey, meta: { promptId: job.id } });
        ownsGpu = true;
        timer = setInterval(() => tasks.heartbeat(task.id), 15000);
        timer.unref();
        await executeInGpu({});
      }
    } catch (error) {
      if (!resourceManager && submissionStarted && !terminal) {
        tasks.enterReconciling?.({ id:task.id, leaseGeneration:tasks.owner?.leaseGeneration, engine:engine.resourceKey,
          meta:{ promptId:engineId(), submission: job.submittedAt ? 'accepted' : 'awaiting_receipt' }, reason:'resource_unconfirmed', error:'外部作业终态未确认。' });
      }
      if (!resourceManager && job.submittedAt && (job.cancel.signal.aborted || abort.aborted || job.cancelRequested || task.status === 'cancelling')) {
        await requestCancellation(job);
      }
      const cancelled = job.cancel.signal.aborted || job.cancelRequested || task.status === 'cancelling' || /停止/.test(error.message);
      const message = cancelled ? '已停止生成。' : error.message;
      update(job, { status: cancelled ? 'cancelled' : 'failed', phase: cancelled ? '已停止' : '未完成', error: message, elapsedMs: Date.now() - job.startedAt });
      tasks.update(task.id, { status: cancelled ? 'cancelled' : 'failed', error: cancelled ? '' : message });
    } finally {
      clearInterval(timer);
      tasks.onCancel?.(task.id, null);
      socket?.close();
      if (ownsGpu) tasks.release(task.id);
      if (!resourceManager) scheduleIdleUnload();
    }
  }
  function start(body,nativeOwner=null) {
    if(nativeOwner&&(!store||!validNativeDrawingOwner(nativeOwner)||jobs.has(nativeOwner.requestId)||store.nativeExists(nativeOwner.requestId)))throw Error('本账号绘图任务编号已占用或无法证明原位持久化。');
    if ([...jobs.values()].some(job => !finished.has(job.status))) throw Error('已有绘图任务正在运行。');
    const parameters = workflowAdapter.prepare(body, registry);
    const origin = body.origin?.chatId ? {
      chatId: String(body.origin.chatId), avatar: body.origin.avatar || null, groupId: body.origin.groupId || null,
      name: String(body.origin.name || '当前聊天').slice(0, 100),
    } : null;
    const engineLabel = DRAWING_ENGINES[parameters.engine]?.label || registry.getProfile(parameters.engine)?.name || '绘图工作台';
    const task = tasks.create({ kind: 'image', channel: 'web', label: engineLabel, phase: '排队', cancellable: true, origin });
    const recipe = { ...parameters, workflow: parameters.engine, pipelineRev: workflowAdapter.revision, workflowAdapter: workflowAdapter.id, engineAdapter: engine.id };
    const job = {
      id: nativeOwner?.requestId||randomUUID(),...(nativeOwner?{nativeOwner:structuredClone(nativeOwner)}:{}),taskId: task.id, engine: parameters.engine, width: parameters.width, height: parameters.height, seed: parameters.seed,
      origin, recipe, startedAt: Date.now(), status: 'queued', phase: '排队', previewVersion: 0, cancel: new AbortController(),
    };
    jobs.set(job.id, job);
    tasks.onCancel?.(task.id, () => { void cancel(job.id).catch(() => {}); });
    job.running = run(job, parameters, task);
    return snapshot(job);
  }
  async function save(id) {
    const job = find(id);
    if (job.result?.saved) return snapshot(job);
    if (!job.previewOutput || job.status !== 'done') throw Error('成图预览尚未完成。');
    if (!job.saving) job.saving = (async () => {
      const png = store ? await store.read(id) : await engine.readImage(job.previewOutput);
      const stored = await saveDrawingImage({ root, source, id, png, origin: job.origin, recipe: job.recipe, addMedia });
      const result={...stored,url:stored.mediaUrl};
      if (store) await store.confirm({ ...snapshot(job), status:'done',phase:'已保存',result,startedAt:job.startedAt,...(job.nativeOwner?{nativeOwner:job.nativeOwner,recipe:job.recipe}:{}) });
      // Durable workspace link + receipt before dropping the PNG draft; retry uses the same artifact ID.
      store?.remove(id);
      update(job, { phase:'已保存',result });
      return snapshot(job);
    })().finally(() => { job.saving = undefined; });
    return job.saving;
  }
  async function cancel(id) {
    const job = find(id);
    if (finished.has(job.status)) return snapshot(job);
    job.cancelRequested = true;
    if (job.submitting) return snapshot(job);
    if (job.submittedAt) {
      await requestCancellation(job);
    } else job.cancel.abort(Error('已停止生成。'));
    return snapshot(job);
  }
  async function encoders({ wake = true, signal: reqSignal } = {}) {
    try {
      return await engine.catalog(reqSignal);
    } catch (error) {
      if (wake && ensureEngine && (isConnRefused(error) || /fetch failed/i.test(String(error?.message)))) {
        await ensureEngine(engine.resourceKey, { signal: reqSignal });
        return engine.catalog(reqSignal);
      } else {
        throw error;
      }
    }
  }
  // Drafts and confirmations are loaded from separate stores: insertion order after restart is not chronological.
  const latestJob = () => {
    let last;
    for (const job of jobs.values()) if (!last || (Number(job.startedAt) || 0) >= (Number(last.startedAt) || 0)) last = job;
    return last;
  };
  function protectedFiles() {
    const protectedJobs = [...jobs.values()].filter(job => !finished.has(job.status) || job.saving || job.status === 'done' && !job.result?.saved);
    return {
      preview: protectedJobs.flatMap(job => job.previewOutput ? [job.previewOutput.filename] : []),
      references: protectedJobs.flatMap(job => (job.recipe?.references || []).map(row => row.id).filter(Boolean)),
    };
  }
  return {
    async close() {
      clearTimeout(idleTimer);
      await Promise.all([...jobs.values()].flatMap(j => [j.running, j.saving]).filter(Boolean));
      clearTimeout(idleTimer);
    },
    draftWarnings: () => store?.warnings() || [],
    drafts: () => [...jobs.values()].filter(j => j.result && !j.result.saved).map(snapshot),
    draft: id => store.read(find(id).id),
    discard(id) {
      const job = find(id);
      if (!job.result || job.result.saved || job.saving) throw Error('只能丢弃未保存的草稿。');
      if(job.nativeOwner)store.nativeDiscardIntent(job.nativeOwner);
      store?.remove(id);
      jobs.delete(id);if(job.nativeOwner)store.nativeDiscardFinish(job.nativeOwner);
      publish('drawing', { id, status: 'discarded' });
      return { ok: true };
    },
    start:body=>start(body),startNative:(body,binding)=>{if(!validNativeDrawingOwner(binding))throw Error('本账号绘图所属回执无效。');return start(body,binding);},
    recoverNative(binding){if(!store||!validNativeDrawingOwner(binding))throw Error('不能核验原位的绘图所属回执。');const rec=store.nativeRecovery(binding);if(rec.state==='discarded')return {status:'discarded',id:binding.requestId};const job=jobs.get(binding.requestId);if(!job||!sameNativeDrawingOwner(job.nativeOwner,binding)||job.status!=='done'||!!job.result?.saved!==!!rec.job.result?.saved||JSON.stringify(job.recipe)!==JSON.stringify(rec.job.recipe)||job.result?.saved&&job.result.mediaUrl!==rec.job.result.mediaUrl)throw Error('绘图当前状态与持久原件不一致。');return {status:'done',id:job.id,recipe:job.recipe,saved:job.result.saved===true};},
    save, cancel, waitFor: id => jobs.get(id)?.running || Promise.resolve(), status: id => snapshot(find(id)), latest: () => latestJob() ? snapshot(latestJob()) : null,
    protectedFiles, encoders, preview: id => find(id).preview, unloadIfIdle,
  };
}
