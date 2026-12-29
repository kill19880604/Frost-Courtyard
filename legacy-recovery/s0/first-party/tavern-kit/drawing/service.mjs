import { drawingDrafts } from './drafts.mjs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import WebSocket from 'ws';
import {
  ANIMA_38B_ENCODER, ANIMA_38B_MODEL, ANIMA_ENCODER, ANIMA_MODELS, ANIMA_VAE, DRAWING_ENGINES,
  KREA2_ENCODER, KREA2_RAW_MODEL, KREA2_TURBO_MODEL, KREA2_VAE,
  MOSS_ENCODER, MOSS_VAE, MOSSYUME_MODEL,
  compatibleAnima38BEncoder, compatibleAnima38BModel, compatibleAnimaModel,
  compatibleKrea2Encoder, compatibleKrea2Model, compatibleKrea2Vae, krea2Variant,
  compatibleMossEncoder, compatibleMossModel, compatibleMossVae,
  drawingParameters, drawingWorkflow,
} from './workflow.mjs';
import { saveDrawingImage } from './save.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';
import { DEFAULT_MODEL_REGISTRY, gpuBudget } from '../core/model-registry.mjs';

const COMFY = ENDPOINTS.comfyUrl, VOICE = ENDPOINTS.voiceUrl;
const stages = {
  451: '加载绘图模型',
  466: '加载 Qwen3.5-4B 编码器',
  482: '加载 LoRA #1',
  483: '加载 LoRA #2',
  484: '加载 LoRA #3',
  453: '加载文本编码器',
  454: '加载 VAE',
  452: '编码正向提示词',
  459: '编码负面提示词',
  456: '准备潜空间画布',
  458: '采样',
  457: '解码初图',
  462: '高清放大',
  463: '编码精修潜空间',
  464: '高清精修',
  465: '解码成图',
  461: '生成预览',
};
const finished = new Set(['done', 'failed', 'cancelled']);
const isConnRefused = error => error?.code === 'ECONNREFUSED' || error?.cause?.code === 'ECONNREFUSED' || error?.cause?.cause?.code === 'ECONNREFUSED';

async function request(base, route, { body, signal, binary = false, fetcher = fetch } = {}) {
  const voiceTok = base === VOICE && process.env.TAVERN_VOICE_TOKEN ? String(process.env.TAVERN_VOICE_TOKEN).trim() : '';
  const headers = {
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(voiceTok ? { 'X-Tavern-Token': voiceTok } : {}),
  };
  const res = await fetcher(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal || AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    const nodeIssue = Object.values(detail.node_errors || {}).flatMap(node => node.errors || [])[0];
    throw Error(String(nodeIssue?.details || detail.error?.message || detail.detail || `服务 ${new URL(base).port} 返回 HTTP ${res.status}。`));
  }
  return binary ? res : res.json();
}

export function nativePreview(data, id) {
  if (data.length < 9) return;
  const code = data.readUInt32BE(0), tag = data.readUInt32BE(4);
  if (code === 1 && (tag === 1 || tag === 2)) return { type: tag === 2 ? 'image/png' : 'image/jpeg', bytes: data.subarray(8) };
  if (code !== 4 || tag >= data.length - 8) return;
  const meta = JSON.parse(data.toString('utf8', 8, 8 + tag));
  if ((meta.prompt_id && meta.prompt_id !== id) || !['image/png', 'image/jpeg'].includes(meta.image_type)) return;
  return { type: meta.image_type, bytes: data.subarray(8 + tag) };
}

function failure(data, fallback) {
  const node = stages[data.node_id] || fallback;
  const issue = String(data.exception_message || data.exception_type || 'ComfyUI 运行失败。').trim();
  const oom = /out of memory|OutOfMemory|MemoryError|paging file|页面文件/i.test(issue + ' ' + data.exception_type);
  return Error(`${node}：${oom ? '显存或内存不足，请检查系统页面文件或关闭占用内存的程序。' : ''}${issue.slice(0, 650)}`);
}

export function createDrawingService({ tasks, resourceManager = null, registry = DEFAULT_MODEL_REGISTRY, ensureEngine = null, publish, root, source, addMedia, signal, draftDir, bridgeUrl = ENDPOINTS.bridgeUrl, fetcher = fetch, createSocket = url => new WebSocket(url, { handshakeTimeout: 6000, maxPayload: 4_000_000 }), idleUnloadMs = 10 * 60 * 1000 }) {
  const jobs = new Map();
  const store = draftDir && drawingDrafts(draftDir);
  const draftUrl = id => bridgeUrl + '/api/drawing/draft?id=' + id;
  for (const job of store?.list() || []) {
    job.result.url = draftUrl(job.id);
    jobs.set(job.id, job);
  }
  let idleTimer = null;
  const req = (base, route, opts = {}) => request(base, route, { ...opts, fetcher });
  async function unloadIfIdle({ unloadVoice = false } = {}) {
    if ([...jobs.values()].some(j => !finished.has(j.status))) return false;
    if (tasks?.owner || tasks?.queue?.length) return false;
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (resourceManager) {
      if (unloadVoice) return (await resourceManager.unloadAll('manual')).ok;
      return (await resourceManager.unloadEngine('comfyui', 'manual')).status !== 'failed';
    }
    if (process.env.TAVERN_SHARED_COMFY !== '1') await req(COMFY, '/free', { body: { unload_models: true, free_memory: true }, binary: true }).catch(() => {});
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
  const viewRoute = file => '/view?' + new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || '', type: file.type || 'output' });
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
    let socket, timer, ownsGpu = false, active = false, executionError;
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
      const wsUrl = new URL('/ws?clientId=' + client, COMFY); wsUrl.protocol = 'ws:';
      socket = createSocket(wsUrl);
      socket.on('message', (bytes, binary) => {
        try {
          if (binary) {
            const frame = active && nativePreview(bytes, job.id);
            if (frame) { job.preview = frame; update(job, { previewVersion: job.previewVersion + 1 }); }
            return;
          }
          const { type, data = {} } = JSON.parse(bytes.toString());
          if (data.prompt_id !== job.id) return;
          if (type === 'execution_start') { active = true; update(job, { status: 'running' }); phase('加载绘图模型'); }
          if (type === 'executing' && stages[data.node]) phase(stages[data.node]);
          if (type === 'progress' && (String(data.node) === '458' || String(data.node) === '464')) {
            const stageName = String(data.node) === '464' ? '高清精修' : '采样';
            if (job.phase === stageName && data.value === job.step) return;
            const now = performance.now();
            const stepMs = job.phase === stageName && lastStepAt !== undefined && data.value === job.step + 1
              ? Math.round(now - lastStepAt) : undefined;
            lastStepAt = now;
            update(job, { step: data.value, total: data.max, stepMs, phase: stageName });
            tasks.update(task.id, { phase: stageName, progress: { step: data.value, total: data.max }, stepMs });
          }
          if (type === 'execution_error') executionError = failure(data, job.phase);
          if (type === 'execution_interrupted') executionError = Error('ComfyUI 已停止采样。');
        } catch (error) {
          if (!binary) console.warn('[Drawing] ComfyUI 事件读取失败:', error.message);
        }
      });
      socket.on('error', () => {});
      await once(socket, 'open', { signal: AbortSignal.any([abort, AbortSignal.timeout(7500)]) });
      phase('ComfyUI 排队');
      job.submitting = true;
      let submitted;
      try {
        submitted = await req(COMFY, '/prompt', { body: { prompt: drawingWorkflow(parameters), client_id: client, prompt_id: job.id }, signal: abort });
      } finally { job.submitting = false; }
      if (!submitted.prompt_id) throw Error('ComfyUI 未接受绘图任务。');
      job.submittedAt = Date.now();
      setMeta?.({ promptId: job.id });
      if (job.cancelRequested || task.status === 'cancelling') {
        await req(COMFY, '/queue', { body: { delete: [job.id] }, binary: true }).catch(() => {});
        await req(COMFY, '/interrupt', { body: { prompt_id: job.id }, binary: true }).catch(() => {});
        throw Error('已停止生成。');
      }
      for (;;) {
        abort.throwIfAborted();
        if (executionError) throw executionError;
        const history = await req(COMFY, '/history/' + encodeURIComponent(job.id), { signal: abort });
        const item = history[job.id];
        if (item) {
          if (item.status?.status_str === 'error') {
            const error = item.status.messages?.find(entry => entry[0] === 'execution_error')?.[1] || {};
            throw failure(error, job.phase);
          }
          if (item.status?.status_str === 'interrupted' || job.cancelRequested || task.status === 'cancelling') throw Error('ComfyUI 已停止采样。');
          const preview = Object.values(item.outputs || {}).flatMap(output => output.images || []).find(image => image.filename);
          if (!preview) throw Error('绘图已结束，但 ComfyUI 没有返回预览图。');
          job.previewOutput = preview;
          const outWidth = Number(preview.metadata?.width) || (parameters.hiresFix ? Math.round(parameters.width * parameters.hiresScale) : parameters.width);
          const outHeight = Number(preview.metadata?.height) || (parameters.hiresFix ? Math.round(parameters.height * parameters.hiresScale) : parameters.height);
          const done = {
            status: 'done', phase: '预览完成，待确认保存', elapsedMs: Date.now() - job.startedAt,
            result: { width: outWidth, height: outHeight, saved: false, url: COMFY + viewRoute(preview) },
          };
          if (store) {
            const png = Buffer.from(await (await req(COMFY, viewRoute(preview), { binary: true, signal: abort })).arrayBuffer());
            if (job.cancelRequested) throw Error('已停止生成。');
            done.result.width = png.readUInt32BE(16);
            done.result.height = png.readUInt32BE(20);
            await store.write({ ...snapshot(job), ...done, previewOutput: preview, recipe: job.recipe, startedAt: job.startedAt }, png);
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
          const queue = await req(COMFY, '/queue', { signal: abort }).catch(() => null);
          const stillQueued = queue && [...(queue.queue_running || []), ...(queue.queue_pending || [])].some(row => row[1] === job.id);
          if (queue && !stillQueued) throw Error('已停止生成。');
        }
        await new Promise(resolve => setTimeout(resolve, 650));
      }
    };
    try {
      // Wake dormant ComfyUI process outside the GPU lock so slow Python cold boot never stalls active VRAM leases.
      if (ensureEngine) {
        phase('唤醒本机绘图服务');
        await ensureEngine('comfyui', { signal: abort });
      }
      if (resourceManager) {
        await resourceManager.withGpuLease({
          engine: 'comfyui',
          existingTask: task,
          signal: abort,
          meta: { promptId: job.id, profileId: parameters.engine },
          ...gpuBudget('comfyui', parameters.engine, registry),
          autoHeartbeat: true,
        }, async lease => {
          try {
            await executeInGpu(lease);
          } catch (err) {
            if (job.submittedAt && (job.cancel.signal.aborted || abort.aborted || job.cancelRequested || task.status === 'cancelling')) {
              await req(COMFY, '/queue', { body: { delete: [job.id] }, binary: true }).catch(() => {});
              await req(COMFY, '/interrupt', { body: { prompt_id: job.id }, binary: true }).catch(() => {});
              let confirmed = false;
              for (let attempt = 0; attempt < 20; attempt++) {
                const queue = await req(COMFY, '/queue', { signal: AbortSignal.timeout(3000) }).catch(() => null);
                if (queue && ![...(queue.queue_running || []), ...(queue.queue_pending || [])].some(row => row[1] === job.id)) {
                  confirmed = true;
                  break;
                }
                await new Promise(resolve => setTimeout(resolve, 400));
              }
              if (!confirmed) err.resourceUnconfirmed = true;
            }
            throw err;
          }
        });
      } else {
        await tasks.acquire(task.id, { signal: abort, engine: 'comfyui', meta: { promptId: job.id } });
        ownsGpu = true;
        timer = setInterval(() => tasks.heartbeat(task.id), 15000);
        timer.unref();
        await executeInGpu({});
      }
    } catch (error) {
      if (!resourceManager && job.submittedAt && (job.cancel.signal.aborted || abort.aborted || job.cancelRequested || task.status === 'cancelling')) {
        await req(COMFY, '/queue', { body: { delete: [job.id] }, binary: true }).catch(() => {});
        await req(COMFY, '/interrupt', { body: { prompt_id: job.id }, binary: true }).catch(() => {});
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
  function start(body) {
    if ([...jobs.values()].some(job => !finished.has(job.status))) throw Error('已有绘图任务正在运行。');
    const parameters = drawingParameters(body, { registry });
    const origin = body.origin?.chatId ? {
      chatId: String(body.origin.chatId), avatar: body.origin.avatar || null, groupId: body.origin.groupId || null,
      name: String(body.origin.name || '当前聊天').slice(0, 100),
    } : null;
    const engineLabel = DRAWING_ENGINES[parameters.engine]?.label || registry.getProfile(parameters.engine)?.name || '绘图工作台';
    const task = tasks.create({ kind: 'image', channel: 'web', label: engineLabel, phase: '排队', cancellable: true, origin });
    const recipe = { ...parameters, workflow: parameters.engine, pipelineRev: 7 };
    const job = {
      id: randomUUID(), taskId: task.id, engine: parameters.engine, width: parameters.width, height: parameters.height, seed: parameters.seed,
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
      const png = store ? await store.read(id) : Buffer.from(await (await req(COMFY, viewRoute(job.previewOutput), { binary: true })).arrayBuffer());
      const stored = await saveDrawingImage({ root, source, id, png, origin: job.origin, recipe: job.recipe, addMedia });
      store?.remove(id);
      update(job, { phase: '已保存', result: { ...stored, url: COMFY + viewRoute(stored.comfyOutput) } });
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
      await req(COMFY, '/queue', { body: { delete: [id] }, binary: true }).catch(() => {});
      await req(COMFY, '/interrupt', { body: { prompt_id: id }, binary: true }).catch(() => {});
    } else job.cancel.abort(Error('已停止生成。'));
    return snapshot(job);
  }
  async function encoders({ wake = true, signal: reqSignal } = {}) {
    let nodes;
    try {
      nodes = await req(COMFY, '/object_info', { signal: reqSignal });
    } catch (error) {
      if (wake && ensureEngine && (isConnRefused(error) || /fetch failed/i.test(String(error?.message)))) {
        await ensureEngine('comfyui', { signal: reqSignal });
        nodes = await req(COMFY, '/object_info', { signal: reqSignal });
      } else {
        throw error;
      }
    }
    const available = (type, field) => nodes[type]?.input?.required?.[field]?.[0] || [];
    const allUnets = available('UNETLoader', 'unet_name');
    const allClips = available('CLIPLoader', 'clip_name');
    const allClipTypes = available('CLIPLoader', 'type');
    const allVaes = available('VAELoader', 'vae_name');
    const allLoras = available('LoraLoaderModelOnly', 'lora_name');
    const mossModels = allUnets.filter(compatibleMossModel);
    const mossEncoders = allClips.filter(compatibleMossEncoder);
    const mossVaes = allVaes.filter(compatibleMossVae);
    const anima38bNodeReady = Boolean(nodes.Anima38BV2Loader && nodes.AnimaQwen35Loader && nodes.Anima38BV2Prompt);
    const anima38bModels = allUnets.filter(compatibleAnima38BModel);
    const anima38bEncoders = allClips.filter(compatibleAnima38BEncoder);
    const animaModels = allUnets.filter(compatibleAnimaModel);
    const krea2NativeReady = Boolean(allClipTypes.includes('krea2') && nodes.ConditioningZeroOut);
    const krea2Models = allUnets.filter(compatibleKrea2Model);
    const krea2TurboModels = krea2Models.filter(name => krea2Variant(name) === 'krea2-turbo');
    const krea2RawModels = krea2Models.filter(name => krea2Variant(name) === 'krea2-raw');
    const krea2CustomModels = krea2Models.filter(name => !krea2Variant(name));
    const krea2Encoders = allClips.filter(compatibleKrea2Encoder);
    const krea2Vaes = allVaes.filter(compatibleKrea2Vae);

    const missingMoss = [
      ...(!mossModels.length ? [MOSSYUME_MODEL] : []),
      ...(!mossEncoders.length ? [MOSS_ENCODER] : []),
      ...(!mossVaes.length ? [MOSS_VAE] : []),
    ];
    const missingAnima38b = [
      ...(!anima38bNodeReady ? ['comfyui-anima-3-8B 节点'] : []),
      ...(!anima38bModels.length ? [ANIMA_38B_MODEL] : []),
      ...(!anima38bEncoders.length ? [ANIMA_38B_ENCODER] : []),
      ...(!allClips.includes(ANIMA_ENCODER) ? [ANIMA_ENCODER] : []),
      ...(!allVaes.includes(ANIMA_VAE) ? [ANIMA_VAE] : []),
    ];
    const missingAnima = [
      ...(!allUnets.includes(ANIMA_MODELS.aesthetic) ? [ANIMA_MODELS.aesthetic] : []),
      ...(!allUnets.includes(ANIMA_MODELS.turbo) ? [ANIMA_MODELS.turbo] : []),
      ...(!allClips.includes(ANIMA_ENCODER) ? [ANIMA_ENCODER] : []),
      ...(!allVaes.includes(ANIMA_VAE) ? [ANIMA_VAE] : []),
    ];
    const missingKrea2Turbo = [
      ...(!krea2NativeReady ? ['ComfyUI 原生 Krea2 节点'] : []),
      ...(!krea2TurboModels.length ? [KREA2_TURBO_MODEL] : []),
      ...(!krea2Encoders.length ? [KREA2_ENCODER] : []),
      ...(!krea2Vaes.length ? [KREA2_VAE] : []),
    ];
    const missingKrea2Raw = [
      ...(!krea2NativeReady ? ['ComfyUI 原生 Krea2 节点'] : []),
      ...(!krea2RawModels.length ? [KREA2_RAW_MODEL] : []),
      ...(!krea2Encoders.length ? [KREA2_ENCODER] : []),
      ...(!krea2Vaes.length ? [KREA2_VAE] : []),
    ];
    return {
      connected: Boolean(nodes.UNETLoader && nodes.EmptyFlux2LatentImage && nodes.EmptySD3LatentImage),
      anima38bNodeReady,
      krea2NativeReady,
      mossModels,
      mossEncoders,
      mossVaes,
      anima38bModels,
      anima38bEncoders,
      animaModels,
      krea2Models,
      krea2TurboModels,
      krea2RawModels,
      krea2CustomModels,
      krea2Encoders,
      krea2Vaes,
      loras: allLoras,
      missingMoss,
      missingAnima38b,
      missingAnima,
      missingKrea2Turbo,
      missingKrea2Raw,
    };
  }
  const latestJob = () => [...jobs.values()].at(-1);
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
    drafts: () => [...jobs.values()].filter(j => j.result && !j.result.saved).map(snapshot),
    draft: id => store.read(find(id).id),
    discard(id) {
      const job = find(id);
      if (!job.result || job.result.saved || job.saving) throw Error('只能丢弃未保存的草稿。');
      store?.remove(id);
      jobs.delete(id);
      publish('drawing', { id, status: 'discarded' });
      return { ok: true };
    },
    start, save, cancel, waitFor: id => jobs.get(id)?.running || Promise.resolve(), status: id => snapshot(find(id)), latest: () => latestJob() ? snapshot(latestJob()) : null,
    protectedFiles, encoders, preview: id => find(id).preview, unloadIfIdle,
  };
}
