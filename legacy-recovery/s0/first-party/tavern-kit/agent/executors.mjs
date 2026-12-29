import { voiceName } from '../voice/profile.mjs';
import { CHAT_IMAGES } from '../../extensions/courtyard-workspace/media-profiles.js';
import { resolveTavernPaths } from '../config/paths.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, randomInt } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { ENDPOINTS } from '../config/endpoints.mjs';

const COMFY = ENDPOINTS.comfyUrl, VOICE = ENDPOINTS.voiceUrl;
export function inspectWav(bytes) {
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw Error('语音服务未返回有效 WAV。');
  let rate, length;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4), kind = bytes.toString('ascii', offset, offset + 4);
    if (kind === 'fmt ' && size >= 16 && offset + 24 <= bytes.length) rate = bytes.readUInt32LE(offset + 16);
    if (kind === 'data') length = Math.min(size, bytes.length - offset - 8);
    offset += 8 + size + (size % 2);
  }
  if (!rate || !length) throw Error('语音内容为空或格式损坏。');
  return length / rate;
}
export function resolveWorkflow(template, values) {
  const visit = value => {
    if (typeof value === 'string') return /^%\w+%$/.test(value) && value.slice(1, -1) in values ? values[value.slice(1, -1)] : value;
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, visit(v)]));
    return value;
  };
  return visit(template);
}
export function createExecutors({ root, search, loraCatalog, ensureEngine = null, managedResources = false, fetcher = fetch }) {
  async function request(base, route, body, signal) {
    const voiceTok = base === VOICE && process.env.TAVERN_VOICE_TOKEN ? String(process.env.TAVERN_VOICE_TOKEN).trim() : '';
    const headers = {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(voiceTok ? { 'X-Tavern-Token': voiceTok } : {}),
    };
    const response = await fetcher(base + route, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), signal: signal || AbortSignal.timeout(10000) });
    if (!response.ok) { let detail; try { const data = await response.json(); detail = data.detail || data.error?.message || data.error; } catch {} throw Error(typeof detail === 'string' ? detail : `本机服务 ${new URL(base).port} 返回 ${response.status}。`); }
    return response;
  }
  async function save(context, bytes, extension, type, recipe, title) {
    const directory = context.channel === 'qq' ? resolveTavernPaths({ root }).qqRuntimeDataDir : resolveTavernPaths({ root }).webDataDir;
    const url = '/user/' + (type === 'image' ? 'images/' : 'files/') + 'agent-' + randomUUID() + extension;
    const file = path.join(directory, url.slice(1));
    await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file + '.tmp', bytes); await fs.rename(file + '.tmp', file);
    return { type, url, title, recipe };
  }
  return {
    async search(args, context, { signal, phase }) {
      if (!context.config.webSearch) throw Error('此会话已关闭联网搜索，请先打开会话的联网搜索开关。');
      const allowChrome = context.channel !== 'qq';
      if (!allowChrome && (args.requiresLogin || args.provider === 'chrome')) {
        throw Error('当前 QQ 会话仅允许公开资料搜索，不可读取主人本机浏览器登录态。');
      }
      phase(args.requiresLogin ? '使用 Chrome 登录环境读取' : 'Exa 搜索与读取');
      const result = await search.search({ ...args, url: args.url || undefined, fallbackToChrome: allowChrome, allowChrome }, signal);
      if (!result.results?.length) throw Error('搜索没有取得可用来源。');
      return { provider: result.provider, searchedAt: result.searchedAt, reason: result.reason, sources: result.results.map(row => ({ title: row.title, url: row.url, text: String(row.text || row.snippet || row.content || '').slice(0, 3500) })) };
    },
    async image(args, context, { signal, phase, setMeta } = {}) {
      if (context.config.imageMode === 'off') throw Error('当前会话已关闭绘图权限。');
      if (ensureEngine) {
        phase('唤醒本机绘图服务');
        await ensureEngine('comfyui', { signal });
      }
      if (!managedResources) {
        try { await request(VOICE, '/unload', {}); }
        catch (error) {
          const refused = error?.code === 'ECONNREFUSED' || error?.cause?.code === 'ECONNREFUSED' || error?.cause?.cause?.code === 'ECONNREFUSED';
          if (!refused) throw error;
        }
      }
      const mode = args.mode || context.config.imageMode || 'preview';
      const template = JSON.parse(await fs.readFile(path.join(resolveTavernPaths({ root }).webDataDir, 'user/workflows', CHAT_IMAGES[mode].file), 'utf8'));
      const sd = context.config.image || {}, seed = args.seed !== null && args.seed >= 0 ? args.seed : randomInt(0, 2 ** 32);
      const width = args.width || sd.width || 832, height = args.height || sd.height || 1216;
      if (width * height > 1572864) throw Error('当前 8GB 显存配置请将图片控制在约 150 万像素以内。');
      const prompt = [sd.prefix, args.prompt].filter(Boolean).join(', ');
      const workflow = resolveWorkflow(template, { prompt, negative_prompt: sd.negative || '', width, height, seed });
      const avatarKey = context.origin?.characterAvatar || context.origin?.avatar;
      const boundLora = (avatarKey ? loraCatalog?.getChatBinding?.(avatarKey) : null)
        || (context.origin?.avatar && context.origin.avatar !== avatarKey ? loraCatalog?.getChatBinding?.(context.origin.avatar) : null);
      if (boundLora?.name) {
        const ksamplerEntry = Object.entries(workflow).find(([, n]) => n.class_type === 'KSampler');
        if (ksamplerEntry) {
          workflow['900'] = {
            class_type: 'LoraLoaderModelOnly',
            inputs: { model: ksamplerEntry[1].inputs.model, lora_name: boundLora.name, strength_model: boundLora.strength || 0.85 },
          };
          ksamplerEntry[1].inputs.model = ['900', 0];
        }
      }
      for (const node of Object.values(workflow)) if (node.class_type === 'SaveImage') node.inputs.filename_prefix = 'Tavern_Agent_' + randomUUID();
      const sampler = Object.values(workflow).find(n => n.class_type === 'KSampler')?.inputs;
      phase('提交本机绘图工作流');
      const submitted = await (await request(COMFY, '/prompt', { prompt: workflow, client_id: 'tavern-agent' }, signal)).json();
      if (!submitted.prompt_id) throw Error('ComfyUI 未接受绘图任务。');
      const id = submitted.prompt_id;
      setMeta?.({ promptId: id });
      try {
        phase('加载绘图模型与生成');
        for (;;) {
          signal.throwIfAborted();
          const history = await (await request(COMFY, '/history/' + encodeURIComponent(id), undefined, signal)).json();
          const item = history[id];
          if (item) {
            if (item.status?.status_str === 'error') throw Error('ComfyUI 生成失败：' + (item.status.messages?.find(m => m[0] === 'execution_error')?.[1]?.exception_message || '请检查模型与显存。'));
            const image = Object.values(item.outputs || {}).flatMap(o => o.images || []).find(i => i.type === 'output');
            if (!image) throw Error('绘图结束，但没有返回图片。');
            const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder || '', type: image.type });
            const bytes = Buffer.from(await (await request(COMFY, '/view?' + query, undefined, signal)).arrayBuffer());
            if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || !bytes.readUInt32BE(16) || !bytes.readUInt32BE(20)) throw Error('绘图服务返回的图片无效。');
            phase('保存与校验图片');
            const artifact = await save(context, bytes, '.png', 'image', { mode, prompt: args.prompt, resolvedPrompt: prompt, width, height, seed, steps: sampler?.steps, scale: sampler?.cfg, workflow: CHAT_IMAGES[mode].file, comfyOutput: { filename: image.filename, subfolder: image.subfolder || '' } }, args.prompt);
            return { artifact, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), steps: sampler?.steps, cfg: sampler?.cfg };
          }
          await wait(700, undefined, { signal });
        }
      } catch (error) {
        // Cancel only this submitted prompt; never interrupt another ComfyUI client.
        await request(COMFY, '/queue', { delete: [id] }).catch(() => {});
        await request(COMFY, '/interrupt', { prompt_id: id }).catch(() => {});
        for (let attempt = 0; attempt < 60; attempt++) {
          const queue = await request(COMFY, '/queue').then(r => r.json()).catch(() => null);
          if (queue && ![...(queue.queue_running || []), ...(queue.queue_pending || [])].some(row => row[1] === id)) throw error;
          await wait(500);
        }
        error.resourceUnconfirmed = true; throw error;
      }
    },
    async speech(args, context, { signal, phase, timings }) {
      if (context.config.voiceMode === 'off') throw Error('当前会话已关闭语音权限。');
      const mode = args.mode || context.config.voiceMode || 'preview', speed = args.speed || context.config.voiceSpeed || 1;
      if (ensureEngine) {
        phase('唤醒本机语音服务');
        await ensureEngine('voice', { signal });
      }
      phase('检查本机语音状态');
      try {
        const healthRes = await request(VOICE, '/health', undefined, signal);
        const health = await healthRes.json();
        if (health?.reference === false) throw Error('语音服务已就绪，但尚未配置参考音色，请先在语音面板或模型中心设置参考音频。');
        if (health?.models && health.models[mode] === false) throw Error('所选语音模型权重尚未就绪，请先检查语音模型文件。');
      } catch (error) {
        if (/参考音色|模型权重/.test(error.message)) throw error;
        // Let /synthesize report accurate transport error when health is absent in minimal mocks.
      }
      phase('加载音色与合成语音');
      try {
        const response = await request(VOICE, '/synthesize', { text: args.text, mode, speed, gpu_managed: managedResources }, signal);
        const timing = response.headers?.get?.('X-Tavern-Timing');
        if (timing) timings?.(timing);
        const bytes = Buffer.from(await response.arrayBuffer()), duration = inspectWav(bytes);
        phase('保存与校验语音');
        return { artifact: await save(context, bytes, '.wav', 'audio', { text: args.text, mode, speed, voice: voiceName }, args.text), duration };
      } catch (error) {
        if (signal.aborted) {
          await request(VOICE, '/stop', {}).catch(() => {});
          for (let attempt = 0; attempt < 60; attempt++) {
            const health = await request(VOICE, '/health').then(r => r.json()).catch(() => null);
            if (health && !health.busy) throw error;
            await wait(500);
          }
          error.resourceUnconfirmed = true;
        }
        throw error;
      }
    },
  };
}
