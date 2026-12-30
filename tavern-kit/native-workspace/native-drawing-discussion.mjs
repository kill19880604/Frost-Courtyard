// The old workbench discussion is explicitly ephemeral (in-memory, current
// native window). Reuse the canonical managed writer; no implicit searches,
// model transitions, reference persistence, or automatic proposal application.
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {DRAWING_ENGINES} from '../drawing/workflow.mjs';
import {DRAWING_MOTIFS} from '../../extensions/courtyard-workspace/drawing-motifs.js';
import {drawingDiscussionProposal} from '../../extensions/courtyard-workspace/drawing-discussion-contract.js';
import {validatePickedImages} from './chat-attachments.mjs';
import {normalizeNativeLoras} from './native-lora-selection.mjs';
import {normalizeK2Selection,normalizeDrawingFrame} from './native-k2.mjs';
import {normalizeNativeDrawingArchiveSelection} from './native-drawing-archive.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-drawing-discussion'});};
const uid=s=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s),sha=b=>createHash('sha256').update(b).digest('hex'),text=(v,n)=>typeof v==='string'&&v.length<=n&&!v.includes('\0');
const same=(a,b)=>a&&b&&a.source===b.source&&a.modelId===b.modelId&&a.effort===b.effort&&a.settingsRevision===b.settingsRevision&&a.presetRevision===b.presetRevision&&isDeepStrictEqual(a.presetScope,b.presetScope);
export const nativeDrawingDiscussionRoutes=Object.freeze({
 'tools-discussion-start':['sessionId','requestId','engine','description','message','referenceImages','expected','loras','motif','k2Selection','archiveSelection','frame'],
 'tools-discussion-status':['sessionId','requestId'],'tools-discussion-cancel':['sessionId','requestId'],'tools-discussion-reset':['sessionId']
});
export function nativeDiscussionContextKey({engine,description,expected,loras=[],motif='auto',k2Selection,archiveSelection,frame,images=[]}){
 return sha(JSON.stringify([engine,description,expected,loras,motif,k2Selection??null,archiveSelection??null,frame??null,images.map(i=>[i.mimeType,sha(Buffer.from(i.data,'base64'))])]));
}
function expectedValid(b){return b&&['effort,modelId,settingsRevision,source','effort,modelId,presetRevision,presetScope,settingsRevision,source'].includes(Object.keys(b).sort().join(','))&&['custom','deepseek','agy','work'].includes(b.source)&&text(b.modelId,128)&&!!b.modelId&&text(b.effort,20)&&!!b.effort&&/^[a-f0-9]{64}$/.test(b.settingsRevision||'')&&(b.presetScope===undefined||/^[a-f0-9]{64}$/.test(b.presetRevision||''));}
export function createNativeDrawingDiscussion({selection,writerAccessor,confirmLoras,synthetic}){
 const sessions=new Map(),limit=16;
 function requireSession(id){if(!uid(id)||!sessions.has(id))fail(404,'本窗口没有此画面讨论；重开后请新讨论。');return sessions.get(id);}
 const jobView=(s,j)=>({sessionId:s.id,requestId:j.id,status:j.status,phase:j.phase,revision:j.revision??s.revision,turns:s.turns.slice(0,j.turnCount??s.turns.length).map(t=>({user:t.user,reply:t.reply})),...(j.status==='done'?{proposal:j.proposal}:{}),synthetic});
 async function start(b){
  if(!uid(b.sessionId)||!uid(b.requestId)||!Object.hasOwn(DRAWING_ENGINES,b.engine)||!text(b.description,12000)||!text(b.message,1800)||!b.description.trim()&&!b.message.trim()||!expectedValid(b.expected))fail(400,'需要明确的画面需求或讨论问题、当前模型与工作流。');
  const motif=b.motif??'auto';if(!DRAWING_MOTIFS.some(x=>x.id===motif))fail(400,'原母题无效。');
  const frame=normalizeDrawingFrame(b.frame),k2Selection=normalizeK2Selection(b.k2Selection),archiveSelection=normalizeNativeDrawingArchiveSelection(b.archiveSelection),loras=normalizeNativeLoras(b.loras??[]),images=validatePickedImages(b.referenceImages??[]);
  if(!frame)fail(400,'讨论需要明确的当前画幅。');
  if(k2Selection&&k2Selection.aspect!==(frame.width>frame.height?'landscape':frame.height>frame.width?'portrait':'square'))fail(400,'画幅与母题不一致。');
  const context=nativeDiscussionContextKey({engine:b.engine,description:b.description,expected:b.expected,loras,motif,k2Selection,archiveSelection,frame,images}),signature=sha(JSON.stringify([context,b.message]));
  let s=sessions.get(b.sessionId);
  if(s?.jobs.has(b.requestId)){const j=s.jobs.get(b.requestId);if(j.signature!==signature)fail(409,'同一讨论任务编号已经用于不同要求。');return jobView(s,j);}
  if(s&&s.context!==context)fail(409,'当前画面、模型、附件或配置已经改变；请新讨论，不能混合旧上下文。');
  if(s?.active)fail(409,'本讨论还有一轮正在处理。');if(s&&(s.turns.length>=12||s.jobs.size>=32)||!s&&sessions.size>=limit)fail(429,'本窗口讨论容量已满，请新讨论或关闭旧讨论。');
  if(!same(selection(b.expected.presetScope),b.expected))fail(409,'当前模型已改变。');const writer=writerAccessor?.();if(typeof writer!=='function')fail(503,'当前主模型未确认。');
  if(loras.length)await confirmLoras(b.engine,loras).catch(()=>fail(409,'所选 LoRA 已改变。'));
  s=sessions.get(b.sessionId);if(!s){s={id:b.sessionId,revision:randomUUID(),context,turns:[],jobs:new Map(),active:null};sessions.set(s.id,s);}
  if(s.active||s.context!==context||s.jobs.has(b.requestId))fail(409,'讨论正在变化。');
  const j={id:b.requestId,signature,status:'running',phase:'当前主模型正在整理画面建议。',ctrl:new AbortController()};s.active=j;s.jobs.set(j.id,j);
  const user=b.message.trim()||'请为当前画面需求给一版建议。',previous=s.turns.slice(-6).map(t=>({user:t.user,reply:t.reply}));
  setImmediate(()=>void(async()=>{try{
    if(!same(selection(b.expected.presetScope),b.expected))fail(409,'模型已改变。');
    if(loras.length)await confirmLoras(b.engine,loras);
    const r=await writer({requestId:j.id,engine:b.engine,description:b.description,expected:b.expected,loras,motif,frame,k2Selection,archiveSelection,referenceImages:images,discussion:{user,turns:previous},signal:j.ctrl.signal});
    j.ctrl.signal.throwIfAborted();if(!same(selection(b.expected.presetScope),b.expected)||r.modelId!==b.expected.modelId||r.source!==b.expected.source||r.effort!==b.expected.effort||!text(r.reply,24000)||!r.reply.trim())fail(409,'未收到当前模型的完整讨论回执。');
    s.turns.push({user,revision:b.message.trim(),reply:r.reply});s.revision=randomUUID();j.revision=s.revision;j.turnCount=s.turns.length;j.proposal=drawingDiscussionProposal(r.reply);j.status='done';j.phase='本轮画面建议已返回，仅在当前讨论内保留。';
  }catch(e){j.status=j.ctrl.signal.aborted?'cancelled':'failed';j.phase=j.status==='cancelled'?'已停止本轮讨论，不保存未完成内容。':'本轮讨论未完成，不自动重试、搜索或更换模型。';}
  finally{if(s.active===j)s.active=null;}})());return jobView(s,j);
 }
 function dispatch(route,b){
  if(route==='tools-discussion-start')return start(b);
  const s=requireSession(b.sessionId);
  if(route==='tools-discussion-reset'){s.active?.ctrl.abort();sessions.delete(s.id);return {reset:true};}
  if(!uid(b.requestId)||!s.jobs.has(b.requestId))fail(404,'无本次讨论任务。');const j=s.jobs.get(b.requestId);
  if(route==='tools-discussion-cancel'&&s.active===j){j.ctrl.abort();j.status='cancelling';j.phase='正在停止当前讨论。';}
  return jobView(s,j);
 }
 function adopt(input,context){if(!input||Object.keys(input).sort().join(',')!=='revision,sessionId'||!uid(input.sessionId)||!uid(input.revision))fail(400,'请明确选用已完成的本轮建议。');
  const s=requireSession(input.sessionId);if(s.active||s.revision!==input.revision||s.context!==context||!s.turns.length)fail(409,'讨论建议或当前工作流已改变，请重新确认。');
  return {advice:drawingDiscussionProposal(s.turns.at(-1).reply),revisions:s.turns.map(t=>t.revision).filter(Boolean)};
 }
 return {dispatch,adopt};
}

