// Native management keeps the existing LoRA domain/store owner; only this
// projection exposes verified ordinary local assets and a selected Web identity.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createNativeLoraCatalog,projectNativeLoraRow} from './native-lora-catalog.mjs';
import {resolveS0RoleDataDirectories} from '../core/s0-role-data-roots.mjs';
import {permittedModelURL,modelObject} from './model-transfer.mjs';

const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-lora-management'});};
const sha=b=>createHash('sha256').update(b).digest('hex'),same=(a,b)=>path.relative(path.resolve(a),path.resolve(b))==='';
const text=(x,max)=>typeof x==='string'&&x.length<=max&&!x.includes('\0');
const safeRole=x=>text(x,128)&&x.endsWith('.png')&&!/[\\/:*?"<>|\x00-\x1f]/.test(x)&&!x.startsWith('.')&&!/[. ]$/.test(x);
const loraName=x=>text(x,180)&&/\.safetensors$/i.test(x)&&x.split('/').every(s=>s&&s!=='.'&&s!=='..'&&!/[\\:*?"<>|\x00-\x1f]/.test(s));
const ordinary=(p,dir=false)=>{const st=fs.lstatSync(p,{bigint:true,throwIfNoEntry:false});if(!st||st.isSymbolicLink()||!same(p,fs.realpathSync.native(p))||!(dir?st.isDirectory():st.isFile()&&st.nlink===1n))fail(409,'LoRA 原位资料暂不可核对，请先刷新。');return st;};
const selectedRole=(paths,id)=>{
 if(!safeRole(id))fail(400,'请选择实际网页聊天角色。');
 const d=resolveS0RoleDataDirectories({root:paths.webDataDir,characters:path.join(paths.webDataDir,'characters')},{storageRoot:paths.storageRoot,channel:'Web',kinds:['characters']});
 const file=path.join(d.characters,id);ordinary(file);return id;
};
const bindingEngines=new Set(['anima-turbo','anima-aesthetic']);
function checkedPreview(paths,name,read=false){
 const root=path.join(paths.storageRoot,'Models','LoRA'),parts=name.split('/'),last=parts.pop(),stem=last.slice(0,-'.safetensors'.length);let dir=root;ordinary(root,true);
 for(const part of parts){dir=path.join(dir,part);ordinary(dir,true);}
 for(const ext of ['.webp','.png','.jpg','.jpeg','.preview.webp','.preview.png','.preview.jpg']){
  const file=path.join(dir,stem+ext);if(!fs.lstatSync(file,{throwIfNoEntry:false}))continue;
  try{
   const st=ordinary(file);if(st.size<4n||st.size>4n*1024n*1024n)continue;
   let bytes;if(read)bytes=fs.readFileSync(file);else{const fd=fs.openSync(file,'r');try{const head=Buffer.alloc(12),n=fs.readSync(fd,head,0,12,0);bytes=head.subarray(0,n);}finally{fs.closeSync(fd);}}const after=ordinary(file);if(after.size!==st.size||after.mtimeNs!==st.mtimeNs||after.ino!==st.ino)continue;
   const type=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':
     bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'image/jpeg':
     bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':'';
   if(type)return read?{type,bytes:bytes.length,sha256:sha(bytes),base64:bytes.toString('base64')}:true;
  }catch{/* invalid preview does not prevent ordinary verified weight use */}
 }
 return read?null:false;
}
function safeImportUrl(value){
 if(!text(value,2048))fail(400,'请输入有效的魔搭公开权重链接。');
 let u;try{u=permittedModelURL(value,true);}catch{fail(400,'只接受魔搭 modelscope.cn 的公开 HTTPS 模型链接。');}
 // Validate old "view" link using the same repository object parser as the downloader.
 const view=/^\/models\/([^/]+\/[^/]+)\/file\/view\/([^/]+)$/i.exec(u.pathname);
 if(view){const file=u.searchParams.get('fileName')||'';u=new URL('https://modelscope.cn/models/'+view[1]+'/resolve/'+view[2]+'/'+file.split('/').map(encodeURIComponent).join('/'));}
 try{modelObject(u.href);}catch{fail(400,'请选择魔搭仓库具体版本内的 .safetensors 文件。');}
 return u.href;
}
export function createNativeLoraManagement({paths,synthetic,domain,canImport=()=>false}){
 if(!domain||typeof domain.readNativeState!=='function'||typeof domain.nativeMeta!=='function'||typeof domain.nativeBind!=='function'||typeof domain.nativeImport!=='function')fail(503,'本机 LoRA 原领域服务未确认。');
 const inventory=createNativeLoraCatalog({paths,synthetic});
 function snapshot(roleId){
  if(roleId!==undefined)selectedRole(paths,roleId);
  const data=inventory.list(),state=domain.readNativeState(roleId);
  const rows=data.items.map(row=>{
   const o=state.overrides[row.name]||state.overrides[row.engineName]||{},p=projectNativeLoraRow(row,o);
   return {name:row.name,key:row.name,alias:p.label,family:row.family,kind:p.kind,trigger:p.triggers.join(', '),defaultStrength:p.defaultStrength,hasThumb:checkedPreview(paths,row.name),sizeMB:Number((row.bytes/1048576).toFixed(1)),compatibleEngines:row.compatibleEngines};
  });
  const chatBindings={};if(roleId&&state.binding&&typeof state.binding.name==='string'){
   const n=(state.binding.key||state.binding.name).replaceAll('\\','/'),row=rows.find(x=>x.name===n);
   // Retain an unavailable old binding as an explicit stale choice, never silently unbind.
   chatBindings[roleId]={name:n,key:n,alias:row?.alias||path.basename(n),strength:Number.isFinite(state.binding.strength)?state.binding.strength:.85,trigger:text(state.binding.trigger,200)?state.binding.trigger:'',available:!!row&&row.compatibleEngines.some(x=>bindingEngines.has(x))};
  }
  const revision=sha(JSON.stringify([state.revision,roleId||'',rows.map(x=>[x.name,x.family,x.kind,x.alias,x.trigger,x.defaultStrength,x.compatibleEngines])]));
  const permission=canImport()===true;
  return {synthetic,loras:rows,chatBindings,revision,partial:data.partial,reason:data.partial?'部分原位目录暂未核对，旧绑定不会被自动取消。':'',canImport:permission,importReason:permission?'仅在点击明确导入后从魔搭公开来源直接下载；不会覆盖现有权重。':'本机 ModelScope 下载器尚未取得批准；可将合法本地权重放入 Models/LoRA 对应目录。',folders:{moss:'Models/LoRA/moss',anima:'Models/LoRA/anima',krea2:'Models/LoRA/krea2'}};
 }
 const row=(v,name)=>{if(!loraName(name))fail(400,'请选择本目录原位 LoRA。');const item=v.loras.find(x=>x.name===name);if(!item)fail(409,'当前权重未获得原位目录核对；没有修改。');return item;};
 return async(op,b={},signal)=>{
  signal?.throwIfAborted();const v=snapshot(b.roleId);
  if(op==='list')return v;
  if(op==='thumb'){row(v,b.name);const preview=checkedPreview(paths,b.name,true);if(!preview)fail(404,'该权重没有可读取的原位缩略图。');return preview;}
  if(b.revision!==v.revision)fail(409,'LoRA 目录或配置已改变；请刷新后再确认。');
  if(op==='meta'){
   const item=row(v,b.name);
   if(!['character','style','concept'].includes(b.kind)||!text(b.trigger,200)||!Number.isFinite(b.defaultStrength)||b.defaultStrength<0||b.defaultStrength>2)fail(400,'请选择类型、触发词和 0–2 强度。');
   await domain.nativeMeta({key:item.name,kind:b.kind,trigger:b.trigger,defaultStrength:b.defaultStrength},item);
   const next=snapshot(b.roleId);return {lora:row(next,b.name),revision:next.revision};
  }
  if(op==='bind'){
   const avatar=selectedRole(paths,b.roleId);
   if(!text(b.name,180)||!Number.isFinite(b.strength)||b.strength<.05||b.strength>1.5)fail(400,'聊天绑定强度必须为 0.05–1.5。');
   const item=b.name?row(v,b.name):null;
   if(item&&!item.compatibleEngines.some(x=>bindingEngines.has(x)))fail(409,'聊天配图固定 Anima 2B，请选择已核实兼容的权重。');
   await domain.nativeBind({avatar,name:item?.name||'',strength:b.strength,trigger:item?.trigger||''},item);
   const next=snapshot(avatar);return {avatar,binding:next.chatBindings[avatar]??null,revision:next.revision};
  }
  if(op==='import'){
   if(b.confirmed!==true||!v.canImport)fail(403,'下载必须获得本机下载器批准及用户明确确认。');
   if(!['moss','anima','krea2'].includes(b.family)||!['character','style','concept'].includes(b.kind)||!text(b.alias,80)||!text(b.trigger,200))fail(400,'请选择原目标底模、类别和普通文本元数据。');
   const url=safeImportUrl(b.url);signal?.throwIfAborted();
   const saved=await domain.nativeImport({url,family:b.family,kind:b.kind,alias:b.alias,trigger:b.trigger,overwrite:false},signal);
   const next=snapshot(b.roleId),name=String(saved?.key||saved?.name||'').replaceAll('\\','/');const item=row(next,name);
   return {lora:item,importReceipt:saved.importReceipt,revision:next.revision};
  }
  fail(404,'未知 LoRA 管理操作。');
 };
}
