// The original workbench's account drawing fields. Native drafts store
// recipe and these small cross-engine preferences together under one CAS.
// The old profile is only read; migration runs on an isolated clone.
import {DRAWING_ENGINES,ALLOWED_SAMPLERS,ALLOWED_SCHEDULERS} from './drawing-catalog.js';
import {migrateDrawingSettings} from './drawing-migration.js';
const own=(o,k)=>Object.hasOwn(o,k),object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v),text=(v,n)=>typeof v==='string'&&v.length<=n&&!v.includes('\0');
export const nativeImageDefaults=()=>({engine:'mossyume',width:832,height:1216,prompt:'',seed:0});
export const defaultDrawingPreferences=()=>({negativeByEngine:{},anima2bDevice:'cpu'});
// Old Frost leaves the seed field blank until an explicit generation. A
// numeric zero in a persisted native recipe is a schema-safe placeholder
// only when randomSeed=true; each emitted result still records its actual seed.
export function drawingSeedForRequest(raw,{generate=false,randomUint32=()=>{const b=new Uint32Array(1);globalThis.crypto.getRandomValues(b);return b[0];}}={}){
 if(raw===undefined||raw===null||String(raw).trim()===''){if(!generate)return 0;const n=randomUint32();if(!Number.isInteger(n)||n<0||n>0xffffffff)throw Error('随机种子来源无效。');return n%2147483647+1;}
 const n=Number(raw);if(!Number.isSafeInteger(n)||n<0)throw Error('种子必须为非负整数，或留空使用随机种子。');return n;
}
const device=v=>v==='cpu'||v==='default';
export const safeDrawingAssetName=v=>text(v,180)&&v.length>0&&v.split(/[\\/]/).every(x=>x&&x!=='.'&&x!=='..'&&!/[:*?"<>|\x00-\x1f]|[. ]$/.test(x)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x));
const assetName=safeDrawingAssetName;
export function normalizeDrawingPreferences(raw,{strict=false}={}){
 const fail=()=>{throw Object.assign(Error('绘图分档负词或 Anima 2B 编码偏好格式无效。'),{status:400,code:'native-tools'});};
 if(raw==null&&!strict)return defaultDrawingPreferences();
 if(!object(raw)||Object.keys(raw).some(k=>!['negativeByEngine','anima2bDevice','randomSeed'].includes(k))&&strict){if(strict)fail();return defaultDrawingPreferences();}
 const prefs=defaultDrawingPreferences(),mapping=raw.negativeByEngine;
 if(mapping!==undefined&&!object(mapping)){if(strict)fail();}else for(const [k,v]of Object.entries(mapping||{})){
  if(!own(DRAWING_ENGINES,k)||!text(v,4000)){if(strict)fail();continue;}
  if(v!==DRAWING_ENGINES[k].negativePrompt)prefs.negativeByEngine[k]=v;
 }
 if(raw.anima2bDevice!==undefined){if(!device(raw.anima2bDevice)){if(strict)fail();}else prefs.anima2bDevice=raw.anima2bDevice;}
 if(raw.randomSeed!==undefined){if(typeof raw.randomSeed!=='boolean'){if(strict)fail();}else if(raw.randomSeed)prefs.randomSeed=true;}
 return prefs;
}
export function drawingPreferencesForRecipe(raw,recipe){
 const prefs=normalizeDrawingPreferences(raw),spec=DRAWING_ENGINES[recipe?.engine];
 if(!spec)return prefs;
 if(own(recipe,'negativePrompt')&&text(recipe.negativePrompt,4000)&&recipe.negativePrompt!==spec.negativePrompt)prefs.negativeByEngine[recipe.engine]=recipe.negativePrompt;
 else delete prefs.negativeByEngine[recipe.engine];
 if(spec.family==='anima'&&device(recipe.device))prefs.anima2bDevice=recipe.device;
 return prefs;
}
export function drawingNegativeFor(engine,prefs){
 const spec=DRAWING_ENGINES[engine];if(!spec)throw Error('未知绘图档位。');
 return own(prefs?.negativeByEngine||{},engine)?{text:prefs.negativeByEngine[engine],explicit:true}:{text:spec.negativePrompt,explicit:false};
}
export function legacyDrawingState(settings){
 const raw=settings?.extension_settings?.courtyardDrawing;
 if(!object(raw)||Object.keys(raw).length===0)return {recipe:nativeImageDefaults(),preferences:{...defaultDrawingPreferences(),randomSeed:true},origin:'native-default',warnings:[]};
 // The original migration only touches the cloned legacy object, never the
 // authenticated settings.json itself or an already saved native draft.
 const legacy=structuredClone(raw);migrateDrawingSettings(legacy,DRAWING_ENGINES);
 const engine=own(DRAWING_ENGINES,legacy.engine)?legacy.engine:'mossyume',spec=DRAWING_ENGINES[engine],warnings=[];
 const recipe={engine,width:832,height:1216,prompt:'',seed:0};
 const num=(k,min,max,{integer=false,multiple=1}={})=>{const v=legacy[k];if(v===undefined||v===null||v==='')return;if(typeof v!=='number'&&typeof v!=='string'){warnings.push(k);return;}const n=Number(v);if(Number.isFinite(n)&&n>=min&&n<=max&&(!integer||Number.isSafeInteger(n))&&(multiple===1||n%multiple===0))recipe[k]=n;else warnings.push(k);};
 num('width',512,2048,{integer:true,multiple:16});num('height',512,2048,{integer:true,multiple:16});
 if(spec.family==='anima'&&recipe.width*recipe.height>1572864){recipe.width=832;recipe.height=1216;warnings.push('Anima 2B 画幅旧值');}
 num('steps',4,60,{integer:true});num('cfg',1,9);num('seed',0,Number.MAX_SAFE_INTEGER,{integer:true});
 const randomSeed=legacy.seed===undefined||legacy.seed===null||legacy.seed==='';
 num('hiresScale',1.1,1.6);num('hiresDenoise',.15,.55);num('hiresSteps',4,30,{integer:true});
 if(typeof legacy.hiresFix==='boolean')recipe.hiresFix=legacy.hiresFix;
 for(const [key,allowed]of [['sampler',ALLOWED_SAMPLERS],['scheduler',ALLOWED_SCHEDULERS]])if(allowed.includes(legacy[key]))recipe[key]=legacy[key];
 if(text(legacy.negativePrompt,4000))recipe.negativePrompt=legacy.negativePrompt;
 for(const k of ['model','encoder','vae'])if(legacy[k]!==undefined&&legacy[k]!==''){if(assetName(legacy[k]))recipe[k]=legacy[k];else warnings.push(k);}
 // In fixed encoder/VAE modes these original authored files were never sent.
 if(spec.family==='anima'){delete recipe.encoder;delete recipe.vae;if(device(legacy.anima2bDevice??legacy.device))recipe.device=legacy.anima2bDevice??legacy.device;}
 else if(spec.family==='anima-3.8b'){delete recipe.vae;recipe.device='default';}else if(device(legacy.device))recipe.device=legacy.device;
 const oldLoras=Array.isArray(legacy.loras)?legacy.loras:typeof legacy.lora==='string'&&legacy.lora?[{name:legacy.lora,strength:Number(legacy.strength)||.8,trigger:''}]:[];
 if(oldLoras.length){const names=new Set(),values=[];for(const l of oldLoras.slice(0,3)){const n=typeof l?.name==='string'?l.name.replaceAll('\\','/'):'',strength=Number(l?.strength);if(!assetName(n)||!/\.safetensors$/i.test(n)||!Number.isFinite(strength)||strength<0||strength>2||names.has(n.toLowerCase())||l.trigger!==undefined&&!text(l.trigger,200)){warnings.push('旧LoRA选择');continue;}names.add(n.toLowerCase());values.push({name:n,strength,trigger:l.trigger||''});}if(values.length)recipe.loras=values;}
 const prefs=normalizeDrawingPreferences({negativeByEngine:legacy.negativeByEngine,anima2bDevice:legacy.anima2bDevice,randomSeed});
 if(!own(recipe,'negativePrompt')&&own(prefs.negativeByEngine,engine))recipe.negativePrompt=prefs.negativeByEngine[engine];
 return {recipe,preferences:drawingPreferencesForRecipe(prefs,recipe),origin:'legacy-account-read-only',warnings};
}
