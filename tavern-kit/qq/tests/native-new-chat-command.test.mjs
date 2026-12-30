// Real isolated service and original recovery repository. No real provider/QQ.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {createVerifiedNativeConversation} from '../../../extensions/courtyard-workspace/native-conversation-command.js';
async function setup(t){const f=createFixture({write:true});let svc;t.after(async()=>{await svc?.stop();f.cleanup();});svc=await startFixture(f);
 const headers={Origin:svc.origin,'Content-Type':'application/json'},calls=[];const raw=(route,b={})=>fetch(svc.origin+'/native-api/'+route,{method:'POST',headers,body:JSON.stringify({version:1,account:'default-user',...b})});
 const s=await raw('session',{ticket:svc.ticket});headers.Cookie=s.headers.get('set-cookie').split(';')[0];headers['X-Frost-Native-Session']=(await s.json()).proof;
 const api=async(route,b={})=>{calls.push({route,b});const response=await raw(route,b),v=await response.json();if(!response.ok)throw Object.assign(Error(v.message),{status:response.status});return v.data;};await api('bootstrap');return {f,svc,api,calls};}
const operation=()=>crypto.randomUUID();
test('solo default keep, then explicit recovery-backed removal only after a separately created verified original exists',async t=>{
 const {f,svc,api,calls}=await setup(t),old='原历史.jsonl',scope={roleId:'actor-a.png',historyId:old};const a=await api('history-window',{...scope,limit:24}),origin={kind:'solo',ownerId:scope.roleId,chatId:old,revision:a.revision,label:'合成角色'};
 const disk=path.join(f.chats,'actor-a',old),other=path.join(f.chats,'actor-b',old),original=fs.readFileSync(disk),otherBytes=fs.readFileSync(other);
 const keep=await createVerifiedNativeConversation(api,origin,{operationId:operation()});assert.ok(fs.existsSync(path.join(f.chats,'actor-a',keep.historyId)));assert.deepEqual(fs.readFileSync(disk),original);assert.equal(calls.filter(x=>x.route==='history-delete').length,0);
 const removal=await createVerifiedNativeConversation(api,origin,{deletePrevious:true,operationId:operation()});assert.ok(removal.recoveryId);assert.ok(fs.existsSync(path.join(f.chats,'actor-a',removal.historyId)));assert.equal(fs.existsSync(disk),false);assert.deepEqual(fs.readFileSync(other),otherBytes);
 const removeAt=calls.findLastIndex(x=>x.route==='history-delete'),newRead=calls.findLastIndex(x=>x.route==='history-window'&&x.b.historyId===removal.historyId);assert.ok(newRead<removeAt);assert.equal(calls[removeAt].b.revision,a.revision);
 const recovery=await api('history-recovery-list',{roleId:scope.roleId,offset:0});assert.equal(recovery.items[0].recoveryId,removal.recoveryId);await api('history-recovery-restore',{roleId:scope.roleId,recoveryId:removal.recoveryId,revision:a.revision,confirm:true});assert.deepEqual(fs.readFileSync(disk),original);assert.equal(svc.providerRequests.length,0);
});
test('group creation verifies distinct empty file, explicitly chooses new current, retains or recovers old same group only',async t=>{
 const {f,svc,api,calls}=await setup(t),group=await api('group-read',{groupId:'group-fixture'}),old='group-fixture.jsonl',original=fs.readFileSync(f.groupFile),first=await api('group-window',{groupId:group.id,groupRevision:group.revision,historyId:old});
 const origin={kind:'group',ownerId:group.id,chatId:old,revision:first.revision,groupRevision:group.revision,label:'合成群'};
 const keep=await createVerifiedNativeConversation(api,origin,{operationId:operation()});assert.equal(keep.group.active,keep.historyId.slice(0,-6));assert.deepEqual(fs.readFileSync(f.groupFile),original);
 const removal=await createVerifiedNativeConversation(api,{...origin,groupRevision:keep.group.revision},{deletePrevious:true,operationId:operation()});assert.ok(removal.recoveryId);assert.equal(removal.group.active,removal.historyId.slice(0,-6));assert.ok(!fs.existsSync(f.groupFile));assert.ok(fs.existsSync(path.join(path.dirname(f.groupFile),removal.historyId)));assert.equal((await api('group-read',{groupId:group.id})).revision,removal.group.revision);
 const del=calls.findLastIndex(x=>x.route==='history-delete'),read=calls.findLastIndex(x=>x.route==='group-window'&&x.b.historyId===removal.historyId),choose=calls.findLastIndex(x=>x.route==='group-choose');assert.ok(choose<read&&read<del);
 const recovery=await api('history-recovery-list',{groupId:group.id,groupRevision:removal.group.revision,offset:0});assert.equal(recovery.items[0].recoveryId,removal.recoveryId);await api('history-recovery-restore',{groupId:group.id,groupRevision:removal.group.revision,recoveryId:removal.recoveryId,revision:first.revision,confirm:true});assert.deepEqual(fs.readFileSync(f.groupFile),original);assert.equal(svc.providerRequests.length,0);
});
test('new verified but old changed during operation: deletion refuses old revision, keeps both, no blind retry; failed receipt never deletes',async t=>{
 const {f,api,svc}=await setup(t),historyId='原历史.jsonl',roleId='actor-a.png',before=await api('history-window',{roleId,historyId,limit:24}),disk=path.join(f.chats,'actor-a',historyId),origin={kind:'solo',ownerId:roleId,chatId:historyId,revision:before.revision,label:'合成角色'};
 const id=operation();let deleteCalls=0;const updated=Buffer.concat([fs.readFileSync(disk),Buffer.from(JSON.stringify({is_user:true,mes:'外部合成更新'})+'\n')]);
 const race=async(route,b)=>{if(route==='history-delete'){deleteCalls++;fs.writeFileSync(disk,updated);}return api(route,b);};
 await assert.rejects(createVerifiedNativeConversation(race,origin,{operationId:id,deletePrevious:true}),/新会话已核实保存.*不会自动重试/);assert.equal(deleteCalls,1);assert.deepEqual(fs.readFileSync(disk),updated);assert.ok(fs.existsSync(path.join(f.chats,'actor-a','新聊天-'+id+'.jsonl')));
 const after=await api('history-window',{roleId,historyId,limit:24});const id2=operation();const noReceipt=async(route,b)=>{if(route==='history-delete')assert.fail('must not request deletion without verified creation');const v=await api(route,b);return route==='chat-create'?{...v,revision:'bad'}:v;};
 await assert.rejects(createVerifiedNativeConversation(noReceipt,{...origin,revision:after.revision},{operationId:id2,deletePrevious:true}),/没有发起旧会话删除/);assert.deepEqual(fs.readFileSync(disk),updated);assert.ok(fs.existsSync(path.join(f.chats,'actor-a','新聊天-'+id2+'.jsonl')));assert.equal(svc.providerRequests.length,0);
});
