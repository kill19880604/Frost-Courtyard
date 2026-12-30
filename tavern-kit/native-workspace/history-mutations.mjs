// User-requested history rename, delete to the existing recovery vault, and plain
// text export. Authenticate/resolve directory ownership before touching any file.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {revisionOf,parseSnapshotBytes,withSessionLock} from '../core/session-repository.mjs';
import {readGroupSnapshot,mutateGroupFiles,insertGroupDocument} from '../core/group-sessions.mjs';
import {readRoleVaultSelection,saveRoleVaultSelection} from '../characters/role-vault.mjs';
import {aliasPath,reserveHistoryMutation,finishHistoryMutation} from './history-scope-alias.mjs';
import {createHistoryRecovery,groupRecoveryMembers,publishRecoveredHistory} from './history-recovery.mjs';
import {migrateRecentPin} from './recent-pins.mjs';
export const historyMutationRoutes=Object.freeze({
 'history-text-export':['roleId','groupId','groupRevision','historyId','revision'],
 'history-rename':['roleId','groupId','groupRevision','historyId','newTitle','revision'],
 'history-delete':['roleId','groupId','groupRevision','historyId','revision','confirm'],
 'history-recovery-list':['roleId','groupId','groupRevision','offset'],
 'history-recovery-download':['roleId','groupId','groupRevision','recoveryId','revision'],
 'history-recovery-preview':['roleId','groupId','groupRevision','recoveryId','revision'],
 'history-recovery-restore':['roleId','groupId','groupRevision','recoveryId','revision','confirm'],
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
export function createHistoryMutations({resolveDirs,profileRoot,historyFile,historyList,settingsFile}){
 const recovery=createHistoryRecovery(profileRoot),backups=path.join(profileRoot,'backups');
 function recoveryScope(b,group){
  const owner=group?'group:'+b.groupId:b.roleId,kind=group?'group':'solo',d=resolveDirs(group?['groups','groupChats']:['characters','chats']);
  if(group){
   if(!safe(b.groupId)||!/^[a-f0-9]{64}$/.test(b.groupRevision||''))fail(400,'群 ID 或群版本无效。');
   ordinary(d.groups,true);ordinary(d.groupChats,true);ordinary(path.join(d.groups,b.groupId+'.json'));ordinary(backups,true,true);ordinary(path.join(backups,'frost-history'),true,true);
   const g=readGroupSnapshot({...d,backups},b.groupId);if(g.revision!==b.groupRevision)fail(409,'群组已变化，请重新打开恢复列表。');
   return {owner,kind,d,g,members:groupRecoveryMembers(g.group),dir:d.groupChats};
  }
  if(!safe(b.roleId)||!b.roleId.endsWith('.png')||b.groupRevision!==undefined)fail(400,'角色会话身份无效。');
  ordinary(d.characters,true);ordinary(d.chats,true);ordinary(path.join(d.characters,b.roleId));
  const dir=path.join(d.chats,path.parse(b.roleId).name);ordinary(dir,true,true);return {owner,kind,d,dir};
 }
 function recoveryAvailability(scope,r){
  if(scope.kind==='group'&&r.membersSha256!==scope.members)return 'group-members-changed';
  // A missing group chat file can still be a reserved name in its group index.
  if((scope.g?.group.chats||[]).some(x=>same(x+'.jsonl',r.historyId))||fs.lstatSync(path.join(scope.dir,r.historyId),{throwIfNoEntry:false}))return 'name-conflict';
  if(!recovery.available(r))return 'backup-unavailable';
  return r.state==='pending'?'interrupted':'ready';
 }
 function recoveryAction(route,b,group){
  if(route==='history-recovery-list'){
   const scope=recoveryScope(b,group),view=recovery.list(scope.owner,scope.kind,b.offset??0);
   return {roleId:group?null:b.roleId,groupId:group?b.groupId:null,groupRevision:scope.g?.revision??null,total:view.total,next:view.next,unindexedLegacyPreserved:true,items:view.items.map(r=>({recoveryId:r.id,historyId:r.historyId,revision:r.revision,bytes:r.bytes,createdAtMs:r.createdAtMs,state:recoveryAvailability(scope,r)}))};
  }
  if(route==='history-recovery-download'||route==='history-recovery-preview'){
   if(!/^[a-f0-9]{64}$/.test(b.recoveryId||'')||!/^[a-f0-9]{64}$/.test(b.revision||''))fail(400,'需选择已核验恢复编号及原字节版本。');
   const scope=recoveryScope(b,group),r=recovery.read(scope.owner,scope.kind,b.recoveryId);
   if(r.state==='restored'||r.revision!==b.revision||group&&r.membersSha256!==scope.members)fail(409,'该恢复档已变化或群成员已切换；未读取其他记录。');
   const raw=recovery.bytes(r);
   if(route==='history-recovery-download')return {filename:r.historyId,bytes:raw.length,sha256:r.revision,data:raw.toString('base64')};
   const rows=parseSnapshotBytes(raw).rows.slice(1).filter(row=>typeof row?.mes==='string').slice(-6).map(row=>({name:typeof row.name==='string'?row.name.slice(0,128):'',mes:row.mes.slice(0,500),shortened:row.mes.length>500}));
   return {historyId:r.historyId,revision:r.revision,rows};
  }
  if(b.confirm!==true||!/^[a-f0-9]{64}$/.test(b.recoveryId||'')||!/^[a-f0-9]{64}$/.test(b.revision||''))fail(400,'恢复必须明确确认，并使用当前列表的恢复编号及原字节版本。');
  return withSessionLock(aliasPath(profileRoot),()=>{
   const scope=recoveryScope(b,group),r=recovery.read(scope.owner,scope.kind,b.recoveryId);
   if(r.state==='restored'||r.revision!==b.revision)fail(409,'此恢复版本已变化或已恢复。');
   const availability=recoveryAvailability(scope,r);if(availability==='name-conflict')fail(409,'原历史名称已被使用；不会覆盖，恢复仓仍保留。');
   if(availability==='group-members-changed')fail(409,'群成员与删除时不一致；为防止混用历史，未恢复。');
   if(availability==='backup-unavailable')fail(409,'恢复仓原件或证明无法验证；没有改动任何历史。');
   const raw=recovery.bytes(r);let result;
   if(group){
    const out=insertGroupDocument({...scope.d,backups},{id:b.groupId,groupRevision:scope.g.revision,name:r.historyId.slice(0,-6),bytes:raw,operationId:'history-recovery-'+r.id,recoveryGuard:g=>groupRecoveryMembers(g)===r.membersSha256});
    if(!actual(path.join(scope.dir,r.historyId),r.revision).equals(raw))fail(409,'群恢复后的原字节验证失败；恢复仓仍保留。');
    result={groupId:b.groupId,groupRevision:out.revision,active:out.group.chat_id,historyId:r.historyId,revision:r.revision};
   }else{
    if(!ordinary(scope.dir,true,true))try{fs.mkdirSync(scope.dir);}catch(e){if(e.code!=='EEXIST')throw e;}ordinary(scope.dir,true);
    const dest=path.join(scope.dir,r.historyId);
    withSessionLock(dest,()=>{if(recoveryAvailability(scope,r)==='name-conflict')fail(409,'原历史名称已被使用；恢复仓仍保留。');publishRecoveredHistory(dest,raw,r.revision);});
    result={roleId:b.roleId,historyId:r.historyId,revision:r.revision};
   }
   // If the final metadata update is interrupted, the exact restored file is
   // already durable and the retained backup is NOT removed. The list then
   // refuses to overwrite it, rather than treating a second restore as a write.
   try{recovery.transition(r,'restored');}catch{result.recoveryNeedsReview=true;}
   return {...result,recovered:true,recoveryFileRetained:true};
  });
 }
 return (route,b)=>{
  const group=b.groupId!==undefined&&b.groupId!==null;
  if(group===(b.roleId!==undefined&&b.roleId!==null))fail(400,'需要一个明确角色或群会话。');
  if(['history-recovery-list','history-recovery-restore','history-recovery-download','history-recovery-preview'].includes(route))return recoveryAction(route,b,group);
  if(!safe(b.historyId)||!b.historyId.endsWith('.jsonl')||!/^[a-f0-9]{64}$/.test(b.revision||''))fail(400,'需要一个明确角色或群会话及已读版本。');
  const oldId=b.historyId.slice(0,-6),rename=route==='history-rename',remove=route==='history-delete',newTitle=rename&&typeof b.newTitle==='string'?b.newTitle.trim():null;
  if(rename&&(!safe(newTitle)||/\.jsonl$/i.test(newTitle)))fail(400,'请输入不带 .jsonl 后缀的合法新名称。');
  if(remove&&b.confirm!==true)fail(400,'删除必须明确确认；原字节会先保留于该账号恢复目录。');
  if(!rename&&!remove&&route!=='history-text-export')fail(404,'未知历史操作。');
  const target=rename?newTitle+'.jsonl':b.historyId,owner=group?'group:'+b.groupId:b.roleId;
  const d=resolveDirs(group?['groups','groupChats']:['characters','chats']);
  if(group){
   if(!safe(b.groupId)||!/^[a-f0-9]{64}$/.test(b.groupRevision||''))fail(400,'群 ID 或群版本无效。');
   ordinary(path.join(d.groups,b.groupId+'.json'));
   const g=readGroupSnapshot({...d,backups},b.groupId);
   if(g.revision!==b.groupRevision||!g.group.chats.includes(oldId))fail(409,'所选历史不属于此群的当前版本。');
   const f=path.join(d.groupChats,b.historyId),raw=actual(f,b.revision);
   if(!rename&&!remove)return exported(raw,b.historyId);
   const result=withSessionLock(aliasPath(profileRoot),()=>{
    if(rename&&fs.existsSync(path.join(d.groupChats,target)))fail(409,'目标历史已经存在。');
    if(!ordinary(backups,true,true))try{fs.mkdirSync(backups);}catch(e){if(e.code!=='EEXIST')throw e;}
    ordinary(backups,true);ordinary(path.join(backups,'frost-history'),true,true);
    const transaction={owner,source:b.historyId,target,operation:rename?'rename':'delete'},reserved=reserveHistoryMutation(profileRoot,transaction);
    let r,proof;
    try{r=mutateGroupFiles({...d,backups},{id:b.groupId,groupRevision:b.groupRevision,oldId,newId:rename?newTitle:null,revision:b.revision,...(remove?{prepareRecovery:({tx,group,historyId,revision})=>{if(historyId!==b.historyId||revision!==b.revision)fail(409,'群删除事务与恢复证明不一致。');proof=recovery.prepare({owner,kind:'group',historyId,revision,raw,tx,group});}}:{})});}
    catch(error){if(reserved.pending&&fs.existsSync(f)&&(!rename||!fs.existsSync(path.join(d.groupChats,target))))finishHistoryMutation(profileRoot,transaction,false);throw error;}
    finishHistoryMutation(profileRoot,transaction,true);
    if(remove&&proof)recovery.transition(proof,'deleted');
    return {groupId:b.groupId,historyId:rename?target:null,groupRevision:r.revision,active:r.group.chat_id,recoverable:remove,...(proof?{recoveryId:proof.id}:{})};
   });
   // The settings and history-alias locks share the original account root.
   // Migrate the old pin only after that history transaction released its lock.
   try{migrateRecentPin(settingsFile,{groupId:b.groupId,historyId:b.historyId},rename?target:null);}catch{result.pinNeedsRefresh=true;}
   return result;
  }
  if(!safe(b.roleId)||!b.roleId.endsWith('.png')||b.groupRevision!==undefined)fail(400,'角色会话身份无效。');
  const f=historyFile(b.roleId,b.historyId),raw=actual(f,b.revision);
  if(!rename&&!remove)return exported(raw,b.historyId);
  const result=withSessionLock(aliasPath(profileRoot),()=>{
   const ptr=readRoleVaultSelection(d,b.roleId),newFile=path.join(path.dirname(f),target);
   const result=withSessionLock(f,()=>{
    if(rename&&(same(f,newFile)||fs.existsSync(newFile)))fail(409,'目标历史已经存在或与当前名称相同。');
    if(!actual(f,b.revision).equals(raw))fail(409,'历史已更新。');
    const transaction={owner,source:b.historyId,target,operation:rename?'rename':'delete'},reserved=reserveHistoryMutation(profileRoot,transaction);
    if(rename){
     // Publish to a destination exclusively; never replace another newly created
     // history even if an external legacy client changes the directory concurrently.
     try{fs.linkSync(f,newFile);}catch(error){if(reserved.pending)finishHistoryMutation(profileRoot,transaction,false);throw error;}
     try{
      const from=fs.lstatSync(f,{bigint:true}),to=fs.lstatSync(newFile,{bigint:true});
      if(from.dev!==to.dev||from.ino!==to.ino||from.nlink!==2n||revisionOf(fs.readFileSync(newFile))!==b.revision)fail(409,'改名冲突，原记录保留。');
      fs.unlinkSync(f);
     }catch(e){
       try{const from=fs.lstatSync(f,{bigint:true}),to=fs.lstatSync(newFile,{bigint:true});if(from.dev===to.dev&&from.ino===to.ino)fs.unlinkSync(newFile);}catch{}
       if(reserved.pending&&fs.existsSync(f)&&!fs.existsSync(newFile))finishHistoryMutation(profileRoot,transaction,false);throw e;
     }
     finishHistoryMutation(profileRoot,transaction,true);return {roleId:b.roleId,historyId:target,revision:b.revision,recoverable:false};
    }
    let proof,record;try{proof=publishBackup(backups,owner,b.historyId,raw);record=recovery.prepare({owner,kind:'solo',historyId:b.historyId,revision:b.revision,raw});ordinary(f);actual(f,b.revision);fs.unlinkSync(f);}catch(error){if(reserved.pending&&fs.existsSync(f))finishHistoryMutation(profileRoot,transaction,false);throw error;}finishHistoryMutation(profileRoot,transaction,true);recovery.transition(record,'deleted');
    return {roleId:b.roleId,historyId:null,recoverable:true,recoveryFile:proof,recoveryId:record.id};
   });
   // Current restored-role selection is an independent, versioned marker. New files
   // already exist when switching it; a conflict leaves its validated read fallback,
   // not another role's data. Ordinary legacy card payloads stay byte-identical.
   if(ptr?.activeChat===oldId){const next=rename?newTitle:historyList(b.roleId)[0]?.id?.slice(0,-6);
    if(next)try{saveRoleVaultSelection(d,b.roleId,next,ptr.revision);}catch(error){result.selectionNeedsRefresh=true;}
   }
   return result;
  });
  try{migrateRecentPin(settingsFile,{roleId:b.roleId,historyId:b.historyId},rename?target:null);}catch{result.pinNeedsRefresh=true;}
  return result;
 };
}
