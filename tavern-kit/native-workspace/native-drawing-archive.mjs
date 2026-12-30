// Explicit account-owned custom drawing appearance archive. Same old
// drawing-characters.json and normalizer/matcher; no recovery writes on read,
// no automatic creation or external searches, one original CAS writer.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID,randomBytes} from 'node:crypto';
import {withSessionLock} from '../core/session-repository.mjs';
import {createCharacterArchive,CHARACTER_ARCHIVE_SLOTS,matchCharacterArchive} from '../drawing/characters.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-drawing-archive'});};
const hash=b=>createHash('sha256').update(b).digest('hex'),HEX=/^[0-9a-f]{64}$/,ID=/^[a-z0-9-]{8,64}$/i;
const max=8*1024*1024,missing=hash('FROST-DRAWING-ARCHIVE-MISSING-V1');
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v),same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const exact=(o,keys)=>object(o)&&Object.keys(o).every(k=>keys.includes(k));
const text=(v,n)=>typeof v==='string'&&v.length<=n&&!v.includes('\0');
const keys=Object.freeze({name:80,englishName:100,japaneseName:100,work:100,englishWork:100,booruTag:100,worldHint:360});
const own=(o,k)=>Object.hasOwn(o,k);
const identity=s=>s&&[s.dev,s.ino].join(':'),stamp=s=>s&&[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink].join(':');
function standardDir(p){const s=fs.lstatSync(p,{throwIfNoEntry:false,bigint:true});if(!s?.isDirectory()||s.isSymbolicLink()||!same(fs.realpathSync.native(p),p))fail(403,'自建角色资料目录不是已核验的普通原位位置。');return identity(s);}
function validSources(s){return Array.isArray(s)&&s.length<=6&&s.every(z=>{if(!object(z)||!text(z.title,140)||!text(z.url,3000))return false;try{const u=new URL(z.url);return u.protocol==='https:'&&!u.username&&!u.password;}catch{return false;}});}
function validateDoc(d){
 if(!object(d)||own(d,'version')&&d.version!==1||!Array.isArray(d.characters)||d.characters.length>300)fail(422,'自建角色档案原文件格式无法完整核对，未重建、覆盖或备份。');
 const seen=new Set();for(const row of d.characters){
  if(!object(row)||typeof row.id!=='string'||!ID.test(row.id)||seen.has(row.id.toLowerCase())||!String(row.name||row.englishName||'').trim()||
   Object.entries(keys).some(([k,n])=>own(row,k)&&!text(row[k],n))||own(row,'slots')&&(!object(row.slots)||CHARACTER_ARCHIVE_SLOTS.some(k=>own(row.slots,k)&&!text(row.slots[k],420)))||
   own(row,'sources')&&!validSources(row.sources)||own(row,'updatedAt')&&(!Number.isSafeInteger(row.updatedAt)||row.updatedAt<0))fail(422,'原角色档案包含需要核对的条目，未修改任何数据。');
  seen.add(row.id.toLowerCase());
 }return d;
}
function view(row){const out={id:row.id};for(const k of Object.keys(keys))out[k]=row[k]??'';out.slots=Object.fromEntries(CHARACTER_ARCHIVE_SLOTS.map(k=>[k,row.slots?.[k]??'']));out.sources=(row.sources||[]).map(r=>({title:r.title,url:r.url}));if(Number.isSafeInteger(row.updatedAt))out.updatedAt=row.updatedAt;return out;}
function checkDraft(mode,b){
 if(!exact(b,['id',...Object.keys(keys),'slots','sources'])||!['create','edit'].includes(mode)||mode==='create'&&own(b,'id')||mode==='edit'&&(typeof b.id!=='string'||!ID.test(b.id)||Object.keys(b).length<2)||
  Object.entries(keys).some(([k,n])=>own(b,k)&&!text(b[k],n))||
  own(b,'slots')&&(!exact(b.slots,CHARACTER_ARCHIVE_SLOTS)||Object.values(b.slots).some(v=>!text(v,420)))||
  own(b,'sources')&&(!validSources(b.sources)||b.sources.some(s=>!exact(s,['title','url'])))||
  mode==='create'&&![b.name,b.englishName].some(v=>typeof v==='string'&&v.trim()))fail(400,'请明确填写角色名称以及已有六个外观槽，不能附带其它资料或指令。');
}
export const nativeDrawingArchiveRoutes=Object.freeze({'tools-drawing-archive-list':[],'tools-drawing-archive-save':['revision','mode','character'],'tools-drawing-archive-delete':['revision','id','confirmed'],'tools-drawing-archive-undo':['revision','undoToken','confirmed'],'tools-drawing-archive-match':['revision','text','ids']});
export function normalizeNativeDrawingArchiveSelection(v){
 if(v===undefined||v===null)return null;
 if(!exact(v,['revision','ids'])||!HEX.test(v.revision||'')||!Array.isArray(v.ids)||v.ids.length>4||!v.ids.every(id=>typeof id==='string'&&ID.test(id))||new Set(v.ids.map(x=>x.toLowerCase())).size!==v.ids.length)fail(400,'请选择本次原位自建角色档案，最多四位。');
 return {revision:v.revision,ids:[...v.ids]};
}
export function createNativeDrawingArchive({storageRoot,charactersFile=path.join(storageRoot||'','Data','Settings','Bridge','drawing-characters.json')}={}){
 if(typeof storageRoot!=='string'||!path.isAbsolute(storageRoot)||typeof charactersFile!=='string')fail(403,'没有已管理的角色档案原位资料。');
 const root=path.resolve(storageRoot),parents=[root,path.join(root,'Data'),path.join(root,'Data','Settings')],bridge=path.join(parents.at(-1),'Bridge'),file=path.join(bridge,'drawing-characters.json');
 if(!same(path.resolve(charactersFile),file))fail(403,'不能读取其他角色档案路径。');
 const parentIds=parents.map(standardDir);let bridgeId=null;
 function checkBridge(create=false){
  for(let i=0;i<parents.length;i++)if(standardDir(parents[i])!==parentIds[i])fail(403,'原位角色档案目录身份已变化。');
  let current=fs.lstatSync(bridge,{throwIfNoEntry:false,bigint:true});
  if(!current&&bridgeId)fail(403,'已核验角色档案目录已变化。');
  if(!current&&create){try{fs.mkdirSync(bridge);}catch(e){if(e.code!=='EEXIST')throw e;}current=fs.lstatSync(bridge,{throwIfNoEntry:false,bigint:true});}
  if(!current)return false;
  const id=standardDir(bridge);if(bridgeId&&id!==bridgeId)fail(403,'已核验角色档案目录身份已变化。');bridgeId=id;return true;
 }
 function statFile(){
  if(!checkBridge())return null;const s=fs.lstatSync(file,{throwIfNoEntry:false,bigint:true});if(!s)return null;
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size>BigInt(max)||!same(fs.realpathSync.native(file),file))fail(403,'原位角色档案不是普通单链接文件。');return s;
 }
 function read(){
  const st=statFile();if(!st)return {document:{version:1,characters:[]},revision:missing,physical:null,bom:false};let raw;const fd=fs.openSync(file,'r');
  try{if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(st))fail(409,'档案在读取期间已变化。');raw=fs.readFileSync(fd);if(raw.length>max||BigInt(raw.length)!==st.size||stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(st)||stamp(statFile())!==stamp(st))fail(409,'档案在读取期间已变化。');}finally{fs.closeSync(fd);}
  let d;try{d=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{fail(422,'原位自建角色档案不能完整读取，未备份、重建或覆盖。');}
  return {document:validateDoc(d),revision:hash(raw),physical:stamp(st),bom:raw.subarray(0,3).equals(Buffer.from([239,187,191]))};
 }
 function mutate(revision,apply){
  if(!HEX.test(revision||''))fail(400,'写入必须带已读取的原位档案版本。');
  if(read().revision!==revision)fail(409,'角色档案已变化，请重新读取，未写入。');checkBridge(true);
  // Do not reclaim/scan an unknown predecessor lock. Existing owner must finish.
  const lockPath=path.join(bridge,'.frost-write.lock');if(fs.lstatSync(lockPath,{throwIfNoEntry:false}))fail(409,'当前原位资料有写锁，请稍后重新读取。');
  return withSessionLock(file,()=>{
   const snap=read();if(snap.revision!==revision)fail(409,'角色档案刚被更新，请重新读取。');const result=apply(snap.document);validateDoc(snap.document);
   const out=Buffer.from((snap.bom?'\ufeff':'')+JSON.stringify(snap.document,null,2)+'\n','utf8');if(out.length>max)fail(422,'档案已达文件大小上限。');
   const temp=path.join(bridge,'.frost-drawing-archive-'+randomUUID()+'.tmp');let fd,owned;
   const owns=()=>{const s=fs.lstatSync(temp,{throwIfNoEntry:false,bigint:true});return !!owned&&s?.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&identity(s)===owned;};
   try{if(!checkBridge())fail(403,'原位资料路径已变化。');fd=fs.openSync(temp,'wx');owned=identity(fs.fstatSync(fd,{bigint:true}));fs.writeFileSync(fd,out);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    const before=read();if(before.revision!==snap.revision||before.physical!==snap.physical||!owns())fail(409,'原位角色档案或暂存文件已变化，未覆盖。');fs.renameSync(temp,file);
   }finally{if(fd!==undefined)fs.closeSync(fd);try{if(checkBridge()&&owns())fs.unlinkSync(temp);}catch{/* preserve uncertain staged file */}}
   return {revision:hash(out),result};
  });
 }
 const archive=createCharacterArchive({file,managedStorage:{read,mutate,view}});
 const removed=new Map();const prune=()=>{for(const [k,v]of removed)if(v.expires<Date.now())removed.delete(k);while(removed.size>=32)removed.delete(removed.keys().next().value);};
 const select=(selection,description)=>{
  if(!text(description,12000))fail(400,'当前画面文字过长或无效。');const picked=normalizeNativeDrawingArchiveSelection(selection),snap=archive.read();
  if(picked&&snap.revision!==picked.revision)fail(409,'自建角色档案已变化，请重新查看当前选择。');
  const explicit=(picked?.ids||[]).map(id=>{const row=snap.characters.find(x=>x.id===id);if(!row)fail(409,'已选角色档案不存在，请重新选择。');return row;});
  const automatic=matchCharacterArchive(snap.characters,description,{fullText:true}),seen=new Set(),matches=[...explicit,...automatic].filter(row=>{const k=(row.booruTag||row.name||row.englishName).toLowerCase();if(seen.has(k))return false;seen.add(k);return true;}).slice(0,4);
  return {revision:snap.revision,archiveCharacters:matches,assertCurrent(){if(archive.read().revision!==snap.revision)fail(409,'自建角色档案在准备/写词期间已变化，请重新确认。');}};
 };
 function handle(name,b={}){
  if(!own(nativeDrawingArchiveRoutes,name)||!exact(b,nativeDrawingArchiveRoutes[name]))fail(400,'自建角色档案请求字段无效。');
  if(name==='tools-drawing-archive-list')return archive.read();
  if(name==='tools-drawing-archive-save'){checkDraft(b.mode,b.character);return archive.saveExplicit(b.mode,b.character,b.revision);}
  if(name==='tools-drawing-archive-delete'){if(b.confirmed!==true||typeof b.id!=='string'||!ID.test(b.id))fail(400,'删除自建角色档案需确认明确目标。');const x=archive.deleteExplicit(b.id,b.revision);prune();const token=randomBytes(32).toString('hex');removed.set(token,{record:x.result.record,expires:Date.now()+10*60*1000});return {revision:x.revision,result:{removed:1},undoToken:token};}
  if(name==='tools-drawing-archive-undo'){if(b.confirmed!==true||!HEX.test(b.undoToken||''))fail(400,'恢复自建角色档案需要明确确认。');const item=removed.get(b.undoToken);if(!item||item.expires<Date.now())fail(409,'该删除撤销记录已过期或不属于当前窗口。');const x=archive.restoreExplicit(item.record,b.revision);removed.delete(b.undoToken);return x;}
  const selected=select({revision:b.revision,ids:b.ids},b.text);return {revision:selected.revision,characters:selected.archiveCharacters};
 }
 return Object.freeze({archive,handle,resolve:select});
}
