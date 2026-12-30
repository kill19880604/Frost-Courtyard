// The original locally licensed editorial catalogue and assembler, not a second
// catalogue or an internet service. This read-only port exposes only fixed files
// inside the managed data contract; none of the catalogue bytes are release inputs.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createK2Library} from '../drawing/k2-library.mjs';
import {DRAWING_ENGINES} from '../drawing/workflow.mjs';
import {recommendedAspectFor} from '../../extensions/courtyard-workspace/drawing-motifs.js';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-k2'});};
const hash=v=>createHash('sha256').update(v).digest('hex');
const same=(a,b)=>path.relative(path.resolve(a),path.resolve(b))==='';
const safe=(s,n)=>typeof s==='string'&&s.length<=n&&!s.includes('\0');
const id=s=>safe(s,180)&&s.length>0;
const aspect=s=>['portrait','landscape','square'].includes(s);
const named=['presets/manifest.json','presets/seeds_motifs.json','presets/seeds_extra.json','presets/anima/anima_v4_characters.json','presets/anima/character_outfits.json','presets/anima/outfit_library.json'];
const record=s=>s&&[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink].join(':');
export const nativeK2Routes=Object.freeze({
 'tools-k2-meta':[],'tools-k2-motifs':['q','genre','series','aspect','limit','offset'],'tools-k2-motif':['id'],
 'tools-k2-characters':['q','work','limit','offset'],'tools-k2-character':['id'],'tools-k2-outfits':['q','cat','limit'],
 'tools-k2-thumb':['kind','id'],'tools-k2-aspect':['engine','aspect'],'tools-k2-assemble':['selection','description','density','archiveSelection'],
});
export function normalizeK2Selection(v){
 if(v===undefined||v===null)return null;
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='aspect,characterIds,motifId,outfitId,revision'||!safe(v.motifId,180)||!safe(v.outfitId,180)||!Array.isArray(v.characterIds)||v.characterIds.length>4||!v.characterIds.every(id)||new Set(v.characterIds).size!==v.characterIds.length||!aspect(v.aspect)||!/^[a-f0-9]{64}$/.test(v.revision||''))fail(400,'白垩光选择格式无效。');
 return {motifId:v.motifId,characterIds:[...v.characterIds],outfitId:v.outfitId,revision:v.revision,aspect:v.aspect};
}
export function normalizeDrawingFrame(v){
 if(v===undefined||v===null)return null;
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='height,width'||![v.width,v.height].every(n=>Number.isSafeInteger(n)&&n>=512&&n<=2048&&n%16===0))fail(400,'画幅必须使用有效的精确工作流宽高。');
 return {width:v.width,height:v.height};
}
export function createNativeK2({storageRoot,k2Dir=path.join(storageRoot||'','Data','Settings','Bridge','k2-editorial')}){
 if(!path.isAbsolute(storageRoot||'')||!same(k2Dir,path.join(storageRoot,'Data','Settings','Bridge','k2-editorial')))fail(403,'母题素材不在已管理的原位目录。');
 const root=path.resolve(storageRoot),dir=path.resolve(k2Dir);
 function ordinary(folder){
  if(!same(root,fs.realpathSync.native(root)))fail(403,'原位素材根不匹配。');
  let cur=root;const relative=path.relative(root,folder),pieces=relative.split(path.sep).filter(Boolean);
  if(path.isAbsolute(relative)||pieces.includes('..'))fail(403,'原位素材目录不匹配。');
  for(const piece of pieces){cur=path.join(cur,piece);const st=fs.lstatSync(cur,{throwIfNoEntry:false});if(!st)return false;if(!st.isDirectory()||st.isSymbolicLink()||!same(cur,fs.realpathSync.native(cur)))fail(409,'本地素材目录不是普通的原位目录。');}
  return true;
 }
 function stat(file,max){
  if(!ordinary(path.dirname(file)))return null;
  const s=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});if(!s)return null;
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size>BigInt(max)||!same(file,fs.realpathSync.native(file)))fail(409,'本地素材文件不符合原位读取合同。');
  return s;
 }
 function bytes(file,max,before=stat(file,max)){
  if(!before)return null;const fd=fs.openSync(file,'r');try{const data=fs.readFileSync(fd),end=fs.fstatSync(fd,{bigint:true});if(record(before)!==record(end)||BigInt(data.length)!==end.size||record(stat(file,max))!==record(end))fail(409,'本地素材正在更新，请重新打开图鉴。');return data;}finally{fs.closeSync(fd);}
 }
 const known=new Map(named.map(s=>[path.resolve(dir,s),s]));let cached=null;
 function load(){
  const states=[...known.keys()].map(f=>stat(f,16*1024**2)),stamp=states.map(s=>record(s)||'missing').join('|');
  if(cached?.stamp===stamp)return cached;
  const content=new Map(),digest=[];
  for(const [i,[file,name]] of [...known.entries()].entries()){const b=bytes(file,16*1024**2,states[i]);try{content.set(file,b?JSON.parse(b.toString('utf8').replace(/^\ufeff/,'')):null);}catch{fail(422,'原有本地图鉴数据无法解析，原件未改。');}digest.push([name,b?hash(b):'missing']);}
  const library=createK2Library({dir,readJsonFile:file=>{const f=path.resolve(file);if(!known.has(f))fail(403,'图鉴只读取固定素材文件。');return content.get(f);},directoryAvailable:folder=>same(folder,path.join(dir,'presets'))&&ordinary(folder)});
  const meta=library.meta(),revision=hash(JSON.stringify(digest));cached={stamp,revision,library,meta};return cached;
 }
 function resolve(selection,description='',automatic=false){
  const v=normalizeK2Selection(selection);if(!v&&!automatic)return {};
  const x=load();if(v&&x.revision!==v.revision)fail(409,'本地图鉴已改变，请刷新并重新确认所选条目。');
  if(v&&!x.meta.available&&(v.motifId||v.outfitId||v.characterIds.length))fail(409,'原位图鉴不可用；未用其他素材。');
  const motif=v?.motifId?x.library.getMotif(v.motifId):null,outfit=v?.outfitId?x.library.getOutfit(v.outfitId):null;
  const chars=(v?.characterIds||[]).map(c=>x.library.getCharacter(c));
  if(v?.motifId&&!motif||v?.outfitId&&!outfit||chars.some(c=>!c))fail(409,'至少一个明确选择的原素材已不存在。');
  if(automatic&&safe(description,12000))for(const row of x.library.matchText(description,4)){if(!chars.some(c=>c.id===row.id))chars.push(row);}
  return {customMotif:motif,selectedOutfit:outfit,archiveCharacters:chars,aspect:v?.aspect||'',revision:x.revision,assertCurrent(){if(load().revision!==x.revision)fail(409,'本地图鉴在准备/写词期间已改变，请重新确认。');}};
 }
 function query(b,keys){for(const k of keys){if(b[k]===undefined)continue;if(k==='limit'||k==='offset'){if(!Number.isSafeInteger(b[k])||b[k]<0||b[k]>(k==='limit'?100:100000))fail(400,'图鉴分页无效。');}else if(!safe(b[k],180))fail(400,'图鉴查询无效。');}return b;}
 function dispatch(name,b,extraArchive=[]){
  if(name==='tools-k2-aspect'){if(!Object.hasOwn(DRAWING_ENGINES,b.engine)||!aspect(b.aspect))fail(400,'绘图尺寸选择无效。');return recommendedAspectFor(b.engine,b.aspect);}
  const x=load(),l=x.library;switch(name){
   case 'tools-k2-meta':return {...x.meta,revision:x.revision};
   case 'tools-k2-motifs':return l.searchMotifs(query(b,nativeK2Routes[name]));
   case 'tools-k2-characters':return l.searchCharacters(query(b,nativeK2Routes[name]));
   case 'tools-k2-outfits':return l.searchOutfits(query(b,nativeK2Routes[name]));
   case 'tools-k2-motif':case 'tools-k2-character':{if(!id(b.id))fail(400,'需要明确图鉴条目。');const row=name==='tools-k2-motif'?l.getMotif(b.id):l.getCharacter(b.id);if(!row)fail(404,'本地没有这个条目。');return row;}
   case 'tools-k2-thumb':{
    if(!id(b.id)||!['motif','char'].includes(b.kind))fail(400,'缩略图选择无效。');
    const row=b.kind==='motif'?l.getMotif(b.id):l.getCharacter(b.id);if(!row)fail(404,'本地没有这个条目。');
    const thumb=l.thumbFile(b.kind,row.id);if(!thumb)return null;const folder=path.join(dir,'thumbs',b.kind==='motif'?'motifs':'anima');
    if(!same(path.dirname(thumb.file),folder)||path.extname(thumb.file).toLowerCase()!=='.webp')fail(409,'原位缩略图格式无效。');
    const data=bytes(thumb.file,4*1024**2);if(!data||data.length<12||data.toString('ascii',0,4)!=='RIFF'||data.toString('ascii',8,12)!=='WEBP')fail(422,'原位缩略图不是 WebP。');return {type:'image/webp',base64:data.toString('base64')};
   }
   case 'tools-k2-assemble':{
    const v=normalizeK2Selection(b.selection);if(!v?.motifId||!safe(b.description,12000)||!['full','editorial','compact'].includes(b.density))fail(400,'请选择母题、画面及篇幅。');
    resolve(v,b.description);try{return l.assembleK2Prompt({motifId:v.motifId,characterIds:v.characterIds,customCharacters:extraArchive,outfitId:v.outfitId,customText:b.description,aspect:v.aspect,density:b.density});}catch{fail(422,'原位母题缺少可装配的长文资料，原草稿保留。');}
   }
  }fail(404,'母题功能不存在。');
 }
 return {dispatch,resolve};
}
