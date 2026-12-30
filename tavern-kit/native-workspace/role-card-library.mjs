// Explicit edits on an existing verified PNG preserve character identity and all non-target metadata.
// Ordinary PNG/JSON imports only create a new independent stored card.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {createWorldbookRepository} from '../core/worldbook-repository.mjs';
import {withRoleAuxWorldLock} from '../core/role-world-bindings.mjs';
import {importCard,editCardField,exportCard,primaryWorldBindings,editCardPrimaryWorld,replaceCardImage,createCardWithImage,cardFavoriteState,editCardFavorite} from '../characters/card.mjs';import {withSessionLock} from '../core/session-repository.mjs';
import {validateNativeAvatar} from './avatar-image-validation.mjs';
export const nativeRoleCardRoutes=Object.freeze({'role-primary-read':['roleId'],'role-primary-save':['roleId','revision','name'],'role-card-read':['roleId'],'role-card-save':['roleId','revision','patch','image'],'role-card-import':['format','data','originalSha256','patch','operationId'],'role-card-create':['operationId','fields','image'],'role-card-avatar':['roleId','revision','image'],'role-card-export':['roleId','revision','format'],'role-favorite-save':['roleId','revision','favorite']});
const sha=b=>createHash('sha256').update(b).digest('hex'),limit=12*1024*1024;
const fail=(status,msg)=>{throw Object.assign(Error(msg),{status,statusCode:status,code:'native-role-card'});};
const valid=s=>typeof s==='string'&&s.length>4&&s.length<=240&&!/[\\/:*?"<>|\x00-\x1f]/.test(s)&&!s.startsWith('.')&&!/[. ]$/.test(s)&&s.toLowerCase().endsWith('.png')&&!/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const permitted=['name','description','personality','scenario','first_mes','mes_example','system_prompt','post_history_instructions','creator_notes','alternate_greetings'];
function checked(f,dir=false,optional=false){const st=fs.lstatSync(f,{throwIfNoEntry:false});if(optional&&!st)return null;
 if(!st||st.isSymbolicLink()||!same(fs.realpathSync.native(f),path.resolve(f))||(dir?!st.isDirectory():!st.isFile()||st.nlink!==1))fail(409,'原角色或资料目录不是已核验的本机普通位置。');return st;}
function read(file){const s=checked(file);if(s.size>limit)fail(413,'角色卡超过 12 MiB。');const fd=fs.openSync(file,'r');try{const stamp=m=>[m.dev,m.ino,m.size,m.mtimeNs,m.ctimeNs].join(':');const a=fs.fstatSync(fd,{bigint:true}),b=fs.readFileSync(fd);if(b.length>limit||stamp(a)!==stamp(fs.fstatSync(fd,{bigint:true}))||stamp(a)!==stamp(fs.lstatSync(file,{bigint:true})))fail(409,'角色卡正在被其他窗口更新。');return b;}finally{fs.closeSync(fd);}}
function parse(raw,format){try{return importCard(raw,{format});}catch{fail(422,'无法可靠读取角色卡，原件不变。');}}
function details(doc){const d=doc.card?.data??doc.card??{};return Object.fromEntries(permitted.map(k=>[k,k==='alternate_greetings'?(Array.isArray(d[k])?d[k]:[]):typeof d[k]==='string'?d[k]:'']));}
function validatePatch(patch){if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>!permitted.includes(k)))fail(400,'角色卡修改含未支持的字段。');
 for(const [k,v]of Object.entries(patch)){if(k==='alternate_greetings'?(!Array.isArray(v)||v.length>50||v.some(x=>typeof x!=='string'||x.length>100000||x.includes('\0'))):typeof v!=='string'||v.length>(k==='name'?200:100000)||v.includes('\0'))fail(400,'角色卡字段无效或过长。');}
 return patch;
}
function change(doc,patch){validatePatch(patch);
 let d=doc;for(const [k,v]of Object.entries(patch)){
   try{if(JSON.stringify(details(d)[k])!==JSON.stringify(v))d=editCardField(d,k,v);}catch{fail(422,'该字段无法无损修改；没有覆盖原卡。');}}
 return d;
}
const operationId=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
function checkedAvatar(raw){try{return validateNativeAvatar(raw);}catch{fail(422,'头像 PNG 图像损坏、过大或内含第二张角色卡；没有保存。');}}
function avatar(input){const max=6*1024*1024;if(typeof input!=='string'||!input||input.length>Math.ceil(max/3)*4)fail(400,'头像必须是至多 6 MiB 的本机 PNG。');const raw=Buffer.from(input,'base64');if(raw.toString('base64')!==input||!raw.length||raw.length>max)fail(400,'头像编码无效。');return checkedAvatar(raw);}
function atomic(file,bytes,exclusive=false){const tmp=path.join(path.dirname(file),'.frost-card-'+randomUUID()+'.pending');let fd=fs.openSync(tmp,'wx');
 try{try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}if(exclusive)fs.linkSync(tmp,file);else fs.renameSync(tmp,file);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
function backup(profileRoot,id,bytes){const b=path.join(profileRoot,'backups'),d=path.join(b,'frost-role-card');
 for(const dir of [b,d]){if(!checked(dir,true,true)){try{fs.mkdirSync(dir);}catch(e){if(e.code!=='EEXIST')throw e;}}checked(dir,true);}
 const f=path.join(d,sha(JSON.stringify([id,sha(bytes)]))+'.png');if(!checked(f,false,true)){try{atomic(f,bytes,true);}catch(e){if(e.code!=='EEXIST')throw e;}}
 if(!read(f).equals(bytes))fail(409,'原角色恢复件无法确认，未覆盖角色。');
}
export function createNativeRoleCards({profileRoot,resolveDirs,defaultAvatar}){
 const target=(id)=>{if(!valid(id))fail(400,'无效的角色身份。');return path.join(resolveDirs(['characters']).characters,id);};
 const view=(id,raw)=>{const d=parse(raw,'png'),metadata=d.card?.data??d.card??{};return {roleId:id,revision:sha(raw),version:d.version,editable:d.editable,fields:details(d),directoryFields:{character_version:typeof metadata.character_version==='string'?metadata.character_version.slice(0,256):'',creator:typeof metadata.creator==='string'?metadata.creator.slice(0,256):'',creator_notes:typeof metadata.creator_notes==='string'?metadata.creator_notes.slice(0,300):'',card_tags:Array.isArray(metadata.tags)?metadata.tags.filter(x=>typeof x==='string').slice(0,500).map(x=>x.slice(0,1000)):[]},warnings:d.warnings,...(()=>{const x=cardFavoriteState(d);return {favorite:x.favorite,favoriteConflicted:x.conflicted,favoriteEditable:x.editable};})()};};
 return (route,b)=>{
   if(route==='role-primary-read'||route==='role-primary-save'){
     const file=target(b.roleId),dirs=resolveDirs(['worlds']),worlds=createWorldbookRepository({directory:dirs.worlds});
     const viewPrimary=raw=>{const doc=parse(raw,'png');try{return {roleId:b.roleId,revision:sha(raw),names:worlds.list(),editable:doc.editable,...primaryWorldBindings(doc)};}catch{return {roleId:b.roleId,revision:sha(raw),names:worlds.list(),editable:false,conflicted:true,primary:null};}};
     if(route==='role-primary-read')return viewPrimary(read(file));
     return withRoleAuxWorldLock(dirs,()=>withSessionLock(file,()=>{
       const raw=read(file),before=viewPrimary(raw);
       if(before.revision!==b.revision)fail(409,'角色已被另一窗口修改，未改主世界书。');
       if(!before.editable||before.conflicted)fail(422,'角色卡主世界书字段不一致，不自动覆盖。');
       if(typeof b.name!=='string'||b.name!==''&&!before.names.includes(b.name))fail(422,'选择的世界书不属于此账号。');
       if(b.name!=='')worlds.read(b.name);
       if(before.primary===b.name)return before;
       const after=exportCard(editCardPrimaryWorld(parse(raw,'png'),b.name));
       if(after.length>limit)fail(413,'更新后的角色卡超过 12 MiB。');
       backup(profileRoot,b.roleId,raw);if(!read(file).equals(raw))fail(409,'角色在保存前改变。');atomic(file,after);
       if(!read(file).equals(after))fail(500,'主世界书保存回执不可靠。');const result=viewPrimary(after);if(result.primary!==b.name||result.conflicted)fail(500,'主世界书新绑定未能确认。');return result;
     }));
   }
   if(route==='role-card-read')return view(b.roleId,read(target(b.roleId)));
   if(route==='role-favorite-save'){const file=target(b.roleId);if(typeof b.favorite!=='boolean')fail(400,'收藏必须明确选择开启或关闭。');return withSessionLock(file,()=>{const raw=read(file),doc=parse(raw,'png'),before=cardFavoriteState(doc);if(sha(raw)!==b.revision)fail(409,'角色资料已变化，未写入旧收藏操作。');if(!before.editable)fail(422,'原收藏字段格式未知，角色卡未覆盖。');if(before.favorite===b.favorite&&!before.conflicted)return view(b.roleId,raw);const next=exportCard(editCardFavorite(doc,b.favorite));if(next.length>limit)fail(413,'收藏更新后角色卡过大。');backup(profileRoot,b.roleId,raw);if(!read(file).equals(raw))fail(409,'角色保存前已变化。');atomic(file,next);if(!read(file).equals(next))fail(500,'收藏写入回执不一致。');return view(b.roleId,next);});}
   if(route==='role-card-export'){
     if(!['png','json'].includes(b.format))fail(400,'角色导出格式无效。');const raw=read(target(b.roleId));
     if(sha(raw)!==b.revision)fail(409,'角色已被其他窗口改动，请重新读取后再导出。');
     const bytes=b.format==='png'?raw:exportCard(parse(raw,'png'),{format:'json'});
     return {roleId:b.roleId,revision:b.revision,format:b.format,sha256:sha(bytes),data:bytes.toString('base64')};
   }
   if(route==='role-card-create'){
     const fields=validatePatch(b.fields);if(typeof fields.name!=='string'||!fields.name.trim()||!operationId(b.operationId))fail(400,'新角色需要名称和独立创建标识。');
     const image=b.image===undefined?checkedAvatar(read(defaultAvatar)):avatar(b.image);let png;
     try{png=exportCard(createCardWithImage(fields,image));}catch{fail(422,'头像必须是可识别的普通 PNG（最大2048像素），不能嵌入其他角色卡。');}
     if(png.length>limit)fail(413,'新角色超过12 MiB。');const id='role-created-'+b.operationId+'.png',f=target(id);
     return withSessionLock(f,()=>{const existing=checked(f,false,true);if(existing){if(!read(f).equals(png))fail(409,'新建标识已存在且内容不同，现有角色不覆盖。');}else atomic(f,png,true);
       if(!read(f).equals(png))fail(500,'新建角色原位文件未确认。');return {...view(id,png),created:true};});
   }
   if(route==='role-card-avatar'){
     const f=target(b.roleId),image=avatar(b.image);
     return withSessionLock(f,()=>{const raw=read(f);if(sha(raw)!==b.revision)fail(409,'角色已被另一窗口更新，请重新读取后更换头像。');
       const doc=parse(raw,'png');if(!doc.editable)fail(422,'未知角色卡不允许替换头像。');let after;
       try{after=exportCard(replaceCardImage(doc,image));}catch{fail(422,'头像必须是普通 PNG（最大2048像素），不能嵌入第二张角色卡。');}
       if(after.length>limit)fail(413,'换头像后的卡超过12 MiB。');
       if(!after.equals(raw)){backup(profileRoot,b.roleId,raw);if(!read(f).equals(raw))fail(409,'角色在换头像之前已改变。');atomic(f,after);if(!read(f).equals(after))fail(500,'角色头像原位保存未确认。');}
       return {...view(b.roleId,after),avatarChanged:!raw.equals(after)};
     });
   }
   if(route==='role-card-save'){
     const f=target(b.roleId);return withSessionLock(f,()=>{
       const raw=read(f);if(sha(raw)!==b.revision)fail(409,'角色卡已经在另一窗口更新。当前编辑稿仍可重新读取后再应用。');
       const doc=parse(raw,'png');if(!doc.editable)fail(422,'未知角色卡不能覆盖；请保留原件。');
       let edited=change(doc,b.patch);if(b.image!==undefined){const image=avatar(b.image);try{edited=replaceCardImage(edited,image);}catch{fail(422,'头像必须是普通 PNG（最大2048像素），不能嵌入第二张角色卡。');}}
       const after=exportCard(edited);if(after.length>limit)fail(413,'修改后的卡超过 12 MiB。');if(!after.equals(raw)){backup(profileRoot,b.roleId,raw);if(!read(f).equals(raw))fail(409,'角色在保存前改变。');atomic(f,after);if(!read(f).equals(after))fail(500,'角色保存后的原位确认失败。');}
       return view(b.roleId,after);
     });
   }
   if(!['png','json'].includes(b.format)||typeof b.data!=='string'||!b.data||b.data.length>Math.ceil(limit/3)*4||typeof b.operationId!=='string'||!/^[a-z0-9]{8}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{12}$/.test(b.operationId))fail(400,'导入参数不完整。');
   const raw=Buffer.from(b.data,'base64');if(raw.toString('base64')!==b.data||raw.length>limit||sha(raw)!==b.originalSha256)fail(409,'所选角色卡与预览版本不一致。');
   const doc=parse(raw,b.format);if(!doc.editable)fail(422,'未知格式仅可原样导出，不导入不可用的角色。');
   const edited=change(doc,b.patch),png=exportCard(edited,b.format==='json'?{format:'png',image:read(defaultAvatar)}:{format:'png'});if(png.length>limit)fail(413,'导入后的角色超过 12 MiB。');
   const id='role-imported-'+b.operationId+'.png',f=target(id);return withSessionLock(f,()=>{
      const existing=checked(f,false,true);if(existing){if(!read(f).equals(png))fail(409,'独立导入的身份已占用，原角色不覆盖。');}
      else atomic(f,png,true);if(!read(f).equals(png))fail(500,'导入角色的原位实物未确认。');return {...view(id,png),imported:true};
   });
 };
}

