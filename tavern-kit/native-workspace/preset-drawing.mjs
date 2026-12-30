// Explicit native workbench scope uses the existing original chat and preset records, not globals.
import {assertNativeWebGroup} from './group-boundary.mjs';import {expectSnapshot} from '../core/session-repository.mjs';
import {readNativePresets,presetWorkspaceFile,resolveNativePresetSettings} from './preset-config.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-tool-preset'});};
const hex=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
export function resolveNativeToolPreset({dataRoot,storageRoot,historyFile,settings},b){
 const fields=['roleId','historyId','revision','groupId','groupRevision','turnPresetId','turnPresetRevision'];
 if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!fields.includes(k))||typeof b.roleId!=='string'||typeof b.historyId!=='string'||!b.historyId.endsWith('.jsonl')||!hex(b.revision)||(b.groupId===undefined)!==(b.groupRevision===undefined)||(b.turnPresetId===undefined)!==(b.turnPresetRevision===undefined)||b.turnPresetRevision!==undefined&&!hex(b.turnPresetRevision))fail(400,'工作台需要明确选中会话、预设与原位版本。');
 const group=b.groupId!==undefined,scope={channel:'web',accountId:'default-user',roleId:b.roleId,conversationId:b.historyId.slice(0,-6),actorId:group?'group:'+b.groupId:b.roleId};
 let file,index;if(group){if(!hex(b.groupRevision))fail(400,'没有当前群资料版本。');const g=assertNativeWebGroup(dataRoot,{groupId:b.groupId,groupRevision:b.groupRevision,conversationId:scope.conversationId,roleId:b.roleId});g.assertCurrent();file=g.file;index=g.index;}
 else{if(typeof historyFile!=='function')fail(503,'工作台没有已确认的原会话仓。');file=historyFile(b.roleId,b.historyId);}
 expectSnapshot(file,b.revision);
 const workspaceFile=presetWorkspaceFile(storageRoot),doc=readNativePresets(workspaceFile,scope.roleId);if(b.turnPresetRevision!==undefined&&b.turnPresetRevision!==doc.revision)fail(409,'原角色的本轮预设已改变，请返回聊天重新选择。');
 const value=resolveNativePresetSettings({settings,presets:doc.presets,scope,turnPresetId:b.turnPresetId});
 return {...value,scope,file,watchFiles:[file,workspaceFile,...(index?[index]:[])],presetScope:Object.fromEntries(fields.filter(k=>b[k]!==undefined).map(k=>[k,b[k]])),...(b.turnPresetId?{presetId:b.turnPresetId}:{})};
}
