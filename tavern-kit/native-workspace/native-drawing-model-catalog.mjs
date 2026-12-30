// Read-only managed model inventory for the original drawing selectors.
// Never read model payloads, query an engine, download or wake any process.
import fs from 'node:fs';import path from 'node:path';
import {SHARED_ASSETS} from '../core/model-registry.mjs';
import {DRAWING_ENGINES,compatibleMossModel,compatibleMossEncoder,compatibleMossVae,compatibleAnima38BModel,compatibleAnima38BEncoder,compatibleAnimaModel,compatibleKrea2Model,krea2Variant,compatibleKrea2Encoder,compatibleKrea2Vae,ANIMA_ENCODER,ANIMA_VAE} from '../drawing/workflow.mjs';
const categoryKeys=Object.freeze({model:'diffusion_models',encoder:'text_encoders',vae:'vae'}),limit=4800;
const safePiece=n=>n.length>0&&n.length<=180&&n!=='.'&&n!=='..'&&!/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(n)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(n);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const known=new Map(Object.values(SHARED_ASSETS).map(a=>[a.relativePath.toLowerCase(),a.label]));
const empty=()=>Object.fromEntries(Object.keys(DRAWING_ENGINES).map(e=>[e,{model:[],encoder:[],vae:[]}]));
export const nativeDrawingModelCatalogRoutes=Object.freeze({'tools-drawing-model-catalog':[]});
export function readNativeDrawingModelCatalog(paths){
 const unavailable=reason=>({available:false,partial:false,engines:empty(),reason,source:'managed-filenames-only',engineStarted:false});
 if(paths?.managed!==true||typeof paths.storageRoot!=='string'||!path.isAbsolute(paths.storageRoot))return unavailable('尚未确认本机受管模型目录。');
 const root=path.resolve(paths.storageRoot),models=path.join(root,'Models'),image=path.join(models,'Image');
 if(paths.comfyModelsDir!==undefined&&(typeof paths.comfyModelsDir!=='string'||!same(path.resolve(paths.comfyModelsDir),image)))return unavailable('模型目录不属于当前已管理位置。');
 const dir=p=>{try{const s=fs.lstatSync(p,{throwIfNoEntry:false});return !s?'missing':s.isDirectory()&&!s.isSymbolicLink()&&same(fs.realpathSync.native(p),p)?'ordinary':'unsafe';}catch{return 'unsafe';}};
 for(const p of [root,models,image]){const v=dir(p);if(v!=='ordinary')return unavailable(v==='missing'?'本机暂未安装该模型目录；未创建目录。':'本机模型目录不是已核验的普通原位位置；未读取。');}
 const found={model:[],encoder:[],vae:[]};let errors=0,entries=0;const seen=new Set();
 function visit(p,rel,type,depth){
  if(depth>5||entries>=limit||dir(p)!=='ordinary'){errors++;return;}
  let rows;try{rows=fs.readdirSync(p,{withFileTypes:true});}catch{errors++;return;}
  for(const row of rows){
   if(++entries>limit){errors++;break;}if(!safePiece(row.name)){errors++;continue;}
   const name=rel?rel+'/'+row.name:row.name,f=path.join(p,row.name);if(name.length>180){errors++;continue;}
   if(row.isDirectory()){visit(f,name,type,depth+1);continue;}
   if(!row.isFile()||row.isSymbolicLink()){errors++;continue;}
   if(!/\.safetensors$/i.test(row.name))continue;
   try{const s=fs.lstatSync(f);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||!same(fs.realpathSync.native(f),f)){errors++;continue;}
    const k=type+'/'+name.toLowerCase();if(seen.has(k)){errors++;continue;}seen.add(k);
    const label=known.get(categoryKeys[type]+'/'+name.toLowerCase()),registered=Boolean(label);
    found[type].push({name,registered,label:label||name});
   }catch{errors++;}
  }
 }
 for(const [k,category]of Object.entries(categoryKeys)){const p=path.join(image,category),v=dir(p);if(v==='ordinary')visit(p,'',k,0);else if(v==='unsafe')errors++;}
 for(const a of Object.values(found))a.sort((l,r)=>l.name.localeCompare(r.name,'en'));
 const filter=(type,fn)=>found[type].filter(x=>fn(x.name));
 const engines=empty();for(const [id,spec]of Object.entries(DRAWING_ENGINES)){
  const out=engines[id],family=spec.family;
  if(family==='moss'){out.model=filter('model',compatibleMossModel);out.encoder=filter('encoder',compatibleMossEncoder);out.vae=filter('vae',compatibleMossVae);}
  else if(family==='anima-3.8b'){out.model=filter('model',compatibleAnima38BModel);out.encoder=filter('encoder',compatibleAnima38BEncoder);out.vae=filter('vae',n=>n.toLowerCase()===ANIMA_VAE.toLowerCase());}
  else if(family==='anima'){out.model=filter('model',compatibleAnimaModel);out.encoder=filter('encoder',n=>n.toLowerCase()===ANIMA_ENCODER.toLowerCase());out.vae=filter('vae',n=>n.toLowerCase()===ANIMA_VAE.toLowerCase());}
  else{out.model=filter('model',n=>compatibleKrea2Model(n)&&(!krea2Variant(n)||krea2Variant(n)===id)).map(x=>({...x,variant:krea2Variant(x.name)||'unclassified'}));out.encoder=filter('encoder',compatibleKrea2Encoder);out.vae=filter('vae',compatibleKrea2Vae);}
 }
 return {available:true,partial:errors>0,errorCount:errors,engines,source:'managed-filenames-only',engineStarted:false,reason:errors?'原位文件名目录部分无法核对，已保存选择保留；未读取权重。':'已核对原位普通模型文件名和兼容类别；不代表权重内容、引擎或真实 GPU 已通过验收。'};
}
