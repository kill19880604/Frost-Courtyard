// All inputs are IDs or user-selected bytes. Directory identity is resolved by the managed account repository.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createWorldbookService} from '../core/worldbook-service.mjs';
import {readPersonas,writePersona} from '../core/persona-profile.mjs';
import {withSessionLock} from '../core/session-repository.mjs';
import {characterCardTransfer} from '../characters/card-transfer-routes.mjs';
import {exportRoleVault,previewRoleRestore,restoreRoleVault,readRoleVaultSelection,saveRoleVaultSelection} from '../characters/role-vault.mjs';
import {readRoleAuxBindings,writeRoleAuxBindings} from '../core/role-world-bindings.mjs';
import {createNativeConnectionAdmin,connectionAdminRoutes} from './connection-admin.mjs';
import {createNativeQQRoutes,nativeQQRoutes} from './qq-panel-routes.mjs';
import {createNativeRoleCards,nativeRoleCardRoutes} from './role-card-library.mjs';
import {createHistoryMutations,historyMutationRoutes} from './history-mutations.mjs';
import {createHistoryTools,historyToolRoutes} from './history-tools.mjs';
import {createNativeTools,nativeToolRoutes} from './tools.mjs';
import {nativeSettingsRoutes,createNativeSettings} from './native-settings.mjs';
import {createNativeMediaLibrary} from './media-library.mjs';

export const libraryRoutes=Object.freeze({
 'provider-admin-status':['provider'],'provider-admin-action':['provider','action','confirmed','clientId','modelId','effort'],...nativeSettingsRoutes,...historyToolRoutes,...historyMutationRoutes,...nativeToolRoutes,...nativeRoleCardRoutes,...nativeQQRoutes,...connectionAdminRoutes,
 'media-list':['q','type','offset'],'media-bytes':['id','revision'],
 'persona-list':[],'persona-save':['revision','requestId','action','avatarId','name','patch'],
 'role-aux':['roleId'],'role-aux-save':['roleId','revision','additional'],
 'world-list':[],'world-read':['name'],'world-save':['name','revision','action','id','patch'],
 'card-preview':['format','data'],'card-export':['format','data','originalSha256','changes'],
 'vault-export':['roleId'],'vault-preview':['archive'],'vault-restore':['archive','nonce','planSha'],
 'vault-selection':['roleId'],'vault-select':['roleId','historyId','revision'],
});
export const nativeCap = name => name.startsWith('vault-')?50*1024*1024 : name==='history-import'?24*1024*1024:name==='tools-writer-start'?18*1024*1024:(name.startsWith('card-')||name==='role-card-import')?18*1024*1024:1024*1024;
const fail=(status,message)=>{throw Object.assign(Error(message),{status,code:'native-library'});};
function replaceFile(file,content){
 const tmp=path.join(path.dirname(file),'.frost-native-'+randomUUID()+'.tmp');
 let fd;try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,content);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(tmp,file);}
 finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export function createLibraryActions({paths,mediaLink,qqLink,providerAdminLink,drawingWriter,resolveDirs,avatarDir,settingsFile,defaultAvatar,catalog,historyList,actorDirectory,historyFile}){
 const media=createNativeMediaLibrary(paths),account='default-user',settingsService=createNativeSettings({settingsFile});
 let tools=null;
 const connectionAdmin=createNativeConnectionAdmin({settingsFile});
 const qq=createNativeQQRoutes(qqLink);
 const roleCards=createNativeRoleCards({resolveDirs,profileRoot:paths.webDataDir,defaultAvatar});
 const mutations=createHistoryMutations({resolveDirs,profileRoot:paths.webDataDir,historyFile,historyList});
 const histories=createHistoryTools({resolveDirs,profileRoot:paths.webDataDir,catalog,historyList,actorDirectory,historyFile});
 const worlds=(action,b)=>createWorldbookService({authenticatedProfile:{account,worldsDirectory:resolveDirs(['worlds']).worlds}})(action,b);
 function persona(action,input){
   const file=settingsFile(),avatarsDir=avatarDir();
   if(!avatarsDir)fail(404,'头像目录不可用。');
   if(action==='read')return readPersonas({file,avatarsDir,account,input});
   // Separate root-scoped lock shared by native settings writers, in addition to the persona's CAS revision.
   return withSessionLock(file,()=>writePersona({file,avatarsDir,account,input,defaultAvatar,write:replaceFile}));
 }
 return async(name,b)=>{
  if(Object.hasOwn(nativeToolRoutes,name)){tools??=createNativeTools({paths,settingsFile,mediaLink,drawingWriter});return tools(name,b);}
  if(Object.hasOwn(connectionAdminRoutes,name))return connectionAdmin(name,b);
  if(name==='provider-admin-status'||name==='provider-admin-action'){
    if(!providerAdminLink)fail(503,'当前窗口尚未连接本次已核准的模型后台。');
    return name==='provider-admin-status'?providerAdminLink.status({provider:b.provider}):providerAdminLink.action({provider:b.provider,action:b.action,confirmed:b.confirmed,...(b.clientId!==undefined?{clientId:b.clientId}:{}),...(b.modelId!==undefined?{modelId:b.modelId}:{}),...(b.effort!==undefined?{effort:b.effort}:{})});
  }
  if(Object.hasOwn(nativeQQRoutes,name))return qq(name,b);
  if(Object.hasOwn(nativeRoleCardRoutes,name))return roleCards(name,b);
  if(Object.hasOwn(historyMutationRoutes,name))return mutations(name,b);
  if(Object.hasOwn(historyToolRoutes,name))return histories(name,b);
  if(Object.hasOwn(nativeSettingsRoutes,name))return settingsService(name,b);
  switch(name){
   case 'media-list':return media.list(b);
   case 'media-bytes':return media.bytes(b);
   case 'persona-list':return persona('read',b);
   case 'persona-save':return persona('write',b);
   case 'role-aux':return readRoleAuxBindings(resolveDirs(['characters','chats','worlds']),b.roleId);
   case 'role-aux-save':return writeRoleAuxBindings(resolveDirs(['characters','chats','worlds']),b.roleId,b.revision,b.additional);
   case 'world-list':return worlds('list',b);
   case 'world-read':return worlds('read',b);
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
