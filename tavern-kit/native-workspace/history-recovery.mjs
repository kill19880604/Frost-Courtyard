// Account-local ownership proof for the existing history recovery warehouses.
// No raw data is duplicated and no unindexed legacy backup is guessed/scanned.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {revisionOf} from '../core/session-repository.mjs';
const INDEX='frost-history-recovery-v1',MAX=16*1024*1024,HEX=/^[a-f0-9]{64}$/,TX=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-history-recovery'});};
const safe=n=>typeof n==='string'&&n.length>0&&n.length<=200&&!n.startsWith('.')&&!/[. ]$/.test(n)&&!/[\\/:*?"<>|\x00-\x1f]/.test(n)&&!/^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)/i.test(n);
const historyName=n=>safe(n)&&n.endsWith('.jsonl');
const idOf=r=>revisionOf(JSON.stringify([r.kind,r.owner,r.historyId,r.revision,r.locator]));
const soloLocator=(owner,id,revision)=>'chat_deleted_'+revisionOf(JSON.stringify([owner,id,revision]))+'.jsonl';
function ordinary(f,directory=false,optional=false){
 const s=fs.lstatSync(f,{throwIfNoEntry:false});if(!s&&optional)return null;
 if(!s||s.isSymbolicLink()||!same(fs.realpathSync.native(f),path.resolve(f))||(directory?!s.isDirectory():!s.isFile()||s.nlink!==1))fail('恢复仓文件或目录不是该账号核定的普通原位对象。');return s;
}
function directory(f,create=false){
 if(!ordinary(f,true,true)){if(!create)return null;try{fs.mkdirSync(f);}catch(e){if(e.code!=='EEXIST')throw e;}ordinary(f,true);}return f;
}
const fingerprint=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
function readExact(f,revision,bytes){
 const s=ordinary(f);if(s.size!==bytes||s.size>MAX)fail('恢复仓大小与删除证明不一致。');
 const fd=fs.openSync(f,'r');try{const before=fs.fstatSync(fd,{bigint:true}),raw=fs.readFileSync(fd);
  if(fingerprint(before)!==fingerprint(fs.fstatSync(fd,{bigint:true}))||fingerprint(before)!==fingerprint(fs.lstatSync(f,{bigint:true}))||raw.length!==bytes||revisionOf(raw)!==revision)fail('恢复仓原字节与删除证明不一致。');return raw;
 }finally{fs.closeSync(fd);}
}
export function groupRecoveryMembers(group){
 const members=group?.members,disabled=group?.disabled_members??[];
 if(!Array.isArray(members)||!members.length||members.length>1000||!Array.isArray(disabled)||new Set(members.map(x=>typeof x==='string'&&process.platform==='win32'?x.toLowerCase():x)).size!==members.length||new Set(disabled).size!==disabled.length||!members.every(x=>safe(x)&&x.endsWith('.png'))||!disabled.every(x=>members.includes(x)))fail('群成员身份不明确，不能为此群签发恢复证明。');
 return revisionOf(JSON.stringify([members,disabled]));
}
function validate(r,owner,kind,id){
 if(r?.schema!==1||r.owner!==owner||r.kind!==kind||!historyName(r.historyId)||!HEX.test(r.revision||'')||!Number.isSafeInteger(r.bytes)||r.bytes<0||r.bytes>MAX||!Number.isSafeInteger(r.createdAtMs)||r.createdAtMs<0||!['pending','deleted','restored'].includes(r.state)||r.id!==id||!HEX.test(id)||idOf(r)!==id||
   (kind==='solo'?(r.locator!==soloLocator(owner,r.historyId,r.revision)||r.membersSha256!==null):(kind!=='group'||!TX.test(r.locator||'')||!HEX.test(r.membersSha256||''))))fail('当前会话的恢复证明不完整或已改变；没有读取无归属的其他备份。');return r;
}
const identity=r=>JSON.stringify([r.kind,r.owner,r.historyId,r.revision,r.bytes,r.locator,r.membersSha256,r.id]);
export function createHistoryRecovery(profileRoot){
 ordinary(profileRoot,true);
 const backups=path.join(profileRoot,'backups');
 function scopeDir(owner,create=false){
  if(typeof owner!=='string'||owner.length>255||!owner)fail('恢复会话身份无效。',400);
  if(!directory(backups,create))return null;const index=directory(path.join(backups,INDEX),create);return index?directory(path.join(index,revisionOf(owner)),create):null;
 }
 function proofPath(owner,id,create=false){if(!HEX.test(id||''))fail('恢复编号无效。',400);const dir=scopeDir(owner,create);return dir?path.join(dir,id+'.json'):null;}
 function read(owner,kind,id,optional=false){
  const file=proofPath(owner,id);if(!file)return optional?null:fail('当前角色或群没有这份可核验恢复证明。',404);
  const st=ordinary(file,false,true);if(!st)return optional?null:fail('当前角色或群没有这份可核验恢复证明。',404);
  if(st.size>16384)fail('恢复证明超出限制；没有读原历史。');let r;const fd=fs.openSync(file,'r');try{const before=fs.fstatSync(fd,{bigint:true});if(before.size>16384n)fail('恢复证明超出限制；没有读原历史。');const raw=fs.readFileSync(fd);if(fingerprint(before)!==fingerprint(fs.fstatSync(fd,{bigint:true}))||fingerprint(before)!==fingerprint(fs.lstatSync(file,{bigint:true})))fail('恢复证明刚变化。');r=JSON.parse(raw.toString('utf8'));}catch(e){if(e.code==='native-history-recovery')throw e;fail('恢复证明无法读取。');}finally{fs.closeSync(fd);}return validate(r,owner,kind,id);
 }
 function write(r,previous){
  const file=proofPath(r.owner,r.id,true),existing=read(r.owner,r.kind,r.id,true);
  if(previous?(existing===null||identity(existing)!==identity(previous)||existing.state!==previous.state):(existing!==null))fail('恢复证明刚变化；未覆盖。');
  const tmp=path.join(path.dirname(file),'.'+randomUUID()+'.pending');let fd;
  try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,JSON.stringify(r)+'\n','utf8');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(tmp,file);ordinary(file);}
  finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
 }
 function rawPath(r,optional=false){
  if(!directory(backups,false))return optional?null:fail('恢复仓目录缺失。');
  let file;if(r.kind==='solo')file=path.join(backups,r.locator);else{
   const vault=directory(path.join(backups,'frost-history'),false);if(!vault)return optional?null:fail('群恢复仓缺失。');
   const tx=directory(path.join(vault,r.locator),false);if(!tx)return optional?null:fail('群恢复事务目录缺失。');file=path.join(tx,r.historyId);
  }
  const st=ordinary(file,false,true);if(!st)return optional?null:fail('恢复仓原字节缺失。');if(st.size!==r.bytes)fail('恢复仓原字节大小已变化。');return file;
 }
 function prepare({owner,kind,historyId,revision,raw,tx=null,group=null}){
  const locator=kind==='solo'?soloLocator(owner,historyId,revision):tx;
  const r={schema:1,kind,owner,historyId,revision,bytes:raw.length,locator,membersSha256:kind==='group'?groupRecoveryMembers(group):null,createdAtMs:Date.now(),state:'pending'};r.id=idOf(r);validate(r,owner,kind,r.id);
  if(!readExact(rawPath(r),r.revision,r.bytes).equals(raw))fail('删除前恢复仓字节验证失败；原历史未删除。');
  const existing=read(owner,kind,r.id,true);
  if(existing&&identity(existing)!==identity(r))fail('已有不同恢复证明；原历史未删除。');
  write(r,existing);return r;
 }
 function transition(r,state){const actual=read(r.owner,r.kind,r.id);if(identity(actual)!==identity(r))fail('恢复证明已改变。');if(actual.state===state)return actual;if(state==='deleted'?actual.state!=='pending':state==='restored'?!['pending','deleted'].includes(actual.state):true)fail('恢复证明不允许该状态变更。');const next={...actual,state};write(next,actual);return next;}
 function list(owner,kind,offset=0){
  if(!Number.isSafeInteger(offset)||offset<0||offset>10000)fail('恢复列表分页无效。',400);
  const dir=scopeDir(owner);if(!dir)return {items:[],next:null,total:0};
  const names=fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n));if(names.length>10000)fail('当前会话恢复记录过多，请离线核对原仓。',413);
  const rows=names.map(n=>read(owner,kind,n.slice(0,-5))).filter(r=>r.state!=='restored').sort((a,b)=>b.createdAtMs-a.createdAtMs||a.id.localeCompare(b.id));
  return {items:rows.slice(offset,offset+64),total:rows.length,next:offset+64<rows.length?offset+64:null};
 }
 function available(r){try{return !!rawPath(r,true);}catch(e){if(e.code==='native-history-recovery')return false;throw e;}}
 function bytes(r){return readExact(rawPath(r),r.revision,r.bytes);}
 return {prepare,transition,list,read,available,bytes};
}

// Publish the exact original bytes to the original name without ever replacing
// a conflicting file, even when another legacy writer ignores our session lock.
export function publishRecoveredHistory(file,raw,revision){
 const dir=path.dirname(file);ordinary(dir,true);if(fs.lstatSync(file,{throwIfNoEntry:false}))fail('原历史名称已被使用；保留恢复件，未覆盖任何文件。');
 const tmp=path.join(dir,'.frost-restore-'+randomUUID()+'.pending');let fd;
 try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,raw);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  try{fs.linkSync(tmp,file);}catch(e){if(e.code==='EEXIST')fail('原历史名称已被使用；保留恢复件，未覆盖任何文件。');throw e;}
 }finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
 if(!readExact(file,revision,raw.length).equals(raw))fail('恢复后的历史字节不一致；原恢复件仍保留。');
 return file;
}
