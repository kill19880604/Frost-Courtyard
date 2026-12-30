// Explicit image-prompt jobs belong to the managed local Web account.
// No provider retry, reference-image persistence, fallback or drawing generation is implicit.
import {createHash,randomUUID} from 'node:crypto';import {isDeepStrictEqual} from 'node:util';
import {DRAWING_MOTIFS} from '../../extensions/courtyard-workspace/drawing-motifs.js';
import {validatePickedImages} from './chat-attachments.mjs';
import {DRAWING_ENGINES} from '../drawing/workflow.mjs';
import {normalizeNativeLoras} from './native-lora-selection.mjs';
import {normalizeK2Selection,normalizeDrawingFrame} from './native-k2.mjs';
import {normalizeNativeDrawingArchiveSelection} from './native-drawing-archive.mjs';
import {normalizeDrawingReviewDraft} from './native-drawing-review.mjs';
import {nativeDiscussionContextKey} from './native-drawing-discussion.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const uid=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-drawing-writer'});};
const issueList=v=>{if(v===undefined)return [];if(!Array.isArray(v)||v.length>100||!v.every(x=>typeof x==='string'&&x.length<=1500))fail(409,'写词质量回执格式错误。');return v;};
const open=v=>['queued','running','cancelling'].includes(v.status);
const final=v=>['done','failed','cancelled'].includes(v.status);
const same=(a,b)=>a&&b&&a.source===b.source&&a.modelId===b.modelId&&a.effort===b.effort&&a.settingsRevision===b.settingsRevision&&a.presetRevision===b.presetRevision&&isDeepStrictEqual(a.presetScope,b.presetScope);
export function createDrawingWriterJobs({store,selection,writerAccessor,synthetic,confirmLoras,reviewer,discussion}){
 const runId=randomUUID(),active=new Map(),leaf=id=>{if(!uid(id))fail(400,'需要有效的单次写词任务编号。');return 'writer-'+id+'.json';};
 const get=id=>{const row=store.read(leaf(id));if(!row||row.v.id!==id||row.v.kind!=='drawing-prompt')fail(404,'本账号没有该写词任务。');return row.v;};
 function visible(v){
  const owned=v.runId===runId&&active.has(v.id),unfinished=open(v);
  const result=v.status==='done'?v.result:null;
  return {requestId:v.id,engine:v.engine,...(v.motif?{motif:v.motif}:{}),...(v.k2Selection?{k2Selection:v.k2Selection}:{}),...(v.archiveSelection?{archiveSelection:v.archiveSelection}:{}),...(v.frame?{frame:v.frame}:{}),...(v.repairOrigin?{repairOrigin:v.repairOrigin}:{}),...(v.adopted?{adopted:true}:{}),loras:v.loras||[],status:unfinished&&!owned?'not-owned':v.status,phase:unfinished&&!owned?'上次进程未收到完成回执，不会自动重发。':v.phase,created:v.created,finished:v.finished,source:v.expected.source,modelId:v.expected.modelId,effort:v.expected.effort,cancellable:owned&&unfinished,result,synthetic};
 }
 const mutate=(id,fn)=>store.locked(leaf(id),()=>{const v=get(id);if(v.runId!==runId||final(v))return v;const next=fn(v);store.write(leaf(id),next);return next;});
 function status(id){return visible(get(id));}
 function recent(){return store.jobs('writer-').slice(0,10).map(n=>visible(get(n.slice(7,-5))));}
 function availability(presetScope){const current=selection(presetScope);return {selection:current,available:!!(current?.modelId&&current?.settingsRevision&&typeof writerAccessor?.()==='function'),recent:recent(),active:active.size};}
 async function start(b){
  const id=b.requestId,file=leaf(id),engine=b.engine,desc=b.description,motif=b.motif??'auto';
  if(!DRAWING_MOTIFS.some(x=>x.id===motif))fail(400,'请选已核定的画面母题。');
  if(!Object.hasOwn(DRAWING_ENGINES,engine)||typeof desc!=='string'||!desc.trim()&&!b.repair||desc.length>12000||desc.includes('\0'))fail(400,'请填写最多12000字符的画面需求，并选有效工作流。');
  if(!b.expected||!['effort,modelId,settingsRevision,source','effort,modelId,presetRevision,presetScope,settingsRevision,source'].includes(Object.keys(b.expected).sort().join(','))||b.expected.presetScope!==undefined&&!/^[a-f0-9]{64}$/.test(b.expected.presetRevision||'')||!['custom','deepseek','agy','work'].includes(b.expected.source)||typeof b.expected.modelId!=='string'||!b.expected.modelId||typeof b.expected.effort!=='string'||!(/^[a-f0-9]{64}$/.test(b.expected.settingsRevision||'')))fail(400,'需明确确认当前画词模型、账号设置版本及档位。');
  const frame=normalizeDrawingFrame(b.frame),archiveSelection=normalizeNativeDrawingArchiveSelection(b.archiveSelection),k2Selection=normalizeK2Selection(b.k2Selection),images=validatePickedImages(b.referenceImages??[]),loras=normalizeNativeLoras(b.loras??[]);
  if(b.repair!==undefined&&b.discussionSelection!==undefined)fail(400,'定点修复与采纳讨论必须分别确认。');
  let repairInput=null,discussionInput=null;
  if(b.repair!==undefined){const q=b.repair;if(!q||Object.keys(q).sort().join(',')!=='actionId,conflictIndex,draft,reviewRevision'||q.actionId!=='rewrite-conflicts'||!Number.isSafeInteger(q.conflictIndex)||!/^[a-f0-9]{64}$/.test(q.reviewRevision||''))fail(400,'缺明确的当前诊断及修复编号。');
    const d=normalizeDrawingReviewDraft(q.draft);if(!frame||d.engine!==engine||d.description!==desc||d.width!==frame.width||d.height!==frame.height||!isDeepStrictEqual(d.loras,loras))fail(409,'修复须对应同一原草稿、画幅与所选 LoRA。');repairInput={...q,draft:d};}
  if(b.discussionSelection!==undefined){const q=b.discussionSelection;if(!q||Object.keys(q).sort().join(',')!=='revision,sessionId'||!uid(q.sessionId)||!uid(q.revision)||!frame)fail(400,'缺当前讨论建议及完整画幅。');discussionInput=q;}
  const signature=sha(JSON.stringify([engine,desc,b.expected,loras,images.map(i=>[i.mimeType,sha(Buffer.from(i.data,'base64'))]),...(b.motif!==undefined?[motif]:[]),...(k2Selection?[k2Selection]:[]),...(archiveSelection?[archiveSelection]:[]),...(frame?[frame]:[]),...(repairInput?[repairInput]:[]),...(discussionInput?[discussionInput]:[])]));
  if(frame&&k2Selection&&k2Selection.aspect!==(frame.width>frame.height?'landscape':frame.height>frame.width?'portrait':'square'))fail(400,'画幅尺寸与所选母题方向不一致。');
  const seen=store.read(file);if(seen){if(seen.v.signature!==signature)fail(409,'同一写词任务编号已用于不同输入，未重发。');return visible(get(id));}
  if(loras.length){if(typeof confirmLoras!=='function')fail(503,'LoRA 目录未确认。');await confirmLoras(engine,loras);}
  const contextKey=nativeDiscussionContextKey({engine,description:desc,expected:b.expected,loras,motif,k2Selection,archiveSelection,frame,images});
  const computeRepair=()=>repairInput?reviewer.repair({...repairInput,k2Selection,archiveSelection}):null;
  const computeAdopt=()=>discussionInput?discussion.adopt(discussionInput,contextKey):null;
  const repair=await computeRepair(),adopted=computeAdopt();
  const repairOrigin=repair?{promptSha:sha(Buffer.from(repair.existingPrompt,'utf8')),negativeSha:sha(Buffer.from(repair.negativePrompt,'utf8'))}:null;
  return store.locked(file,()=>{
   const existing=store.read(file);if(existing){if(existing.v.signature!==signature)fail(409,'同一写词任务编号已用于不同输入，未重发。');return visible(get(id));}
   if(!same(selection(b.expected.presetScope),b.expected))fail(409,'当前模型或账号设置已改变，请刷新后重新确认。');
   const writer=writerAccessor?.();if(typeof writer!=='function')fail(503,'当前窗口没有已确认的写词通道，不会改用其他模型。');
   const ctrl=new AbortController(),job={id,kind:'drawing-prompt',runId,status:'queued',phase:'已受理，等待明确选定的主模型。',engine,loras,...(b.motif!==undefined?{motif}:{}),...(k2Selection?{k2Selection}:{}),...(archiveSelection?{archiveSelection}:{}),...(frame?{frame}:{}),...(repairOrigin?{repairOrigin}:{}),...(adopted?{adopted:true}:{}),expected:b.expected,signature,created:Date.now()};
   store.write(file,job);active.set(id,ctrl);
   setImmediate(()=>void (async()=>{
    try{
     ctrl.signal.throwIfAborted();
     if(!same(selection(b.expected.presetScope),b.expected))fail(409,'模型或账号设置已变化，未请求其他模型。');
     mutate(id,v=>({...v,status:'running',phase:'主模型正在写词；原图只传给本次明确选择的模型。'}));
     if(loras.length)await confirmLoras(engine,loras);
     const currentRepair=await computeRepair(),currentAdopt=computeAdopt();
     const result=await writer({requestId:id,engine,description:desc,referenceImages:images,loras,motif,...(currentRepair?{repair:currentRepair}:{}),...(currentAdopt?{adopted:currentAdopt}:{}),...(k2Selection?{k2Selection}:{}),...(archiveSelection?{archiveSelection}:{}),...(frame?{frame}:{}),expected:b.expected,signal:ctrl.signal});
     ctrl.signal.throwIfAborted();
     if(!same(selection(b.expected.presetScope),b.expected)||!result||result.modelId!==b.expected.modelId||result.source!==b.expected.source||result.effort!==b.expected.effort||typeof result.prompt!=='string'||!result.prompt.trim()||result.prompt.length>24000||result.prompt.includes('\0')||result.negativePrompt!==undefined&&(typeof result.negativePrompt!=='string'||result.negativePrompt.length>4000||result.negativePrompt.includes('\0'))||result.synthetic!==undefined&&result.synthetic!==synthetic)fail(409,'写词回执不匹配同一模型/设置或内容格式，未覆盖草稿。');
     mutate(id,v=>({...v,status:'done',phase:issueList(result.blockingIssues).length?'已收到写词结果，但原规则发现阻断问题，未应用。':'已收到完整写词结果；等待您明确应用到同一工作流草稿。',finished:Date.now(),result:{prompt:result.prompt,...(result.negativePrompt!==undefined?{negativePrompt:result.negativePrompt}:{}),blockingIssues:issueList(result.blockingIssues),warnings:issueList(result.warnings)}}));
    }catch(e){
     const cancelled=ctrl.signal.aborted;
     // Keep only a safe reason category, never raw provider or credential error payloads.
     const phase=cancelled?'已停止；未应用未完成内容，不会自动重试。':e?.status===409?'模型/账号设置或回复变化，未覆盖草稿。':e?.status===422?'已选模型或参数不支持本轮写词/参考图，未换模型。':'写词未收到有效完成回执，保留现有草稿；不会自动重试。';
     try{mutate(id,v=>({...v,status:cancelled?'cancelled':'failed',phase,finished:Date.now()}));}catch{/* durable queued record intentionally remains fail-closed; no repeated model call */}
    }finally{active.delete(id);}
   })());
   return visible(job);
  });
 }
 function cancel(id){
  const ctrl=active.get(id),v=get(id);if(!ctrl||!open(v)||v.runId!==runId)return {cancelled:false,task:visible(v)};
  ctrl.abort();
  return {cancelled:true,task:visible(mutate(id,x=>({...x,status:'cancelling',phase:'已请求停止，等待模型调用结束。'})))};
 }
 return {availability,start,status,cancel};
}
