// Reuse the old workbench format/conflict diagnosis against the actual current
// draft and verified local editorial/catalogue data. This service is read only.
import {createHash} from 'node:crypto';
import {DRAWING_ENGINES} from '../drawing/workflow.mjs';
import {countPromptWords,requestedLettering,splitDrawingPromptIssues,recommendedAspectFor} from '../../extensions/courtyard-workspace/drawing-motifs.js';
import {applyConflictQuickFix} from '../../extensions/courtyard-workspace/drawing-conflicts.js';
import {normalizeNativeLoras} from './native-lora-selection.mjs';
import {normalizeK2Selection} from './native-k2.mjs';
import {normalizeNativeDrawingArchiveSelection} from './native-drawing-archive.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-drawing-review'});};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),safe=(v,n)=>typeof v==='string'&&v.length<=n&&!v.includes('\0'),object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const guides={mossyume:['建议 130–190 词',190],'anima-3.8b':['建议 110–175 词（上限 190）',190],'anima-aesthetic':['建议 90–155 词（上限 185）',185],'anima-turbo':['建议 65–125 词（上限 155）',155],'krea2-turbo':['支持白垩光长文（220–2,400 词）',2600],'krea2-raw':['支持白垩光长文（240–2,400 词）',2600]};
export const nativeDrawingReviewRoutes=Object.freeze({'tools-drawing-check':['draft','k2Selection','archiveSelection'],'tools-drawing-fix':['draft','k2Selection','archiveSelection','reviewRevision','conflictIndex','actionId']});
export function normalizeDrawingReviewDraft(d){
 if(!object(d)||Object.keys(d).sort().join(',')!=='cfg,description,engine,height,loras,negativePrompt,prompt,steps,width'||!Object.hasOwn(DRAWING_ENGINES,d.engine)||!safe(d.prompt,24000)||!safe(d.negativePrompt,4000)||!safe(d.description,12000)||![d.width,d.height,d.steps,d.cfg].every(n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=100000))fail(400,'提示词检查必须使用当前完整草稿和已知绘图工作流。');
 return {engine:d.engine,prompt:d.prompt,negativePrompt:d.negativePrompt,description:d.description,width:d.width,height:d.height,steps:d.steps,cfg:d.cfg,loras:normalizeNativeLoras(d.loras)};
}
export function createNativeDrawingReview({k2,archive,loraSelection}){
 async function inspect(b){
  const d=normalizeDrawingReviewDraft(b.draft),ks=normalizeK2Selection(b.k2Selection),as=normalizeNativeDrawingArchiveSelection(b.archiveSelection);
  const editorial=k2.resolve(ks,d.description,true),personal=archive().resolve(as,d.description);
  const seen=new Set(),records=[...(editorial.archiveCharacters||[]).slice(0,ks?.characterIds.length||0),...(personal.archiveCharacters||[]),...(editorial.archiveCharacters||[])].filter(c=>{const key=String(c.booruTag||c.name||c.englishName||c.id).normalize('NFKC').toLowerCase();if(seen.has(key))return false;seen.add(key);return true;}).slice(0,4);
  const catalog=d.loras.length?await loraSelection.catalog():{available:true,items:[]},confirmed=d.loras.map(v=>{const row=(catalog.items||[]).find(x=>x.name===v.name&&x.compatibleEngines.includes(d.engine));return {...v,...(row?.kind?{kind:row.kind}:{})};});
  editorial.assertCurrent?.();personal.assertCurrent?.();
  const original=d.prompt.trim()?splitDrawingPromptIssues(d.prompt,{engine:d.engine,lettering:requestedLettering(d.description),selectedOutfit:editorial.selectedOutfit,customMotif:editorial.customMotif,hasCustomMotif:!!editorial.customMotif,userText:d.description,negativePrompt:d.negativePrompt,activeLoras:confirmed,archiveCharacters:records,width:d.width,height:d.height,steps:d.steps,cfg:d.cfg}):{blocking:[],warnings:[],conflicts:[]};
  const count=countPromptWords(d.prompt),[guide,limit]=guides[d.engine],warnings=[...original.warnings];
  if(confirmed.some(x=>!x.kind))warnings.push('部分选中 LoRA 的原类型尚未核验，保留原草稿；不能据名字猜测角色/画风权重。');
  const revision=hash([d,ks,as,editorial.revision,personal.revision,confirmed,original]);
  const result={reviewRevision:revision,wordCount:count,guide,over:count>limit,blocking:original.blocking,warnings,conflicts:original.conflicts};
  return {d,ks,as,confirmed,result,original};
 }
 async function verifiedAction(b){
  const x=await inspect(b);if(b.reviewRevision!==x.result.reviewRevision||!Number.isSafeInteger(b.conflictIndex)||b.conflictIndex<0||typeof b.actionId!=='string')fail(409,'提示词或原位资料已经变化，请重新检查。');
  const conflict=x.result.conflicts[b.conflictIndex],action=conflict?.actions?.find(a=>a.id===b.actionId);if(!action)fail(404,'本次检查没有这个操作。');
  return {...x,conflict,action};
 }
 async function repair(b){const x=await verifiedAction(b);if(x.action.id!=='rewrite-conflicts')fail(400,'只允许由当前诊断明确产生的定点修复。');
   const notes=x.original.conflicts.filter(c=>c.severity!=='info').map(c=>c.title+'：'+c.detail);if(!notes.length)notes.push(x.conflict.title+'：'+x.conflict.detail);
   return {existingPrompt:x.d.prompt,negativePrompt:x.d.negativePrompt,conflictFixNotes:notes,reviewRevision:x.result.reviewRevision};
 }
 async function dispatch(route,b){
  if(route==='tools-drawing-check')return (await inspect(b)).result;
  const x=await verifiedAction(b),a=x.action.id,d=x.d;
  if(a==='rewrite-conflicts')return {reviewRevision:x.result.reviewRevision,command:{kind:'repair'}};
  if(a==='switch-to-mossyume'||a==='switch-to-non-turbo')return {reviewRevision:x.result.reviewRevision,command:{kind:'engine',engine:a==='switch-to-mossyume'?'mossyume':d.engine==='krea2-turbo'?'krea2-raw':'anima-aesthetic'}};
  if(a==='reset-engine-params')return {reviewRevision:x.result.reviewRevision,command:{kind:'params'}};
  if(a==='swap-aspect')return {reviewRevision:x.result.reviewRevision,command:{kind:'size',size:recommendedAspectFor(d.engine,d.height>=d.width?'landscape':'portrait')}};
  if(a==='lower-char-lora')return {reviewRevision:x.result.reviewRevision,command:{kind:'loras',loras:d.loras.map((v,i)=>x.confirmed[i].kind==='character'&&v.strength>.72?{...v,strength:.65}:v)}};
  const applied=applyConflictQuickFix({prompt:d.prompt,negativePrompt:d.negativePrompt,conflict:x.conflict,action:x.action,engine:d.engine});
  return {reviewRevision:x.result.reviewRevision,command:{kind:'prompt',...applied}};
 }
 return {dispatch,inspect,repair};
}

