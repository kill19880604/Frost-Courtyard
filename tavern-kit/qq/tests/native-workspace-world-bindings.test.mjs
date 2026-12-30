import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {readNativeGlobalWorldBindings,readNativeActivePersonaWorldBinding} from '../../native-workspace/world-bindings.mjs';
test('pinned ST global source precedence and explicit empty active persona binding',()=>{
 assert.deepEqual(readNativeGlobalWorldBindings({world_info:['oldRoot'],world_info_settings:{world_info:{globalSelect:['currentNested']}}}),['currentNested']);
 assert.deepEqual(readNativeGlobalWorldBindings({world_info:['oldRoot'],world_info_settings:{world_info:{globalSelect:[]}}}),[]);
 assert.deepEqual(readNativeGlobalWorldBindings({world_info:'legacy'}),['legacy']);
 assert.deepEqual(readNativeGlobalWorldBindings({world_info_settings:{world_info:['older','other']}}),['older','other']);
 assert.equal(readNativeActivePersonaWorldBinding({power_user:{persona_description_lorebook:''}},'oldDescriptor'),'');
 assert.equal(readNativeActivePersonaWorldBinding({power_user:{}},'oldDescriptor'),'oldDescriptor');
});
async function login(s){
 const h={Origin:s.origin,'Content-Type':'application/json'},raw=(r,b={})=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b})});
 const first=await raw('session',{ticket:s.ticket});h.Cookie=first.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await first.json()).proof;
 const get=async(r,b)=>{const p=await raw(r,b),j=await p.json();assert.equal(p.status,200,JSON.stringify(j));return j.data;};await get('bootstrap');
 return {get,raw,stream:async b=>(await(await raw('turn-start',b)).text()).trim().split('\n').map(JSON.parse)};
}
test('actual Web account global + selected persona + direct chat bindings use original fields/CAS/header bytes, Web group global but never persona, cross scope and stale rejected',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const settingsFile=path.join(f.web,'settings.json'),who={roleId:'actor-b.png',historyId:'原历史.jsonl'},p=path.join(f.chats,'actor-b',who.historyId),other=path.join(f.chats,'actor-a',who.historyId),otherBefore=fs.readFileSync(other);
 const wnames=['GlobalOld','RootOnly','GlobalNew','PersonaOld','PersonaOnly','ChatOnly','GroupOnly'];
 for(const name of wnames)fs.writeFileSync(path.join(f.worlds,name+'.json'),JSON.stringify({entries:{0:{uid:0,constant:true,order:100,position:0,content:'F11-LORE-'+name,key:[],keysecondary:[],disable:false}}}));
 const setting=JSON.parse(fs.readFileSync(settingsFile,'utf8'));setting.world_info=['RootOnly'];setting.world_info_settings={world_info:{globalSelect:['GlobalOld','MissingOldBook'],unknown:'preserveWI'},world_info_depth:3,future:{keep:true}};const avatar=setting.user_avatar;
 setting.power_user.persona_descriptions[avatar].lorebook='PersonaOld';setting.power_user.persona_description_lorebook='';setting.unknown={keep:['unchanged']};fs.writeFileSync(settingsFile,JSON.stringify(setting));
 const lines=fs.readFileSync(p,'utf8').split(/\r?\n/).filter(Boolean),header=JSON.parse(lines[0]);header.chat_metadata={...header.chat_metadata,unknownHeader:{keep:true}};
 // Inject exact unknown large integer into the header; the raw range writer must leave it intact.
 lines[0]=JSON.stringify(header).replace('"keep":true','"keep":9007199254740993');fs.writeFileSync(p,'\uFEFF'+lines.join('\r\n'));
 const original=fs.readFileSync(p,'utf8'),tail=original.slice(original.indexOf('\r\n'));
 s=await startFixture(f);let {get,raw,stream}=await login(s);let scope=await get('world-bindings-read',who);
 assert.deepEqual(scope.global,['GlobalOld','MissingOldBook']);assert.equal(scope.persona.name,'');assert.equal(scope.persona.descriptorDiffers,true);assert.equal(scope.books.find(x=>x.name==='MissingOldBook').available,false);assert.equal(scope.chat.name,'');
 const active=(await get('world-bindings-read',{roleId:'actor-a.png'})).books.find(x=>x.name==='A 世界书');assert.ok(active.kinds.includes('角色主世界书'));
 assert.equal((await raw('world-global-save',{revision:scope.settingsRevision,names:['imaginary'],operationId:randomUUID()})).status,404);
 const oldRevision=scope.settingsRevision;await get('world-global-save',{revision:oldRevision,names:['GlobalNew'],operationId:randomUUID()});assert.equal((await raw('world-global-save',{revision:oldRevision,names:[],operationId:randomUUID()})).status,409);
 scope=await get('world-bindings-read',who);let disk=JSON.parse(fs.readFileSync(settingsFile,'utf8'));assert.deepEqual(disk.world_info,['RootOnly']);assert.deepEqual(disk.world_info_settings.world_info,{globalSelect:['GlobalNew'],unknown:'preserveWI'});assert.deepEqual(disk.world_info_settings.future,{keep:true});
 await get('world-persona-save',{revision:scope.settingsRevision,avatarId:avatar,name:'PersonaOnly',operationId:randomUUID()});scope=await get('world-bindings-read',who);
 disk=JSON.parse(fs.readFileSync(settingsFile,'utf8'));assert.equal(disk.power_user.persona_description_lorebook,'PersonaOnly');assert.equal(disk.power_user.persona_descriptions[avatar].lorebook,'PersonaOnly');assert.deepEqual(disk.unknown,{keep:['unchanged']});
 const rev=scope.chat.revision;await get('world-chat-save',{...who,revision:rev,name:'ChatOnly'});assert.equal((await raw('world-chat-save',{...who,revision:rev,name:''})).status,409);
 const bound=fs.readFileSync(p,'utf8');assert.ok(bound.endsWith(tail));assert.match(bound,/9007199254740993/);assert.match(bound,/"world_info":"ChatOnly"/);
 scope=await get('world-bindings-read',who);assert.deepEqual(scope.books.find(x=>x.name==='ChatOnly').kinds,['当前聊天']);
 async function turn(text,base=who){const win=await get(base.groupId?'group-window':'history-window',base.groupId?{groupId:base.groupId,groupRevision:base.groupRevision,historyId:base.historyId}:base);const ev=await stream({...base,revision:win.revision,requestId:randomUUID(),createdAt:new Date().toISOString(),userText:text});assert.equal(ev.at(-1).type,'done',JSON.stringify(ev));return JSON.stringify(s.providerRequests.at(-1).messages);}
 const solo=await turn('明确网页单聊');for(const n of ['GlobalNew','PersonaOnly','ChatOnly'])assert.match(solo,new RegExp('F11-LORE-'+n));for(const n of ['GlobalOld','RootOnly','PersonaOld','GroupOnly'])assert.doesNotMatch(solo,new RegExp('F11-LORE-'+n));
 const g=await get('group-create',{name:'F11群显式绑定',members:['actor-a.png','actor-b.png'],operationId:randomUUID()}),gb={groupId:g.id,groupRevision:g.revision,historyId:g.active+'.jsonl',roleId:who.roleId};
 const gw=await get('world-bindings-read',gb);assert.equal(gw.persona,null);assert.equal((await raw('world-chat-save',{...gb,roleId:'native-fixture.png',name:'GroupOnly',revision:gw.chat.revision})).status,403);
 await get('world-chat-save',{...gb,revision:gw.chat.revision,name:'GroupOnly'});
 const group=await turn('群显式绑定问题',gb);assert.match(group,/F11-LORE-GlobalNew/);assert.match(group,/F11-LORE-GroupOnly/);assert.doesNotMatch(group,/F11-LORE-PersonaOnly|F11-LORE-PersonaOld|F11-LORE-ChatOnly|F11-LORE-RootOnly|真实原位合成人设|角色 A 原位描述/);
 scope=await get('world-bindings-read',who);await get('world-persona-save',{revision:scope.settingsRevision,avatarId:avatar,name:'',operationId:randomUUID()});scope=await get('world-bindings-read',who);assert.equal(scope.persona.name,'');assert.equal(scope.persona.descriptorDiffers,false);
 const beforeUnbind=fs.readFileSync(p,'utf8'),tail2=beforeUnbind.slice(beforeUnbind.indexOf('\r\n'));await get('world-chat-save',{...who,revision:scope.chat.revision,name:''});
 assert.ok(fs.readFileSync(p,'utf8').endsWith(tail2));assert.doesNotMatch(fs.readFileSync(p,'utf8').split('\r\n')[0],/"world_info"/);assert.match(fs.readFileSync(p,'utf8'),/9007199254740993/);
 const cleared=await turn('已清除明确绑定');assert.match(cleared,/F11-LORE-GlobalNew/);assert.doesNotMatch(cleared,/F11-LORE-PersonaOnly|F11-LORE-ChatOnly/);assert.deepEqual(fs.readFileSync(other),otherBefore);
 const final=fs.readFileSync(p);await s.stop();s=await startFixture(f);({get,raw,stream}=await login(s));const reopened=await get('world-bindings-read',who);assert.deepEqual(reopened.global,['GlobalNew']);assert.equal(reopened.persona.name,'');assert.equal(reopened.chat.name,'');assert.deepEqual(fs.readFileSync(p),final);assert.equal(s.providerRequests.length,0);
});