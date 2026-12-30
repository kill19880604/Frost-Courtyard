// Native tool-desk prompt writing reuses the reviewed legacy pure compiler,
// with one immutable host-owned account/model admission and no auto search.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {writeDrawingPrompt} from '../../extensions/courtyard-workspace/drawing-prompts.js';
import {DRAWING_ENGINES} from '../drawing/workflow.mjs';
import {DRAWING_MOTIFS,formatActiveLoras,formatArchiveCharacters,formatMotifRule,formatOutfitSelection} from '../../extensions/courtyard-workspace/drawing-motifs.js';
import {completeDrawing,createDrawingSession} from '../../extensions/courtyard-workspace/drawing-model.js';
import {DISCUSSION_SYSTEM} from '../../extensions/courtyard-workspace/drawing-discussion-contract.js';
import {resolveNativeToolPreset} from './preset-drawing.mjs';
import {selectNativeVision} from './native-vision-turn.mjs';
import {createNativeK2,normalizeK2Selection,normalizeDrawingFrame} from './native-k2.mjs';
import {createNativeDrawingArchive,normalizeNativeDrawingArchiveSelection} from './native-drawing-archive.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-drawing-writer'});};
const uid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const known=x=>['custom','deepseek','agy','work'].includes(x);
export function createOwnedNativeDrawingWriter({trusted,connections,select,synthetic}){
 const active=new Set(),finished=new Set();let k2,archive;
 return async function drawingWriter({requestId,engine,description,referenceImages=[],loras=[],motif='auto',k2Selection=null,archiveSelection=null,frame=null,discussion=null,adopted=null,repair=null,expected,signal=new AbortController().signal}={}){
  if(!connections)fail(503,'当前安装没有已授权写词模型。');
  if(!uid(requestId)||!Object.hasOwn(DRAWING_ENGINES,engine)||!DRAWING_MOTIFS.some(x=>x.id===motif)||typeof description!=='string'||!description.trim()&&!discussion&&!repair||description.length>12000||description.includes('\0')||!expected||!known(expected.source)||!expected.modelId||!expected.effort||!/^[a-f0-9]{64}$/.test(expected.settingsRevision||''))fail(400,'写词参数或连接设置版本无效。');
  if(!Array.isArray(loras)||loras.length>3||loras.some(x=>!x||Object.keys(x).some(k=>!['name','strength','trigger'].includes(k))||typeof x.name!=='string'||!x.name||x.name.length>180||/[\\:*?"<>|\x00-\x1f]/.test(x.name)||x.name.split('/').some(p=>!p||p==='.'||p==='..'||/[. ]$/.test(p)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))||!x.name.toLowerCase().endsWith('.safetensors')||!Number.isFinite(x.strength)||x.strength<0||x.strength>2||x.trigger!==undefined&&(typeof x.trigger!=='string'||x.trigger.length>200||x.trigger.includes('\0'))))fail(400,'写词 LoRA 必须是已核验的简单目录项。');
  if(active.has(requestId)||finished.has(requestId))fail(409,'这个写词请求已经登记，不会重复调用模型。');if(finished.size>=5000)fail(429,'写词任务回执已满，请核对已有任务。');
  const settingsFile=path.join(trusted.dataRoot,'settings.json'),snapshot=()=>sha(fs.readFileSync(settingsFile)),stamp=snapshot();
  if(stamp!==expected.settingsRevision)fail(409,'写词前模型设置已改变。');
  const initialSettings=trusted.settings(),resolve=s=>expected.presetScope===undefined?null:resolveNativeToolPreset({dataRoot:trusted.dataRoot,storageRoot:trusted.storageRoot,historyFile:trusted.historyFile,settings:s},expected.presetScope),preset=resolve(initialSettings),config=select(initialSettings,preset?.selection);
  const fileStamp=f=>{const a=fs.lstatSync(f,{bigint:true,throwIfNoEntry:false});return a?[a.dev,a.ino,a.size,a.mtimeNs,a.ctimeNs].join(':'):'missing';};let watch=preset?.watchFiles.map(fileStamp).join('|');if(preset&&resolve(trusted.settings()).roleRevision!==preset.roleRevision)fail(409,'写词准备期间角色预设已变化。');
  let editorial={},personalArchive={};
  const assertCurrent=()=>{signal.throwIfAborted();if(snapshot()!==stamp||config.source!==expected.source||config.modelId!==expected.modelId||config.effort!==expected.effort||preset?.roleRevision!==expected.presetRevision)fail(409,'写词期间所选连接、资料或角色预设已改变，不接续旧请求。');if(preset){const current=preset.watchFiles.map(fileStamp).join('|');if(current!==watch){if(resolve(trusted.settings()).roleRevision!==preset.roleRevision)fail(409,'角色预设已变化，未延续旧写词。');watch=current;}}editorial.assertCurrent?.();personalArchive.assertCurrent?.();};
  assertCurrent();const selectedK2=normalizeK2Selection(k2Selection),selectedArchive=normalizeNativeDrawingArchiveSelection(archiveSelection),size=normalizeDrawingFrame(frame);
  if(size&&selectedK2&&selectedK2.aspect!==(size.width>size.height?'landscape':size.height>size.width?'portrait':'square'))fail(400,'画幅尺寸与所选母题方向不一致。');
  if(selectedK2||trusted.storageRoot){k2??=createNativeK2({storageRoot:trusted.storageRoot});editorial=k2.resolve(selectedK2,description,true);}
  if(selectedArchive||trusted.storageRoot){archive??=createNativeDrawingArchive({storageRoot:trusted.storageRoot});personalArchive=archive.resolve(selectedArchive,description);}
  const seenArchive=new Set(),archiveCharacters=[...(editorial.archiveCharacters||[]).slice(0,selectedK2?.characterIds.length||0),...(personalArchive.archiveCharacters||[]),...(editorial.archiveCharacters||[])].filter(c=>{const key=String(c.booruTag||c.name||c.englishName||c.id).normalize('NFKC').toLowerCase();if(seenArchive.has(key))return false;seenArchive.add(key);return true;}).slice(0,4);assertCurrent();
  const vision=selectNativeVision([],referenceImages),scope={channel:'web',accountId:'default-user',conversationId:'drawing-'+requestId,roleId:'frost-native-drawing-writer.png',actorId:'drawing-writer'};
  const lease=connections.allocate({scope,...config,...(preset?{selectionScope:preset.scope}:{}),...(preset?.presetId?{presetId:preset.presetId}:{}),requestParams:config.params,assertCurrent});const provider=connections.get(lease.providerId);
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
    if(discussion){
       if(!Array.isArray(discussion.turns)||discussion.turns.length>6||!discussion.user||typeof discussion.user!=='string')fail(400,'讨论资料格式无效。');
       const aspect=size?size.width+'×'+size.height:editorial.aspect||'',prompt=discussion.turns.flatMap(t=>[{role:'user',content:t.user},{role:'assistant',content:t.reply}]);
       const message=[description&&'当前画面需求\n'+description,description?'本轮要求\n'+discussion.user:discussion.user].filter(Boolean).join('\n\n');
       prompt.push({role:'user',content:vision.images.length?[{type:'text',text:message},...vision.images.map(x=>({type:'image_url',image_url:{url:'data:'+x.mimeType+';base64,'+x.data,detail:'high'}}))]:message});
       const systemPrompt=[DISCUSSION_SYSTEM,formatMotifRule(motif,aspect,editorial.customMotif,description,engine),formatOutfitSelection(editorial.selectedOutfit,description),formatArchiveCharacters(archiveCharacters),formatActiveLoras(loras),'本次仅讨论本机已经明确选择的资料，不联网、不搜索、不发 SEARCH 请求或下载参考图。直接给出画面建议；不运行绘图引擎。'].filter(Boolean).join('\n\n');
       const reply=(await completeDrawing(ctx,{systemPrompt,prompt,signal,discussion:true,session:createDrawingSession(ctx)})).trim();assertCurrent();
       if(!reply||reply.length>24000||reply.startsWith('[SEARCH]'))fail(422,'主模型未返回本机受限的画面建议。');
       return {reply,modelId:config.modelId,source:config.source,effort:config.effort,engine,referenceCount:vision.images.length,synthetic};
    }
    const r=await writeDrawingPrompt(ctx,{engine,motif,description,...(adopted?{advice:adopted.advice,revisions:adopted.revisions}:{}),...(repair?{existingPrompt:repair.existingPrompt,negativePrompt:repair.negativePrompt,conflictFixNotes:repair.conflictFixNotes}:{}),customMotif:editorial.customMotif,selectedOutfit:editorial.selectedOutfit,archiveCharacters,aspect:size?size.width+'×'+size.height:editorial.aspect||'',activeLoras:loras,referenceImages:vision.images.map(x=>'data:'+x.mimeType+';base64,'+x.data),signal});
    assertCurrent();if(typeof r.text!=='string'||!r.text.trim()||r.text.length>24000||r.model!==config.modelId)fail(502,'写词模型没有可信完整正文。');
    return {prompt:r.text,modelId:config.modelId,source:config.source,effort:config.effort,engine:r.engine,referenceCount:vision.images.length,issues:r.issues||[],blockingIssues:r.blockingIssues||[],warnings:r.warnings||[],synthetic};
  }finally{active.delete(requestId);lease.release();}
 };
}
