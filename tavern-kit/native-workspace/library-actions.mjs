// All inputs are IDs or user-selected bytes. Directory identity is resolved by the managed account repository.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createWorldbookService} from '../core/worldbook-service.mjs';
import {readPersonas,writePersona,managePersona,readPersonaAvatar,replacePersonaAvatar,writePersonaPreferences,readPersonaContext} from '../core/persona-profile.mjs';
import {validateNativeAvatar} from './avatar-image-validation.mjs';
import {withSessionLock,expectSnapshot} from '../core/session-repository.mjs';
import {assertNativeWebGroup} from './group-boundary.mjs';
import {characterCardTransfer} from '../characters/card-transfer-routes.mjs';
import {exportRoleVault,previewRoleRestore,restoreRoleVault,readRoleVaultSelection,saveRoleVaultSelection} from '../characters/role-vault.mjs';
import {readRoleAuxBindings,writeRoleAuxBindings} from '../core/role-world-bindings.mjs';
import {createNativeConnectionAdmin,connectionAdminRoutes} from './connection-admin.mjs';
import {createNativeQQRoutes,nativeQQRoutes} from './qq-panel-routes.mjs';
import {createNativeRoleCards,nativeRoleCardRoutes} from './role-card-library.mjs';
import {createNativeRoleDirectory,nativeRoleDirectoryRoutes} from './role-directory.mjs';
import {createHistoryMutations,historyMutationRoutes} from './history-mutations.mjs';
import {createHistoryTools,historyToolRoutes} from './history-tools.mjs';
import {createNativeTools,nativeToolRoutes} from './tools.mjs';
import {nativeSettingsRoutes,createNativeSettings} from './native-settings.mjs';
import {createNativeMediaLibrary} from './media-library.mjs';
import {nativeMediaTrashRoutes,createNativeMediaTrashRoutes} from './media-trash.mjs';
import {nativeMaintenanceRoutes,createNativeMaintenanceRoutes} from './maintenance.mjs';
import {createNativeWorldBindingActions,nativeWorldBindingRoutes,readNativeWorldFilterTags} from './world-bindings.mjs';
import {createNativeWorldManagement,nativeWorldManagementRoutes,nativeWorldManagementCap} from './world-management.mjs';
import {nativeVoiceProfileRoutes,createNativeVoiceProfileRoutes} from '../adapters/native-voice-profile-link.mjs';
import {nativeMemoryDocsRoutes,createNativeMemoryDocsRoutes,nativeMemoryDocsCap} from './memory-docs-routes.mjs';
import {nativePresetRoutes,createNativePresetRoutes} from './preset-routes.mjs';
import {createNativeHistoryCandidateActions,nativeHistoryCandidateRoutes,nativeSoloPersonaLock} from './session-writes.mjs';

export const libraryRoutes=Object.freeze({
 'provider-admin-status':['provider'],'provider-admin-action':['provider','action','confirmed','clientId','modelId','effort'],'provider-quota-policy':['provider'],'provider-quota-policy-save':['provider','revision','policy','confirmed'],...nativeSettingsRoutes,...historyToolRoutes,...historyMutationRoutes,...nativeHistoryCandidateRoutes,...nativeToolRoutes,...nativeRoleCardRoutes,...nativeRoleDirectoryRoutes,...nativeQQRoutes,...connectionAdminRoutes,...nativeMediaTrashRoutes,...nativeMaintenanceRoutes,...nativeWorldBindingRoutes,...nativeWorldManagementRoutes,...nativeVoiceProfileRoutes,...nativeMemoryDocsRoutes,...nativePresetRoutes,
 'media-list':['q','type','offset','channel','character','model','tag','from','to'],'media-bytes':['id','revision'],
 'persona-list':[],'persona-preferences-save':['revision','requestId','preferences'],'persona-save':['revision','requestId','action','avatarId','name','patch'],'persona-manage':['revision','requestId','action','avatarId','name','target','confirmReplace'],'persona-avatar-read':['avatarId'],'persona-avatar-save':['revision','requestId','avatarId','avatarRevision','image'],'persona-targets':[],'persona-context-read':['roleId','historyId','groupId','groupRevision','revision'],'persona-chat-read':['roleId','historyId'],'persona-chat-save':['roleId','historyId','revision','profileRevision','avatarId'],
 'role-aux':['roleId'],'role-aux-save':['roleId','revision','additional'],
 'world-list':[],'world-filter-options':[],'world-read':['name'],'world-create':['name'],'world-save':['name','revision','action','id','patch'],
 'card-preview':['format','data'],'card-export':['format','data','originalSha256','changes'],
 'vault-export':['roleId'],'vault-preview':['archive'],'vault-restore':['archive','nonce','planSha'],
 'vault-selection':['roleId'],'vault-select':['roleId','historyId','revision'],
});
export const nativeCap = name => Object.hasOwn(nativeWorldManagementRoutes,name)?nativeWorldManagementCap(name):name.startsWith('vault-')?50*1024*1024 : name==='history-import'?24*1024*1024:name==='voice-profile-add'?22*1024*1024:Object.hasOwn(nativeMemoryDocsRoutes,name)?nativeMemoryDocsCap(name):['tools-writer-start','tools-discussion-start'].includes(name)?18*1024*1024:name==='persona-avatar-save'?9*1024*1024:(name.startsWith('card-')||['role-card-import','role-card-create','role-card-avatar','role-card-save'].includes(name))?18*1024*1024:1024*1024;
const fail=(status,message)=>{throw Object.assign(Error(message),{status,code:'native-library'});};
function replaceFile(file,content){
 const tmp=path.join(path.dirname(file),'.frost-native-'+randomUUID()+'.tmp');
 let fd;try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,content);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(tmp,file);}
 finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export function createLibraryActions({paths,mediaLink,mediaTrashLink,maintenanceLink,voiceProfileLink,memoryDocsLink,presetLink,qqLink,providerAdminLink,drawingWriter,drawingReferenceLink,resolveDirs,avatarDir,settingsFile,defaultAvatar,catalog,historyList,actorDirectory,historyFile,username,roleName}){
 const media=createNativeMediaLibrary(paths),account='default-user',settingsService=createNativeSettings({settingsFile});
 const mediaTrash=createNativeMediaTrashRoutes(mediaTrashLink);
 const maintenance=createNativeMaintenanceRoutes(maintenanceLink);
 const voiceProfiles=createNativeVoiceProfileRoutes(voiceProfileLink);
 const memoryDocs=createNativeMemoryDocsRoutes(memoryDocsLink),presets=createNativePresetRoutes({paths,settingsFile,historyFile,presetLink,voiceProfileLink,catalog});
 let tools=null;
 const connectionAdmin=createNativeConnectionAdmin({settingsFile});
 const qq=createNativeQQRoutes(qqLink);
 const roleCards=createNativeRoleCards({resolveDirs,profileRoot:paths.webDataDir,defaultAvatar});
 const worldBindings=createNativeWorldBindingActions({profileRoot:paths.webDataDir,settingsFile,avatarDir,resolveDirs,historyFile,rolePrimary:b=>roleCards('role-primary-read',b)});
 const worldManagement=createNativeWorldManagement({profileRoot:paths.webDataDir,settingsFile,resolveDirs});
  const mutations=createHistoryMutations({resolveDirs,profileRoot:paths.webDataDir,historyFile,historyList,settingsFile});
  const histories=createHistoryTools({resolveDirs,profileRoot:paths.webDataDir,catalog,historyList,actorDirectory,historyFile,username,roleName,settingsFile});
 const roleDirectory=createNativeRoleDirectory({profileRoot:paths.webDataDir,resolveDirs,catalog,listGroups:()=>histories('group-list',{}),roleCards});
 const candidateActions=createNativeHistoryCandidateActions({profileRoot:paths.webDataDir,historyFile});
 const worlds=(action,b)=>createWorldbookService({authenticatedProfile:{account,worldsDirectory:resolveDirs(['worlds']).worlds}})(action,b);
 async function personaTargets(input){
   const groups=await histories('group-list',input);return [...catalog().map(r=>({type:'character',id:r.id,label:r.label})),...groups.filter(g=>!g.unsupported).map(g=>({type:'group',id:g.id,label:g.title}))];
 }
 async function persona(action,input){
   const file=settingsFile(),avatarsDir=avatarDir();
   if(!avatarsDir)fail(404,'头像目录不可用。');
   if(action==='read')return readPersonas({file,avatarsDir,account,input});
   if(action==='preferences')return withSessionLock(file,()=>writePersonaPreferences({file,avatarsDir,account,input,write:replaceFile}));
   if(action==='avatar-read')return readPersonaAvatar({file,avatarsDir,account,input});
   if(action==='avatar-save')return withSessionLock(file,()=>replacePersonaAvatar({file,avatarsDir,account,input,write:replaceFile,validateImage:validateNativeAvatar}));
   if(action==='manage'){const targets=['associate','detach'].includes(input.action)?await personaTargets(input):[];return withSessionLock(file,()=>managePersona({file,avatarsDir,account,input,write:replaceFile,targets}));}
   // Separate root-scoped lock shared by native settings writers, in addition to the persona's CAS revision.
   return withSessionLock(file,()=>writePersona({file,avatarsDir,account,input,defaultAvatar,write:replaceFile}));
 }
 return async(name,b,signal)=>{
  if(Object.hasOwn(nativeToolRoutes,name)){tools??=createNativeTools({paths,settingsFile,historyFile,mediaLink,drawingWriter,drawingReferenceLink});return tools(name,b,signal);}
  if(Object.hasOwn(connectionAdminRoutes,name))return connectionAdmin(name,b);
  if(name==='provider-quota-policy'||name==='provider-quota-policy-save'){
    if(typeof providerAdminLink?.request!=='function')fail(503,'此窗口未取得AGY本机额度策略读写授权。');
    return name==='provider-quota-policy'?providerAdminLink.request('quota-policy',{provider:b.provider}):providerAdminLink.request('quota-policy-save',{provider:b.provider,revision:b.revision,policy:b.policy,confirmed:b.confirmed});
  }
  if(name==='provider-admin-status'||name==='provider-admin-action'){
    if(!providerAdminLink)fail(503,'当前窗口尚未连接本次已核准的模型后台。');
    return name==='provider-admin-status'?providerAdminLink.status({provider:b.provider}):providerAdminLink.action({provider:b.provider,action:b.action,confirmed:b.confirmed,...(b.clientId!==undefined?{clientId:b.clientId}:{}),...(b.modelId!==undefined?{modelId:b.modelId}:{}),...(b.effort!==undefined?{effort:b.effort}:{})});
  }
  if(Object.hasOwn(nativeQQRoutes,name))return qq(name,b);
  if(Object.hasOwn(nativeRoleCardRoutes,name))return roleCards(name,b);
  if(Object.hasOwn(nativeRoleDirectoryRoutes,name))return roleDirectory(name,b);
  if(Object.hasOwn(historyMutationRoutes,name))return mutations(name,b);
  if(Object.hasOwn(nativeHistoryCandidateRoutes,name))return candidateActions(name,b);
  if(Object.hasOwn(nativeMediaTrashRoutes,name))return mediaTrash(name,b);
  if(Object.hasOwn(nativeMaintenanceRoutes,name))return maintenance(name,b);
  if(Object.hasOwn(nativeWorldBindingRoutes,name))return worldBindings(name,b);
  if(Object.hasOwn(nativeWorldManagementRoutes,name))return worldManagement(name,b);
  if(Object.hasOwn(nativeVoiceProfileRoutes,name))return voiceProfiles(name,b);
  if(Object.hasOwn(nativeMemoryDocsRoutes,name))return memoryDocs(name,b);
  if(Object.hasOwn(nativePresetRoutes,name))return presets(name,b);
  if(Object.hasOwn(historyToolRoutes,name))return histories(name,b);
  if(Object.hasOwn(nativeSettingsRoutes,name))return settingsService(name,b);
  switch(name){
   case 'media-list':return mediaTrashLink?.catalogList?mediaTrashLink.catalogList(Object.fromEntries(libraryRoutes[name].filter(k=>Object.hasOwn(b,k)).map(k=>[k,b[k]]))):media.list(b);
   case 'media-bytes':return mediaTrashLink?.catalogBytes?mediaTrashLink.catalogBytes(Object.fromEntries(libraryRoutes[name].filter(k=>Object.hasOwn(b,k)).map(k=>[k,b[k]]))):media.bytes(b);
   case 'persona-list':return persona('read',b);
   case 'persona-preferences-save':return persona('preferences',b);
   case 'persona-save':return persona('write',b);
   case 'persona-manage':return persona('manage',b);
   case 'persona-avatar-read':return persona('avatar-read',b);
   case 'persona-avatar-save':return persona('avatar-save',b);
   case 'persona-targets':return personaTargets(b);
   case 'persona-context-read':{
    const file=settingsFile(),avatarsDir=avatarDir();if(!avatarsDir)fail(404,'头像目录不可用。');if(typeof b.historyId!=='string'||!b.historyId.endsWith('.jsonl')||!/^[a-f0-9]{64}$/.test(b.revision||''))fail(400,'缺原会话版本。');
    let target,lockedId='',g=null;
    if(b.groupId!==undefined){if(!/^[a-f0-9]{64}$/.test(b.groupRevision||''))fail(400,'缺群组原版本。');g=assertNativeWebGroup(paths.webDataDir,{groupId:b.groupId,groupRevision:b.groupRevision,roleId:b.roleId,conversationId:b.historyId.slice(0,-6)});expectSnapshot(g.file,b.revision);target={type:'group',id:b.groupId};}
    else{if(b.groupRevision!==undefined)fail(400,'单聊不能包含群组版本。');const v=nativeSoloPersonaLock({profileRoot:paths.webDataDir,historyFile},b);if(v.revision!==b.revision)fail(409,'原单聊已改变，请重新打开。');lockedId=v.avatarId;target={type:'character',id:b.roleId};}
    const result=readPersonaContext({file,avatarsDir,account,input:b,target,lockedId});if(g){g.assertCurrent();expectSnapshot(g.file,b.revision);}else expectSnapshot(historyFile(b.roleId,b.historyId),b.revision);return result;
   }
   case 'persona-chat-read':return nativeSoloPersonaLock({profileRoot:paths.webDataDir,historyFile},b);
   case 'persona-chat-save':{
    const file=settingsFile(),avatarsDir=avatarDir();if(!avatarsDir)fail(404,'头像目录不可用。');
    return withSessionLock(file,()=>{const s=readPersonas({file,avatarsDir,account,input:b});if(s.revision!==b.profileRevision)fail(409,'原人设已更新，未改变会话锁。');if(b.avatarId!==''&&!s.items.some(i=>i.id===b.avatarId&&i.avatarAvailable))fail(404,'此人设不在原账号。');return nativeSoloPersonaLock({profileRoot:paths.webDataDir,historyFile},b,{save:true});});
   }
   case 'role-aux':return readRoleAuxBindings(resolveDirs(['characters','chats','worlds']),b.roleId);
   case 'role-aux-save':return writeRoleAuxBindings(resolveDirs(['characters','chats','worlds']),b.roleId,b.revision,b.additional);
   case 'world-list':return worlds('list',b);
   case 'world-filter-options':return {roles:catalog().map(r=>({id:path.parse(r.id).name,label:r.label})),tags:readNativeWorldFilterTags(settingsFile())};
   case 'world-read':return worlds('read',b);
   case 'world-create':return worlds('create',b);
   case 'world-save':return worlds('write',b);
   case 'card-preview':case 'card-export':return characterCardTransfer('/api/character-card/'+name.slice(5),b);
   case 'vault-export':return exportRoleVault(resolveDirs(),b.roleId);
   case 'vault-preview':return previewRoleRestore(resolveDirs(),b.archive);
   case 'vault-restore':return restoreRoleVault(resolveDirs(),b.archive,b.nonce,b.planSha);
   case 'vault-selection':return readRoleVaultSelection(resolveDirs(),b.roleId);
   case 'vault-select':return saveRoleVaultSelection(resolveDirs(),b.roleId,b.historyId,b.revision);
   default:fail(404,'没有这个资料操作。');
  }
 };
}
