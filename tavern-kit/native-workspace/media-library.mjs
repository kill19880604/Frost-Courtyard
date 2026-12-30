// Read the existing confirmed Web media index, not arbitrary files or third-party URLs.
// The host owns directory & account identity. Bytes require an opaque row ID plus current revision.
import fs from 'node:fs/promises';import path from 'node:path';import {createHash} from 'node:crypto';
import {queryMediaRecords} from '../workspace/media-query.mjs';
import {scanChatHandle} from '../workspace/media-scan-core.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex'),bad=(status,code,message)=>{throw Object.assign(Error(message),{status,code});};
const same=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
const safePart=p=>typeof p==='string'&&p.length>0&&p.length<=180&&!/[\\/:\x00-\x1f<>|"*?]/.test(p)&&!p.startsWith('.')&&!/[. ]$/.test(p)&&!(/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i).test(p);
const sameVersion=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const scope=()=>bad(403,'media-scope','素材位置与这个账号的存储合同不一致。');
async function ordinary(root,p,leaf=false){
 const rel=path.relative(root,p),parts=rel.split(path.sep);if(!rel||rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel)||parts.some(s=>!safePart(s)))scope();
 let c=root;for(let i=0;i<parts.length;i++){c=path.join(c,parts[i]);const st=await fs.lstat(c);if(st.isSymbolicLink()||!same(await fs.realpath(c),c)||((leaf&&i===parts.length-1)?!st.isFile()||st.nlink!==1:!st.isDirectory()))scope();}
 return c;
}
async function stableFile(root,p,cap){
 await ordinary(root,p,true);const fh=await fs.open(p,'r');try{
  const before=await fh.stat({bigint:true});if(!before.isFile()||before.nlink!==1n||before.size>BigInt(cap))bad(413,'media-too-large','素材超过当前原生预览上限，未更改原件。');
  const b=Buffer.alloc(Number(before.size));let n=0;while(n<b.length){const r=await fh.read(b,n,b.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}
  if(n!==b.length||!sameVersion(before,await fh.stat({bigint:true}))||!sameVersion(before,await fs.lstat(p,{bigint:true}))||!same(await fs.realpath(p),p))bad(409,'media-changed','素材正在更新，请刷新列表。');return b;
 }finally{await fh.close();}
}
const extMime=new Map(Object.entries({'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.wav':'audio/wav','.ogg':'audio/ogg','.flac':'audio/flac','.mp3':'audio/mpeg','.m4a':'audio/mp4'}));
function mimeFor(bytes,type,filename){
 const mime=extMime.get(path.extname(filename).toLowerCase());if(!mime?.startsWith(type+'/'))return null;
 const at=(offset,str)=>bytes.subarray(offset,offset+str.length).toString('latin1')===str;
 if(mime==='image/png'&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))||mime==='image/jpeg'&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255||mime==='image/webp'&&at(0,'RIFF')&&at(8,'WEBP')||mime==='audio/wav'&&at(0,'RIFF')&&at(8,'WAVE')||mime==='audio/ogg'&&at(0,'OggS')||mime==='audio/flac'&&at(0,'fLaC')||mime==='audio/mpeg'&&(at(0,'ID3')||(bytes[0]===255&&(bytes[1]&224)===224))||mime==='audio/mp4'&&at(4,'ftyp'))return mime;
 return null;
}
const accountText=x=>typeof x==='string'&&/^[A-Za-z0-9_.-]{1,128}$/.test(x)&&!x.startsWith('.');
const explicitAccount=r=>[r.account,r.accountId,r.ownerAccount,r.origin?.account,r.origin?.accountId].filter(x=>x!==undefined&&x!==null&&x!=='');
function parsedUrl(item){
 let s;try{s=decodeURIComponent(item.url);}catch{return null;}const m=/^\/user\/(images|files)\/(.+)$/.exec(s);
 if(!m||m[2].split('/').some(p=>!safePart(p))||!extMime.get(path.extname(m[2]).toLowerCase())?.startsWith(item.type+'/')||m[1] !== (item.type==='image'?'images':'files'))return null;
 return {url:s,leaf:m[1],parts:m[2].split('/'),target:m[1]==='images'?'Images':'Audio',key:item.channel+':'+(process.platform==='win32'?s.toLowerCase():s)};
}
const text=(x,n)=>typeof x==='string'?x.slice(0,n):'';
const number=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
function recipeOf(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
 const out={};for(const k of ['engine','workflow','voice','mode','sampler','scheduler','device','prompt','negativePrompt','resolvedPrompt','text','description']){
  if(typeof raw[k]==='string')out[k]=raw[k].slice(0,['prompt','negativePrompt','resolvedPrompt','text','description'].includes(k)?8000:180);
 }
 for(const k of ['width','height','steps','cfg','seed','speed','pipelineRev','duration','hiresScale','hiresDenoise','hiresSteps','scale'])if(number(raw[k])!==null)out[k]=raw[k];
 if(typeof raw.hiresFix==='boolean')out.hiresFix=raw.hiresFix;
 // Do not return a raw recipe object: paths, reference file bodies, or unknown engine metadata
 // can contain information unrelated to the selected account. Preserve known display parameters.
 for(const k of ['model','encoder','vae'])if(typeof raw[k]==='string'&&raw[k].length<=180&&raw[k].split(/[\\\\/]/).every(safePart))out[k]=raw[k];
 if(Array.isArray(raw.loras))out.loras=raw.loras.slice(0,3).flatMap(l=>typeof l?.name==='string'&&!/[:\x00-\x1f]/.test(l.name)&&l.name.split(/[\\/]/).every(safePart)?[{name:l.name.slice(0,180),strength:number(l.strength),trigger:text(l.trigger,240)}]:[]);
 if(Array.isArray(raw.references))out.referenceCount=raw.references.length;
 return Object.keys(out).length?out:null;
}
function allowedScopes(getQQScopes){
 const value=getQQScopes?.();if(!Array.isArray(value)||value.length>10000)return [];
 const rows=value.filter(x=>accountText(x?.account)&&accountText(x?.bindingId)),a=new Set(rows.map(x=>x.account));return a.size===1?rows:[];
}
function selectRows(j,scopes){
 const groups=new Map(),rows=[],seen=new Set();
 for(const r of j.media){
  if(!r||!['web','qq'].includes(r.channel)||!['image','audio'].includes(r.type)||typeof r.url!=='string')continue;
  const p=parsedUrl(r);if(!p)continue;const accounts=explicitAccount(r);
  // Even hidden/diagnostic rows contribute ambiguity; a shared physical QQ URL is not account-scoped.
  if(r.channel==='qq'){
   const key=p.key,old=groups.get(key)||new Set();old.add(accounts.length&&accounts.every(a=>a===accounts[0])&&accountText(accounts[0])?accounts[0]:'<unscoped>');groups.set(key,old);
  }
 }
 for(const r of j.media){
  if(!r||!['web','qq'].includes(r.channel)||r.origin?.diagnostic||!['image','audio'].includes(r.type)||typeof r.url!=='string')continue;
  const p=parsedUrl(r);if(!p||Object.hasOwn(j.removedMedia||{},p.key))continue;const accounts=explicitAccount(r);let account='default-user';
  if(r.channel==='web'){if(accounts.some(a=>a!==account))continue;}
  else{
   account=accounts[0];if(!accountText(account)||accounts.some(a=>a!==account)||groups.get(p.key)?.size!==1||!accountText(r.origin?.bindingId)||!scopes.some(s=>s.account===account&&s.bindingId===r.origin.bindingId))continue;
   if(r.origin?.chatId&&r.origin.chatId!==('QQ-'+account+'-'+r.origin.bindingId))continue;
  }
  const id=sha(account+'\0'+r.channel+'\0'+p.url);if(seen.has(id))continue;seen.add(id);
  const title=text(r.title,8000),tags=Array.isArray(r.tags)?r.tags.filter(x=>typeof x==='string').slice(0,16).map(x=>x.slice(0,40)):[];
  rows.push({...p,id,channel:r.channel,account,bindingProof:r.channel==='qq'?scopes.find(s=>s.account===account&&s.bindingId===r.origin.bindingId)?.bindingProof:null,type:r.type,title,tags,created:number(r.created),raw:r,
   origin:{name:text(r.origin?.name,120),chatId:text(r.origin?.chatId,240),groupId:r.channel==='web'&&(typeof r.origin?.groupId==='string'||Number.isSafeInteger(r.origin?.groupId))?String(r.origin.groupId).slice(0,160):'',avatar:r.channel==='web'?text(r.origin?.avatar,180):'',bindingId:r.channel==='qq'?r.origin.bindingId:''},recipe:recipeOf(r.recipe)});
 }
 return rows;
}
function queryInput(b={}){
 const {q='',type='',offset=0,channel='',character='',model='',tag='',from='',to=''}=b;
 const date=x=>x===''||typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
 if(typeof q!=='string'||q.length>120||!['','image','audio'].includes(type)||!['','web','qq'].includes(channel)||!Number.isSafeInteger(offset)||offset<0||
   [character,model,tag].some(x=>typeof x!=='string'||x.length>180)||!date(from)||!date(to)||(from&&to&&from>to))bad(400,'media-query-invalid','素材筛选参数或日期范围无效。');
 return {q,type,offset:String(offset),channel,character,model,tag,from,to};
}
function rowView(r){
 return {id:r.id,channel:r.channel,type:r.type,title:text(r.title,240)||r.parts.at(-1),sourceText:r.title,character:r.origin.name,model:r.recipe?.engine||r.recipe?.workflow||r.recipe?.voice||'',created:r.created,tags:r.tags,
  origin:{name:r.origin.name,chatId:r.origin.chatId,groupId:r.origin.groupId,avatar:r.origin.avatar,bindingId:r.origin.bindingId,...(r.channel==='qq'?{account:r.account}:{})},
  recipe:r.recipe,filename:r.parts.at(-1),messageIndex:Number.isInteger(r.raw.messageIndex)?r.raw.messageIndex:null,source:text(r.raw.source,40),canTrash:r.channel==='web'||r.channel==='qq'&&typeof r.bindingProof==='string'&&/^[a-f0-9]{64}$/.test(r.bindingProof)};
}
export function createNativeMediaLibrary(paths,{getQQScopes=()=>[],getQQHistoryRows=null,store=null,lifetimeSignal}={}){
 if(paths?.managed!==true||!(paths.managedProfile==='synthetic'||paths.managedProfile==='production'&&paths.desktopTopology==='native-no-st')||!path.isAbsolute(paths.storageRoot||'')||!same(paths.webDataDir,path.join(paths.storageRoot,'Data','Settings','Web','default-user'))||paths.qqRuntimeDataDir&&!same(paths.qqRuntimeDataDir,path.join(paths.storageRoot,'Data','QQ','Runtime','default-user'))||!same(paths.workspaceFile,path.join(paths.storageRoot,'Data','Settings','Bridge','workspace.json')))scope();
 const root=path.resolve(paths.storageRoot);
 if(store&&!same(store.file,paths.workspaceFile))scope();
 async function index(){
  if(!same(await fs.realpath(root),root))scope();let raw;
  try{raw=await stableFile(root,paths.workspaceFile,24*1024*1024);}catch(e){if(e.code==='ENOENT')return {revision:'missing',rows:[],j:{media:[]},scopes:[]};throw e;}
  let j;try{j=JSON.parse(raw.toString('utf8').replace(/^\uFEFF/,''));}catch{bad(422,'media-index-invalid','素材索引无法解析，未改写或重建原件。');}
  if(!Array.isArray(j.media)||j.media.length>100000)bad(422,'media-index-invalid','素材索引结构未知或过大。');
  const scopes=paths.qqRuntimeDataDir?allowedScopes(getQQScopes):[],rows=selectRows(j,scopes);
  return {rows,j,scopes,revision:sha(raw)};
 }
 function currentQQ(r){if(r.channel==='qq'&&!allowedScopes(getQQScopes).some(x=>x.account===r.account&&x.bindingId===r.origin.bindingId))bad(403,'media-scope','QQ 当前账号或会话已变更，请重新选择。');}
 function pick(snap,id,revision){
  if(typeof id!=='string'||!(/^[a-f0-9]{64}$/).test(id)||typeof revision!=='string')bad(400,'media-selection-invalid','没有有效的素材选择。');
  if(snap.revision!==revision)bad(409,'media-index-changed','素材列表已更新，请刷新后重新选择。');
  const r=snap.rows.find(x=>x.id===id);if(!r)bad(404,'media-not-found','此账号没有该素材。');currentQQ(r);return r;
 }
 let syncing=null;
 async function synchronize(){
  if(!store||typeof store.commit!=='function')bad(503,'media-sync-unavailable','当前窗口没有可确认的原位历史同步服务。');
  if(lifetimeSignal?.aborted)bad(503,'media-sync-unavailable','本机素材后台正在关闭。');
  const candidates=[],groups=new Map(),notes=[];let skipped=0,scans=0;
  const note=x=>{skipped++;if(notes.length<20)notes.push(x);};
  const stop=()=>lifetimeSignal?.aborted===true;
  await ordinary(root,paths.webDataDir);const roots=path.join(root,'Data','Conversations','Web');
  async function mapped(name){const physical=path.join(roots,name),logical=path.join(paths.webDataDir,name);
   try{await ordinary(root,physical);const s=await fs.lstat(logical);if(!s.isSymbolicLink()||!same(await fs.realpath(logical),physical))scope();return physical;}
   catch(e){if(e.code==='ENOENT')return null;throw e;}
  }
  const groupRoot=await mapped('groups');
  if(groupRoot)for(const d of await fs.readdir(groupRoot,{withFileTypes:true})){
   if(!d.isFile()||!d.name.endsWith('.json')||!safePart(d.name))continue;
   try{const v=JSON.parse((await stableFile(root,path.join(groupRoot,d.name),4*1024*1024)).toString('utf8'));for(const k of [v.chat_id,...(Array.isArray(v.chats)?v.chats:[])])if(typeof k==='string'&&k.length<=180)groups.set(k,{id:String(v.id??''),name:text(v.name,120)});}catch{note('一份群聊索引无法读取。');}
  }
  async function walk(dir,scanRoot,isGroup,depth){
   if(stop())bad(503,'media-sync-unavailable','同步已停止，未自动重试。');
   if(depth>8){note('历史目录超过检查层级。');return;}
   for(const d of await fs.readdir(dir,{withFileTypes:true})){
    if(stop())bad(503,'media-sync-unavailable','同步已停止，未自动重试。');
    if(!safePart(d.name)||d.isSymbolicLink()){note('一份历史路径不是原位普通文件或目录。');continue;}
    const file=path.join(dir,d.name);
    if(d.isDirectory()){try{await ordinary(root,file);await walk(file,scanRoot,isGroup,depth+1);}catch(e){if(stop())throw e;note('一个历史目录无法核对。');}continue;}
    if(!d.isFile()||!d.name.endsWith('.jsonl'))continue;
    const chatId=d.name.slice(0,-6),g=isGroup?groups.get(chatId):null,folder=path.basename(dir),origin={chatId,avatar:isGroup?null:folder.replace(/\.png$/,'')+'.png',groupId:g?.id||null,name:g?.name||folder,...(isGroup&&!g?{unavailable:true}:{})};
    try{await ordinary(root,file,true);const fh=await fs.open(file,'r');
     try{const before=await fh.stat({bigint:true});if(before.nlink!==1n||!before.isFile()||before.size>1024n*1024n*1024n)throw Error('history limit');
      const rows=await scanChatHandle({channel:'web',origin,mtimeMs:Number(before.mtimeNs/1000000n),file,allowedRoot:scanRoot},fh,{isCancelled:stop});
      if(!sameVersion(before,await fh.stat({bigint:true}))||!sameVersion(before,await fs.lstat(file,{bigint:true}))||!same(await fs.realpath(file),file))throw Error('history changed');
      for(const row of rows)if(parsedUrl(row)){if(candidates.length>=100000)throw Error('sync limit');candidates.push(row);}scans++;
     }finally{await fh.close();}
    }catch(e){if(stop())throw e;note('一份历史正在变化、过大或无法完整核对。');}
   }
  }
  for(const [k,isGroup] of [['chats',false],['group chats',true]]){const d=await mapped(k);if(d)await walk(d,d,isGroup,0);}
  const scopes=paths.qqRuntimeDataDir?allowedScopes(getQQScopes):[];
  if(scopes.length&&typeof getQQHistoryRows==='function'){
   let histories;try{histories=await getQQHistoryRows(scopes);}catch{note('当前 QQ 账号的本机历史未能完整读取。');histories=[];}
   if(!Array.isArray(histories)||histories.length>10000){note('当前 QQ 历史回执无效。');histories=[];}
   for(const h of histories){
    const match=scopes.some(x=>x.account===h?.account&&x.bindingId===h?.bindingId)&&allowedScopes(getQQScopes).some(x=>x.account===h?.account&&x.bindingId===h?.bindingId);
    if(!match||!Array.isArray(h.messages)){note('一份 QQ 历史与当前已核绑定不一致。');continue;}
    for(let offset=0;offset<h.messages.length;offset++){const m=h.messages[offset];
     for(const v of Array.isArray(m?.output)?m.output:[]){
      if(!['image','audio'].includes(v?.type)||typeof v.url!=='string')continue;
      const row={id:'qq:'+v.url,channel:'qq',type:v.type,url:v.url,title:text(v.title,3000),origin:{name:text(h.label,120),account:h.account,bindingId:h.bindingId,chatId:'QQ-'+h.account+'-'+h.bindingId},created:Date.parse(m.time)||Date.now(),messageIndex:offset,recipe:v.recipe||null};
      if(parsedUrl(row))candidates.push(row);
     }
    }
   }
  }else if(scopes.length)note('当前 QQ 历史同步服务未就绪，Web 历史仍可同步。');
  if(stop())bad(503,'media-sync-unavailable','同步已停止，未自动重试。');
  const result=await store.commit(async current=>{
   const disk=await index();if(JSON.stringify(disk.j.media)!==JSON.stringify(current.media))bad(409,'media-index-changed','素材索引正在被另一写入者修改，请刷新。');
   const media=current.media.slice(),keyMap=new Map();for(let i=0;i<media.length;i++){const row=media[i],p=parsedUrl(row||{});if(p){const list=keyMap.get(p.key)||[];list.push(i);keyMap.set(p.key,list);}}
   let added=0,updated=0,ambiguous=0;
   for(const c of candidates){
    if(stop())bad(503,'media-sync-unavailable','同步已停止，未自动重试。');
    const p=parsedUrl(c);if(!p||Object.hasOwn(current.removedMedia||{},p.key))continue;
    if(c.channel==='qq'&&!allowedScopes(getQQScopes).some(x=>x.account===c.origin.account&&x.bindingId===c.origin.bindingId)){note('QQ 当前账号已变化；没有更新其他账号。');continue;}
    const positions=keyMap.get(p.key)||[];
    if(c.channel==='qq'&&positions.some(i=>{const a=explicitAccount(media[i]);return !a.length||a.some(x=>x!==c.origin.account);})){
     // A collision is evidence of a shared physical URL; preserve existing rows and
     // add only a diagnostic account marker so neither account can open ambiguous bytes.
     const mark='qq-collision:'+sha(c.origin.account+'\0'+p.key);
     if(!media.some(x=>x.id===mark)){const marker={id:mark,channel:'qq',type:c.type,url:c.url,title:'',origin:{...c.origin,diagnostic:true}};positions.push(media.length);media.push(marker);keyMap.set(p.key,positions);ambiguous++;}continue;
    }
    const idx=positions.find(i=>!media[i].origin?.diagnostic);if(idx===undefined){
     if(media.length>=100000){note('素材索引已达到检查上限。');break;}
     const row={id:c.id,channel:c.channel,type:c.type,url:c.url,title:c.title,created:c.created,origin:c.origin,recipe:c.recipe??null,source:c.explicitSource||c.fallbackSource||'generated',messageIndex:c.messageIndex};
     keyMap.set(p.key,[...positions,media.length]);media.push(row);added++;
    }else{
     const old=media[idx];if(old.channel==='web'&&explicitAccount(old).some(a=>a!=='default-user'))continue;
     if(old.channel==='qq')continue; // old QQ add-only registration never rewrites unrelated origin/recipe/tags
     const row={...old,origin:c.origin,messageIndex:c.messageIndex,title:c.title||old.title,recipe:c.recipe??old.recipe??null,source:c.explicitSource||old.source||c.fallbackSource,created:c.created,tags:old.tags};
     if(JSON.stringify(row)!==JSON.stringify(old)){media[idx]=row;updated++;}
    }
   }
   const summary={ok:true,scans,added,updated,ambiguous,skipped,notes};return added||updated||ambiguous?{nextData:{...current,media},result:summary}:{skip:true,result:summary};
  });
  return result;
 }
 return {
  async sync(){if(syncing)return syncing;syncing=synchronize().finally(()=>syncing=null);return syncing;},
  async selected({id,revision}={}){const row=pick(await index(),id,revision);return {...row.raw,channel:row.channel,origin:row.raw.origin};},
  // Host-only attachment lookup; callers must first establish exact QQ journal row.
  async historyAsset({account,bindingId,url,type}){
   const snap=await index(),scopeRow=snap.scopes.find(s=>s.account===account&&s.bindingId===bindingId);if(!scopeRow||!allowedScopes(getQQScopes).some(s=>s.account===account&&s.bindingId===bindingId&&s.bindingProof===scopeRow.bindingProof))scope();
   const p=parsedUrl({channel:'qq',url,type});if(!p)bad(422,'media-selection-invalid','原历史素材类型未知。');const id=sha(account+'\0qq\0'+p.url),matches=snap.rows.filter(r=>r.id===id&&r.account===account&&r.origin.bindingId===bindingId&&r.type===type);
   if(matches.length===1){currentQQ(matches[0]);return {status:'active',id,revision:snap.revision,type};}
   if(Object.hasOwn(snap.j.removedMedia||{},p.key)){
    const rows=Object.values(snap.j.nativeMediaTrash||{}).filter(r=>r?.channel==='qq'&&r.account===account&&r.bindingId===bindingId&&r.id===id&&r.key===p.key&&r.row?.url===url&&r.row?.type===type&&r.bindingProof===scopeRow.bindingProof&&['moving','trashed','restoring'].includes(r.state));
    if(rows.length===1&&/^[a-f0-9-]{36}$/.test(rows[0].trashId))return {status:'trashed',id,revision:snap.revision,type,trashId:rows[0].trashId};return {status:'removed',id,revision:snap.revision,type};
   }
   return {status:'unindexed',id,revision:snap.revision,type};
  },
  async list(b={}){
   const params=queryInput(b),{rows,scopes,revision}=await index(),p=queryMediaRecords(rows,new URLSearchParams(params));
   // Recheck host account selection after the read. No old-account rows/facets are returned on a switch.
   if(scopes.some(s=>!allowedScopes(getQQScopes).some(x=>x.account===s.account&&x.bindingId===s.bindingId)))bad(409,'media-scope','QQ 当前账号或会话已变更，请刷新素材库。');
   const facets=Object.fromEntries(Object.entries(p.facets).map(([k,v])=>[k,v.slice(0,1000)]));return {revision,total:p.total,next:p.next,facets:{...facets,channels:scopes.length?['web','qq']:['web'],partial:Object.values(p.facets).some(v=>v.length>1000)},items:p.items.map(rowView)};
  },
  async bytes({id,revision}={}){
   const r=pick(await index(),id,revision),logical=path.join(r.channel==='web'?paths.webDataDir:paths.qqRuntimeDataDir,'user',r.leaf),physical=path.join(root,'Library',r.target,r.channel==='web'?'Web':'QQ');
   await ordinary(root,physical);await ordinary(root,path.dirname(logical));const st=await fs.lstat(logical);if(!st.isSymbolicLink()||!same(await fs.realpath(logical),physical))scope();
   try{const b=await stableFile(root,path.join(physical,...r.parts),32*1024*1024),mime=mimeFor(b,r.type,r.parts.at(-1));currentQQ(r);if(!mime)bad(415,'media-format-invalid','文件内容和已登记的媒体格式不符。');return {bytes:b,mime};}
   catch(e){if(e.code==='ENOENT')bad(404,'media-file-missing','这份素材原文件已移走；索引和聊天未改动。');throw e;}
  },
  async tags({id,revision,tags}={}){
   if(!store||typeof store.commit!=='function')bad(503,'media-tags-unavailable','当前窗口没有已授权的素材标签写入服务。');
   if(typeof tags==='string'){if(tags.length>4096)bad(400,'media-tags-invalid','标签内容过长。');tags=tags.split(/[,，\n]/);}else if(!Array.isArray(tags)||tags.length>100||tags.some(t=>typeof t!=='string'||t.length>256))bad(400,'media-tags-invalid','标签内容无效。');
   if(tags.some(t=>/[\x00-\x1f]/.test(t)))bad(400,'media-tags-invalid','标签不能含控制字符。');
   const cleanTags=[...new Set(tags.map(t=>t.trim().slice(0,32)).filter(Boolean))].slice(0,12);
   return store.commit(async current=>{
    const snap=await index(),r=pick(snap,id,revision),match=current.media.filter(x=>JSON.stringify(x)===JSON.stringify(r.raw));
    if(match.length!==1)bad(409,'media-index-changed','素材索引的写入状态已变化，请刷新后重试。');
    const j=current.media.indexOf(match[0]),media=current.media.slice();media[j]={...match[0],tags:cleanTags};currentQQ(r);
    return {nextData:{...current,media},result:{ok:true,tags:cleanTags}};
   });
  }
 };
}
