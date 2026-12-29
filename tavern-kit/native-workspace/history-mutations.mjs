// User-requested history rename, delete to the existing recovery vault, and plain
// text export. Authenticate/resolve directory ownership before touching any file.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {revisionOf,parseSnapshotBytes,withSessionLock} from '../core/session-repository.mjs';
import {readGroupSnapshot,mutateGroupFiles} from '../core/group-sessions.mjs';
import {readRoleVaultSelection,saveRoleVaultSelection} from '../characters/role-vault.mjs';
import {aliasPath,reserveHistoryMutation,finishHistoryMutation} from './history-scope-alias.mjs';
export const historyMutationRoutes=Object.freeze({
 'history-text-export':['roleId','groupId','groupRevision','historyId','revision'],
 'history-rename':['roleId','groupId','groupRevision','historyId','newTitle','revision'],
 'history-delete':['roleId','groupId','groupRevision','historyId','revision','confirm'],
});
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-history-mutation'});};
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const safe=n=>typeof n==='string'&&n.length>0&&n.length<=200&&!n.startsWith('.')&&!/[. ]$/.test(n)&&!/[\\/:*?"<>|\x00-\x1f]/.test(n)&&!/^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)/i.test(n);
function ordinary(f,directory=false,optional=false){
 const st=fs.lstatSync(f,{throwIfNoEntry:false});if(!st&&optional)return null;
 if(!st||st.isSymbolicLink()||!same(fs.realpathSync.native(f),path.resolve(f))||(directory?!st.isDirectory():!st.isFile()||st.nlink!==1))fail(409,'资料不存在或不属于该账号的普通原位文件。');return st;
}
const identity=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
function actual(f,revision){
 const s=ordinary(f);if(s.size>16*1024*1024)fail(413,'本次历史操作超过16 MiB；可从旧版安全导出或离线迁移。');
 const fd=fs.openSync(f,'r');let raw;
 try{const before=fs.fstatSync(fd,{bigint:true});raw=fs.readFileSync(fd);if(raw.length>16*1024*1024||identity(before)!==identity(fs.fstatSync(fd,{bigint:true}))||identity(before)!==identity(fs.lstatSync(f,{bigint:true}))||revisionOf(raw)!==revision)fail(409,'历史刚被其他请求修改；未继续使用旧版本。');}
 finally{fs.closeSync(fd);}
 return raw;
}
function publishBackup(backups,owner,historyId,raw){
 if(!ordinary(backups,true,true))try{fs.mkdirSync(backups);}catch(e){if(e.code!=='EEXIST')throw e;}ordinary(backups,true);
 const basename='chat_deleted_'+revisionOf(JSON.stringify([owner,historyId,revisionOf(raw)]))+'.jsonl',f=path.join(backups,basename);
 if(!ordinary(f,false,true)){
  const tmp=path.join(backups,'.frost-deleted-'+randomUUID()+'.pending');let fd;
  try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,raw);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
   try{fs.linkSync(tmp,f);}catch(e){if(e.code!=='EEXIST')throw e;}
  }finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
 }
 ordinary(f);if(!actual(f,revisionOf(raw)).equals(raw))fail(409,'删除前的备份不一致；原会话未删除。');
 return basename;
}
function exported(raw,historyId){
 const {rows}=parseSnapshotBytes(raw),text=rows.slice(1).map((row,i)=>{const n=typeof row.name==='string'&&row.name?row.name:row.is_user?'用户':row.is_system?'系统':'角色';const body=typeof row.mes==='string'?row.mes:'（原行没有可导出的文本）';return n+': '+body;}).join('\r\n\r\n');
 const b=Buffer.from(text,'utf8');return {filename:historyId.slice(0,-6)+'.txt',bytes:b.length,sha256:revisionOf(b),data:b.toString('base64')};
}
export function createHistoryMutations({resolveDirs,profileRoot,historyFile,historyList}){
 return (route,b)=>{
  const group=b.groupId!==undefined&&b.groupId!==null;
  if(group===(b.roleId!==undefined&&b.roleId!==null)||!safe(b.historyId)||!b.historyId.endsWith('.jsonl')||!/^[a-f0-9]{64}$/.test(b.revision||''))fail(400,'需要一个明确角色或群会话及已读版本。');
  const oldId=b.historyId.slice(0,-6),rename=route==='history-rename',remove=route==='history-delete',newTitle=rename&&typeof b.newTitle==='string'?b.newTitle.trim():null;
  if(rename&&(!safe(newTitle)||/\.jsonl$/i.test(newTitle)))fail(400,'请输入不带 .jsonl 后缀的合法新名称。');
  if(remove&&b.confirm!==true)fail(400,'删除必须明确确认；原字节会先保留于该账号恢复目录。');
  if(!rename&&!remove&&route!=='history-text-export')fail(404,'未知历史操作。');
  const target=rename?newTitle+'.jsonl':b.historyId,owner=group?'group:'+b.groupId:b.roleId;
  const d=resolveDirs(group?['groups','groupChats']:['characters','chats']),backups=path.join(profileRoot,'backups');
  if(group){
   if(!safe(b.groupId)||!/^[a-f0-9]{64}$/.test(b.groupRevision||''))fail(400,'群 ID 或群版本无效。');
   ordinary(path.join(d.groups,b.groupId+'.json'));
   const g=readGroupSnapshot({...d,backups},b.groupId);
   if(g.revision!==b.groupRevision||!g.group.chats.includes(oldId))fail(409,'所选历史不属于此群的当前版本。');
   const f=path.join(d.groupChats,b.historyId),raw=actual(f,b.revision);
   if(!rename&&!remove)return exported(raw,b.historyId);
   return withSessionLock(aliasPath(profileRoot),()=>{
    if(rename&&fs.existsSync(path.join(d.groupChats,target)))fail(409,'目标历史已经存在。');
    if(!ordinary(backups,true,true))try{fs.mkdirSync(backups);}catch(e){if(e.code!=='EEXIST')throw e;}
    ordinary(backups,true);ordinary(path.join(backups,'frost-history'),true,true);
    const transaction={owner,source:b.historyId,target,operation:rename?'rename':'delete'};reserveHistoryMutation(profileRoot,transaction);
    let r;
    try{r=mutateGroupFiles({...d,backups},{id:b.groupId,groupRevision:b.groupRevision,oldId,newId:rename?newTitle:null,revision:b.revision});}
    catch(error){if(fs.existsSync(f)&&(!rename||!fs.existsSync(path.join(d.groupChats,target))))finishHistoryMutation(profileRoot,transaction,false);throw error;}
    finishHistoryMutation(profileRoot,transaction,true);
    return {groupId:b.groupId,historyId:rename?target:null,groupRevision:r.revision,active:r.group.chat_id,recoverable:remove};
   });
  }
  if(!safe(b.roleId)||!b.roleId.endsWith('.png')||b.groupRevision!==undefined)fail(400,'角色会话身份无效。');
  const f=historyFile(b.roleId,b.historyId),raw=actual(f,b.revision);
  if(!rename&&!remove)return exported(raw,b.historyId);
  const result=withSessionLock(aliasPath(profileRoot),()=>{
   const ptr=readRoleVaultSelection(d,b.roleId),newFile=path.join(path.dirname(f),target);
   const result=withSessionLock(f,()=>{
    if(rename&&(same(f,newFile)||fs.existsSync(newFile)))fail(409,'目标历史已经存在或与当前名称相同。');
    if(!actual(f,b.revision).equals(raw))fail(409,'历史已更新。');
    const transaction={owner,source:b.historyId,target,operation:rename?'rename':'delete'};reserveHistoryMutation(profileRoot,transaction);
    if(rename){
     // Publish to a destination exclusively; never replace another newly created
     // history even if an external legacy client changes the directory concurrently.
     try{fs.linkSync(f,newFile);}catch(error){finishHistoryMutation(profileRoot,transaction,false);throw error;}
     try{
      const from=fs.lstatSync(f,{bigint:true}),to=fs.lstatSync(newFile,{bigint:true});
      if(from.dev!==to.dev||from.ino!==to.ino||from.nlink!==2n||revisionOf(fs.readFileSync(newFile))!==b.revision)fail(409,'改名冲突，原记录保留。');
      fs.unlinkSync(f);
     }catch(e){
       try{const from=fs.lstatSync(f,{bigint:true}),to=fs.lstatSync(newFile,{bigint:true});if(from.dev===to.dev&&from.ino===to.ino)fs.unlinkSync(newFile);}catch{}
       if(fs.existsSync(f)&&!fs.existsSync(newFile))finishHistoryMutation(profileRoot,transaction,false);throw e;
     }
     finishHistoryMutation(profileRoot,transaction,true);return {roleId:b.roleId,historyId:target,revision:b.revision,recoverable:false};
    }
    let proof;try{proof=publishBackup(backups,owner,b.historyId,raw);ordinary(f);actual(f,b.revision);fs.unlinkSync(f);}catch(error){if(fs.existsSync(f))finishHistoryMutation(profileRoot,transaction,false);throw error;}finishHistoryMutation(profileRoot,transaction,true);
    return {roleId:b.roleId,historyId:null,recoverable:true,recoveryFile:proof};
   });
   // Current restored-role selection is an independent, versioned marker. New files
   // already exist when switching it; a conflict leaves its validated read fallback,
   // not another role's data. Ordinary legacy card payloads stay byte-identical.
   if(ptr?.activeChat===oldId){const next=rename?newTitle:historyList(b.roleId)[0]?.id?.slice(0,-6);
    if(next)try{saveRoleVaultSelection(d,b.roleId,next,ptr.revision);}catch(error){result.selectionNeedsRefresh=true;}
   }
   return result;
  });
  return result;
 };
}
