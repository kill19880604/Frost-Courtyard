// Native use of the existing Frost character-configuration contract. No model or voice credentials.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {CONFIG_FIELDS,resolveCharacterConfig} from '../../extensions/courtyard-workspace/character-config.js';
import {readNativeSelection} from './native-settings.mjs';
import {DRAWING_ENGINES} from '../../extensions/courtyard-workspace/drawing-catalog.js';
import {DRAWING_MOTIFS} from '../../extensions/courtyard-workspace/drawing-motifs.js';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-preset'});};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const sha=v=>createHash('sha256').update(typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(v)).digest('hex');
const safeId=v=>typeof v==='string'&&v.length>0&&v.length<=128&&!/[\\/:*?"<>|\x00-\x1f]/.test(v)&&!/[. ]$/.test(v);
const roleId=v=>safeId(v)&&/\.png$/i.test(v);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const effortNames=['auto','none','minimal','low','medium','high','xhigh','max','ultra'];
const models=['inherit','custom','deepseek','agy','work'];
const modelId=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_+.@:/-]{0,127}$/.test(v)&&!v.includes('://')&&!v.includes('..')&&!['constructor','prototype','__proto__'].includes(v);
const range=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const mode=v=>['off','preview','quality'].includes(v);
export function presetWorkspaceFile(storageRoot){return path.join(storageRoot,'Data','Settings','Bridge','workspace.json');}
export function presetRevision(presets,role){return sha(presets.filter(x=>!role||x?.character===role));}
export function readNativePresets(file,role=null){
 const st=fs.lstatSync(file,{throwIfNoEntry:false});if(!st){return {presets:[],revision:presetRevision([],role)};}
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>64*1024*1024||!same(fs.realpathSync.native(file),path.resolve(file)))fail(403,'角色预设不在已核定原位资料。');
 const b=fs.readFileSync(file),after=fs.lstatSync(file);if(st.dev!==after.dev||st.ino!==after.ino||st.size!==after.size||st.mtimeMs!==after.mtimeMs||st.ctimeMs!==after.ctimeMs||b.length!==st.size)fail(409,'原角色预设正在变化，请重新读取。');let v;try{v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b));}catch{fail(422,'原预设索引无法解析，未覆盖。');}
 if(!object(v)||!Array.isArray(v.presets??[])||(v.presets??[]).length>40||(v.presets??[]).some(x=>!object(x)))fail(422,'原预设列表格式未知。');
 const presets=v.presets??[];return {presets,revision:presetRevision(presets,role)};
}
export function presetFields(input,{allowPartial=false}={}){
 if(!object(input))fail(400,'预设字段无效。');
 const out={};
 for(const k of CONFIG_FIELDS){const v=input[k];if(v===undefined||v===null||v===''){if(!allowPartial&&v!==undefined&&v!==null)out[k]=v;continue;}
  let ok=false;
  if(k==='source')ok=models.includes(v);else if(k==='model')ok=modelId(v);else if(k==='effort')ok=effortNames.includes(v);
  else if(k==='voiceProfileId')ok=safeId(v)&&v.length<=80;else if(k==='voiceMode'||k==='imageMode')ok=mode(v);
  else if(k==='voiceSpeed')ok=range(v,.5,2);else if(k==='drawingEngine')ok=Object.hasOwn(DRAWING_ENGINES,v);else if(k==='drawingMotif')ok=DRAWING_MOTIFS.some(x=>x.id===v);
  else if(k==='webSearch')ok=typeof v==='boolean';else if(k==='contextK')ok=range(v,8,2048);
  if(!ok)fail(422,'预设 '+k+' 的旧值不在已核范围，未猜测或更换。');out[k]=v;
 }
 return out;
}
export function publicPreset(input){
 if(!object(input)||!safeId(input.id)||!roleId(input.character)||typeof input.name!=='string'||!input.name.trim()||input.name.length>80)fail(422,'原预设编号、角色或名称不可用。');
 const fields=presetFields(input,{allowPartial:true});
 if(object(input.overrides))fields.overrides=Object.fromEntries(Object.entries(input.overrides).filter(([k,v])=>CONFIG_FIELDS.includes(k)&&typeof v==='boolean'));
 return {id:input.id,character:input.character,name:input.name,isCharacterDefault:input.isCharacterDefault===true,...fields};
}
export function nativePresetAccountDefaults(settings,base=readNativeSelection(settings)){
 const x=settings.extension_settings??{},w=x.courtyardWorkspace??{},v=x.courtyardVoice??{},d=x.courtyardDrawing??{};
 return {source:base.source,model:base.modelId,effort:base.effort,voiceProfileId:'',voiceMode:base.tools.voiceMode,voiceSpeed:range(v.speed,.5,2)?v.speed:1,imageMode:base.tools.imageMode,drawingEngine:typeof d.engine==='string'&&Object.hasOwn(DRAWING_ENGINES,d.engine)?d.engine:'',drawingMotif:DRAWING_MOTIFS.some(p=>p.id===d.motif)?d.motif:'',webSearch:base.tools.webSearch,contextK:range(w.compactionK,8,2048)?w.compactionK:256};
}
export function nativePresetSessionKey(scope){
 if(!scope||scope.channel!=='web'||!roleId(scope.roleId)||typeof scope.conversationId!=='string'||!scope.conversationId||scope.conversationId.length>240)fail(403,'预设不属于当前网页角色会话。');
 if(String(scope.actorId||'').startsWith('group:'))return ''; // original currentChatSessionKey has no group override
 if(scope.actorId!==scope.roleId)fail(403,'预设所属角色与会话身份不同。');
 return scope.roleId+'::'+scope.conversationId;
}
export function resolveNativePresetSettings({settings,presets=[],scope,turnPresetId}={}){
 if(!object(settings)||!Array.isArray(presets))fail(422,'预设配置或资料未初始化。');
 const base=readNativeSelection(settings),defaults=nativePresetAccountDefaults(settings,base),key=nativePresetSessionKey(scope);
 const own=presets.filter(p=>p.character===scope.roleId),defaultRaw=own.find(p=>p.isCharacterDefault===true)??null;
 const characterPreset=defaultRaw?publicPreset(defaultRaw):null;
 const cw=settings.extension_settings?.courtyardWorkspace??{},sessionRaw=key?cw.sessionOverrides?.[key]:undefined;
 if(sessionRaw!==undefined&&!object(sessionRaw))fail(422,'原会话预设覆盖格式未知。');
 const sessionSettings=sessionRaw?presetFields(sessionRaw,{allowPartial:true}):null;
 let turn=null;if(turnPresetId!==undefined){if(!safeId(turnPresetId))fail(400,'本次预设编号无效。');const raws=own.filter(p=>p.id===turnPresetId);if(raws.length!==1)fail(403,'本次预设不属于当前角色。');const p=publicPreset(raws[0]);turn=Object.fromEntries(CONFIG_FIELDS.filter(k=>p.overrides?.[k]!==false&&p[k]!==undefined).map(k=>[k,p[k]]));}
 const {config,provenance}=resolveCharacterConfig({appDefaults:defaults,characterPreset,sessionSettings,turnOverride:turn});
 if(!models.includes(config.source)||config.source==='inherit'||!modelId(config.model)||!effortNames.includes(config.effort)){
    // Initial account may have no model selection: existing settings reader still
    // displays the unset state without inventing a source for the next generation.
    if(!characterPreset&&!sessionSettings&&!turn)return {selection:base,config,provenance,sessionKey:key,roleRevision:presetRevision(presets,scope.roleId),defaultPresetId:null};
    fail(422,'当前角色/会话预设没有完整模型来源、模型和档位。');
 }
 const modelRank={app_default:0,character_preset:1,session:2,turn_override:3}[provenance.model],modelSource=resolveCharacterConfig({appDefaults:defaults,characterPreset:modelRank>=1?characterPreset:null,sessionSettings:modelRank>=2?sessionSettings:null,turnOverride:modelRank>=3?turn:null}).config.source;
 if(modelSource!==config.source)fail(422,'预设更改供应商却继承另一模型，未混合不同连接。');
 const tools={webSearch:config.webSearch===true,imageMode:config.imageMode,voiceMode:config.voiceMode};
 const selection={...base,source:config.source,modelId:config.model,effort:config.effort,tools,compactionThreshold:Math.min(base.tokenBudget??0,Math.round(config.contextK*1024)),
 ...(config.source==='deepseek'?{params:{...(base.output!==null?{max_tokens:base.output}:{}),...(base.temperature!==null?{temperature:base.temperature}:{}),...(base.topP!==null?{top_p:base.topP}:{})}}:{params:{}})};
 if(characterPreset||sessionSettings||turn)selection.presetConfig={voiceProfileId:config.voiceProfileId,voiceSpeed:config.voiceSpeed,drawingEngine:config.drawingEngine,drawingMotif:config.drawingMotif,contextK:config.contextK};
 else if(range(cw.compactionK,8,2048))selection.compactionThreshold=Math.min(base.tokenBudget??0,Math.round(cw.compactionK*1024));
 else delete selection.compactionThreshold;
 return {selection,config,provenance,sessionKey:key,roleRevision:presetRevision(presets,scope.roleId),defaultPresetId:characterPreset?.id??null};
}
