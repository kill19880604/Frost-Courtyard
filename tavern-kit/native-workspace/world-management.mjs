// Original ST-visible worldbook lifecycle, over one authenticated Web account.
// A rename/relink creates its destination first. Original bytes and refs are
// archived before mutation; the old book is removed only after exact recheck.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {createWorldbookRepository} from '../core/worldbook-repository.mjs';import {withSessionLock} from '../core/session-repository.mjs';
import {convertNativeWorldImport} from './world-import.mjs';import {planWorldReferences,ordinaryWorldObject,stableWorldBytes} from './world-reference-planner.mjs';
export const nativeWorldManagementRoutes=Object.freeze({
 'world-import':['name','format','data','replaceRevision','confirmed'],'world-export':['name','revision'],
 'world-duplicate':['name','revision','newName'],'world-lifecycle-preview':['name','revision','action','newName'],
 'world-lifecycle-apply':['name','revision','action','newName','planRevision','confirmed'],
 'world-entry-duplicate':['name','revision','id'],'world-entry-delete':['name','revision','id','confirmed'],
 'world-recovery-list':['offset'],'world-recovery-restore':['recoveryId','name','confirmed']
});
export const nativeWorldManagementCap=name=>name==='world-import'?45*1024*1024:1024*1024;
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-world-management'});};
const HEX=/^[a-f0-9]{64}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sha=b=>createHash('sha256').update(b).digest('hex'),same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const goodName=n=>typeof n==='string'&&n.length>0&&n.length<=220&&n===n.trim()&&!n.startsWith('.')&&!/[. ]$/.test(n)&&!/[\\/:*?"<>|\x00-\x1f]/.test(n)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(n);
function demandName(n){if(!goodName(n))fail(400,'请输入合适的世界书名称，不含文件路径。');return n;}
function revision(r){if(typeof r!=='string'||!HEX.test(r))fail(400,'请先打开并核对原世界书版本。');return r;}
function createDir(p){if(!ordinaryWorldObject(p,true,true)){try{fs.mkdirSync(p);}catch(e){if(e.code!=='EEXIST')throw e;}ordinaryWorldObject(p,true);}return p;}
function writeNew(file,bytes){const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}if(!stableWorldBytes(file,Math.max(bytes.length,32*1024*1024)).equals(bytes))fail(409,'恢复仓字节未获验证；原书保持不变。');}
function atomic(file,bytes){const temp=path.join(path.dirname(file),'.frost-world-ref-'+randomUUID()+'.pending');let fd;try{fd=fs.openSync(temp,'wx');fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(temp,file);}finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(temp))fs.unlinkSync(temp);}}
function archiveFactory(profileRoot){
 const root=path.join(profileRoot,'backups','frost-worldbooks-v1'),parent=path.dirname(root);
 function directory(create=false){ordinaryWorldObject(profileRoot,true);if(create){createDir(parent);createDir(root);}else if(!ordinaryWorldObject(parent,true,true)||!ordinaryWorldObject(root,true,true))return null;return root;}
 function read(id){if(typeof id!=='string'||!UUID.test(id))fail(400,'恢复记录编号无效。');const base=directory();if(!base)fail(404,'原世界书没有恢复记录。');const dir=path.join(base,id);if(!ordinaryWorldObject(dir,true,true))fail(404,'恢复记录不存在。');let v;try{v=JSON.parse(stableWorldBytes(path.join(dir,'manifest.json'),4*1024*1024));}catch{fail(409,'世界书恢复记录未完整确认。');}
  if(v?.schema!==1||v.id!==id||!goodName(v.name)||!HEX.test(v.revision)||!Number.isSafeInteger(v.bytes)||v.bytes<=0||v.bytes>32*1024*1024||!['rename','delete','replace','entry-delete'].includes(v.action)||!['pending','completed'].includes(v.state)||!Number.isSafeInteger(v.createdAt)||!Array.isArray(v.references)||v.references.length>4096)fail(409,'恢复记录与原书不一致。');return {dir,v};}
 function prepare({name,action,newName,book,plan}){const base=directory(true),id=randomUUID(),dir=path.join(base,id);fs.mkdirSync(dir);ordinaryWorldObject(dir,true);const refs=plan?.edits||[];
  writeNew(path.join(dir,'book.json'),book.bytes);
  const references=refs.map((r,i)=>{const leaf='reference-'+i+'.bin';writeNew(path.join(dir,leaf),r.b);return {kind:r.kind,label:r.label,leaf,before:sha(r.b),after:sha(r.next)};});
  const v={schema:1,id,name,action,...(newName?{newName}:{}),revision:book.revision,bytes:book.bytes.length,references,state:'pending',createdAt:Date.now()};
  writeNew(path.join(dir,'manifest.json'),Buffer.from(JSON.stringify(v)+'\n'));return {id};
 }
 function complete(id){const {dir,v}=read(id);if(v.state==='completed')return;atomic(path.join(dir,'manifest.json'),Buffer.from(JSON.stringify({...v,state:'completed'})+'\n'));}
 function list(offset){if(!Number.isSafeInteger(offset)||offset<0||offset>100000)fail(400,'恢复记录分页无效。');const base=directory();if(!base)return {items:[],next:null,total:0};const names=fs.readdirSync(base,{withFileTypes:true}).filter(e=>e.isDirectory()&&UUID.test(e.name));if(names.length>10000)fail(413,'恢复记录过多，请先核对已有资料。');const rows=names.flatMap(e=>{try{const {v}=read(e.name);return [{recoveryId:v.id,name:v.name,action:v.action,revision:v.revision,bytes:v.bytes,state:v.state,createdAt:v.createdAt,newName:v.newName??null,affected:v.references.length}];}catch{return [];}}).sort((a,b)=>b.createdAt-a.createdAt||a.recoveryId.localeCompare(b.recoveryId));return {items:rows.slice(offset,offset+64),next:offset+64<rows.length?offset+64:null,total:rows.length};}
 function bytes(id){const {dir,v}=read(id),b=stableWorldBytes(path.join(dir,'book.json'));if(b.length!==v.bytes||sha(b)!==v.revision)fail(409,'原恢复世界书内容或版本不一致。');return {v,b};}
 return {prepare,complete,list,bytes};
}
export function createNativeWorldManagement({profileRoot,settingsFile,resolveDirs}){
 const recovery=archiveFactory(profileRoot);
 function context(full=false){const d=resolveDirs(full?['worlds','characters','chats','groupChats']:['worlds']);ordinaryWorldObject(d.worlds,true);return {d,repo:createWorldbookRepository({directory:d.worlds})};}
 function existing(d,repo,name,rev){demandName(name);revision(rev);const file=path.join(d.worlds,name+'.json'),raw=stableWorldBytes(file),r=repo.readBytes(name,rev);if(!raw.equals(r.bytes))fail(409,'世界书原件发生变化。');return r;}
 function available(d,name){demandName(name);const f=path.join(d.worlds,name+'.json');if(fs.lstatSync(f,{throwIfNoEntry:false}))fail(409,'同名世界书已存在，不会覆盖或自动合并。');}
 function verifyPlan(b,d,repo){const name=demandName(b.name),action=b.action,newName=action==='rename'?demandName(b.newName):'';if(!['rename','delete'].includes(action)||action==='delete'&&b.newName!==undefined)fail(400,'未知世界书操作。');if(action==='rename'){if(name.localeCompare(newName,undefined,{sensitivity:'base'})===0)fail(400,'新旧世界书名称不能只改变大小写或重音。');available(d,newName);}
  const book=existing(d,repo,name,b.revision),plan=planWorldReferences({d,profileRoot,settingsFile,oldName:name,newName}),planRevision=sha(JSON.stringify([action,name,newName,book.revision,plan.revision]));return {name,newName,action,book,plan,planRevision};}
 function mutateRef(e,restore=false){const before=restore?e.next:e.b,after=restore?e.b:e.next;return withSessionLock(e.file,()=>{if(!stableWorldBytes(e.file,Math.max(before.length,after.length,32*1024*1024)).equals(before))fail(409,'已预览的世界书关系发生变化，停止操作。');atomic(e.file,after);if(!stableWorldBytes(e.file,Math.max(after.length,32*1024*1024)).equals(after))fail(409,'关系写入未得到原位复核。');});}
 function lifecycle(b,d,repo){const snap=verifyPlan(b,d,repo);
  if(b.confirmed!==true||!HEX.test(b.planRevision||'')||snap.planRevision!==b.planRevision)fail(409,'世界书及其绑定关系已更新；请重新预览并明确确认。');
  const rec=recovery.prepare({...snap,plan:snap.plan}),applied=[];let target=false;
  try{
    if(snap.action==='rename'){const copy=repo.import(snap.newName,snap.book.bytes);target=true;if(copy.revision!==snap.book.revision||!existing(d,repo,snap.newName,snap.book.revision).bytes.equals(snap.book.bytes))fail(409,'新世界书原字节未核对一致。');}
    for(const e of snap.plan.edits){mutateRef(e);applied.push(e);}
    if(target)existing(d,repo,snap.newName,snap.book.revision);
    repo.remove(snap.name,snap.book.revision,()=>{const remaining=planWorldReferences({d,profileRoot,settingsFile,oldName:snap.name,newName:snap.newName});if(remaining.refs.length)fail(409,'还有原世界书未处理的绑定，原书保留。');});
  }catch(err){let rolledBack=0;for(const e of applied.reverse()){try{mutateRef(e,true);rolledBack++;}catch{/* retain both books and exact recovery bytes */}}if(applied.length||target)fail(409,'关系操作未全部完成；原书和恢复记录保留，'+(target?'新副本也保留；':'')+'已回退 '+rolledBack+'/'+applied.length+' 处修改，请重新打开核对。');throw err;}
  let recoveryNeedsReview=false;try{recovery.complete(rec.id);}catch{recoveryNeedsReview=true;}
  return {ok:true,name:snap.action==='rename'?snap.newName:null,oldName:snap.name,affected:snap.plan.refs.length,recoveryId:rec.id,recoveryNeedsReview};
 }
 return (route,b={})=>{
  if(route==='world-recovery-list')return recovery.list(b.offset??0);
  const {d,repo}=context(['world-lifecycle-preview','world-lifecycle-apply'].includes(route));
  return repo.withTransaction(()=>{
   if(route==='world-lifecycle-preview'){const p=verifyPlan(b,d,repo);return {name:p.name,newName:p.newName,action:p.action,planRevision:p.planRevision,references:p.plan.refs,revision:p.book.revision};}
   if(route==='world-lifecycle-apply')return lifecycle(b,d,repo);
   if(route==='world-recovery-restore'){if(b.confirmed!==true)fail(400,'恢复需要明确确认。');const {v,b:raw}=recovery.bytes(b.recoveryId),name=b.name===undefined?v.name:demandName(b.name);available(d,name);const saved=repo.import(name,raw);if(saved.revision!==v.revision)fail(409,'恢复内容与原版本不一致。');return {ok:true,name,revision:saved.revision,bindingsUnchanged:true};}
   if(route==='world-import'){const name=demandName(b.name),input=convertNativeWorldImport(b);let saved,recoveryId=null;
     if(b.replaceRevision!==undefined){if(b.confirmed!==true)fail(400,'替换原书必须先明确确认。');const prior=existing(d,repo,name,b.replaceRevision);const rec=recovery.prepare({name,action:'replace',book:prior});recoveryId=rec.id;saved=repo.replaceBytes(name,prior.revision,input.bytes);try{recovery.complete(rec.id);}catch{}}
     else{available(d,name);saved=repo.import(name,input.bytes);}
     return {name,format:input.format,revision:saved.revision,entries:saved.view.entries.length,recoveryId};}
   const book=existing(d,repo,b.name,b.revision);
   if(route==='world-export')return {filename:b.name+'.json',data:book.bytes.toString('base64'),bytes:book.bytes.length,sha256:book.revision};
   if(route==='world-duplicate'){available(d,b.newName);const saved=repo.import(b.newName,book.bytes);return {name:b.newName,revision:saved.revision,entries:saved.view.entries.length};}
   if(route==='world-entry-duplicate'||route==='world-entry-delete'){const deleting=route.endsWith('delete');let rec;if(deleting){if(b.confirmed!==true)fail(400,'删除条目需明确确认。');rec=recovery.prepare({name:b.name,action:'entry-delete',book});}
    const result=repo.entryAction(b.name,b.revision,{id:b.id,action:deleting?'delete':'duplicate'});if(rec)try{recovery.complete(rec.id);}catch{}return {name:b.name,...result.view,newId:result.newId,...(rec?{recoveryId:rec.id}:{})};}
   fail(404,'未知世界书操作。');
  });
 };
}
