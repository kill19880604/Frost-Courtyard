import { voiceName } from '../voice/profile.mjs';
import {createComfyDrawingAdapter,requireDrawingEngine} from '../drawing/engine-adapter.mjs';
import {legacyChatDrawingWorkflow} from '../drawing/chat-workflow.mjs';
import {drawingParameters,drawingWorkflow} from '../drawing/workflow.mjs';
export {resolveWorkflow} from '../drawing/chat-workflow.mjs';
import { resolveTavernPaths } from '../config/paths.mjs';
import {assertManagedProtocol} from '../config/managed-execution.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createGptSovitsClient } from '../voice/engine-client.mjs';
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
export function createExecutors({ root, search, loraCatalog, ensureEngine = null, managedResources = false, fetcher = fetch, drawingEngine = null, chatWorkflow = legacyChatDrawingWorkflow, voiceEngine = createGptSovitsClient({ origin:VOICE, root, fetcher }) }) {
  async function request(base, route, body, signal) {
    assertManagedProtocol(base===VOICE?'voice':'comfyui',base,{root});
    const voiceTok = base === VOICE && process.env.TAVERN_VOICE_TOKEN ? String(process.env.TAVERN_VOICE_TOKEN).trim() : '';
    const headers = {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(voiceTok ? { 'X-Tavern-Token': voiceTok } : {}),
    };
    const response = await fetcher(base + route, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), signal: signal || AbortSignal.timeout(10000) });
    if (!response.ok) { let detail; try { const data = await response.json(); detail = data.detail || data.error?.message || data.error; } catch {} throw Object.assign(Error(typeof detail === 'string' ? detail : `本机服务 ${new URL(base).port} 返回 ${response.status}。`), { definitiveRejection: [400,401,403,404,422].includes(response.status) }); }
    return response;
  }
  const renderer=requireDrawingEngine(drawingEngine || createComfyDrawingAdapter({origin:COMFY,root,
    request:async(route,{signal,body,binary}={})=>{const response=await request(COMFY,route,body,signal);return binary?response:response.json();},
    createSocket:()=>{throw Error('聊天绘图使用回执轮询。');},
  }));
  if(chatWorkflow?.contractMajor!==1 || !chatWorkflow.id || typeof chatWorkflow.build!=='function')throw Error('聊天绘图工作流不兼容。');
  async function save(context, bytes, extension, type, recipe, title) {
    const paths=resolveTavernPaths({root});const directory = context.channel === 'qq' ? paths.qqRuntimeDataDir : paths.webDataDir;
    const url = '/user/' + (type === 'image' ? 'images/' : 'files/') + 'agent-' + randomUUID() + extension;
    const file = path.join(directory, url.slice(1));
    if(context.nativeMediaReplayApproved===true){
      if(context.channel!=='qq'||paths.managed!==true)throw Error('本机 QQ 重新生成资料位置未经核准。');
      const same=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
      const storage=path.resolve(paths.storageRoot),logical=path.dirname(file),physical=path.join(storage,'Library',type==='image'?'Images':'Audio','QQ');
      const check=async target=>{if(!same(await fs.realpath(storage),storage)||(await fs.lstat(storage)).isSymbolicLink())throw Error('原位资料根发生变化。');let p=storage;for(const part of path.relative(storage,target).split(path.sep)){if(!part||part==='..'||part.includes(':'))throw Error('本机资料位置越界。');p=path.join(p,part);const st=await fs.lstat(p);if(!st.isDirectory()||st.isSymbolicLink()||!same(await fs.realpath(p),p))throw Error('本机资料位置不是原位普通目录。');}};
      await check(path.dirname(logical));await check(physical);
      if(!same(directory,path.join(storage,'Data','QQ','Runtime','default-user'))||!(await fs.lstat(logical)).isSymbolicLink()||!same(await fs.realpath(logical),physical))throw Error('本机 QQ 素材目录不符合当前原位联接。');
      const actual=path.join(physical,path.basename(file)),temporary=actual+'.'+randomUUID()+'.tmp';
      try{await fs.writeFile(temporary,bytes,{flag:'wx',flush:true});await check(physical);if(!same(await fs.realpath(logical),physical))throw Error('本机 QQ 素材位置已变化。');await fs.link(temporary,actual);}finally{await fs.unlink(temporary).catch(()=>{});}
    }else{await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file + '.tmp', bytes); await fs.rename(file + '.tmp', file);}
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
      if(args.nativeReplay!==undefined&&(context.channel!=='qq'||context.nativeMediaReplayApproved!==true))throw Error('只允许已核准本机 QQ 原配方重建使用固定绘图参数。');
      const replay=args.nativeReplay===undefined?null:drawingParameters(args.nativeReplay);
      if (ensureEngine) {
        phase('唤醒本机绘图服务');
        await ensureEngine(renderer.resourceKey, { signal });
      }
      if (!managedResources) {
        try { await voiceEngine.free(); }
        catch (error) {
          const refused = error?.code === 'ECONNREFUSED' || error?.cause?.code === 'ECONNREFUSED' || error?.cause?.cause?.code === 'ECONNREFUSED';
          if (!refused) throw error;
        }
      }
      const mode = args.mode || context.config.imageMode || 'preview';
      const sd = context.config.image || {}, seed = replay?.seed??(args.seed !== null && args.seed >= 0 ? args.seed : randomInt(0, 2 ** 32));
      const width = replay?.width??(args.width || sd.width || 832), height = replay?.height??(args.height || sd.height || 1216);
      if (!replay && width * height > 1572864) throw Error('当前 8GB 显存配置请将图片控制在约 150 万像素以内。');
      const prompt = replay?.prompt??[sd.prefix, args.prompt].filter(Boolean).join(', ');
      const avatarKey = context.origin?.characterAvatar || context.origin?.avatar;
      const boundLora = (avatarKey ? loraCatalog?.getChatBinding?.(avatarKey) : null)
        || (context.origin?.avatar && context.origin.avatar !== avatarKey ? loraCatalog?.getChatBinding?.(context.origin.avatar) : null);
      const graph = replay?{workflow:drawingWorkflow(replay),recipe:{...replay,workflow:replay.engine,pipelineRev:7}}:await chatWorkflow.build({directory:resolveTavernPaths({root}).webDataDir,mode,
        prompt,negative:sd.negative||'',width,height,seed,boundLora});
      phase('提交本机绘图工作流');
      signal?.throwIfAborted();
      const intended = randomUUID();
      setMeta?.({ promptId: intended, submission:'awaiting_receipt' });
      let submitted;
      try {
        submitted = await renderer.submit({workflow:graph.workflow,clientId:'tavern-agent',requestedId:intended,signal});
        if (!submitted?.externalId) throw Error('未收到绘图引擎的作业编号。');
      } catch (error) { if (!error.definitiveRejection) error.resourceUnconfirmed = true; throw error; }
      const id = submitted.externalId;
      setMeta?.({ promptId: id, submission:'accepted' });
      let terminal = false;
      try {
        phase('加载绘图模型与生成');
        for (;;) {
          signal.throwIfAborted();
          const item=await renderer.query(id,signal,{onlyOutput:true});
          if (item?.terminal) {
            terminal=true;
            if(item.state==='failed')throw item.error instanceof Error?item.error:Error('绘图引擎报告生成失败。');
            if(item.state==='cancelled')throw Error('绘图任务已由引擎停止。');
            const image=item.output;if(!image)throw Error('绘图结束，但没有返回图片。');
            const bytes=await renderer.readImage(image,signal);
            if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || !bytes.readUInt32BE(16) || !bytes.readUInt32BE(20)) throw Error('绘图服务返回的图片无效。');
            phase('保存与校验图片');
            const original=renderer.id==='comfyui'?{comfyOutput:{filename:image.filename,subfolder:image.subfolder||''}}:{};
            const artifact=await save(context,bytes,'.png','image',{...graph.recipe,mode,prompt:args.prompt,resolvedPrompt:prompt,
              width,height,seed,engineAdapter:renderer.id,workflowAdapter:replay?'frost-native-replay-v1':chatWorkflow.id,...original},args.prompt);
            return {artifact,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),steps:graph.recipe?.steps,cfg:graph.recipe?.cfg??graph.recipe?.scale};
          }
          await wait(700, undefined, { signal });
        }
      } catch (error) {
        if (terminal) throw error;
        if (!signal?.aborted) { error.resourceUnconfirmed = true; throw error; }
        // Cancel only this submitted prompt; never interrupt another ComfyUI client.
        const acknowledged=(await renderer.cancel(id).catch(()=>null))?.acknowledged===true;
        for (let attempt = 0; attempt < 60; attempt++) {
          const stillQueued=await renderer.queued(id).catch(()=>undefined);
          if(acknowledged && stillQueued===false)throw error;
          await wait(500);
        }
        error.resourceUnconfirmed = true; throw error;
      }
    },
    async speech(args, context, { signal, phase, timings, setMeta }) {
      if (context.config.voiceMode === 'off') throw Error('当前会话已关闭语音权限。');
      const mode = args.mode || context.config.voiceMode || 'preview', speed = args.speed || context.config.voiceSpeed || 1;
      if (ensureEngine) {
        phase('唤醒本机语音服务');
        await ensureEngine('voice', { signal });
      }
      phase('检查本机语音状态');
      try {
        const health = await voiceEngine.health(signal);
        if (health?.reference === false) throw Error('语音服务已就绪，但尚未配置参考音色，请先在语音面板或模型中心设置参考音频。');
        if (health?.models && health.models[mode] === false) throw Error('所选语音模型权重尚未就绪，请先检查语音模型文件。');
      } catch (error) {
        if (/参考音色|模型权重/.test(error.message)) throw error;
        // Let /synthesize report accurate transport error when health is absent in minimal mocks.
      }
      phase('加载音色与合成语音');
      let terminal = false; signal?.throwIfAborted();
      try {
        setMeta?.({submission:'awaiting_receipt'});
        const response = await voiceEngine.synthesize({ text: args.text, mode, speed, gpu_managed: managedResources }, signal);
        const timing = response.headers?.get?.('X-Tavern-Timing');
        if (timing) timings?.(timing);
        const bytes = Buffer.from(await response.arrayBuffer()); terminal = true; const duration = inspectWav(bytes);
        phase('保存与校验语音');
        return { artifact: await save(context, bytes, '.wav', 'audio', { text: args.text, mode, speed, voice: voiceName }, args.text), duration };
      } catch (error) {
        if (terminal || error.definitiveRejection) throw error;
        error.resourceUnconfirmed = true;
        if (signal.aborted) {
          await voiceEngine.cancel().catch(() => {});
          for (let attempt = 0; attempt < 60; attempt++) {
            const health = await voiceEngine.health().catch(() => null);
            if (health?.busy === false) { error.resourceUnconfirmed = false; throw error; }
            await wait(500);
          }
          error.resourceUnconfirmed = true;
        }
        throw error;
      }
    },
  };
}
