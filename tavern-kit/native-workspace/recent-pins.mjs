// Original ST welcome-screen.js PinnedChatsManager key and state semantics
// (AGPL-3.0, sections 83–192). Use the same original accountStorage field;
// all native settings writes already share the account's settings-file lock.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {revisionOf,withSessionLock} from '../core/session-repository.mjs';
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v),HEX=/^[0-9a-f]{64}$/;
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-recent-pin'});};
const safe=s=>typeof s==='string'&&s.length>0&&s.length<=225&&!/[\\/:*?"<>|\x00-\x1f]/.test(s)&&!s.startsWith('.')&&!/[. ]$/.test(s)&&!/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
export function recentPinKey({roleId,groupId,historyId}){if((!!roleId)===(!!groupId)||!safe(roleId??groupId)||!safe(historyId)||!historyId.endsWith('.jsonl'))fail(400,'聊天置顶身份无效。');return (groupId?'group_'+groupId:'char_'+roleId)+'_'+historyId;}
function read(file){
 const f=path.resolve(file),st=fs.lstatSync(f,{throwIfNoEntry:false});if(path.basename(f)!=='settings.json'||!st?.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>16*1024*1024||!same(fs.realpathSync.native(f),f))fail(422,'当前账号原设置不能安全读取。');
 const b=fs.readFileSync(f);let d;try{d=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b).replace(/^\ufeff/,''),(k,v)=>{if(typeof v==='number'&&(!Number.isFinite(v)||Number.isInteger(v)&&!Number.isSafeInteger(v)))throw Error();return v;});}catch{fail(422,'旧设置格式未知，原件保持。');}
 if(!obj(d)||d.accountStorage!==undefined&&!obj(d.accountStorage))fail(422,'原账号置顶设置不是已知结构。');let pins={};
 if(d.accountStorage?.pinnedChats!==undefined&&d.accountStorage.pinnedChats!==''){
  if(typeof d.accountStorage.pinnedChats!=='string')fail(422,'原置顶记录不是旧版 JSON 字符串。');
  try{pins=JSON.parse(d.accountStorage.pinnedChats);}catch{fail(422,'原置顶记录解析失败；未替用户覆盖。');}
  if(!obj(pins)||Object.keys(pins).length>60000)fail(422,'旧置顶记录结构无法核验。');
 }
 return {file:f,revision:revisionOf(b),settings:d,pins,bom:b.subarray(0,3).equals(Buffer.from([239,187,191]))};
}
export function readRecentPins(settingsFile){if(typeof settingsFile!=='function')return {revision:null,pins:{}};return read(settingsFile());}
function write(s){
 s.settings.accountStorage??={};s.settings.accountStorage.pinnedChats=JSON.stringify(s.pins);
 const next=Buffer.from((s.bom?'\ufeff':'')+JSON.stringify(s.settings,null,4)+'\n','utf8'),tmp=path.join(path.dirname(s.file),'.frost-recent-pin-'+randomUUID()+'.tmp');let fd;
 try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,next);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;if(read(s.file).revision!==s.revision)fail(409,'旧置顶设置刚被另一窗口修改；未覆盖。');fs.renameSync(tmp,s.file);}finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
 const revision=revisionOf(next);if(read(s.file).revision!==revision)fail(500,'未取得置顶最终保存回执。');return revision;
}
export function setRecentPin(settingsFile,row,{revision,pinned,assertCurrent=()=>{}}){
 if(typeof settingsFile!=='function'||!HEX.test(revision??'')||typeof pinned!=='boolean')fail(400,'明确选择置顶状态并提供当前设置版本。');
 const key=recentPinKey(row),file=settingsFile();
 return withSessionLock(file,()=>{const s=read(file);if(s.revision!==revision)fail(409,'置顶设置已经变化，请刷新。');assertCurrent();const current=Object.hasOwn(s.pins,key);if(current===pinned)return {revision:s.revision,pinned};
  if(pinned)s.pins[key]={...(row.groupId?{group:row.groupId}:{avatar:row.roleId}),file_name:row.historyId};else delete s.pins[key];return {revision:write(s),pinned};});
}
// Rename migrates the exact old key, as in the original CHAT_RENAMED hook.
// A deleted item is no longer shown by the actual directory index.
export function migrateRecentPin(settingsFile,row,newHistoryId){
 if(typeof settingsFile!=='function')return;const key=recentPinKey(row),file=settingsFile();
 return withSessionLock(file,()=>{const s=read(file);if(!Object.hasOwn(s.pins,key))return;const old=s.pins[key];
  if(newHistoryId){const next={...row,historyId:newHistoryId},newKey=recentPinKey(next);if(Object.hasOwn(s.pins,newKey))fail(409,'改名后的置顶身份已经存在；未覆盖原置顶条目。');s.pins[newKey]={...(obj(old)?old:{}),...(row.groupId?{group:row.groupId}:{avatar:row.roleId}),file_name:newHistoryId};}
  delete s.pins[key];return write(s);});
}
