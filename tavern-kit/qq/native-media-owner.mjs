// Native media owner. Only canonical current QQ coordinator identity, fixed journal
// paths, and its existing transactional job queue can authorize these operations.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DRAWING_ENGINES,drawingParameters,ALLOWED_SAMPLERS,ALLOWED_SCHEDULERS} from '../drawing/workflow.mjs';
import {CHAT_IMAGES,recipeEngineId} from '../../extensions/courtyard-workspace/media-profiles.js';
import {mediaKey} from '../workspace/store.mjs';
import {retentionName} from '../workspace/media-retention.mjs';
const bad=(status,code,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'media-'+code});};
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),eq=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
const account=x=>typeof x==='string'&&/^[1-9]\d{4,12}$/.test(x),bindingId=x=>typeof x==='string'&&/^[a-f0-9]{20}$/.test(x),uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const finite=x=>typeof x==='number'&&Number.isFinite(x),str=(x,n)=>typeof x==='string'&&x.length<=n&&!x.includes('\0');
const ordinary=(root,p,file=false)=>{
 if(!eq(fs.realpathSync.native(root),root)||fs.lstatSync(root).isSymbolicLink())bad(409,'qq-history-scope','QQ 本机历史资料根不是原位普通目录。');
 const rel=path.relative(root,p),parts=rel.split(path.sep);if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||parts.some(x=>!x||x.startsWith('.')||/[:\\/\x00-\x1f]/.test(x)))bad(409,'qq-history-scope','QQ 历史路径超出固定资料位置。');
 let cur=root;for(let i=0;i<parts.length;i++){cur=path.join(cur,parts[i]);const s=fs.lstatSync(cur,{bigint:true});if(s.isSymbolicLink()||!eq(fs.realpathSync.native(cur),cur)||((file&&i===parts.length-1)?!s.isFile()||s.nlink!==1n:!s.isDirectory()))bad(409,'qq-history-scope','QQ 历史存在非普通路径或多重链接，未读取其他资料。');}
 return cur;
};
const stamp=x=>[x.dev,x.ino,x.size,x.mtimeNs,x.ctimeNs,x.nlink].join(':');
function snapshotFile(root,p,{optional=false,limit=64*1024*1024}={}){
 try{ordinary(root,p,true);}catch(e){if(optional&&e.code==='ENOENT')return null;throw e;}
 const fd=fs.openSync(p,'r');try{const a=fs.fstatSync(fd,{bigint:true});if(a.size>BigInt(limit)||!a.isFile()||a.nlink!==1n)bad(409,'qq-history-limit','QQ 历史无法在当前范围完整核对，原件保留。');
  const b=fs.readFileSync(fd),after=fs.fstatSync(fd,{bigint:true}),last=fs.lstatSync(p,{bigint:true});
  if(BigInt(b.length)!==a.size||stamp(a)!==stamp(after)||stamp(a)!==stamp(last)||!eq(fs.realpathSync.native(p),p))bad(409,'qq-history-changed','QQ 历史正在更新，未使用不完整回执。');
  let value;try{value=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(b).replace(/^\uFEFF/,''));}catch{bad(409,'qq-history-invalid','QQ 历史或待恢复日志无法解析。');}
  return {value,identity:stamp(a)};
 }finally{fs.closeSync(fd);}
}
const proof=b=>sha([b.account,b.id,b.scopedId||null,b.kind,b.target,b.character,b.legacyHistoryId||null]);
const receiptKey=(row,p)=>sha([row.id,mediaKey('qq',row.url),row.type,row.origin.account,row.origin.bindingId,row.recipe,p]);
const sameJson=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const ownedAccount=row=>{const a=[row.account,row.accountId,row.ownerAccount,row.origin?.account,row.origin?.accountId].filter(x=>x!==undefined&&x!==null&&x!=='');return a.length&&a.every(x=>x===a[0])?a[0]:null;};
function safeSource(row){
 if(row?.channel!=='qq'||row.origin?.diagnostic||!['image','audio'].includes(row.type)||!str(row.url,1000)||!/^\/user\/(?:images|files)\//.test(row.url)||!row.recipe||typeof row.recipe!=='object'||Array.isArray(row.recipe))bad(409,'regenerate-recipe','此素材没有可重新生成的原 QQ 配方。');
 const a=ownedAccount(row),b=row.origin?.bindingId;if(!account(a)||!bindingId(b)||row.origin?.account!==a||row.origin?.chatId&&row.origin.chatId!==('QQ-'+a+'-'+b))bad(403,'regenerate-scope','素材未登记于当前已核 QQ 账号和精确绑定。');
 return {account:a,bindingId:b};
}
function checkLoras(rows,engine,select){
 if(!Array.isArray(rows)||rows.length>3)bad(409,'regenerate-recipe','原配方 LoRA 记录无法核对。');
 if(!rows.length)return [];
 if(typeof select!=='function')bad(503,'regenerate-runtime','当前 LO​RA 目录未经核准。');
 const normalized=rows.map(x=>{if(!x||!str(x.name,180)||!finite(x.strength)||x.strength<0||x.strength>2||x.trigger!==undefined&&!str(x.trigger,200))bad(409,'regenerate-recipe','原配方 LoRA 选择无效。');return {name:x.name.replace(/\\/g,'/'),strength:x.strength,trigger:x.trigger||''};});
 return select(engine,normalized);
}
export function reconstructQQMediaRecipe(row,{defaults={},selectLoras}={}){
 const r=row.recipe,warnings=[];
 if(row.type==='audio'){
  if(!str(r.text,3000)||!r.text.trim()||!['preview','quality'].includes(r.mode)||!finite(r.speed)||r.speed<.5||r.speed>2)bad(409,'regenerate-recipe','旧语音缺少原文本、档位或语速，不能重新生成。');
  if(r.voice&&(!str(r.voice,180)||!defaults.voiceName||defaults.voiceName!==r.voice))bad(409,'regenerate-recipe','原语音音色未与当前已核准音色匹配，未替换其他音色。');
  if(!r.voice)warnings.push('旧记录未保存原音色；只会使用当前已确认的本机音色。');else warnings.push('旧记录只有音色显示名，没有固定权重或参考音指纹。本次使用当前已核准同名音色，不保证旧版音色完全相同。');
  return {step:'speech',args:{text:r.text,mode:r.mode,speed:r.speed},warnings};
 }
 const engine=recipeEngineId(r);if(!engine||!Object.hasOwn(DRAWING_ENGINES,engine)||!Number.isSafeInteger(r.seed)||r.seed<0||!Number.isInteger(r.width)||!Number.isInteger(r.height)||!str(r.prompt,24000)||!r.prompt.trim())bad(409,'regenerate-recipe','旧绘图缺少可识别档位、提示词、尺寸或种子，不能重新生成。');
 if(r.mode!==undefined&&(!Object.hasOwn(CHAT_IMAGES,r.mode)||CHAT_IMAGES[r.mode].engine!==engine)&&!r.engine)bad(409,'regenerate-recipe','旧聊天绘图档位与工作流不相符。');
 if(r.workflow&&/\.json$/i.test(r.workflow)&&!Object.values(CHAT_IMAGES).some(x=>x.file===r.workflow))bad(409,'regenerate-recipe','此历史工作流未登记，未替换成其他模型。');
 const sourcePrompt=r.resolvedPrompt??r.prompt;if(!str(sourcePrompt,24000)||!sourcePrompt.trim())bad(409,'regenerate-recipe','原提示词无法完整读取。');
 const recipe={engine,prompt:sourcePrompt,width:r.width,height:r.height,seed:r.seed};
 if(!Object.hasOwn(r,'resolvedPrompt')&&r.workflow?.endsWith('.json')&&defaults.prefix){recipe.prompt=[defaults.prefix,r.prompt].join(', ');warnings.push('旧记录未保存原扩展词；按旧规则使用当前已确认的同一角色前缀。');}
 if(r.steps!==undefined){if(!Number.isInteger(r.steps))bad(409,'regenerate-recipe','旧步数无效。');recipe.steps=r.steps;}
 if(r.cfg!==undefined||r.scale!==undefined){const cfg=r.cfg??r.scale;if(!finite(cfg))bad(409,'regenerate-recipe','旧 CFG 无效。');recipe.cfg=cfg;}
 if(Object.hasOwn(r,'negativePrompt')){if(!str(r.negativePrompt,4000))bad(409,'regenerate-recipe','旧负词无效。');recipe.negativePrompt=r.negativePrompt;}else {recipe.negativePrompt=typeof defaults.negative==='string'?defaults.negative:'';warnings.push('旧记录未保存负词；按旧规则固定当前已确认的同一角色负词。');}
 if(Object.hasOwn(r,'loras'))recipe.loras=checkLoras(r.loras,engine,selectLoras);
 else {recipe.loras=checkLoras(Array.isArray(defaults.loras)?defaults.loras:[],engine,selectLoras);warnings.push('旧记录未保存 LoRA；按旧规则固定当前已确认的同一角色 LoRA 选择。');}
 for(const k of ['model','encoder','vae','device','sampler','scheduler','hiresFix','hiresScale','hiresDenoise','hiresSteps'])if(r[k]!==undefined)recipe[k]=r[k];
 if(r.sampler!==undefined&&!ALLOWED_SAMPLERS.includes(r.sampler)||r.scheduler!==undefined&&!ALLOWED_SCHEDULERS.includes(r.scheduler)||r.references?.length||r.comfyWorkflow||r.graph)bad(409,'regenerate-recipe','旧记录包含无法安全重建的采样器、引用或任意工作流；未替换模型。');
 let params;try{params=drawingParameters(recipe);}catch(e){bad(409,'regenerate-recipe',e.message);}
 // Preserve stable normalized parameters; current prefix/negative and LoRA are already fixed.
 const mode=r.mode&&Object.hasOwn(CHAT_IMAGES,r.mode)?r.mode:(engine==='anima-turbo'?'preview':'quality');
 return {step:'image',args:{prompt:params.prompt,mode,width:params.width,height:params.height,seed:params.seed,nativeReplay:params},warnings};
}
export function createNativeQQMediaOwner({paths,workspaceStore,getActiveAccount,getBindings,getPendingJobs,getHistoryFile,peekPending,getDefaults,selectLoras,commitMediaRegeneration,trimJobs,capacityUsed,maxBacklog,admitEngine,launchQueue,lifetimeSignal}={}){
 if(paths?.managed!==true||!path.isAbsolute(paths.storageRoot||'')||!eq(paths.qqStoreDir,path.join(paths.storageRoot,'Data','QQ','Store'))||!workspaceStore||typeof getActiveAccount!=='function'||typeof getBindings!=='function'||typeof getPendingJobs!=='function'||typeof getHistoryFile!=='function'||typeof peekPending!=='function')bad(503,'qq-media-owner','QQ 素材缺少受管宿主或固定历史位置。');
 const root=path.resolve(paths.storageRoot),storeDir=paths.qqStoreDir;
 function scopes(){
  const a=getActiveAccount();if(!account(a)||lifetimeSignal?.aborted)return [];
  const bindings=getBindings();if(!Array.isArray(bindings))return [];
  return bindings.filter(b=>b?.account===a&&bindingId(b.id)&&!b.associationPending&&['private','group'].includes(b.kind)&&account(String(b.target))&&typeof b.character==='string'&&b.character&&(!b.legacyHistoryId||bindingId(b.legacyHistoryId))).map(b=>({account:a,bindingId:b.id,bindingProof:proof(b),binding:b}));
 }
 function current(a,b,p){const m=scopes().filter(x=>x.account===a&&x.bindingId===b&&(!p||x.bindingProof===p));if(m.length!==1)bad(403,'qq-media-scope','当前 QQ 账号或原会话绑定已变化；未处理其他账号。');return m[0];}
 const getQQScopes=()=>scopes().map(({account,bindingId,bindingProof})=>({account,bindingId,bindingProof}));
 function historyPath(s){const file=getHistoryFile(s.bindingId,s.account),expected=path.join(storeDir,s.account+'-'+(s.binding.legacyHistoryId||s.bindingId)+'.json');if(!eq(file,expected))bad(409,'qq-history-scope','当前 QQ 历史关联不符合固定账号路径。');ordinary(root,storeDir);return expected;}
 function historySnapshot(s){
  current(s.account,s.bindingId,s.bindingProof);const file=historyPath(s),base=snapshotFile(root,file,{optional:true}),pending=snapshotFile(root,file+'.pending',{optional:true});
  if(base&&!Array.isArray(base.value)||pending&&(!pending.value||typeof pending.value!=='object'||Array.isArray(pending.value)))bad(409,'qq-history-invalid','已核 QQ 历史结构无效。');
  const rows=base?[...base.value]:[];if(pending){for(const [i,v] of Object.entries(pending.value)){if(!/^\d+$/.test(i)||Number(i)>rows.length||!v||typeof v!=='object')bad(409,'qq-history-invalid','QQ 待恢复历史不连续，原件保留。');rows[Number(i)]=v;}}
  // Do not ask canonical cache for any account until its exact physical journal and
  // pending records are verified. A transient writer can be detected and retried.
  const live=peekPending(file);
  if((live!==null&&(!Array.isArray(live)||!sameJson(rows,live)))||(pending&&live===null)||snapshotFile(root,file,{optional:true})?.identity!==base?.identity||snapshotFile(root,file+'.pending',{optional:true})?.identity!==pending?.identity)bad(409,'qq-history-changed','QQ 本机历史正在更新，未提交不完整回执。');
  current(s.account,s.bindingId,s.bindingProof);
  return {rows,identity:[file,base?.identity||null,pending?.identity||null]};
 }
 async function getQQHistoryRows(requested){
  if(!Array.isArray(requested)||requested.length>10000)bad(400,'qq-history-scope','QQ 历史范围无效。');
  const result=[];for(const s of requested){const b=current(s.account,s.bindingId,s.bindingProof),h=historySnapshot(b);result.push({account:b.account,bindingId:b.bindingId,label:b.binding.label||b.binding.target,messages:h.rows});}return result;
 }
 function checkQQRetention(selected){
  const explicit=selected.qqHistoryRef;
  const s=current(selected.account,selected.bindingId,selected.bindingProof),all=scopes(),target=retentionName(selected.url);const pending=getPendingJobs();if(!Array.isArray(pending))bad(409,'trash-retention-incomplete','无法完整核对当前 QQ 本机任务，已保留原件。');if(pending.some(j=>j?.account===s.account&&j.binding?.id===s.bindingId&&j.operation==='regenerate'&&['queued','working','held','review','sending'].includes(j.status)&&j.mediaSourceId===selected.row.id))bad(409,'trash-reference','当前 QQ 本机重新生成任务仍引用此原配方，已保留原件。');if(!target)bad(409,'trash-retention-incomplete','QQ 素材路径无法完整核对。');
  ordinary(root,storeDir);const expected=new Set(all.map(x=>historyPath(x).toLowerCase()));
  const inventory=()=>fs.readdirSync(storeDir,{withFileTypes:true}).filter(e=>/^[1-9]\d{4,12}-[a-f0-9]{20}\.json(?:\.pending(?:\.tmp)?|\.tmp)?$/.test(e.name)).map(e=>({name:e.name,file:e.isFile(),link:e.isSymbolicLink()})).sort((a,b)=>a.name.localeCompare(b.name));
  const initial=inventory();
  for(const i of initial){const normalized=i.name.replace(/(?:\.pending(?:\.tmp)?|\.tmp)$/,'');if(!i.file||i.link||!expected.has(path.join(storeDir,normalized).toLowerCase()))bad(409,'trash-retention-incomplete','QQ 历史存在其他未授权账号或未核绑定的共享资料，无法证明此原件未被引用，已保留原件。');if(i.name.endsWith('.tmp'))bad(409,'trash-retention-incomplete','QQ 历史正在写入，已保留原件，请稍后重试。');}
  const checks=[];let work=0,validated=false;
  for(const b of all){const h=historySnapshot(b);checks.push(h.identity);let rows=h.rows;
   if(explicit&&b.account===s.account&&b.bindingId===s.bindingId){
    if(explicit.account!==s.account||explicit.bindingId!==s.bindingId||explicit.url!==selected.url||!Number.isSafeInteger(explicit.rowIndex)||!Number.isSafeInteger(explicit.outputIndex)||explicit.revision!==sha(h.rows))bad(409,'trash-reference','原历史素材位置已变化，请重新选择。');
    const row=h.rows[explicit.rowIndex],output=row?.output,item=output?.[explicit.outputIndex];if(row?.role!=='assistant'||item?.url!==selected.url||item?.type!==selected.type)bad(409,'trash-reference','未确认本轮原角色输出素材。');
    rows=h.rows.slice();const copy=output.slice(),omit={...item};delete omit.url;copy[explicit.outputIndex]=omit;rows[explicit.rowIndex]={...row,output:copy};validated=true;
   }
   const stack=[rows];while(stack.length){const v=stack.pop();if(typeof v==='string'){let t=v;try{t=decodeURIComponent(t);}catch{}t=t.replaceAll('\\','/').normalize('NFC').toLocaleLowerCase('en-US');work+=t.length;if(work>250_000_000)bad(409,'trash-retention-incomplete','QQ 历史超过当前可完整核对的范围，已保留原件。');if(t.includes(target))bad(409,'trash-reference','当前已核 QQ 会话历史仍引用此原件，已保留原件。');}else if(v&&typeof v==='object')stack.push(...Object.values(v));}}
  if(explicit&&!validated)bad(409,'trash-reference','未观察到当前明确选择的原输出素材。');
  if(!sameJson(initial,inventory())||!sameJson(checks,all.map(b=>historySnapshot(b).identity)))bad(409,'trash-retention-incomplete','QQ 会话历史正在变化，已保留原件。');
  current(s.account,s.bindingId,s.bindingProof);
 }
 function liveSource(row,s){
  const key=mediaKey('qq',row.url),all=workspaceStore.data.media.filter(v=>v?.channel==='qq'&&mediaKey('qq',v.url)===key);
  if(all.length!==1||!sameJson(all[0],row)||Object.hasOwn(workspaceStore.data.removedMedia||{},key))bad(409,'regenerate-source','原 QQ 素材或配方已经变化，请刷新。');
  current(s.account,s.bindingId,s.bindingProof);
 }
 function prepare(row){
  const owner=safeSource(row),s=current(owner.account,owner.bindingId);liveSource(row,s);
  const defaults=getDefaults?.(s.binding,row)||{},replay=reconstructQQMediaRecipe(row,{defaults,selectLoras});
  const chosenProof=sha([s.bindingProof,s.binding.bindingVersion||1,replay.step,replay.args,replay.warnings,defaults.voiceName||null]),approval=receiptKey(row,chosenProof);
  return {s,replay,approval,chosenProof};
 }
 function previewRegeneration(row){const p=prepare(row);const r=p.replay.args.nativeReplay;return {approval:p.approval,warnings:p.replay.warnings,engine:r?.engine||'voice',mode:p.replay.args.mode,settings:r?{width:r.width,height:r.height,steps:r.steps,cfg:r.cfg,seed:r.seed,sampler:r.sampler,scheduler:r.scheduler,negativePrompt:r.negativePrompt,loras:r.loras}: {speed:p.replay.args.speed}};}
 async function regenerateQQ(row,requestId,approval){
  if(!uuid(requestId)||typeof approval!=='string'||!/^[a-f0-9]{64}$/.test(approval))bad(400,'regenerate-confirm','请先预览并确认当前原素材配方。');
  const p=prepare(row);if(p.approval!==approval)bad(409,'regenerate-source','原素材配方、QQ 绑定或已确认默认值发生变化，请重新预览。');
  const {s,replay}=p;if(s.binding[replay.step==='image'?'imageMode':'voiceMode']==='off')bad(403,'regenerate-scope','当前会话已关闭此本机媒体能力。');
  if(typeof commitMediaRegeneration!=='function'||typeof trimJobs!=='function'||typeof admitEngine!=='function'||typeof launchQueue!=='function')bad(503,'regenerate-runtime','原 QQ 本机维护队列未就绪。');
  const signature=sha([row.id,p.chosenProof,p.approval]);
  const job={id:requestId,binding:{...s.binding},account:s.account,kind:s.binding.kind,target:s.binding.target,operation:'regenerate',mediaType:row.type,mediaSourceId:row.id,recipe:structuredClone(row.recipe),
   nativeMediaReplay:{version:1,bindingProof:s.bindingProof,approval:p.approval,chosenProof:p.chosenProof,step:replay.step,args:replay.args,warnings:replay.warnings,sourceUrl:row.url},rawText:'',status:'queued',created:Date.now(),output:[],sent:[]};
  const commit=await commitMediaRegeneration({requestId,signature,job,trim:trimJobs,beforeCommit:async({existing})=>{
   try{liveSource(row,s);const now=prepare(row);if(now.approval!==p.approval||!existing&&typeof capacityUsed==='function'&&capacityUsed()>=maxBacklog)return false;}catch{return false;}
   if(!existing)await admitEngine(replay.step,s.binding);try{liveSource(row,s);return prepare(row).approval===p.approval;}catch{return false;}
  }});
  if(!commit.existing)launchQueue();
  return {ok:true,id:commit.id,existing:commit.existing,message:commit.existing?'原本机任务已受理，未重复提交。':'本机重新生成已加入当前账号维护队列，不发送 QQ。'};
 }
 function verifyRunning(job){
  if(job?.operation!=='regenerate'||job.nativeMediaReplay?.version!==1)bad(409,'regenerate-source','未取得当前原生重新生成回执。');
  const n=job.nativeMediaReplay,s=current(job.account,job.binding?.id,n.bindingProof);
  const matches=workspaceStore.data.media.filter(r=>r.channel==='qq'&&r.id===job.mediaSourceId&&r.url===n.sourceUrl);
  if(matches.length!==1)bad(409,'regenerate-source','原 QQ 素材已变化，未执行。');
  const p=prepare(matches[0]);if(p.approval!==n.approval||p.chosenProof!==n.chosenProof||!sameJson(p.replay.args,n.args)||p.replay.step!==n.step)bad(409,'regenerate-source','原配方或当前已确认设置发生变化，未使用不同模型。');
  if(s.binding[p.replay.step==='image'?'imageMode':'voiceMode']==='off')bad(403,'regenerate-scope','当前会话已关闭此本机媒体能力。');
  return {step:n.step,args:n.args};
 }
 return Object.freeze({getQQScopes,getQQHistoryRows,checkQQRetention,previewRegeneration,regenerateQQ,verifyRunning});
}

