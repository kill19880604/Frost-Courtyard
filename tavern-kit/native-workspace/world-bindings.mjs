// Existing ST global / persona / chat worldbook binding contract, native account-scoped CAS.
// world-info.js (getWorldInfoSettings/setWorldInfoSettings/assignLorebookToChat) and
// personas.js onPersonaLoreButtonClick: use original fields, not a new binding database.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {withSessionLock} from '../core/session-repository.mjs';
import {createWorldbookRepository} from '../core/worldbook-repository.mjs';
import {readRoleAuxBindings,withRoleAuxWorldLock} from '../core/role-world-bindings.mjs';
import {nativeChatWorldBinding} from './session-writes.mjs';
const own=(o,k)=>Object.hasOwn(o,k),object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-world-binding'});};
const check=(v,status,msg)=>{if(!v)fail(status,msg);};
const sha=b=>createHash('sha256').update(b).digest('hex'),revision=/^[0-9a-f]{64}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const bookName=v=>typeof v==='string'&&v.length>0&&v.length<=240&&!/[\\/:*?"<>|\x00-\x1f]/.test(v)&&!/[. ]$/.test(v)&&!/^(?:\.|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(v);
const safeAvatar=v=>typeof v==='string'&&v.length>0&&v.length<=255&&!/[\\/:*?"<>|\x00-\x1f]/.test(v)&&!v.startsWith('.')&&!/[. ]$/.test(v)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(v);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
export function readNativeWorldSettings(settings){
 check(object(settings),422,'原账号设置结构未知。');
 const nested=settings.world_info_settings;
 if(nested!==undefined&&nested!==null){check(object(nested),422,'原账号嵌套世界书设置结构未知。');return nested;}
 return settings; // ST script.js setWorldInfoSettings(settings.world_info_settings ?? settings)
}
const worldOptionFields=Object.freeze({
 scanDepth:['world_info_depth',2,0,1000],
 budgetPercent:['world_info_budget',25,1,100],
 budgetCap:['world_info_budget_cap',0,0,65536],
 minActivations:['world_info_min_activations',0,0,100],
 minActivationDepthMax:['world_info_min_activations_depth_max',0,0,100],
 maxRecursionSteps:['world_info_max_recursion_steps',0,0,10],
 strategy:['world_info_character_strategy',1,0,2],
 includeNames:['world_info_include_names',true],
 recursive:['world_info_recursive',false],
 caseSensitive:['world_info_case_sensitive',false],
 matchWholeWords:['world_info_match_whole_words',false],
 groupScoring:['world_info_use_group_scoring',false],
 overflowAlert:['world_info_overflow_alert',false]
});
const validWorldOption=(schema,v)=>typeof schema[1]==='boolean'?typeof v==='boolean':Number.isSafeInteger(v)&&v>=schema[2]&&v<=schema[3];
// Original ST settings scope and visible control bounds. Old pre-percentage
// budgets above 100 were migrated to 25 by setWorldInfoSettings.
export function readNativeWorldOptions(settings){
 const w=readNativeWorldSettings(settings),out={};
 for(const [key,schema] of Object.entries(worldOptionFields)){
  const [old,base]=schema,raw=w[old];
  const candidate=raw===undefined?base:typeof base==='boolean'?Boolean(raw):Number(raw);
  out[key]=validWorldOption(schema,candidate)?candidate:base;
 }
 return out;
}
function setWorldOptions(settings,patch){
 check(object(patch)&&Object.keys(patch).length<=Object.keys(worldOptionFields).length&&Object.entries(patch).every(([k,v])=>own(worldOptionFields,k)&&validWorldOption(worldOptionFields[k],v)),400,'世界书全局激活设置超出原控件范围。');
 const w=readNativeWorldSettings(settings),effective={...readNativeWorldOptions(settings),...patch};
 if(own(patch,'minActivations')||own(patch,'maxRecursionSteps'))check(!(effective.minActivations&&effective.maxRecursionSteps),400,'最少激活数与最大递归次数不能同时非零。');
 for(const [key,value] of Object.entries(patch))w[worldOptionFields[key][0]]=value;
}
// Old script.js:4641 scans raw chronological coreChat as name + mes,
// separately from actual provider message formatting and image history.
export function readNativeWorldScanTexts(rows,{regenerateLine,continuing=false,userName,userText,includeNames}={}){
 check(Array.isArray(rows)&&rows.length<=20001&&typeof includeNames==='boolean'&&typeof userName==='string'&&typeof userText==='string',422,'缺少已经核对的原聊天扫描记录。');
 const history=rows.slice(1,regenerateLine===undefined?undefined:regenerateLine);
 check(history.every(r=>object(r)&&typeof r.mes==='string'),422,'原聊天没有可扫描的纯文本记录。');
 const text=(name,mes)=>includeNames?String(name??'')+': '+mes:mes;
 const out=history.map(r=>text(r.name,r.mes));
  if(regenerateLine===undefined&&!continuing)out.push(text(userName,userText));
 return out;
}

export function readNativeGlobalWorldBindings(settings){
 const w=readNativeWorldSettings(settings).world_info;
 const names=typeof w==='string'?(w?[w]:[]):Array.isArray(w)?w:w===undefined||w===null?[]:object(w)?w.globalSelect??[]:null;
 check(Array.isArray(names)&&names.length<=128&&names.every(bookName),422,'现存全局世界书选择结构未知，未读取其他账号。');
 // Old selection order is preserved; duplicate names never produce duplicate activation.
 const seen=new Set();return names.filter(n=>{const k=process.platform==='win32'?n.toLowerCase():n;if(seen.has(k))return false;seen.add(k);return true;});
}
export function readNativeActivePersonaWorldBinding(settings,descriptorName){
 const p=settings.power_user;
 if(object(p)&&own(p,'persona_description_lorebook')){
    const v=p.persona_description_lorebook;check(v==null||v===''||bookName(v),422,'活动人设的原世界书绑定格式未知。');return v??'';
 }
 check(descriptorName==null||descriptorName===''||bookName(descriptorName),422,'原人设世界书绑定格式未知。');return descriptorName??'';
}
function readSettings(file){
 const st=fs.lstatSync(file,{throwIfNoEntry:false});check(st?.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=16*1024*1024&&same(fs.realpathSync.native(file),path.resolve(file)),403,'原账号设置不在已核定实体。');
 const b=fs.readFileSync(file);let d;try{const text=new TextDecoder('utf-8',{fatal:true}).decode(b);d=JSON.parse(text.replace(/^\uFEFF/,''),(_,v)=>{if(typeof v==='number'&&(!Number.isFinite(v)||Number.isInteger(v)&&!Number.isSafeInteger(v)))throw Error();return v;});}catch{fail(422,'原设置有无法无损处理的数值或格式。');}
 check(object(d),422,'原设置不是对象。');return {d,b,revision:sha(b)};
}
export function readNativeWorldFilterTags(file){
 const {d}=readSettings(file),tags=d.tags??[];
 check(Array.isArray(tags)&&tags.length<=4096&&tags.every(t=>object(t)&&typeof t.id==='string'&&t.id.length>0&&t.id.length<=255&&typeof t.name==='string'&&t.name.length<=255),422,'原账号标签目录结构未知；现有筛选值保持原样。');
 return tags.map(t=>({id:t.id,label:t.name}));
}
function replaceSettings(file,seen,operationId){
 check(uuid.test(operationId??''),400,'缺少原位绑定操作标识。');seen.d.courtyardPersonaEpoch=operationId;
 const bom=seen.b.subarray(0,3).equals(Buffer.from([239,187,191])),next=Buffer.from((bom?'\uFEFF':'')+JSON.stringify(seen.d,null,4)+'\n','utf8');
 const tmp=path.join(path.dirname(file),'.frost-world-bind-'+randomUUID()+'.tmp');let fd;
 try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,next);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    check(readSettings(file).revision===seen.revision,409,'原账号设置在保存时已变化，原绑定未覆盖。');fs.renameSync(tmp,file);
 }finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
 check(readSettings(file).revision===sha(next),500,'原绑定保存缺少最终确认。');return sha(next);
}
function personaRecord(settings,id,avatarsDir){
 const p=settings.power_user;check(object(p)&&object(p.personas)&&object(p.persona_descriptions),422,'人设索引结构未知。');
 check(safeAvatar(id)&&own(p.personas,id)&&typeof p.personas[id]==='string',404,'此账号没有该人设。');
 const target=path.join(avatarsDir,id),st=fs.lstatSync(target,{throwIfNoEntry:false});check(st?.isFile()&&!st.isSymbolicLink()&&same(fs.realpathSync.native(target),path.resolve(target)),409,'人设头像原文件缺失或不可核验。');
 const raw=p.persona_descriptions[id];
 check(raw===undefined||object(raw),422,'原人设描述不是已知结构。');
 const v=raw?.lorebook;check(v==null||v===''||bookName(v),422,'原人设世界书绑定格式未知。');
 const active=id===settings.user_avatar,name=active?readNativeActivePersonaWorldBinding(settings,v):v??'';
 return {id,label:p.personas[id],active,name,descriptorDiffers:active&&v!==undefined&&v!==name};
}
const normalize=names=>{
 check(Array.isArray(names)&&names.length<=128&&names.every(bookName),400,'全局世界书选择无效。');const seen=new Set();return names.filter(n=>{const k=process.platform==='win32'?n.toLowerCase():n;if(seen.has(k))return false;seen.add(k);return true;});
};
function verifyBook(repo,n,old){
 if(!n)return;check(bookName(n),400,'世界书名称无效。');
 if(old.includes(n)&&!repo.list().includes(n))return; // retain an explicitly selected old missing link without making a new one
 check(repo.list().includes(n),404,'该世界书未在当前账号登记。');repo.read(n);
}
function setGlobal(settings,names){
 const c=readNativeWorldSettings(settings),old=c.world_info;
 check(old===undefined||old===null||typeof old==='string'||Array.isArray(old)||object(old),422,'世界书旧设置结构未知。');
 if(object(old))old.globalSelect=names;else c.world_info={globalSelect:names};
}
function setPersona(settings,avatarId,name,avatarDir){
 const p=settings.power_user,record=personaRecord(settings,avatarId,avatarDir);
 const previous=p.persona_descriptions[avatarId];
 if(!previous){const d={};if(record.active)for(const key of ['description','position','depth','role']){const v=p['persona_description'+(key==='description'?'':'_'+key)];if(v!==undefined)d[key]=v;}p.persona_descriptions[avatarId]=d;}
 p.persona_descriptions[avatarId].lorebook=name;
 if(record.active)p.persona_description_lorebook=name; // ST onPersonaLoreButtonClick mirrors active descriptor
}
export const nativeWorldBindingRoutes=Object.freeze({
 'world-bindings-read':['roleId','historyId','groupId','groupRevision','avatarId'],
 'world-global-save':['revision','names','operationId','activation'],
 'world-persona-save':['revision','avatarId','name','operationId'],
 'world-chat-save':['roleId','historyId','groupId','groupRevision','revision','name']
});
export function createNativeWorldBindingActions({profileRoot,settingsFile,avatarDir,resolveDirs,historyFile,rolePrimary}){
 function snapshot(b){
    const settings=readSettings(settingsFile()),d=resolveDirs(['worlds']),repo=createWorldbookRepository({directory:d.worlds}),global=readNativeGlobalWorldBindings(settings.d);
    const grouped=b.groupId!==undefined;if(!grouped&&b.groupRevision!==undefined)fail(400,'非群绑定不能带群版本。');
    check(!b.historyId||b.roleId,400,'聊天绑定必须明确角色或群成员身份。');check(!grouped||b.historyId&&b.roleId,400,'群绑定必须明确群会话与成员。');
    const role=b.roleId?{primary:rolePrimary({roleId:b.roleId}).primary??'',additional:readRoleAuxBindings(resolveDirs(['characters','chats','worlds']),b.roleId).additional}:null;
    const chat=b.historyId?nativeChatWorldBinding({profileRoot,historyFile},b):null;
    const activeId=settings.d.user_avatar,selected=b.avatarId??activeId;
    const persona=!grouped&&selected?personaRecord(settings.d,selected,avatarDir()):null;
    const kinds=new Map(),add=(n,k)=>{if(!n)return;if(!kinds.has(n))kinds.set(n,[]);if(!kinds.get(n).includes(k))kinds.get(n).push(k);};
    for(const n of global)add(n,'全局');if(role){add(role.primary,'角色主世界书');for(const n of role.additional)add(n,'角色附加世界书');}
    if(chat)add(chat.name,'当前聊天');if(persona)add(persona.name,persona.active?'我的设定':'所选人设');
    const list=repo.list(),books=[...kinds].map(([name,kinds])=>({name,kinds,available:list.includes(name)}));for(const name of list)if(!kinds.has(name))books.push({name,kinds:[],available:true});
    return {settingsRevision:settings.revision,global,activation:readNativeWorldOptions(settings.d),role,chat,persona,books,globalAppliesToWebGroups:true,personaAppliesToSoloOnly:true};
 }
 return (route,b)=>{
    if(route==='world-bindings-read')return snapshot(b);
    const d=resolveDirs(['worlds']),repo=createWorldbookRepository({directory:d.worlds});
    return withRoleAuxWorldLock(d,()=>{
      if(route==='world-chat-save'){const current=nativeChatWorldBinding({profileRoot,historyFile},b);verifyBook(repo,b.name,[current.name]);return nativeChatWorldBinding({profileRoot,historyFile},b,{save:true});}
      check(route==='world-global-save'||route==='world-persona-save',400,'未知世界书绑定操作。');
      const file=settingsFile();return withSessionLock(file,()=>{
        const seen=readSettings(file);check(revision.test(b.revision??'')&&seen.revision===b.revision,409,'原账号设置发生变化，请重新打开绑定。');
        if(route==='world-global-save'){const names=normalize(b.names),old=readNativeGlobalWorldBindings(seen.d);for(const n of names)verifyBook(repo,n,old);if(b.activation===undefined||JSON.stringify(names)!==JSON.stringify(old))setGlobal(seen.d,names);if(b.activation!==undefined)setWorldOptions(seen.d,b.activation);}
        else {check(typeof b.name==='string',400,'人设世界书名称无效。');const old=personaRecord(seen.d,b.avatarId,avatarDir());verifyBook(repo,b.name,[old.name]);setPersona(seen.d,b.avatarId,b.name,avatarDir());}
        return {revision:replaceSettings(file,seen,b.operationId),ok:true};
      });
    });
 };
}
