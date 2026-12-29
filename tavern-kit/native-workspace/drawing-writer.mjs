// Native tool-desk prompt writing reuses the reviewed legacy pure compiler,
// with one immutable host-owned account/model admission and no auto search.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {writeDrawingPrompt} from '../../extensions/courtyard-workspace/drawing-prompts.js';
import {DRAWING_ENGINES} from '../drawing/workflow.mjs';
import {selectNativeVision} from './native-vision-turn.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-drawing-writer'});};
const uid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const known=x=>['custom','deepseek','agy','work'].includes(x);
export function createOwnedNativeDrawingWriter({trusted,connections,select,synthetic}){
 const active=new Set(),finished=new Set();
 return async function drawingWriter({requestId,engine,description,referenceImages=[],loras=[],expected,signal=new AbortController().signal}={}){
  if(!connections)fail(503,'当前安装没有已授权写词模型。');
  if(!uid(requestId)||!Object.hasOwn(DRAWING_ENGINES,engine)||typeof description!=='string'||!description.trim()||description.length>12000||description.includes('\0')||!expected||!known(expected.source)||!expected.modelId||!expected.effort||!/^[a-f0-9]{64}$/.test(expected.settingsRevision||''))fail(400,'写词参数或连接设置版本无效。');
  if(!Array.isArray(loras)||loras.length>3||loras.some(x=>!x||Object.keys(x).some(k=>!['name','strength','trigger'].includes(k))||typeof x.name!=='string'||!x.name||x.name.length>180||/[\\:*?"<>|\x00-\x1f]/.test(x.name)||x.name.split('/').some(p=>!p||p==='.'||p==='..'||/[. ]$/.test(p)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))||!x.name.toLowerCase().endsWith('.safetensors')||!Number.isFinite(x.strength)||x.strength<0||x.strength>2||x.trigger!==undefined&&(typeof x.trigger!=='string'||x.trigger.length>200||x.trigger.includes('\0'))))fail(400,'写词 LoRA 必须是已核验的简单目录项。');
  if(active.has(requestId)||finished.has(requestId))fail(409,'这个写词请求已经登记，不会重复调用模型。');if(finished.size>=5000)fail(429,'写词任务回执已满，请核对已有任务。');
  const settingsFile=path.join(trusted.dataRoot,'settings.json'),snapshot=()=>sha(fs.readFileSync(settingsFile)),stamp=snapshot();
  if(stamp!==expected.settingsRevision)fail(409,'写词前模型设置已改变。');const config=select(trusted.settings());
  const assertCurrent=()=>{signal.throwIfAborted();if(snapshot()!==stamp||config.source!==expected.source||config.modelId!==expected.modelId||config.effort!==expected.effort)fail(409,'写词期间所选连接或模型档位已改变，不接续旧请求。');};
  assertCurrent();const vision=selectNativeVision([],referenceImages),scope={channel:'web',accountId:'default-user',conversationId:'drawing-'+requestId,roleId:'frost-native-drawing-writer.png',actorId:'drawing-writer'};
  const lease=connections.allocate({scope,...config,requestParams:config.params,assertCurrent});const provider=connections.get(lease.providerId);
  try{
    if(!provider?.describe||vision.images.length&&provider.supportsImages!==true)fail(422,'当前已选写词模型不支持参考图，未降级或丢图。');
    active.add(requestId);finished.add(requestId);let identity=null,round=0;
    // The legacy drawing session may make multiple bounded requests; each
    // gets a new one-use stream ticket, but all must report the SAME account.
    const adapter={describe:()=>provider.describe(),async admit(){return {assertCurrent,async *generate(input){
      assertCurrent();if(++round>5)fail(409,'写词循环超过本机已授权次数。');
      const messages=input.messages,currentMessageIndex=messages.findLastIndex(m=>m.role==='user');if(currentMessageIndex<0)fail(400,'写词缺少当前要求。');
      const req={...input,requestId:requestId+'-drawing-'+round,providerId:lease.providerId,accountRef:lease.accountRef,scope,modelId:config.modelId,effort:config.effort,signal,currentMessageIndex,webSearch:false,toolPermissions:{webSearch:false}};
      const admitted=provider.admit?await provider.admit(req):null,who=JSON.stringify(admitted?.identity||null);
      if(!admitted?.identity||identity!==null&&who!==identity)fail(409,'写词模型账号代次已改变。');identity=who;
      let done=false;for await(const ev of admitted.generate(req)){assertCurrent();admitted.assertCurrent?.();if(ev.type==='done'){if(ev.artifacts?.length)fail(409,'写词无生成素材授权。');done=true;}yield ev;}
      if(!done)fail(503,'写词模型没有完整完成回执。');
    }}}};
    const binding={provider:adapter,providerId:lease.providerId,accountRef:lease.accountRef,modelId:config.modelId,effort:config.effort,scope};
    const ctx={mainApi:'native',chatCompletionSettings:{chat_completion_source:config.source},extensionSettings:{},getChatCompletionModel:()=>config.modelId,courtyardDrawingBinding:()=>{assertCurrent();return binding;}};
    const r=await writeDrawingPrompt(ctx,{engine,description,activeLoras:loras,referenceImages:vision.images.map(x=>'data:'+x.mimeType+';base64,'+x.data),signal});
    assertCurrent();if(typeof r.text!=='string'||!r.text.trim()||r.text.length>24000||r.model!==config.modelId)fail(502,'写词模型没有可信完整正文。');
    return {prompt:r.text,modelId:config.modelId,source:config.source,effort:config.effort,engine:r.engine,referenceCount:vision.images.length,issues:r.issues||[],blockingIssues:r.blockingIssues||[],warnings:r.warnings||[],synthetic};
  }finally{active.delete(requestId);lease.release();}
 };
}
