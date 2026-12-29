// Read-only native Web LoRA catalog. The host supplies its managed storage contract;
// no path, architecture override, download or process command is accepted from a caller.
import fs from 'node:fs';
import path from 'node:path';
import {DRAWING_ENGINES} from './workflow.mjs';
import {readSafetensorsHeader,detectLoraFamily,extractLoraTriggers} from './loras.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-lora-catalog'});};
const same=(a,b)=>path.relative(path.resolve(a),path.resolve(b))==='';
const safePart=s=>typeof s==='string'&&s.length>0&&s.length<=180&&!/[\\/:*?"<>|\x00-\x1f]/.test(s)&&!s.startsWith('.')&&!/[. ]$/.test(s)&&!(/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i).test(s);
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink].join(':');
const ordinary=(p,dir)=>{const s=fs.lstatSync(p,{bigint:true});if(s.isSymbolicLink()||!same(p,fs.realpathSync.native(p))||!(dir?s.isDirectory():s.isFile()&&s.nlink===1n))fail(409,'LoRA 资料含联接或非普通文件。');return s;};
function scope(paths,synthetic){
 if(paths?.managed!==true||!path.isAbsolute(paths.storageRoot||'')||!same(paths.lorasDir||'',path.join(paths.storageRoot,'Models','LoRA'))||
   paths.managedProfile!==(synthetic?'synthetic':'production'))fail(403,'LoRA 目录必须属于当前认证的受管窗体。');
 const base=path.resolve(paths.storageRoot);ordinary(base,true);
 const marker=path.join(base,'.frost-b-synthetic'),st=fs.lstatSync(marker,{throwIfNoEntry:false});
 if(synthetic){
   if(!st||ordinary(marker,false).size!==20n||fs.readFileSync(marker,'utf8')!=='FROST_SYNTHETIC_B_V2')fail(403,'合成 LoRA 缺少本账号独立资料标记。');
 }else if(st)fail(403,'正式窗口不得采用合成模型目录。');
 const models=path.join(base,'Models'),root=path.join(models,'LoRA');
 if(!fs.existsSync(models))return {root,exists:false};ordinary(models,true);
 if(!fs.existsSync(root))return {root,exists:false};ordinary(root,true);return {root,exists:true};
}
function parts(name){
 if(typeof name!=='string'||name.length>180||name!==name.trim()||name.includes('\0')||!/[.]safetensors$/i.test(name))fail(400,'LoRA 必须是本目录的相对 .safetensors 名称。');
 const p=name.split(/[\\/]/);if(!p.length||p.length>7||p.some(x=>!safePart(x)))fail(400,'LoRA 路径不合法。');return p;
}
function compatibility(rel,h){
 const folded=rel.toLowerCase().replaceAll('\\','/'),top=folded.split('/')[0];
 const folder=top==='moss'?'moss':top==='krea2'?'krea2':/^anima[-_.]?3[._]?8b$/i.test(top)?'anima-3.8b':top==='anima'?'anima':'unknown';
 const meta=[h.metadata?.ss_base_model_version,h.metadata?.ss_sd_model_name,h.metadata?.['modelspec.architecture'],h.metadata?.['modelspec.title']].filter(x=>typeof x==='string').join(' ');
 const headerBase=detectLoraFamily('',h,null);
 const marker38=/\banima[-_. ]*3[._]?8b\b/i.test(meta),marker2=/\banima[-_. ]*2b\b/i.test(meta);
 const fname=folded.split('/').at(-1);
 const file38=/\banima[-_. ]*3[._]?8b\b/i.test(fname);
 if(marker38&&marker2)return {family:'unknown',compatibleEngines:[],familySource:'conflict'};
 const header=headerBase==='anima'&&marker38?'anima-3.8b':headerBase;
 const group=f=>f.startsWith('anima')?'anima':f;
 if(folder!=='unknown'&&header!=='unknown'&&group(folder)!==group(header))return {family:'unknown',compatibleEngines:[],familySource:'conflict'};
 let family=header!=='unknown'?header:folder;
 if(group(family)==='anima'){
    if(marker2&&(folder==='anima-3.8b'||file38))return {family:'unknown',compatibleEngines:[],familySource:'conflict'};
    if(marker38||folder==='anima-3.8b'||file38)family='anima-3.8b';
 }
 const compatibleEngines=Object.entries(DRAWING_ENGINES).filter(([,s])=>s.family===family).map(([id])=>id);
 return {family,compatibleEngines,familySource:header==='unknown'?'folder':'header'};
}
function inspect(root,p){
 const rel=p.join('/'),engineName=p.join(path.sep);let f=root;for(let i=0;i<p.length;i++){f=path.join(f,p[i]);ordinary(f,i!==p.length-1);}
 const before=ordinary(f,false),h=readSafetensorsHeader(f,{verifyData:true,expectedFileIdentity:stamp(before)}),after=ordinary(f,false);
 if(stamp(before)!==stamp(after))fail(409,'LoRA 文件扫描过程中变化，请刷新。');
 if(!h)fail(422,'不是完整可验证的数据权重，未列为可用模型。');
 const family=compatibility(rel,h),triggers=extractLoraTriggers(h,null,rel).split(',').map(x=>x.trim()).filter(Boolean).slice(0,4);
 return {name:rel,key:rel,engineName,label:path.basename(p.at(-1),'.safetensors'),...family,triggers,bytes:Number(before.size)};
}
export function createNativeLoraCatalog({paths,synthetic}){
 return Object.freeze({
  list(){
   const {root,exists}=scope(paths,synthetic);const items=[],errors=[];if(!exists)return {items,errors,errorCount:0,partial:false};
   let seen=0,limited=false,budget=0,errorCount=0;
   const note=(name,reason)=>{errorCount++;if(errors.length<100)errors.push({name,reason});else limited=true;};
   function walk(dir,pre){
    let children;try{children=fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'));}catch{note(pre.join('/'),'目录暂不可读');return;}
    for(const d of children){
     if(++seen>5000||items.length>=500||budget>96*1024*1024){limited=true;return;}
     if(!safePart(d.name)){limited=true;continue;}
     const part=[...pre,d.name],f=path.join(dir,d.name);if(part.join('/').length>180){limited=true;continue;}
     if(d.isSymbolicLink()){note(part.join('/'),'目录联接或外部链接未读取');continue;}
     if(d.isDirectory()){if(part.length>=7){limited=true;continue;}try{ordinary(f,true);walk(f,part);}catch{note(part.join('/'),'目录不是原位普通路径');}continue;}
     if(!d.isFile()||!/[.]safetensors$/i.test(d.name))continue;
     try{
      const s=ordinary(f,false),fd=fs.openSync(f,'r');let len=0;
      try{if(stamp(s)!==stamp(fs.fstatSync(fd,{bigint:true})))throw Error('changed');const hdr=Buffer.alloc(8);if(fs.readSync(fd,hdr,0,8,0)===8)len=Number(hdr.readBigUInt64LE());}finally{fs.closeSync(fd);}
      if(!Number.isSafeInteger(len)||len<2||len>4*1024*1024||s.size<BigInt(8+len))throw Error('header');
      budget+=len;items.push(inspect(root,part));
     }catch{note(part.join('/'),'原件缺失、结构异常或不是原位普通文件');}
    }
   }
   walk(root,[]);return {items,errors,errorCount,partial:limited||errorCount>0};
  },
  select(engine,rows){
   if(!Object.hasOwn(DRAWING_ENGINES,engine)||!Array.isArray(rows)||rows.length>3)fail(400,'单次最多选择三个适配当前引擎的 LoRA。');
   if(!rows.length)return [];
   const {root,exists}=scope(paths,synthetic);if(!exists)fail(409,'本账号没有 LoRA 权重目录。');
   const seen=new Set();return rows.map(r=>{
    if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).some(k=>!['name','strength','trigger'].includes(k))||typeof r.strength!=='number'||!Number.isFinite(r.strength)||r.strength<0||r.strength>2||
       r.trigger!==undefined&&(typeof r.trigger!=='string'||r.trigger.length>200||r.trigger.includes('\0')))fail(400,'LoRA 选择、强度或触发词无效。');
    const p=parts(r.name),row=inspect(root,p);
    if(row.name!==r.name||seen.has(row.name.toLowerCase())||!row.compatibleEngines.includes(engine))fail(409,'LoRA 未列入当前固定模型目录、重复或与选定引擎不兼容。');
    seen.add(row.name.toLowerCase());return {name:row.engineName,strength:r.strength,trigger:r.trigger||''};
   });
  }
 });
}

