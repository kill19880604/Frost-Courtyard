// Native, account-bound settings contract. Never read credentials or a browser profile.
// Connection metadata changes here select a model for a later turn; no network/engine calls on save.
import fs from 'node:fs';import path from 'node:path';import {randomUUID,createHash} from 'node:crypto';
import {withSessionLock} from '../core/session-repository.mjs';
import {portraitProvider} from '../../extensions/courtyard-workspace/model-catalog.js';
import {firstRunLanguages,nativeLocalePreference} from './native-first-run.mjs';
import {readNativeAppearance,mergeNativeAppearance} from '../../extensions/courtyard-workspace/native-workspace/native-appearance.js';
export const nativeSettingsRoutes=Object.freeze({'settings-read':[],'settings-save':['revision','section','patch']});
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v),own=(v,k)=>Object.hasOwn(v,k);
const effortNames=['auto','none','minimal','low','medium','high','xhigh','max','ultra'];
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:status===409?'settings-changed':'native-settings'});};
const sha=x=>createHash('sha256').update(x).digest('hex');
const okModel=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_+.@:/-]{0,127}$/.test(v)&&!v.includes('://')&&!v.includes('..')&&!['constructor','prototype','__proto__'].includes(v);
const safeObject=(o,k)=>{if(!own(o,k))o[k]={};if(!obj(o[k]))fail(422,'已有配置格式不能安全合并，原件未改。');return o[k];};
const check=(v,min,max,whole=false)=>typeof v==='number'&&Number.isFinite(v)&&(!whole||Number.isSafeInteger(v))&&v>=min&&v<=max;
const small=(s,max)=>typeof s==='string'&&s.length<=max&&!s.includes('\0');
function template(v){
 if(!small(v,16384))return false;
 // The frozen named outlet selects only a text bucket by its exact trimmed name.
 // No other macro, replacement script or conditional syntax is admitted here.
 const stripped=v.replace(/{{outlet::([^{}\r\n]{1,1024})}}|\{\{\s*(?:character|persona|system|user|char)\s*\}\}/gi,(raw,outlet)=>outlet!==undefined&&!outlet.trim()?raw:'');
 return !/[{}]/.test(stripped);
}
function scoped(file){
 const f=path.resolve(file),st=fs.lstatSync(f,{throwIfNoEntry:false});if(path.basename(f)!=='settings.json'||!st?.isFile()||st.isSymbolicLink()||st.size>16*1024*1024||fs.realpathSync.native(f).toLowerCase()!==f.toLowerCase())fail(422,'当前账号没有可正常读取的设置文件。');
 const b=fs.readFileSync(f);let d;try{d=JSON.parse(b.toString('utf8').replace(/^\ufeff/,''),(k,v)=>{if(typeof v==='number'&&(!Number.isFinite(v)||Number.isInteger(v)&&!Number.isSafeInteger(v)))throw Error();return v;});}catch{fail(422,'设置中有不支持的数据，原件未动。');}
 if(!obj(d))fail(422,'设置不是对象。');return {d,r:sha(b),bom:b.subarray(0,3).equals(Buffer.from([239,187,191]))};
}
export function readNativeSelection(s){
 const o=obj(s?.oai_settings)?s.oai_settings:{},cw=s?.extension_settings?.courtyardWorkspace||{};
 const agy=okModel(cw.agyModel)?cw.agyModel:null,work=cw.nativeProviderSource==='work'||o.chat_completion_source==='work',source=work?'work':agy?'agy':typeof o.chat_completion_source==='string'?o.chat_completion_source:'';
 const selected=source==='work'?o.work_model:agy||(source==='custom'?o.custom_model:source==='deepseek'?o.deepseek_model:null);
 const modelId=okModel(selected)?selected:'',r=cw.reasoningByModel?.[modelId]??o.reasoning_effort,effort=effortNames.includes(r)?r:'auto';
 const savedSelections=Object.fromEntries(Object.entries({work:o.work_model,custom:o.custom_model,deepseek:o.deepseek_model,agy:agy||cw.lastAgyModel}).filter(([,v])=>okModel(v)));
 const savedEfforts=Object.fromEntries(Object.entries(obj(cw.reasoningByModel)?cw.reasoningByModel:{}).filter(([k,v])=>okModel(k)&&effortNames.includes(v)).slice(0,200));
 const n=o.openai_max_context,m=o.openai_max_tokens,context=check(n,65,2e6,true)?n:null,output=check(m,1,2e6-64,true)?m:null;
 const temper=check(o.temp_openai,0,2)?o.temp_openai:null,topP=check(o.top_p_openai,0,1)?o.top_p_openai:null;
 const sys=typeof o.main_prompt==='string'?o.main_prompt:'',example=typeof o.new_example_chat_prompt==='string'?o.new_example_chat_prompt:'';
 const configured=cw.nativeTurnTools,mode=v=>['off','preview','quality'].includes(v)?v:'off';
 const tools={webSearch:configured?.webSearch===true,imageMode:mode(configured?.imageMode),voiceMode:mode(configured?.voiceMode)};
 const oldImage=s?.extension_settings?.sd?.comfy_workflow,chatImageMode=['preview','quality'].includes(cw.nativeChatImageMode)?cw.nativeChatImageMode:oldImage==='anima-preview.json'?'preview':oldImage==='anima-quality.json'?'quality':tools.imageMode==='off'?null:tools.imageMode;
 const fmt=cw.nativeFormattingV1;
 const systemTemplate=typeof fmt?.systemTemplate==='string'&&fmt.systemTemplate!==''?fmt.systemTemplate:null;
 return {source,modelId,effort,savedSelections,savedEfforts,context,output,tokenBudget:context!==null&&output!==null&&context-output>=64?context-output:null,
  systemPrompt:sys,systemTemplate,exampleSeparator:example,temperature:temper,topP,tools,chatImageMode,
  params:source==='deepseek'?{...(output!==null?{max_tokens:output}:{}),...(temper!==null?{temperature:temper}:{}),...(topP!==null?{top_p:topP}:{})}:{},
  theme:portraitProvider(source,modelId),portraitMotion:cw.portraitMotion===true,appearance:readNativeAppearance(s),uiLanguage:nativeLocalePreference(s)??'',uiLanguages:firstRunLanguages,supportsSampling:source==='deepseek',selectionOnly:true};
}
function saveSection(s,section,p){
 if(!obj(p))fail(400,'无有效草稿。');const permitted={connection:['source','modelId','effort'],parameters:['context','output','temperature','topP','webSearch','imageMode','voiceMode'],format:['systemPrompt','systemTemplate','exampleSeparator','portraitMotion','appearance','uiLanguage'],chatMedia:['chatImageMode'],searchToggle:['webSearch']}[section];
 if(!Array.isArray(permitted)||!Object.keys(p).length||Object.keys(p).some(k=>!permitted.includes(k)))fail(400,'不接受该设置字段。');
 if(section==='searchToggle'){if(typeof p.webSearch!=='boolean')fail(400,'联网搜索需要明确的布尔值。');const cw=safeObject(safeObject(s,'extension_settings'),'courtyardWorkspace'),tools=safeObject(cw,'nativeTurnTools');tools.webSearch=p.webSearch;return;}
 const locale=v=>{if(typeof v!=='string'||!firstRunLanguages.some(x=>x.id===v))fail(400,'选择原版兼容语言中的明确选项。');safeObject(safeObject(s,'extension_settings'),'courtyardWorkspace').nativeUiLanguage=v;};
 if(section==='format'&&Object.keys(p).every(k=>k==='appearance'||k==='uiLanguage')){if(own(p,'appearance'))mergeNativeAppearance(s,p.appearance);if(own(p,'uiLanguage'))locale(p.uiLanguage);return;}
 const o=safeObject(s,'oai_settings'),x=safeObject(s,'extension_settings'),cw=safeObject(x,'courtyardWorkspace'),current=readNativeSelection(s);
 if(section==='chatMedia'){
  if(!['preview','quality'].includes(p.chatImageMode))fail(400,'选择旧有快速或精画档位。');cw.nativeChatImageMode=p.chatImageMode;
 }else if(section==='connection'){
  if(!['work','custom','deepseek','agy'].includes(p.source)||!okModel(p.modelId)||!effortNames.includes(p.effort))fail(400,'选择连接、真实模型 ID 和明确的档位。');
  if(okModel(cw.agyModel))cw.lastAgyModel=cw.agyModel;
  if(p.source==='work'){cw.nativeProviderSource='work';cw.agyModel='';o.work_model=p.modelId;}else{delete cw.nativeProviderSource;if(p.source==='agy'){cw.agyModel=p.modelId;cw.lastAgyModel=p.modelId;}else{cw.agyModel='';o.chat_completion_source=p.source;o[p.source==='deepseek'?'deepseek_model':'custom_model']=p.modelId;}}
  const efforts=safeObject(cw,'reasoningByModel');if(current.modelId&&!own(efforts,current.modelId))efforts[current.modelId]=current.effort;efforts[p.modelId]=p.effort;o.reasoning_effort=p.effort;
 }else if(section==='parameters'){
  if(!check(p.context,65,2e6,true)||!check(p.output,1,2e6-64,true)||p.context-p.output<64)fail(400,'上下文和输出必须为整数，并为输入至少保留 64 个 token。');
  if(own(p,'temperature')||own(p,'topP')){
   if(!current.supportsSampling)fail(400,'此连接不接收手动采样参数。');
   if(own(p,'temperature')){if(!check(p.temperature,0,2))fail(400,'温度范围是 0–2。');o.temp_openai=p.temperature;}
   if(own(p,'topP')){if(!check(p.topP,0,1))fail(400,'Top P 范围是 0–1。');o.top_p_openai=p.topP;}
  }
  o.openai_max_context=p.context;o.openai_max_tokens=p.output;
  if(['webSearch','imageMode','voiceMode'].some(k=>own(p,k))){
   if(typeof p.webSearch!=='boolean'||!['off','preview','quality'].includes(p.imageMode)||!['off','preview','quality'].includes(p.voiceMode))fail(400,'工具必须是明确开启的受限搜索及预设绘图/语音档。');
   cw.nativeTurnTools={webSearch:p.webSearch,imageMode:p.imageMode,voiceMode:p.voiceMode};
  }
 }else{
  if(own(p,'systemPrompt')){if(!small(p.systemPrompt,131072))fail(400,'系统提示词太长或含非法字符。');o.main_prompt=p.systemPrompt;}
  if(own(p,'systemTemplate')){if(!template(p.systemTemplate))fail(400,'模板只支持已列出的占位符，不执行脚本或控制语句。');safeObject(cw,'nativeFormattingV1').systemTemplate=p.systemTemplate;}
  if(own(p,'exampleSeparator')){if(!small(p.exampleSeparator,2048))fail(400,'示例分隔文字无效。');o.new_example_chat_prompt=p.exampleSeparator;}
  if(own(p,'portraitMotion')){if(typeof p.portraitMotion!=='boolean')fail(400,'立绘动效需要明确的开关值。');cw.portraitMotion=p.portraitMotion;}
  if(own(p,'appearance'))mergeNativeAppearance(s,p.appearance);
  if(own(p,'uiLanguage'))locale(p.uiLanguage);
 }
}
export function createNativeSettings({settingsFile}){
 const summary=({r,d})=>({revision:r,...readNativeSelection(d)});
 return (route,b={})=>{
  if(route==='settings-read')return summary(scoped(settingsFile()));if(route!=='settings-save')fail(404,'未知设置操作。');
  if(!/^[0-9a-f]{64}$/.test(b.revision||''))fail(400,'需要已读取的设置版本。');
  const file=settingsFile();
  return withSessionLock(file,()=>{const snap=scoped(file);if(b.revision!==snap.r)fail(409,'另一窗口修改了这份设置，草稿未写入。');
   saveSection(snap.d,b.section,b.patch);
   const out=Buffer.from((snap.bom?'\ufeff':'')+JSON.stringify(snap.d,null,4)+'\n','utf8'),tmp=path.join(path.dirname(file),'.frost-settings-'+randomUUID()+'.tmp');let fd;
   try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,out);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    if(scoped(file).r!==snap.r)fail(409,'设置刚被其他程序修改，草稿未写入。');fs.renameSync(tmp,file);
   }finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
   return summary({r:sha(out),d:snap.d});});
 };
}


