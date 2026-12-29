// Account/role/history-bound writing area, separate from delivered messages and legacy backups.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {withSessionLock} from '../core/session-repository.mjs';
import {canonicalHistoryScope} from './history-scope-alias.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const fail=(status,message)=>{throw Object.assign(Error(message),{status,code:'native-chat-draft'});};
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
export function createChatDrafts({profileRoot,historyFile}){
 const dir=path.join(profileRoot,'frost-drafts-v1');
 function location(role,history,create){historyFile(role,history);const id=hash(JSON.stringify(['default-user',role,canonicalHistoryScope(profileRoot,role,history)]));
   let m=fs.lstatSync(dir,{throwIfNoEntry:false});
   if(!m&&create){try{fs.mkdirSync(dir);}catch(e){if(e.code!=='EEXIST')throw e;}m=fs.lstatSync(dir);}
   if(m&&(!m.isDirectory()||m.isSymbolicLink()||!same(fs.realpathSync.native(dir),dir)))fail(409,'草稿目录状态已变化，未写入。');
   return {id,file:path.join(dir,id+'.json')};
 }
 function read(loc){const st=fs.lstatSync(loc.file,{throwIfNoEntry:false});if(!st)return {text:'',revision:'missing'};
   if(!st.isFile()||st.nlink!==1||st.isSymbolicLink()||!same(fs.realpathSync.native(loc.file),loc.file)||st.size>600*1024)fail(409,'此草稿不是可读取的普通文本记录。');
   const bytes=fs.readFileSync(loc.file);let o;try{o=JSON.parse(bytes);}catch{fail(409,'草稿需要手动核对，未改动。');}
   if(o?.version!==1||o.id!==loc.id||typeof o.text!=='string'||o.text.length>100000||typeof o.operationId!=='string')fail(409,'此草稿不属于当前会话。');
   return {revision:hash(bytes),text:o.text,operationId:o.operationId};
 }
 return {get:b=>read(location(b.roleId,b.historyId,false)),save:b=>{
   if(typeof b.text!=='string'||b.text.includes('\0')||b.text.length>100000||typeof b.operationId!=='string'||!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/.test(b.operationId)||!(b.revision==='missing'||typeof b.revision==='string'&&/^[\da-f]{64}$/.test(b.revision)))fail(400,'草稿内容或版本无效。');
   const loc=location(b.roleId,b.historyId,true);return withSessionLock(loc.file,()=>{
     const old=read(loc);if(old.text===b.text&&old.operationId===b.operationId)return old;
     if(old.revision!==b.revision)fail(409,'另一个窗口已更新这份草稿。这里的文字仍在，未覆盖新版本。');
     if(old.text===b.text)return old;
     const bytes=Buffer.from(JSON.stringify({version:1,id:loc.id,operationId:b.operationId,text:b.text}));const tmp=path.join(dir,randomUUID()+'.pending');
     const fd=fs.openSync(tmp,'wx');try{try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,loc.file);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
     return {text:b.text,revision:hash(bytes),operationId:b.operationId};
   });
 }};
}

