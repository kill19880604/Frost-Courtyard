// Native Web and current verified QQ media trash. The canonical Bridge WorkspaceStore is the sole index writer.
// No old unlink/replay intent is ever emitted; cross-account media and live references remain.
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {mediaKey} from './store.mjs';
import {retentionName} from './media-retention.mjs';

const ACCOUNT='default-user',MAX_INDEX=24*1024*1024,MAX_FILE=512*1024*1024,MAX_TRASH=10000;
const sha=b=>createHash('sha256').update(b).digest('hex');
const same=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
const bad=(status,code,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code});};
const scope=()=>bad(403,'media-trash-scope','素材不属于当前酒馆账号或固定资料位置。');
const conflict=()=>bad(409,'media-trash-conflict','素材或资料索引已变化，原件已保留，请刷新核对。');
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const qqAccount=x=>typeof x==='string'&&/^[1-9]\d{4,12}$/.test(x),qqBinding=x=>typeof x==='string'&&/^[a-f0-9]{20}$/.test(x);
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
const clone=x=>JSON.parse(JSON.stringify(x));
const safePart=x=>typeof x==='string'&&x.length>0&&x.length<=180&&!/[\\/:\x00-\x1f<>|"*?]/.test(x)&&!x.startsWith('.')&&!/[. ]$/.test(x)&&!/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(x);
const IMAGE=new Set(['.png','.jpg','.jpeg','.webp']),AUDIO=new Set(['.wav','.ogg','.flac','.mp3','.m4a']);
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink].join(':');
const fileStamp=(a,b)=>a&&b&&a.sha256===b.sha256&&a.bytes===b.bytes;
async function lstat(p){try{return await fs.lstat(p,{bigint:true});}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function ordinary(root,p,leaf=false){
 if(!same(await fs.realpath(root),root)||(await fs.lstat(root)).isSymbolicLink())scope();
 const rel=path.relative(root,p),parts=rel.split(path.sep);
 if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||parts.some(x=>!safePart(x)))scope();
 let cur=root;
 for(let i=0;i<parts.length;i++){
  cur=path.join(cur,parts[i]);const s=await fs.lstat(cur,{bigint:true});
  if(s.isSymbolicLink()||!same(await fs.realpath(cur),cur)||((leaf&&i===parts.length-1)?!s.isFile()||s.nlink!==1n:!s.isDirectory()))scope();
 }
 return cur;
}
async function ensureDirs(root,parts){
 let d=root;for(const x of parts){if(!safePart(x))scope();d=path.join(d,x);try{await fs.mkdir(d);}catch(e){if(e.code!=='EEXIST')throw e;}await ordinary(root,d);}
 return d;
}
async function stable(root,p,cap=MAX_FILE,{bytes=false}={}){
 await ordinary(root,p,true);const f=await fs.open(p,'r');
 try{
  const st=await f.stat({bigint:true});if(st.size>BigInt(cap)||st.size<1n||!st.isFile()||st.nlink!==1n)bad(413,'media-trash-size','素材超出可安全处理上限，原件保留。');
  const h=createHash('sha256'),buffer=Buffer.alloc(256*1024),chunks=[];let n=0;
  while(n<Number(st.size)){const r=await f.read(buffer,0,Math.min(buffer.length,Number(st.size)-n),n);if(!r.bytesRead)break;const part=buffer.subarray(0,r.bytesRead);h.update(part);if(bytes)chunks.push(Buffer.from(part));n+=r.bytesRead;}
  const end=await f.stat({bigint:true}),disk=await fs.lstat(p,{bigint:true});
  if(n!==Number(st.size)||stamp(st)!==stamp(end)||stamp(st)!==stamp(disk)||!same(await fs.realpath(p),p))conflict();
  return {sha256:h.digest('hex'),bytes:n,identity:stamp(st),...(bytes?{buffer:Buffer.concat(chunks)}:{})};
 }finally{await f.close();}
}
function selection(r){
 if(!r||!['web','qq'].includes(r.channel)||r.origin?.diagnostic||!['image','audio'].includes(r.type)||typeof r.url!=='string')return null;
 let account=r.channel==='web'?ACCOUNT:r.origin?.account,bindingId=r.channel==='qq'?r.origin?.bindingId:null;
 if(r.channel==='qq'&&(!qqAccount(account)||!qqBinding(bindingId)||(r.origin?.chatId&&r.origin.chatId!==('QQ-'+account+'-'+bindingId))))return null;
 for(const value of [r.account,r.accountId,r.ownerAccount,r.origin?.account,r.origin?.accountId])if(value!==undefined&&value!==null&&value!==''&&value!==account)return null;
 let u;try{u=decodeURIComponent(r.url);}catch{return null;}
 const m=/^\/user\/(images|files)\/(.+)$/.exec(u);if(!m)return null;
 const parts=m[2].split('/'),ext=path.extname(parts.at(-1)).toLowerCase(),kind=r.type==='image'?'Images':'Audio';
 if(parts.some(x=>!safePart(x))||m[1]!== (r.type==='image'?'images':'files')||!(r.type==='image'?IMAGE:AUDIO).has(ext))return null;
 const key=mediaKey(r.channel,r.url),id=sha(account+'\0'+r.channel+'\0'+u);
 return {id,key,url:r.url,parts,ext,kind,type:r.type,leaf:m[1],row:r,channel:r.channel,account,bindingId};
}
function title(r){return (typeof r?.title==='string'&&r.title.trim()?r.title.trim():selection(r)?.parts.at(-1)||'素材').slice(0,240);}
function historyRef(current,selected){
 const targets=new Set([selected.id,selected.key,selected.row.id,selected.url,retentionName(selected.url)].filter(Boolean).map(x=>String(x).toLowerCase()));
 const currentRows=[...current.media,...Object.values(records(current)).filter(x=>x.state!=='restored'&&x.state!=='aborted').map(x=>x.row).filter(Boolean)];
 for(const r of currentRows){
  if(mediaKey(r.channel,r.url)===selected.key&&r.channel===selected.channel)continue;
  const items=[r.recipe?.references,r.recipe?.reference,r.origin?.references];let visited=0;
  while(items.length){if(++visited>20000)incompleteError();const x=items.pop();
   if(typeof x==='string'){let decoded=x;try{decoded=decodeURIComponent(x)}catch{}const f=decoded.replaceAll('\\','/').toLowerCase();if([...targets].some(t=>f===t||f.includes('/'+t)))bad(409,'media-trash-reference','其他素材或画词仍引用它，原件保留。');}
   else if(x&&typeof x==='object')items.push(...Object.values(x));
  }
 }
}
function normalized(j){if(!object(j))bad(422,'media-trash-index','素材索引结构无效，原件保留。');const d=clone(j);d.memories??={};d.memoryHistory??={};d.presets??=[];d.media??=[];d.removedMedia??={};return d;}
function records(j){const m=j.nativeMediaTrash??{};if(!object(m)||Object.keys(m).length>MAX_TRASH)bad(422,'media-trash-index','回收区索引无效，原件保留。');return m;}
function parseEntry(e,id){
 if(!object(e)||!Number.isFinite(e.removedAt)||e.schema!==1||e.trashId!==id||!uuid(id)||!['moving','trashed','restoring','restored','aborted'].includes(e.state)||!hex(e.file?.sha256)||!Number.isSafeInteger(e.file?.bytes)||e.file.bytes<1||e.file.bytes>MAX_FILE)bad(422,'media-trash-index','回收记录无效，原件保留。');
 const s=selection(e.row);if(!s||s.key!==e.key||s.id!==e.id||s.kind!==e.kind||s.account!==e.account||s.channel==='qq'&&(e.channel!=='qq'||e.bindingId!==s.bindingId||!hex(e.bindingProof))||s.channel==='web'&&e.channel!==undefined&&e.channel!=='web')scope();const h=e.qqHistoryRef;if(h!==undefined&&(!object(h)||s.channel!=='qq'||h.account!==s.account||h.bindingId!==s.bindingId||h.url!==s.url||!hex(h.revision)||!Number.isSafeInteger(h.rowIndex)||h.rowIndex<0||!Number.isSafeInteger(h.outputIndex)||h.outputIndex<0))scope();return {...s,bindingProof:e.bindingProof,...(h?{qqHistoryRef:h}:{})};
}
function writeRecord(current,e,{remove=false,restore=false}={}){
 const old=records(current),removed={...current.removedMedia};
 let media=current.media.slice();
 if(remove){removed[e.key]=true;media=media.filter(r=>mediaKey(r.channel,r.url)!==e.key);}
 if(restore){
  if(removed[e.key]!==true||media.some(r=>mediaKey(r.channel,r.url)===e.key))conflict();
  delete removed[e.key];media.push(clone(e.row));
 }
 return {...current,media,removedMedia:removed,nativeMediaTrash:{...old,[e.trashId]:e}};
}
function publicEntry(e){return {trashId:e.trashId,id:e.id,type:e.row.type,title:title(e.row),state:e.state,channel:e.row.channel,cleanupPending:e.cleanupPending===true,removedAt:e.removedAt,canRestore:!['restored','aborted'].includes(e.state)||e.cleanupPending===true};}
const referenceError=()=>bad(409,'media-trash-reference','会话、历史备份或其他素材仍引用此文件，已保留原件。');
const incompleteError=()=>bad(409,'media-trash-retention-incomplete','无法完整核对当前会话和历史备份，未移动原件。请修复或更新资料后再试。');

export function createNativeMediaTrash({paths,store,lifetimeSignal,getQQScopes=()=>[],checkQQRetention}={}){
 if(paths?.managed!==true||!(paths.managedProfile==='synthetic'||paths.managedProfile==='production'&&paths.desktopTopology==='native-no-st')||!path.isAbsolute(paths.storageRoot||'')||!same(paths.webDataDir,path.join(paths.storageRoot,'Data','Settings','Web',ACCOUNT))||!same(paths.workspaceFile,path.join(paths.storageRoot,'Data','Settings','Bridge','workspace.json'))||!store||typeof store.commit!=='function'||!same(store.file,paths.workspaceFile))scope();
 const root=path.resolve(paths.storageRoot);
 const busy=new Map();
 function qqScopes(){const values=getQQScopes?.();if(!Array.isArray(values)||values.length>10000)return [];return values.filter(s=>qqAccount(s?.account)&&qqBinding(s?.bindingId)&&hex(s?.bindingProof));}
 function authorization(s){if(s.channel==='web')return s;const matches=qqScopes().filter(x=>x.account===s.account&&x.bindingId===s.bindingId&&(!s.bindingProof||s.bindingProof===x.bindingProof));if(matches.length!==1)bad(403,'media-trash-scope','当前 QQ 账号或原会话绑定未取得核验，原件保留。');return {...s,bindingProof:matches[0].bindingProof};}
 function visible(s){try{authorization(s);return true;}catch{return false;}}
 function currentScope(){return sha(JSON.stringify(qqScopes().map(x=>[x.account,x.bindingId,x.bindingProof]).sort()));}
 const alive=()=>{if(lifetimeSignal?.aborted)bad(503,'media-trash-stopped','后台正在关闭，原件保留。');};
 function single(id,kind,target,fn){const active=busy.get(id);if(active){if(active.kind!==kind||active.target!==target||active.scope!==currentScope())conflict();return active.promise;}const promise=Promise.resolve().then(fn).finally(()=>busy.delete(id));busy.set(id,{kind,target,promise,scope:currentScope()});return promise;}
 async function disk(current,rev){
  let f;try{f=await stable(root,paths.workspaceFile,MAX_INDEX,{bytes:true});}catch(e){if(e.code==='ENOENT'&&rev===undefined&&current.media.length===0&&Object.keys(records(current)).length===0)return 'missing';throw e;}let json;
  try{json=JSON.parse(f.buffer.toString('utf8').replace(/^\uFEFF/,''));}catch{bad(422,'media-trash-index','素材索引无法解析，原件保留。');}
  if(!Array.isArray(json.media)||json.media.length>100000||!object(json.removedMedia??{}))bad(422,'media-trash-index','素材索引未知或过大，原件保留。');
  if(!isDeepStrictEqual(normalized(json),normalized(current)))conflict();
  if(rev!==undefined&&(!hex(rev)||f.sha256!==rev))conflict();
  return f.sha256;
 }
 async function location(s,{createParent=false}={}){
  if(s.channel==='qq'&&(!paths.qqRuntimeDataDir||!same(paths.qqRuntimeDataDir,path.join(root,'Data','QQ','Runtime','default-user'))))scope();
  const physical=path.join(root,'Library',s.kind,s.channel==='qq'?'QQ':'Web');await ordinary(root,physical);
  const parent=path.join(s.channel==='qq'?paths.qqRuntimeDataDir:paths.webDataDir,'user');await ordinary(root,parent);
  const logical=path.join(parent,s.leaf),st=await fs.lstat(logical);
  if(!st.isSymbolicLink()||!same(await fs.realpath(logical),physical))scope();
  const target=path.join(physical,...s.parts);
  if(createParent&&s.parts.length>1)await ensureDirs(physical,s.parts.slice(0,-1));
  await ordinary(root,path.dirname(target));
  return target;
 }
 function trashParts(e){return e.channel==='qq'?['Library','Trash','QQ',e.account,e.bindingId,e.kind,e.trashId]:['Library','Trash','Web',ACCOUNT,e.kind,e.trashId];}
 function receiptOf(e){return {schema:1,account:e.account,...(e.channel==='qq'?{channel:'qq',bindingId:e.bindingId,bindingProof:e.bindingProof}:{}),trashId:e.trashId,id:e.id,key:e.key,file:e.file,row:e.row};}
 async function trash(e,{create=false}={}){
  const s=parseEntry(e,e.trashId),parts=trashParts(e);
  const dir=path.join(root,...parts),payload=path.join(dir,'payload'+s.ext),receipt=path.join(dir,'receipt.json');
  if(create){
   const parent=await ensureDirs(root,parts.slice(0,-1));
   try{await fs.mkdir(dir);}catch(err){if(err.code==='EEXIST')conflict();throw err;}
   await ordinary(root,dir);
   const text=JSON.stringify(receiptOf(e));
   if(Buffer.byteLength(text)>1024*1024)bad(413,'media-trash-index','素材记录过大，原件保留。');
   const f=await fs.open(receipt,'wx');try{await f.writeFile(text,'utf8');await f.sync();}finally{await f.close();}
   await ordinary(root,receipt,true);
   return {dir,payload,receipt};
  }
  if(!(await lstat(dir)))return {dir,payload,receipt,missing:true};
  await ordinary(root,dir);if((e.state==='moving'||e.state==='restoring'&&e.priorState==='moving')&&!(await lstat(payload)))return {dir,payload,receipt,missing:true,partial:true};const meta=await stable(root,receipt,1024*1024,{bytes:true});let r;
  try{r=JSON.parse(meta.buffer.toString('utf8'));}catch{conflict();}
  if(!isDeepStrictEqual(r,receiptOf(e)))conflict();
  return {dir,payload,receipt};
 }
 async function probe(p){const st=await lstat(p);return st?stable(root,p):null;}
 async function retained(s){
  if(s.channel==='qq'){const current=authorization(s);if(typeof checkQQRetention!=='function')incompleteError();await checkQQRetention(current);authorization(current);return;}
  const target=retentionName(s.url),decoder=new TextDecoder('utf8',{fatal:true});
  if(!target)incompleteError();
  await ordinary(root,paths.webDataDir);
  const roots=[];
  for(const name of ['chats','group chats']){
   const real=path.join(root,'Data','Conversations','Web',name),logical=path.join(paths.webDataDir,name);
   await ordinary(root,real);const alias=await fs.lstat(logical);
   if(!alias.isSymbolicLink()||!same(await fs.realpath(logical),real))scope();
   roots.push([real,'active']);
  }
  const backups=path.join(paths.webDataDir,'backups'),hadBackups=Boolean(await lstat(backups));if(hadBackups){await ordinary(root,backups);roots.push([backups,'backup-root']);}
  const maxFiles=5000,maxBytes=128*1024*1024,maxEach=24*1024*1024,maxWork=250_000_000;
  async function inventory(){
   let count=0,bytes=0,entries=0;const list=[];
   async function visit(dir,mode,depth=0){
    if(depth>16)incompleteError();await ordinary(root,dir);
    for(const e of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
     if(++entries>3*maxFiles||e.isSymbolicLink())incompleteError();const f=path.join(dir,e.name);
     if(e.isDirectory()){if(mode==='backup-root'&&e.name!=='frost-history')continue;await visit(f,mode==='backup-root'?'backup':mode,depth+1);continue;}
     if(!/\.jsonl$/i.test(e.name))continue;
     if(!e.isFile()||++count>maxFiles)incompleteError();await ordinary(root,f,true);const st=await fs.lstat(f,{bigint:true});
     if(st.size>BigInt(maxEach)||st.nlink!==1n)incompleteError();bytes+=Number(st.size);if(bytes>maxBytes)incompleteError();list.push({f,identity:stamp(st),size:Number(st.size)});
    }
   }
   for(const [r,m] of roots)await visit(r,m);
   return list;
  }
  const before=await inventory();let work=0;
  for(const row of before){
   // JSONL permits a zero-byte/empty history that references no assets.
   if(row.size===0){if(stamp(await fs.lstat(row.f,{bigint:true}))!==row.identity)incompleteError();continue;}
   const data=await stable(root,row.f,maxEach,{bytes:true});if(data.identity!==row.identity)incompleteError();
   for(const line of decoder.decode(data.buffer).split(/\r?\n/)){
    if(!line.trim())continue;let value;try{value=JSON.parse(line);}catch{incompleteError();}
    if(!value||typeof value!=='object')incompleteError();const stack=[value];
    while(stack.length){const item=stack.pop();if(typeof item==='string'){
      let decoded=item;try{decoded=decodeURIComponent(item);}catch{}
      const text=decoded.replaceAll('\\','/').normalize('NFC').toLocaleLowerCase('en-US');work+=text.length;if(work>maxWork)incompleteError();if(text.includes(target))referenceError();
    }else if(item&&typeof item==='object')stack.push(...Object.values(item));}
   }
  }
  if(hadBackups!==Boolean(await lstat(backups)))incompleteError();for(const name of ['chats','group chats']){const real=path.join(root,'Data','Conversations','Web',name),logical=path.join(paths.webDataDir,name);if(!(await fs.lstat(logical)).isSymbolicLink()||!same(await fs.realpath(logical),real))incompleteError();}if(JSON.stringify(before)!==JSON.stringify(await inventory()))incompleteError();
 }
 async function refs(current,s){
  try{historyRef(current,s);await retained(s);}catch(e){if(['media-trash-reference','media-trash-retention-incomplete','media-trash-scope'].includes(e?.code))throw e;incompleteError();}
 }
 async function transition(e,patch,{restore=false,auth=false}={}){
  return store.commit(async current=>{
   await disk(current);const live=records(current)[e.trashId],selection=parseEntry(live,e.trashId);if(auth)authorization(selection);
   if(live.key!==e.key||live.state!==e.state||live.restoreRequestId!==e.restoreRequestId)conflict();
   const next={...live,...patch};return {nextData:writeRecord(current,next,{restore}),result:next};
  });
 }
 async function preflightTrash(s,id){
  let d=root;
  for(const n of (s.channel==='qq'?['Library','Trash','QQ',s.account,s.bindingId,s.kind]:['Library','Trash','Web',ACCOUNT,s.kind])){d=path.join(d,n);if(!(await lstat(d)))return;await ordinary(root,d);}
  if(await lstat(path.join(d,id)))conflict();
 }
 async function rollback(e,s){
  // Only the exact invocation that did not successfully rename can use this rollback.
  // If the trash parent itself was corrupted, never read/write there to restore the index.
  const orig=await probe(await location(s));if(!fileStamp(orig,e.file))conflict();
  return transition(e,{state:'aborted',abortedAt:Date.now()},{restore:true});
 }
 async function rollbackMoved(e,s){
  const original=await location(s),t=await trash(e);
  if(t.missing||await lstat(original)||!fileStamp(await stable(root,t.payload),e.file))conflict();
  await fs.copyFile(t.payload,original,constants.COPYFILE_EXCL);
  const fd=await fs.open(original,'r+');try{await fd.sync();}finally{await fd.close();}
  if(!fileStamp(await stable(root,original),e.file)||!fileStamp(await stable(root,t.payload),e.file))conflict();
  const next=await transition(e,{state:'aborted',abortedAt:Date.now(),cleanupPending:true},{restore:true});
  try{await ordinary(root,t.payload,true);await fs.unlink(t.payload);await transition(next,{cleanupPending:false});}catch{}
 }
 async function remove(b,qqHistoryRef){
  // Only the authenticated host-side QQ history adapter supplies this second argument.
  if(qqHistoryRef!==undefined&&(!object(qqHistoryRef)||!qqAccount(qqHistoryRef.account)||!qqBinding(qqHistoryRef.bindingId)||typeof qqHistoryRef.url!=='string'||!hex(qqHistoryRef.revision)||!Number.isSafeInteger(qqHistoryRef.rowIndex)||qqHistoryRef.rowIndex<0||!Number.isSafeInteger(qqHistoryRef.outputIndex)||qqHistoryRef.outputIndex<0))scope();
  if(!hex(b?.id)||!uuid(b?.requestId)||b.confirmed!==true||!hex(b.revision))bad(400,'media-trash-confirm','请明确确认素材与当前列表版本。');
  return single(b.requestId,'remove',b.id,async()=>{
   alive();let existing=false;
   const e=await store.commit(async current=>{
    const old=records(current)[b.requestId];
    if(old){authorization(parseEntry(old,b.requestId));if(old.id!==b.id||!isDeepStrictEqual(old.qqHistoryRef,qqHistoryRef))conflict();existing=true;return {skip:true,result:old};}
    await disk(current,b.revision);
    const rows=current.media.map(selection).filter(Boolean),matches=rows.filter(s=>s.id===b.id&&visible(s));
    if(matches.length!==1)bad(404,'media-trash-not-found','没有当前账号的唯一合法素材。');
    const s=authorization({...matches[0],...(qqHistoryRef?{qqHistoryRef}: {})});if(qqHistoryRef&&(s.channel!=='qq'||s.account!==qqHistoryRef.account||s.bindingId!==qqHistoryRef.bindingId||s.url!==qqHistoryRef.url))scope();if(current.media.filter(r=>r?.channel===s.channel&&mediaKey(r.channel,r.url)===s.key).length!==1||Object.hasOwn(current.removedMedia,s.key))conflict();
    await preflightTrash(s,b.requestId);await refs(current,s);const target=await location(s),file=await stable(root,target);
    authorization(s);const row=clone(s.row);
    const entry={schema:1,account:s.account,...(s.channel==='qq'?{channel:'qq',bindingId:s.bindingId,bindingProof:s.bindingProof}:{}),trashId:b.requestId,id:s.id,key:s.key,kind:s.kind,...(qqHistoryRef?{qqHistoryRef:clone(qqHistoryRef)}:{}),state:'moving',file:{sha256:file.sha256,bytes:file.bytes},row,removedAt:Date.now()};
    return {nextData:writeRecord(current,entry,{remove:true}),result:entry};
   });
   if(existing){authorization(parseEntry(e,e.trashId));
    if(e.state==='aborted')bad(409,'media-trash-aborted','此前删除已取消，请刷新后重新确认。');
    return {item:publicEntry(e),changed:false};
   }
   const s=parseEntry(e,e.trashId);let moved=false,committed=false;
   try{
    alive();authorization(s);const original=await location(s),before=await stable(root,original);if(!fileStamp(before,e.file))conflict();
    // Recheck independent active and backup histories just before moving.
    await refs(store.data,s);alive();const t=await trash(e,{create:true});
    if(await lstat(t.payload))conflict();
    alive();authorization(s);await fs.rename(original,t.payload);moved=true;
    const saved=await stable(root,t.payload);if(!fileStamp(saved,e.file)||await lstat(original))conflict();
    await refs(store.data,s);
    authorization(s);const next=await transition(e,{state:'trashed',movedAt:Date.now()},{auth:true});committed=true;authorization(s);return {item:publicEntry(next),changed:true};
   }catch(err){
    if(!moved){try{await rollback(e,s);}catch{}}
    else if(!committed&&['media-trash-reference','media-trash-retention-incomplete','media-trash-scope'].includes(err?.code)){try{await rollbackMoved(e,s);}catch{bad(409,'media-trash-conflict','素材已保存在回收区；原位置或引用出现变化，无法自动恢复，请刷新核对。');}}
    if(err?.status)throw err;
    bad(409,'media-trash-move','未确认素材已经安全进入回收区；原件或回收副本已保留，请刷新核对。');
   }
  });
 }
 async function cleanup(e,s){
  authorization(s);const t=await trash(e),original=await probe(await location(s));
  if(!fileStamp(original,e.file))conflict();
  if(!t.missing){const saved=await probe(t.payload);if(saved){if(!fileStamp(saved,e.file))conflict();alive();authorization(s);await ordinary(root,t.payload,true);await fs.unlink(t.payload);}}
  const next=await transition(e,{cleanupPending:false,cleanedAt:Date.now()},{auth:true});authorization(s);
  return {item:publicEntry(next),changed:true};
 }
 async function restore(b){
  if(!uuid(b?.trashId)||!uuid(b.requestId)||b.confirmed!==true||!hex(b.revision))bad(400,'media-trash-confirm','请明确确认恢复与当前回收区版本。');
  return single(b.trashId,'restore',b.requestId,async()=>{
   alive();let originalState;
   let e=await store.commit(async current=>{
    const old=records(current)[b.trashId];if(!old)bad(404,'media-trash-not-found','此账号没有该回收记录。');
    authorization(parseEntry(old,b.trashId));
    if(old.state==='restored'&&!old.cleanupPending)return {skip:true,result:old};
    if(old.state==='aborted'&&!old.cleanupPending)return {skip:true,result:old};
    await disk(current,b.revision);authorization(parseEntry(old,b.trashId));
    if(old.state==='restored'||old.state==='aborted')return {skip:true,result:old};
    if(current.removedMedia[old.key]!==true||current.media.some(r=>mediaKey(r.channel,r.url)===old.key))conflict();
    originalState=old.state==='restoring'?old.priorState:old.state;
    const next={...old,state:'restoring',priorState:originalState,restoreRequestId:b.requestId};
    return {nextData:writeRecord(current,next),result:next};
   });
   const s=authorization(parseEntry(e,e.trashId));
   if(e.state==='restored'||e.state==='aborted'){
    if(!e.cleanupPending)return {item:publicEntry(e),changed:false};
    try{return await cleanup(e,s);}catch{bad(409,'media-trash-cleanup','已恢复原件；回收副本尚未清理，未覆盖其他文件。');}
   }
   const original=await location(s,{createParent:true}),t=await trash(e),orig=await probe(original),saved=t.missing?null:await probe(t.payload);
   if(orig){
    if(!fileStamp(orig,e.file))bad(409,'media-trash-restore-conflict','原位置已有其他文件，未覆盖；回收原件已保留。');
    if(saved&&!fileStamp(saved,e.file))conflict();
    if(saved&&e.restoreSourceAbsent!==true)bad(409,'media-trash-restore-conflict','原位置与回收区同时有文件，需要核对，未覆盖或删除。');
    if(!saved&&e.priorState!=='moving')conflict();
   }else{
    if(!fileStamp(saved,e.file))bad(409,'media-trash-missing','回收原件缺失或变化，未恢复或改写其他文件。');
    if(e.restoreSourceAbsent!==true)e=await transition(e,{restoreSourceAbsent:true},{auth:true});
    alive();authorization(s);
    try{
     // COPYFILE_EXCL is the no-overwrite primitive. Keep the trash bytes until
     // the durable canonical index has acknowledged the restored original.
     await fs.copyFile(t.payload,original,constants.COPYFILE_EXCL);
    }catch(err){if(err.code==='EEXIST')bad(409,'media-trash-restore-conflict','原位置已被占用，未覆盖；回收原件已保留。');throw err;}
    const fd=await fs.open(original,'r+');try{await fd.sync();}finally{await fd.close();}
    if(!fileStamp(await stable(root,original),e.file))conflict();
   }
   if(!fileStamp(await stable(root,original),e.file))conflict();
   authorization(s);const next=await transition(e,{state:'restored',restoredAt:Date.now(),cleanupPending:Boolean(saved)},{restore:true,auth:true});authorization(s);
   if(!next.cleanupPending)return {item:publicEntry(next),changed:true};
   try{return await cleanup(next,s);}catch{return {item:publicEntry(next),changed:true,warning:'原件已恢复；回收副本尚未清理。'};}
  });
 }
 return Object.freeze({
  async list({q='',type='',offset=0}={}){
   if(typeof q!=='string'||q.length>120||!['','image','audio'].includes(type)||!Number.isSafeInteger(offset)||offset<0)bad(400,'media-trash-query','回收区筛选参数无效。');
   return store.commit(async current=>{
    const revision=await disk(current),terms=q.trim().toLowerCase(),rows=[];
    for(const [id,e] of Object.entries(records(current))){const selected=parseEntry(e,id);if(!visible(selected))continue;if((e.state==='aborted'||e.state==='restored')&&!e.cleanupPending)continue;if(type&&e.row.type!==type||terms&&!title(e.row).toLowerCase().includes(terms))continue;rows.push(publicEntry(e));}
    rows.sort((a,b)=>b.removedAt-a.removedAt||a.trashId.localeCompare(b.trashId));const page=rows.slice(offset,offset+50);
    return {skip:true,result:{revision,total:rows.length,next:offset+page.length<rows.length?offset+page.length:null,items:page}};
   });
  },remove,restore,
 });
}

