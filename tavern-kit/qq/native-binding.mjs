// Copy on first binding only. No Worker bootstrap, profile-wide world sync,
// owner persona, chats, media, settings, credential files, or live engine needed.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {importCard} from '../characters/card.mjs';
import {resolveS0RoleDataDirectories} from '../core/s0-role-data-roots.mjs';
import {readRoleAuxBindings,ROLE_AUX_FILE,roleAuxMarkerBytes,withRoleAuxWorldLock} from '../core/role-world-bindings.mjs';
import {createWorldbookRepository} from '../core/worldbook-repository.mjs';
import {revisionOf} from '../core/session-repository.mjs';
const err=(msg)=>Object.assign(Error(msg),{statusCode:409,code:'native-binding-snapshot'});
const fold=v=>process.platform==='win32'?v.toLowerCase():v;
const dirs=(root,storageRoot,channel)=>resolveS0RoleDataDirectories({root,characters:path.join(root,'characters'),chats:path.join(root,'chats'),worlds:path.join(root,'worlds')},{storageRoot,channel,kinds:['characters','chats','worlds']});
function bytes(file,optional=false,limit=32*1024*1024){
 const s=fs.lstatSync(file,{throwIfNoEntry:false});if(!s&&optional)return null;
 if(!s||!s.isFile()||s.isSymbolicLink()||s.size>limit||fold(fs.realpathSync.native(file))!==fold(path.resolve(file)))throw err('资料不是该账号授权目录内的普通文件，未复制。');
 const b=fs.readFileSync(file);if(b.length!==s.size)throw err('资料发生变化，请重试绑定。');return b;
}
function putNew(file,buf){
 const tmp=path.join(path.dirname(file),'.frost-native-'+randomUUID()+'.pending');let ours=false;
 try{const fd=fs.openSync(tmp,'wx');ours=true;try{fs.writeFileSync(fd,buf);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.linkSync(tmp,file);}
 finally{if(ours)fs.unlinkSync(tmp);}
}
export function provisionNativeQQBinding({webRoot,qqRoot,storageRoot,binding}){
 if(!binding||!/^[a-f0-9]{20}$/.test(binding.id)||!binding.character||path.basename(binding.character)!==binding.character||!binding.character.toLowerCase().endsWith('.png'))throw err('角色绑定标识无效。');
 const from=dirs(webRoot,storageRoot,'Web'),to=dirs(qqRoot,storageRoot,'QQ'),avatar=binding.id+'.png',target=path.join(to.characters,avatar);
 // Existing bindings keep their already materialized QQ copy, even if a Web
 // role was later edited or removed.
 if(bytes(target,true,12*1024*1024))return {created:false};
 const roleBytes=bytes(path.join(from.characters,binding.character),false,12*1024*1024),parsed=importCard(roleBytes);
 if(!parsed.editable)throw err('该版本角色卡无法保真读取，未新建 QQ 快照。');
 const v=parsed.card.data||parsed.card,aux=readRoleAuxBindings(from,binding.character),primary=v.extensions?.world||'';
 const names=[...new Set([primary,...aux.additional].filter(Boolean))],sourceRepo=createWorldbookRepository({directory:from.worlds}),books=[];
 let total=0;
 for(const name of names){
  const ref=sourceRepo.read(name),file=path.join(from.worlds,name+'.json'),b=bytes(file);if(ref.revision!==revisionOf(b))throw err('绑定世界书正在变化。');
  total+=b.length;if(total>64*1024*1024)throw err('绑定世界书超过单次快照上限。');books.push({name,b,file,revision:ref.revision});
 }
 return withRoleAuxWorldLock(to,()=>{
  if(bytes(target,true,12*1024*1024))return {created:false};
  const created=[];let actorDirCreated=false;
  const actorDir=path.join(to.chats,binding.id);
  try{
   for(const r of books){if(revisionOf(bytes(r.file))!==r.revision)throw err('绑定世界书在复制前已被修改。');const dst=path.join(to.worlds,r.name+'.json'),old=bytes(dst,true);
    if(old&&!old.equals(r.b))throw err('QQ 已有同名但内容不同的世界书：'+r.name+'；保留双方资料，请先在角色世界书页明确改名。');
    if(!old){putNew(dst,r.b);created.push({file:dst,buf:r.b});}}
   const actorStat=fs.lstatSync(actorDir,{throwIfNoEntry:false});
   if(!actorStat){fs.mkdirSync(actorDir);actorDirCreated=true;}
   else if(!actorStat.isDirectory()||actorStat.isSymbolicLink()||fold(fs.realpathSync.native(actorDir))!==fold(actorDir))throw err('QQ 角色会话目录不可靠。');
   const marker=path.join(actorDir,ROLE_AUX_FILE);
   const existing=bytes(marker,true);
   if(existing){let m;try{m=JSON.parse(existing.toString('utf8'));}catch{throw err('QQ 附加绑定快照未完成。');}
    if(m.version!==1||m.createdFor!==avatar||m.baseRevision!==aux.revision||JSON.stringify(m.additional)!==JSON.stringify(aux.additional))throw err('QQ 有未匹配的资料快照，未覆盖。');}
   else {const b=roleAuxMarkerBytes(to,avatar,aux.additional,aux.revision);putNew(marker,b);created.push({file:marker,buf:b});}
   if(revisionOf(bytes(path.join(from.characters,binding.character)))!==revisionOf(roleBytes)||readRoleAuxBindings(from,binding.character).revision!==aux.revision)throw err('Web 角色或附加绑定正在变化。');
   putNew(target,roleBytes);return {created:true,worlds:books.length};
  }catch(e){for(const it of created.reverse()){try{if(bytes(it.file,true)?.equals(it.buf))fs.unlinkSync(it.file);}catch{}}
   if(actorDirCreated)try{fs.rmdirSync(actorDir);}catch{}throw e;}
 });
}
