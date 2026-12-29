// Read the existing confirmed Web media index, not arbitrary files or third-party URLs.
// The host owns directory & account identity. Bytes require an opaque row ID plus current revision.
import fs from 'node:fs/promises';import path from 'node:path';import {createHash} from 'node:crypto';
import {queryMediaRecords} from '../workspace/media-query.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex'),bad=(status,code,message)=>{throw Object.assign(Error(message),{status,code});};
const same=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
const safePart=p=>typeof p==='string'&&p.length>0&&p.length<=180&&!/[\\/:\x00-\x1f<>|"*?]/.test(p)&&!p.startsWith('.')&&!/[. ]$/.test(p)&&!(/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i).test(p);
const sameVersion=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const scope=()=>bad(403,'media-scope','素材位置与这个账号的存储合同不一致。');
async function ordinary(root,p,leaf=false){
 const rel=path.relative(root,p),parts=rel.split(path.sep);if(!rel||rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel)||parts.some(s=>!safePart(s)))scope();
 let c=root;for(let i=0;i<parts.length;i++){c=path.join(c,parts[i]);const st=await fs.lstat(c);if(st.isSymbolicLink()||!same(await fs.realpath(c),c)||((leaf&&i===parts.length-1)?!st.isFile()||st.nlink!==1:!st.isDirectory()))scope();}
 return c;
}
async function stableFile(root,p,cap){
 await ordinary(root,p,true);const fh=await fs.open(p,'r');try{
  const before=await fh.stat({bigint:true});if(!before.isFile()||before.nlink!==1n||before.size>BigInt(cap))bad(413,'media-too-large','素材超过当前原生预览上限，未更改原件。');
  const b=Buffer.alloc(Number(before.size));let n=0;while(n<b.length){const r=await fh.read(b,n,b.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}
  if(n!==b.length||!sameVersion(before,await fh.stat({bigint:true}))||!sameVersion(before,await fs.lstat(p,{bigint:true}))||!same(await fs.realpath(p),p))bad(409,'media-changed','素材正在更新，请刷新列表。');return b;
 }finally{await fh.close();}
}
const extMime=new Map(Object.entries({'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.wav':'audio/wav','.ogg':'audio/ogg','.flac':'audio/flac','.mp3':'audio/mpeg','.m4a':'audio/mp4'}));
function mimeFor(bytes,type,filename){
 const mime=extMime.get(path.extname(filename).toLowerCase());if(!mime?.startsWith(type+'/'))return null;
 const at=(offset,str)=>bytes.subarray(offset,offset+str.length).toString('latin1')===str;
 if(mime==='image/png'&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))||mime==='image/jpeg'&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255||mime==='image/webp'&&at(0,'RIFF')&&at(8,'WEBP')||mime==='audio/wav'&&at(0,'RIFF')&&at(8,'WAVE')||mime==='audio/ogg'&&at(0,'OggS')||mime==='audio/flac'&&at(0,'fLaC')||mime==='audio/mpeg'&&(at(0,'ID3')||(bytes[0]===255&&(bytes[1]&224)===224))||mime==='audio/mp4'&&at(4,'ftyp'))return mime;
 return null;
}
function validUrl(item){
 let s;try{s=decodeURIComponent(item.url);}catch{return null;}const m=/^\/user\/(images|files)\/(.+)$/.exec(s);
 if(!m||m[2].split('/').some(p=>!safePart(p))||!extMime.get(path.extname(m[2]).toLowerCase())?.startsWith(item.type+'/')||m[1] !== (item.type==='image'?'images':'files'))return null;
 return {...item,leaf:m[1],parts:m[2].split('/'),target:m[1]==='images'?'Images':'Audio',id:sha('default-user\0web\0'+s),key:'web:'+(process.platform==='win32'?s.toLowerCase():s)};
}
export function createNativeMediaLibrary(paths){
 if(paths?.managed!==true||!(paths.managedProfile==='synthetic'||paths.managedProfile==='production'&&paths.desktopTopology==='native-no-st')||!path.isAbsolute(paths.storageRoot||'')||!same(paths.webDataDir,path.join(paths.storageRoot,'Data','Settings','Web','default-user'))||!same(paths.workspaceFile,path.join(paths.storageRoot,'Data','Settings','Bridge','workspace.json')))scope();
 const root=path.resolve(paths.storageRoot);
 async function index(){
  if(!same(await fs.realpath(root),root))scope();let raw;
  try{raw=await stableFile(root,paths.workspaceFile,24*1024*1024);}catch(e){if(e.code==='ENOENT')return {revision:'missing',rows:[]};throw e;}
  let j;try{j=JSON.parse(raw.toString('utf8').replace(/^\uFEFF/,''));}catch{bad(422,'media-index-invalid','素材索引无法解析，未改写或重建原件。');}
  if(!Array.isArray(j.media)||j.media.length>100000)bad(422,'media-index-invalid','素材索引结构未知或过大。');
  const rows=[],seen=new Set();
  for(const r of j.media){
   if(r?.channel!=='web'||r.origin?.diagnostic||!['image','audio'].includes(r.type)||typeof r.url!=='string')continue;const v=validUrl(r);if(!v||seen.has(v.id)||Object.hasOwn(j.removedMedia||{},v.key))continue;
   seen.add(v.id);rows.push({...v,title:typeof v.title==='string'?v.title:'',tags:Array.isArray(v.tags)?v.tags.filter(x=>typeof x==='string'):[],origin:{name:typeof v.origin?.name==='string'?v.origin.name:'',chatId:typeof v.origin?.chatId==='string'?v.origin.chatId:''},recipe:{engine:typeof v.recipe?.engine==='string'?v.recipe.engine:'',voice:typeof v.recipe?.voice==='string'?v.recipe.voice:''}});
  }
  return {rows,revision:sha(raw)};
 }
 return {
  async list({q='',type='',offset=0}={}){
   if(typeof q!=='string'||q.length>120||!['','image','audio'].includes(type)||!Number.isSafeInteger(offset)||offset<0)bad(400,'media-query-invalid','素材筛选参数无效。');
   const {rows,revision}=await index(),p=queryMediaRecords(rows,new URLSearchParams({q,type,offset:String(offset)}));
   const text=(x,n)=>typeof x==='string'?x.slice(0,n):'';
   return {revision,total:p.total,next:p.next,items:p.items.map(r=>({id:r.id,type:r.type,title:text(r.title,240)||r.parts.at(-1),character:text(r.origin?.name,120),created:Number.isFinite(r.created)?r.created:null,tags:Array.isArray(r.tags)?r.tags.filter(x=>typeof x==='string').slice(0,16).map(x=>x.slice(0,40)):[]}))};
  },
  async bytes({id,revision}={}){
   if(typeof id!=='string'||!(/^[a-f0-9]{64}$/).test(id)||typeof revision!=='string')bad(400,'media-selection-invalid','没有有效的素材选择。');
   const snap=await index();if(snap.revision!==revision)bad(409,'media-index-changed','素材列表已更新，请刷新后重新选择。');const r=snap.rows.find(x=>x.id===id);if(!r)bad(404,'media-not-found','此账号没有该素材。');
   const logical=path.join(paths.webDataDir,'user',r.leaf),physical=path.join(root,'Library',r.target,'Web');await ordinary(root,physical);const st=await fs.lstat(logical);if(!st.isSymbolicLink()||!same(await fs.realpath(logical),physical))scope();
   try{const b=await stableFile(root,path.join(physical,...r.parts),32*1024*1024),mime=mimeFor(b,r.type,r.parts.at(-1));if(!mime)bad(415,'media-format-invalid','文件内容和已登记的媒体格式不符。');return {bytes:b,mime};}
   catch(e){if(e.code==='ENOENT')bad(404,'media-file-missing','这份素材原文件已移走；索引和聊天未改动。');throw e;}
  }
 };
}
