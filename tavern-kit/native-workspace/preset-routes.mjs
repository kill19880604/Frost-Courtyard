// Presets are persisted by canonical Bridge WorkspaceStore; old Web session overrides
// remain in the original settings file with the same account/browser CAS protocol.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {withSessionLock,expectSnapshot} from '../core/session-repository.mjs';
import {assertNativeWebGroup} from './group-boundary.mjs';
import {readNativePresets,presetWorkspaceFile,publicPreset,resolveNativePresetSettings,nativePresetAccountDefaults,nativePresetSessionKey} from './preset-config.mjs';
import {DRAWING_ENGINES} from '../../extensions/courtyard-workspace/drawing-catalog.js';import {DRAWING_MOTIFS} from '../../extensions/courtyard-workspace/drawing-motifs.js';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-preset-route'});};
const own=(o,k)=>Object.hasOwn(o,k),object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const sha=b=>createHash('sha256').update(b).digest('hex'),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
export const nativePresetRoutes=Object.freeze({
 'presets-options':[],'presets-list':[],'presets-save':['preset','revision','confirmReplaceDefault'],'presets-delete':['id','revision'],
 'presets-effective':['roleId','historyId','groupId','groupRevision','turnPresetId'],'presets-capture':['roleId','historyId','revision'],
 'presets-apply':['roleId','historyId','revision','settingsRevision','presetRevision','presetId','operationId'],
 'presets-clear-session':['roleId','historyId','revision','settingsRevision','operationId']
});
function snapshot(file){
 const st=fs.lstatSync(file,{throwIfNoEntry:false});if(!st?.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>16*1024*1024)throw fail(403,'原账号设置不可核验。');
 const raw=fs.readFileSync(file);let data;try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw).replace(/^\uFEFF/,''),(_,v)=>{if(typeof v==='number'&&(!Number.isFinite(v)||Number.isInteger(v)&&!Number.isSafeInteger(v)))throw Error();return v;});}catch{throw fail(422,'原设置数据结构未知，未修改。');}
 if(!object(data))throw fail(422,'原设置数据无效。');return {data,raw,revision:sha(raw)};
}
function writeSettings(file,s){
 const bom=s.raw.subarray(0,3).equals(Buffer.from([239,187,191])),bytes=Buffer.from((bom?'\uFEFF':'')+JSON.stringify(s.data,null,4)+'\n'),tmp=path.join(path.dirname(file),'.frost-preset-'+randomUUID()+'.tmp');
 let fd;try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;if(snapshot(file).revision!==s.revision)throw fail(409,'原设置发生变化，未覆盖。');fs.renameSync(tmp,file);}finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
 return sha(bytes);
}
export function createNativePresetRoutes({paths,settingsFile,historyFile,presetLink,voiceProfileLink,catalog}){
 const ws=presetWorkspaceFile(paths.storageRoot),account='default-user';
 function context(b){
  if(typeof b.roleId!=='string'||typeof b.historyId!=='string'||!b.historyId.endsWith('.jsonl'))throw fail(400,'请明确当前原会话。');
  if(b.groupId!==undefined){const g=assertNativeWebGroup(paths.webDataDir,{groupId:b.groupId,groupRevision:b.groupRevision,conversationId:b.historyId.slice(0,-6),roleId:b.roleId});return {file:g.file,scope:{channel:'web',accountId:account,roleId:b.roleId,actorId:'group:'+b.groupId,conversationId:g.conversationId},g};}
  if(b.groupRevision!==undefined)throw fail(400,'非群会话不能包含群版本。');
  return {file:historyFile(b.roleId,b.historyId),scope:{channel:'web',accountId:account,roleId:b.roleId,actorId:b.roleId,conversationId:b.historyId.slice(0,-6)}};
 }
 function displayPreset(p){try{return publicPreset(p);}catch{return {id:p.id,name:p.name||'旧预设',character:p.character,isCharacterDefault:p.isCharacterDefault===true,unsupported:true};}}
 function effective(b,s,scope,turnPresetId=b.turnPresetId,{allowRecovery=false}={}){
  const stored=readNativePresets(ws,scope.roleId),sessionKey=nativePresetSessionKey(scope),list=stored.presets.filter(p=>p.character===scope.roleId),common={settingsRevision:s.revision,roleRevision:stored.revision,presets:list.map(displayPreset),sessionKey,sessionApplied:sessionKey?!!s.data.extension_settings?.courtyardWorkspace?.sessionOverrides?.[sessionKey]:false};
  try{const r=resolveNativePresetSettings({settings:s.data,presets:stored.presets,scope,turnPresetId});return {...common,defaultPresetId:r.defaultPresetId,config:r.config,provenance:r.provenance};}
  catch(e){if(!allowRecovery||turnPresetId!==undefined||e.status!==422)throw e;return {...common,config:null,provenance:{},unavailableReason:e.message,defaultPresetId:list.find(p=>p.isCharacterDefault===true)?.id??null};}
 }
 return async(name,b)=>{
  if(name==='presets-options')return {defaults:nativePresetAccountDefaults(snapshot(settingsFile()).data),roles:catalog(),drawingEngines:Object.entries(DRAWING_ENGINES).map(([id,x])=>({id,label:x.label})),drawingMotifs:DRAWING_MOTIFS.map(x=>({id:x.id,label:x.label}))};
  if(name==='presets-list'||name==='presets-save'||name==='presets-delete'){
   const op=name.slice('presets-'.length);if(!presetLink){if(op!=='list')throw fail(503,'未连接本轮唯一预设写者。');const s=readNativePresets(ws),roles=new Set(catalog().map(x=>x.id));return {revision:s.revision,presets:s.presets.map(p=>({...displayPreset(p),roleUnavailable:!roles.has(p.character)})),readonly:true};}
   const fields=nativePresetRoutes[name];return presetLink.request(op,Object.fromEntries(fields.filter(k=>b[k]!==undefined).map(k=>[k,b[k]])));
  }
  const here=context(b),file=settingsFile();
  if(name==='presets-capture'){if(here.g||!hex(b.revision))throw fail(400,'保存当前组合需要明确的角色单聊版本。');expectSnapshot(here.file,b.revision);const s=snapshot(file),result=effective(b,s,here.scope,undefined);expectSnapshot(here.file,b.revision);if(snapshot(file).revision!==s.revision)throw fail(409,'读取时账号配置发生变化，请重新捕获。');return {roleId:b.roleId,historyId:b.historyId,historyRevision:b.revision,config:result.config,settingsRevision:s.revision,roleRevision:result.roleRevision};}
  if(name==='presets-effective'){if(here.g)here.g.assertCurrent();return effective(b,snapshot(file),here.scope,b.turnPresetId,{allowRecovery:true});}
  if(!['presets-apply','presets-clear-session'].includes(name)||here.g||!hex(b.revision)||!hex(b.settingsRevision)||!uuid(b.operationId))throw fail(422,'原旧会话覆盖仅用于明确的网页角色单聊，缺完整原位版本。');
  const saved=withSessionLock(file,()=>{
    expectSnapshot(here.file,b.revision);const s=snapshot(file);if(s.revision!==b.settingsRevision)throw fail(409,'原账号设置已更新，未应用旧组合。');
    const result=name==='presets-apply'?effective(b,s,here.scope,b.presetId):{sessionKey:nativePresetSessionKey(here.scope)};
    if(name==='presets-apply'&&(typeof b.presetId!=='string'||!hex(b.presetRevision)||b.presetRevision!==result.roleRevision))throw fail(409,'选中的组合或其原角色版本已改变。');
    const d=s.data;d.extension_settings??={};if(!object(d.extension_settings))throw fail(422,'原扩展设置格式未知。');d.extension_settings.courtyardWorkspace??={};const cw=d.extension_settings.courtyardWorkspace;if(!object(cw))throw fail(422,'原工作区设置格式未知。');cw.sessionOverrides??={};if(!object(cw.sessionOverrides))throw fail(422,'原会话覆盖格式未知。');
    if(name==='presets-apply')cw.sessionOverrides[result.sessionKey]={...cw.sessionOverrides[result.sessionKey],...result.config};else delete cw.sessionOverrides[result.sessionKey];
    expectSnapshot(here.file,b.revision);const revision=writeSettings(file,s);return {ok:true,revision,sessionKey:result.sessionKey,config:result.config,...(name==='presets-apply'?{desiredVoiceProfileId:result.config.voiceProfileId||''}:{})};
  });
  if(saved.desiredVoiceProfileId){
    if(!voiceProfileLink)return {...saved,voicePending:true,voiceApplied:false};
    try{const v=await voiceProfileLink.request('activate',{id:saved.desiredVoiceProfileId,allowOffline:true});return {...saved,voicePending:v.pending===true||v.appliedId!==saved.desiredVoiceProfileId,voiceApplied:v.appliedId===saved.desiredVoiceProfileId};}
    catch{return {...saved,voicePending:true,voiceApplied:false};}
  }
  return saved;
 };
}
