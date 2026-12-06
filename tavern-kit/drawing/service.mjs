import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import WebSocket from 'ws';
import {
  ANIMA_38B_ENCODER, ANIMA_38B_MODEL, ANIMA_ENCODER, ANIMA_MODELS, ANIMA_VAE, DRAWING_ENGINES,
  MOSS_ENCODER, MOSS_VAE, MOSSYUME_MODEL,
  compatibleAnima38BEncoder, compatibleAnima38BModel, compatibleAnimaModel,
  compatibleMossEncoder, compatibleMossModel, compatibleMossVae,
  drawingParameters, drawingWorkflow,
} from './workflow.mjs';
import { saveDrawingImage } from './save.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';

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
  const res = await fetcher(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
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

export function createDrawingService({ tasks, publish, root, source, addMedia, signal, fetcher = fetch, createSocket = url => new WebSocket(url, { handshakeTimeout: 6000, maxPayload: 4_000_000 }), idleUnloadMs = 10 * 60 * 1000 }) {
  const jobs = new Map();
  let idleTimer = null;
  const req = (base, route, opts = {}) => request(base, route, { ...opts, fetcher });
  async function unloadIfIdle({ unloadVoice = false } = {}) {
    if ([...jobs.values()].some(j => !finished.has(j.status))) return false;
    if (tasks?.owner || tasks?.queue?.length) return false;
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    await req(COMFY, '/free', { body: { unload_models: true, free_memory: true }, binary: true }).catch(() => {});
    if (unloadVoice) {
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
    const { id, engine, width, height, phase, status, step, total, previewVersion, result, error, submittedAt, elapsedMs, seed, origin } = job;
    return { id, engine, width, height, phase, status, step, total, previewVersion, result, error, submittedAt, elapsedMs, seed, origin };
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
    const phase = name => {
      update(job, { phase: name });
      if (task.phase !== name) tasks.update(task.id, { phase: name });
    };
    try {
      await tasks.acquire(task.id, { signal: abort });
      ownsGpu = true;
      timer = setInterval(() => tasks.heartbeat(task.id), 15000);
      timer.unref();
      phase('释放语音显存');
      await req(VOICE, '/unload', { body: {} }).catch(error => {
        if (!isConnRefused(error)) throw error;
      });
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
            update(job, { step: data.value, total: data.max });
            phase(String(data.node) === '464' ? '高清精修' : '采样');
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
          update(job, {
            status: 'done', phase: '预览完成，待确认保存', elapsedMs: Date.now() - job.startedAt,
            result: { width: outWidth, height: outHeight, saved: false, url: COMFY + viewRoute(preview) },
          });
          tasks.update(task.id, { status: 'done', phase: '待确认保存' });
          return;
        }
        if (job.cancelRequested || task.status === 'cancelling') {
          const queue = await req(COMFY, '/queue', { signal: abort }).catch(() => null);
          const stillQueued = queue && [...(queue.queue_running || []), ...(queue.queue_pending || [])].some(row => row[1] === job.id);
          if (queue && !stillQueued) throw Error('已停止生成。');
        }
        await new Promise(resolve => setTimeout(resolve, 650));
      }
    } catch (error) {
      if (job.submittedAt && (job.cancel.signal.aborted || abort.aborted || job.cancelRequested || task.status === 'cancelling')) {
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
      scheduleIdleUnload();
    }
  }
  function start(body) {
    if ([...jobs.values()].some(job => !finished.has(job.status))) throw Error('已有绘图任务正在运行。');
    const parameters = drawingParameters(body);
    const origin = body.origin?.chatId ? {
      chatId: String(body.origin.chatId), avatar: body.origin.avatar || null, groupId: body.origin.groupId || null,
      name: String(body.origin.name || '当前聊天').slice(0, 100),
    } : null;
    const engineLabel = DRAWING_ENGINES[parameters.engine]?.label || '绘图工作台';
    const task = tasks.create({ kind: 'image', channel: 'web', label: engineLabel, phase: '排队', cancellable: true, origin });
    const recipe = { ...parameters, workflow: parameters.engine };
    const job = {
      id: randomUUID(), taskId: task.id, engine: parameters.engine, width: parameters.width, height: parameters.height, seed: parameters.seed,
      origin, recipe, startedAt: Date.now(), status: 'queued', phase: '排队', previewVersion: 0, cancel: new AbortController(),
    };
    jobs.set(job.id, job);
    tasks.onCancel?.(task.id, () => { void cancel(job.id).catch(() => {}); });
    void run(job, parameters, task);
    return snapshot(job);
  }
  async function save(id) {
    const job = find(id);
    if (job.result?.saved) return snapshot(job);
    if (!job.previewOutput || job.status !== 'done') throw Error('成图预览尚未完成。');
    if (!job.saving) job.saving = (async () => {
      const png = Buffer.from(await (await req(COMFY, viewRoute(job.previewOutput), { binary: true })).arrayBuffer());
      const stored = await saveDrawingImage({ root, source, id, png, origin: job.origin, recipe: job.recipe, addMedia });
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
  async function encoders() {
    const nodes = await req(COMFY, '/object_info');
    const available = (type, field) => nodes[type]?.input?.required?.[field]?.[0] || [];
    const allUnets = available('UNETLoader', 'unet_name');
    const allClips = available('CLIPLoader', 'clip_name');
    const allVaes = available('VAELoader', 'vae_name');
    const allLoras = available('LoraLoaderModelOnly', 'lora_name');
    const mossModels = allUnets.filter(compatibleMossModel);
    const mossEncoders = allClips.filter(compatibleMossEncoder);
    const mossVaes = allVaes.filter(compatibleMossVae);
    const anima38bNodeReady = Boolean(nodes.Anima38BV2Loader && nodes.AnimaQwen35Loader && nodes.Anima38BV2Prompt);
    const anima38bModels = allUnets.filter(compatibleAnima38BModel);
    const anima38bEncoders = allClips.filter(compatibleAnima38BEncoder);
    const animaModels = allUnets.filter(compatibleAnimaModel);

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
    return {
      connected: Boolean(nodes.UNETLoader && nodes.EmptyFlux2LatentImage && nodes.EmptySD3LatentImage),
      anima38bNodeReady,
      mossModels,
      mossEncoders,
      mossVaes,
      anima38bModels,
      anima38bEncoders,
      animaModels,
      loras: allLoras,
      missingMoss,
      missingAnima38b,
      missingAnima,
    };
  }
  const latestJob = () => [...jobs.values()].at(-1);
  function protectedFiles() {
    const protectedJobs = [...jobs.values()].filter(job => !finished.has(job.status) || job.saving || latestJob() === job && !job.result?.saved);
    return {
      preview: protectedJobs.flatMap(job => job.previewOutput ? [job.previewOutput.filename] : []),
      references: [],
    };
  }
  return {
    start, save, cancel, status: id => snapshot(find(id)), latest: () => latestJob() ? snapshot(latestJob()) : null,
    protectedFiles, encoders, preview: id => find(id).preview, unloadIfIdle,
  };
}
