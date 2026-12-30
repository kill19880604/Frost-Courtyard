// Original role directory favourites and tag folders use the existing
// character-card/group metadata and account settings.json tags/tag_map.
// No new index database, cross-account scope, or automatic migrations.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {withSessionLock} from '../core/session-repository.mjs';
import {readGroupSnapshot,editGroupSnapshot} from '../core/group-sessions.mjs';
import Fuse from '../adapters/frozen-role-search-1_19/fuse.mjs';
export const nativeRoleDirectoryRoutes=Object.freeze({'role-directory-read':[],'role-directory-search':['query'],'role-tag-save':['revision','action','targetKind','targetId','tagIds','tagId','name','folderType','confirmed','importMode','tagNames','remember','folderTagId'],'group-favorite-save':['groupId','revision','favorite']});
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-role-directory'});};
const sha=b=>createHash('sha256').update(b).digest('hex'),obj=v=>v&&typeof v==='object'&&!Array.isArray(v),own=(o,k)=>Object.hasOwn(o,k);
const folderTypes=new Set(['NONE','OPEN','CLOSED']),validId=s=>typeof s==='string'&&s.length>0&&s.length<=255&&!/[\x00-\x1f]/.test(s);
const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const same=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
function plain(file,dir=false){const s=fs.lstatSync(file,{throwIfNoEntry:false});if(!s||s.isSymbolicLink()||!same(fs.realpathSync.native(file),file)||(dir?!s.isDirectory():!s.isFile()||s.nlink!==1))fail(403,'不是当前账号的普通资料路径。');return s;}
function read(file){const a=plain(file);if(a.size>16*1024*1024)fail(413,'账号标签设置超过安全读取上限。');const b=fs.readFileSync(file),c=plain(file);if(a.ino!==c.ino||a.size!==c.size||a.mtimeMs!==c.mtimeMs||b.length!==a.size)fail(409,'账号标签正在更改，请刷新。');
 let d;try{d=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b).replace(/^\ufeff/,''));}catch{fail(422,'原账号设置不能可靠读取。');}if(!obj(d))fail(422,'原账号设置格式未知。');return {b,d,revision:sha(b)};}
function tagsOf(d){const tags=d.tags??[],map=d.tag_map??{};if(!Array.isArray(tags)||tags.length>4096||!obj(map)||!tags.every(t=>obj(t)&&validId(t.id)&&typeof t.name==='string'&&t.name.length>0&&t.name.length<=255)||new Set(tags.map(t=>t.id)).size!==tags.length)fail(422,'原标签或文件夹目录格式未知，未改变。');return {tags,map};}
const tagView=t=>({id:t.id,name:t.name,folderType:folderTypes.has(t.folder_type)?t.folder_type:'NONE',folderEditable:t.folder_type===undefined||folderTypes.has(t.folder_type),sortOrder:Number.isFinite(t.sort_order)?t.sort_order:null});
function membership(map,id){const old=own(map,id)?map[id]:[];return Array.isArray(old)&&old.every(validId)&&new Set(old).size===old.length?{tagIds:[...old],tagsEditable:true}:{tagIds:[],tagsEditable:false};}
function groupFavorite(value){return {favorite:value===true||value==='true',favoriteEditable:value===undefined||typeof value==='boolean'||['true','false'].includes(value)};}
function exact(b,keys){return obj(b)&&Object.keys(b).filter(k=>k!=='version'&&k!=='account').length===keys.length&&keys.every(k=>own(b,k));}
const safeName=s=>typeof s==='string'&&s.trim()&&s.trim().length<=255&&!/[\x00-\x1f]/.test(s);
// Original tags.js handleTagImport: remove root/tavern aliases, use at most the
// first 50 applicable card tags, match old names case-insensitively.
export function nativeCardImportTags(raw,alreadyAssigned=[],tags=[]){
 const names=Array.isArray(raw)?raw:[],byName=new Map();for(const t of tags){const n=t.name.toLowerCase();if(!byName.has(n))byName.set(n,t);}
 const candidates=names.map(x=>typeof x==='string'?x.trim():'').filter(x=>safeName(x)&&!['ROOT','TAVERN'].includes(x)&&!alreadyAssigned.includes(byName.get(x.toLowerCase())?.id)).slice(0,50);
 const seen=new Set();return candidates.filter(x=>{const k=x.toLowerCase();if(seen.has(k))return false;seen.add(k);return true;});
}
// Exact weighted fields and Fuse options from SillyTavern 1.19 power-user.js.
const roleKeys=[['data.name',20],['accountTags',10],['data.description',3],['data.mes_example',3],['data.scenario',2],['data.personality',2],['data.first_mes',2],['data.creator_notes',2],['data.creator',1],['data.tags',1],['data.alternate_greetings',1]];
const groupKeys=[['name',20],['members',15],['accountTags',10],['id',1]];
function fuzzy(rows,keys,query){return new Fuse(rows,{keys:keys.map(([name,weight])=>({name,weight})),includeScore:true,ignoreLocation:true,useExtendedSearch:true,threshold:.2}).search(query).map(({item})=>item.id);}

function write(file,snap){const out=Buffer.from((snap.b.subarray(0,3).equals(Buffer.from([239,187,191]))?'\ufeff':'')+JSON.stringify(snap.d,null,4)+'\n'),tmp=path.join(path.dirname(file),'.frost-role-tags-'+randomUUID()+'.tmp');let fd;
 try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,out);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;if(read(file).revision!==snap.revision)fail(409,'账号标签刚被其他窗口改变，未覆盖。');fs.renameSync(tmp,file);if(sha(fs.readFileSync(file))!==sha(out))fail(500,'账号标签写入回执不一致。');}finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
export function createNativeRoleDirectory({profileRoot,resolveDirs,catalog,listGroups,roleCards}){
 const file=path.join(profileRoot,'settings.json'),groupsDir=()=>({...resolveDirs(['groups','groupChats']),backups:path.join(profileRoot,'backups')});
 const settings=()=>{plain(profileRoot,true);return read(file);};
 const group=(id)=>{const d=groupsDir();plain(d.groups,true);plain(path.join(d.groups,id+'.json'));if(fs.existsSync(path.join(d.groups,'.frost-group-operation')))fail(409,'原群存在未结束事务，请先恢复。');return readGroupSnapshot(d,id);};
 async function directory(){
  const snap=settings(),{tags,map}=tagsOf(snap.d),roles=[],groups=[];
  for(const r of catalog()){let data;try{data=roleCards('role-card-read',{roleId:r.id});}catch{}roles.push({id:r.id,label:data?.fields?.name||r.label,kind:'role',directoryFields:Object.fromEntries(['character_version','creator','creator_notes'].map(k=>[k,data?.directoryFields?.[k]??''])),favorite:data?.favorite===true,favoriteEditable:data?.favoriteEditable===true,favoriteConflicted:data?.favoriteConflicted===true,revision:data?.revision??null,...membership(map,r.id)});}
  for(const g of await listGroups()){let actual;try{if(!g.unsupported)actual=group(g.id);}catch{}groups.push({id:g.id,label:g.title,kind:'group',memberCount:g.memberCount??null,chatCount:g.chatCount??null,...(actual?groupFavorite(actual.group.fav):{favorite:false,favoriteEditable:false}),revision:actual?.revision??null,...membership(map,g.id)});}
  if(settings().revision!==snap.revision)fail(409,'读取标签时账号设置已改变，请刷新。');return {revision:snap.revision,roles,groups,tags:tags.map(tagView)};
 }
 async function target(kind,id){if(!validId(id)||/[\\/:*?"<>|]/.test(id)||id==='.'||id==='..'||/[. ]$/.test(id))fail(400,'无效的原目录项目。');
  if(kind==='role'&&catalog().some(r=>r.id===id)){roleCards('role-card-read',{roleId:id});return;}
  if(kind==='group'&&(await listGroups()).some(g=>g.id===id&&!g.unsupported)){group(id);return;}fail(403,'目标不属于当前网页账号的角色或群。');}
 return async(route,b={})=>{
  if(route==='role-directory-read'){if(!exact(b,[]))fail(400,'目录只接受当前账号。');return directory();}
  if(route==='role-directory-search'){
   if(!exact(b,['query'])||typeof b.query!=='string'||!b.query.trim()||b.query.length>256||b.query.includes('\0'))fail(400,'角色搜索需要明确的本机查询。');
   const snap=settings(),{tags,map}=tagsOf(snap.d),byTag=new Map(tags.map(t=>[t.id,t.name]));
   const accountTags=id=>membership(map,id).tagIds.map(x=>byTag.get(x)).filter(Boolean).join('||'),roles=[],groups=[];
   for(const r of catalog()){try{const card=roleCards('role-card-read',{roleId:r.id});roles.push({id:r.id,accountTags:accountTags(r.id),data:{...card.fields,creator:card.directoryFields?.creator||'',tags:card.directoryFields?.card_tags||[]}});}catch{roles.push({id:r.id,accountTags:accountTags(r.id),data:{name:r.label}});}}
   for(const g of await listGroups()){let members=[];try{if(!g.unsupported)members=group(g.id).group.members||[];}catch{}groups.push({id:g.id,name:g.title,members,accountTags:accountTags(g.id)});}
   if(settings().revision!==snap.revision)fail(409,'角色搜索期间标签有变化，请重新搜索。');
   return {revision:snap.revision,roleIds:fuzzy(roles,roleKeys,b.query.trim()),groupIds:fuzzy(groups,groupKeys,b.query.trim())};
  }
  if(route==='group-favorite-save'){
   if(!exact(b,['groupId','revision','favorite'])||!hex(b.revision)||typeof b.favorite!=='boolean')fail(400,'群收藏需要明确的当前版本和状态。');
   await target('group',b.groupId);const prior=group(b.groupId);if(prior.revision!==b.revision)fail(409,'原群资料版本已改变。');if(!groupFavorite(prior.group.fav).favoriteEditable)fail(422,'原群收藏字段不能安全修改。');
   if(groupFavorite(prior.group.fav).favorite===b.favorite)return {id:b.groupId,revision:prior.revision,favorite:b.favorite};
   const result=editGroupSnapshot(groupsDir(),{id:b.groupId,frostRevision:b.revision,fav:b.favorite});return {id:b.groupId,revision:result.revision,favorite:result.group.fav};
  }
  if(route!=='role-tag-save'||!hex(b.revision))fail(400,'标签操作需要当前账号设置版本。');
  const keys={import:['revision','action','targetKind','targetId','importMode','tagNames','remember','folderTagId'],assign:['revision','action','targetKind','targetId','tagIds'],create:['revision','action','name','folderType'],edit:['revision','action','tagId','name','folderType'],delete:['revision','action','tagId','confirmed']}[b.action];
  if(!keys||!exact(b,keys))fail(400,'不接受这组标签操作字段。');
  if(['assign','import'].includes(b.action))await target(b.targetKind,b.targetId);
  if(b.action==='import'&&b.targetKind!=='role')fail(400,'仅从明确导入的角色卡读取标签。');
  withSessionLock(file,()=>{
   const snap=settings();if(snap.revision!==b.revision)fail(409,'标签设置已被其他窗口修改，请重新读取。');
   const {tags,map}=tagsOf(snap.d);const existing=new Set(tags.map(t=>t.id));
   if(b.action==='import'){
    const old=membership(map,b.targetId),mode=snap.d.power_user?.tag_import_setting,saved=[1,2,3,4].includes(mode)?mode:1;
    if(!old.tagsEditable||![1,2,3,4].includes(b.importMode)||typeof b.remember!=='boolean'||(saved!==1&&(b.importMode!==saved||b.remember))||!Array.isArray(b.tagNames)||b.tagNames.length>51||b.tagNames.some(x=>!safeName(x))||new Set(b.tagNames.map(x=>x.toLowerCase())).size!==b.tagNames.length||typeof b.folderTagId!=='string')fail(400,'导入标签决策不符合原账号偏好。');
    const source=roleCards('role-card-read',{roleId:b.targetId}).directoryFields?.card_tags||[];
    const candidates=nativeCardImportTags(source,old.tagIds,tags),byName=new Map();for(const t of tags){const n=t.name.toLowerCase();if(!byName.has(n))byName.set(n,t);}
    const folder=b.folderTagId?tags.find(t=>t.id===b.folderTagId&&t.folder_type!=='NONE'&&folderTypes.has(t.folder_type)):null;
    if(b.folderTagId&&!folder)fail(409,'导入时原文件夹标签已改变。');
    if(folder&&!old.tagIds.includes(folder.id)&&!candidates.some(x=>x.toLowerCase()===folder.name.toLowerCase()))candidates.push(folder.name);
    const allowed=new Map(candidates.map(n=>[n.toLowerCase(),n]));if(b.tagNames.some(n=>!allowed.has(n.toLowerCase())))fail(422,'标签不来自原角色卡或明确打开的文件夹。');
    const selected=b.importMode===2?[]:b.importMode===3?candidates:b.importMode===4?candidates.filter(n=>byName.has(n.toLowerCase())):b.tagNames.map(n=>allowed.get(n.toLowerCase()));
    const ids=[...old.tagIds];for(const name of selected){let tag=byName.get(name.toLowerCase());if(!tag){if(tags.length>=4096)fail(413,'原标签数量过多。');tag={id:randomUUID(),name,folder_type:'NONE',sort_order:tags.length,create_date:Date.now()};tags.push(tag);byName.set(name.toLowerCase(),tag);}if(!ids.includes(tag.id))ids.push(tag.id);}
    if(selected.length){if(!own(snap.d,'tags'))snap.d.tags=tags;if(!own(snap.d,'tag_map'))snap.d.tag_map=map;Object.defineProperty(map,b.targetId,{value:ids,enumerable:true,writable:true,configurable:true});}
    if(b.remember){if(own(snap.d,'power_user')&&!obj(snap.d.power_user))fail(422,'已有偏好结构不能安全合并。');snap.d.power_user??={};snap.d.power_user.tag_import_setting=b.importMode;}
    if(!selected.length&&!b.remember)return;
   }else if(b.action==='assign'){
    const old=membership(map,b.targetId);if(!old.tagsEditable||!Array.isArray(b.tagIds)||b.tagIds.length>4096||new Set(b.tagIds).size!==b.tagIds.length||b.tagIds.some(id=>!existing.has(id)))fail(422,'所选原标签或既有字段不能安全写入。');
    const next=[...old.tagIds.filter(id=>!existing.has(id)),...b.tagIds];if(JSON.stringify(old.tagIds)===JSON.stringify(next))return;
    if(!own(snap.d,'tag_map'))snap.d.tag_map=map;Object.defineProperty(map,b.targetId,{value:next,enumerable:true,writable:true,configurable:true});
   }else if(b.action==='create'||b.action==='edit'){
    if(!safeName(b.name)||!folderTypes.has(b.folderType)||tags.some(t=>t.id!==b.tagId&&t.name.trim().toLocaleLowerCase()===b.name.trim().toLocaleLowerCase()))fail(400,'标签名称或文件夹类型无效，或名称已使用。');
    if(b.action==='create'){if(tags.length>=4096)fail(413,'原标签数量过多。');if(!own(snap.d,'tags'))snap.d.tags=tags;tags.push({id:randomUUID(),name:b.name.trim(),folder_type:b.folderType,sort_order:tags.length,create_date:Date.now()});}
    else {const tag=tags.find(t=>t.id===b.tagId);if(!tag||tag.folder_type!==undefined&&!folderTypes.has(tag.folder_type))fail(422,'原标签或文件夹字段未知，未覆盖。');tag.name=b.name.trim();tag.folder_type=b.folderType;}
   }else{
    if(b.confirmed!==true||!existing.has(b.tagId))fail(400,'删除账号标签必须明确确认。');
    if(Object.values(map).some(v=>!Array.isArray(v)||v.some(x=>!validId(x))))fail(422,'存在不能安全核对的原标签关联，未删除。');
    snap.d.tags=tags.filter(t=>t.id!==b.tagId);for(const [key,value]of Object.entries(map))if(value.includes(b.tagId))Object.defineProperty(map,key,{value:value.filter(x=>x!==b.tagId),enumerable:true,writable:true,configurable:true});
   }
   write(file,snap);
  });
  return directory();
 };
}

