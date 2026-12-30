// Native drawing controls accept only explicit, catalog-resolved local LoRA recipes.
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-lora'});};
const safe=name=>typeof name==='string'&&name.length>0&&name.length<=180&&/\.safetensors$/i.test(name)&&name.split('/').every(x=>x&&x!=='.'&&x!=='..'&&!/[\\:*?"<>|\x00-\x1f]|[. ]$/.test(x)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x));
export function normalizeNativeLoras(values=[]){
 if(!Array.isArray(values)||values.length>3)fail(400,'一次最多选择三个 LoRA。');
 const names=new Set();
 return values.map(v=>{
  if(!v||Object.keys(v).some(k=>!['name','strength','trigger'].includes(k))||!safe(v.name)||!Number.isFinite(v.strength)||v.strength<0||v.strength>2||v.trigger!==undefined&&(typeof v.trigger!=='string'||v.trigger.length>200||v.trigger.includes('\0'))||names.has(v.name.toLowerCase()))fail(400,'LoRA 名称、强度、触发词或重复项无效。');
  names.add(v.name.toLowerCase());return {name:v.name,strength:v.strength,trigger:v.trigger||''};
 });
}
export function createNativeLoraSelection(mediaLink){
 let cached=null,last=0;
 async function catalog(refresh=false){
  if(!refresh&&cached&&Date.now()-last<10000)return cached;
  if(typeof mediaLink?.loras!=='function')return {available:false,items:[],partial:false,reason:'本机 LoRA 目录后台尚未确认。'};
  try{
   const raw=await mediaLink.loras();
   if(!raw||!Array.isArray(raw.items)||raw.items.length>2000)throw Error('catalog shape');
   const names=new Set(),items=[];
   for(const r of raw.items){
    if(!safe(r.name)||r.engineName!==undefined&&(typeof r.engineName!=='string'||r.engineName.replaceAll('\\','/')!==r.name)||names.has(r.name.toLowerCase())||!Array.isArray(r.compatibleEngines)||r.compatibleEngines.some(x=>typeof x!=='string'||x.length>80))throw Error('catalog identity');
    names.add(r.name.toLowerCase());
    items.push({name:r.name,engineName:r.engineName||r.name,label:typeof r.label==='string'?r.label.slice(0,180):r.name,family:typeof r.family==='string'?r.family:'unknown',...(['character','style','concept'].includes(r.kind)?{kind:r.kind}:{}),compatibleEngines:r.compatibleEngines,triggers:Array.isArray(r.triggers)?r.triggers.filter(v=>typeof v==='string'&&v.length<=200).slice(0,16):[],defaultStrength:Number.isFinite(r.defaultStrength)&&r.defaultStrength>=0&&r.defaultStrength<=2?r.defaultStrength:.8});
   }
   cached={available:raw.available!==false,items,partial:raw.partial===true,errorCount:Number.isSafeInteger(raw.errorCount)?raw.errorCount:0,reason:typeof raw.reason==='string'?raw.reason.slice(0,300):raw.partial===true?'部分目录未读取，不会删除上次已有选择。':''};last=Date.now();return cached;
  }catch{return {available:false,items:[],partial:true,reason:'LoRA 目录暂时不可核验；原草稿选择没有改变。'};}
 }
 async function resolve(engine,values){
  const loras=normalizeNativeLoras(values);if(!loras.length)return {loras,items:[]};
  const status=await catalog(true);
  if(!status.available||loras.some(v=>!status.items.some(x=>x.name===v.name&&x.compatibleEngines.includes(engine))))fail(409,'所选 LoRA 不在当前可核验的原位兼容目录；未提交、未自动删除旧选择。');
  return {loras,items:status.items};
 }
 async function confirm(engine,values){return (await resolve(engine,values)).loras;}
 async function forEngine(engine,values){const {loras,items}=await resolve(engine,values);return loras.map(v=>({...v,name:items.find(x=>x.name===v.name).engineName}));}
 return {catalog,confirm,forEngine};
}
