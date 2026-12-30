// All ComfyUI HTTP, WebSocket, job/output shape and node-name knowledge lives here.
// Runner owns the task, persistence and GPU lease, never an unconfirmed terminal.
import { once } from 'node:events';
import {assertManagedProtocol} from '../config/managed-execution.mjs';
import {
  ANIMA_38B_ENCODER, ANIMA_38B_MODEL, ANIMA_ENCODER, ANIMA_MODELS, ANIMA_VAE,
  KREA2_ENCODER, KREA2_RAW_MODEL, KREA2_TURBO_MODEL, KREA2_VAE,
  MOSS_ENCODER, MOSS_VAE, MOSSYUME_MODEL,
  compatibleAnima38BEncoder, compatibleAnima38BModel, compatibleAnimaModel,
  compatibleKrea2Encoder, compatibleKrea2Model, compatibleKrea2Vae, krea2Variant,
  compatibleMossEncoder, compatibleMossModel, compatibleMossVae,
} from './workflow.mjs';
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


function modelInventory(nodes) {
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

export function createComfyDrawingAdapter({ origin, request:rawRequest, createSocket:rawSocket,root,env=process.env }) {
  const request=(route,options)=>{assertManagedProtocol('comfyui',origin,{root,env});return rawRequest(route,options);};
  const createSocket=(...args)=>{assertManagedProtocol('comfyui',origin,{root,env});return rawSocket(...args);};
  function imageURL(file) {
    const fields = { filename:file.filename, subfolder:file.subfolder || '', type:file.type || 'output' };
    return new URL('/view?' + new URLSearchParams(fields),origin).href;
  }
  return {
    id:'comfyui', label:'ComfyUI', resourceKey:'comfyui', contractMajor:1,
    catalog: async signal => modelInventory(await request('/object_info',{signal})),
    free: () => request('/free',{body:{unload_models:true,free_memory:true},binary:true}),
    async submit({ workflow, clientId, requestedId, signal }) {
      const receipt=await request('/prompt',{body:{prompt:workflow,client_id:clientId,prompt_id:requestedId},signal});
      return {externalId: receipt?.prompt_id || null};
    },
    async query(id, signal,{onlyOutput=false}={}) {
      const item=(await request('/history/'+encodeURIComponent(id),{signal}))?.[id];
      if (!item) return null;
      const output=Object.values(item.outputs || {}).flatMap(row => row.images || []).find(img=>img.filename && (!onlyOutput || img.type==='output'));
      const terminal=Boolean(item.status?.completed===true || ['success','error','interrupted'].includes(item.status?.status_str) || output);
      if (item.status?.status_str==='error') return {terminal,state:'failed',error:failure(item.status.messages?.find(row=>row[0]==='execution_error')?.[1] || {},'采样')};
      if (item.status?.status_str==='interrupted') return {terminal:true,state:'cancelled'};
      if (!terminal) return {terminal:false,state:'running'};
      return {terminal:true,state:'done',output};
    },
    async cancel(id) {
      const removed=await request('/queue',{body:{delete:[id]},binary:true}).then(()=>true).catch(()=>false);
      await request('/interrupt',{body:{prompt_id:id},binary:true}).catch(()=>{});
      return {acknowledged:removed}; // Acceptance alone does not prove the job stopped.
    },
    async queued(id, signal) {
      const q=await request('/queue',{signal});
      return Array.isArray(q?.queue_pending) && Array.isArray(q?.queue_running)
        ? [...q.queue_running,...q.queue_pending].some(row=>row[1]===id) : undefined;
    },
    imageURL,
    readImage: async (file,signal)=>Buffer.from(await (await request(imageURL(file).slice(new URL(origin).origin.length),{binary:true,signal})).arrayBuffer()),
    openEvents({clientId, currentId, signal, emit}) {
      const u=new URL('/ws?clientId='+encodeURIComponent(clientId),origin); u.protocol=u.protocol==='https:'?'wss:':'ws:';
      const socket=createSocket(u); let active=false;
      socket.on('message',(bytes,binary)=>{
        try {
          if (binary) {
            const frame=active && nativePreview(bytes,currentId()); if(frame)emit({type:'preview',frame}); return;
          }
          const {type,data={}}=JSON.parse(bytes.toString());
          if (data.prompt_id!==currentId()) return;
          if(type==='execution_start'){active=true;emit({type:'start'});}
          if(type==='executing' && stages[data.node])emit({type:'phase',phase:stages[data.node]});
          if(type==='progress' && ['458','464'].includes(String(data.node)))emit({type:'progress',phase:String(data.node)==='464'?'高清精修':'采样',step:data.value,total:data.max});
          if(type==='execution_success')emit({type:'terminal'});
          if(type==='execution_error')emit({type:'terminal',error:failure(data,'采样')});
          if(type==='execution_interrupted')emit({type:'terminal',error:Error('绘图引擎已停止采样。')});
        } catch(error){ if(!binary) console.warn('[Drawing] 忽略不可读引擎事件:',error.message); }
      });
      socket.on('error',()=>{});
      return {ready:once(socket,'open',{signal:AbortSignal.any([signal,AbortSignal.timeout(7500)])}),close:()=>socket.close()};
    },
  };
}
export function requireDrawingEngine(adapter) {
  if (adapter?.contractMajor !== 1 || !adapter.id || !adapter.resourceKey ||
      !['catalog','free','submit','query','cancel','queued','imageURL','readImage','openEvents'].every(k=>typeof adapter[k]==='function')) throw Error('绘图引擎没有实现当前版本的适配合同。');
  return adapter;
}
