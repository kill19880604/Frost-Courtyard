import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {revisionOf} from '../../core/session-repository.mjs';
import {insertGroupDocument,readGroupSnapshot} from '../../core/group-sessions.mjs';

async function httpLogin(s){const h={Origin:s.origin,'Content-Type':'application/json'};
 const raw=(name,p={})=>fetch(s.origin+'/native-api/'+name,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...p})});
 const session=await raw('session',{ticket:s.ticket});assert.equal(session.status,200);h.Cookie=session.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await session.json()).proof;
 const get=async(name,p)=>{const r=await raw(name,p),j=await r.json();assert.equal(r.status,200,JSON.stringify(j));return j.data;};await get('bootstrap');return {raw,get};
}
const record=(f,owner,id)=>JSON.parse(fs.readFileSync(path.join(f.web,'backups','frost-history-recovery-v1',revisionOf(owner),id+'.json'),'utf8'));
const reject=async(raw,route,b,status=409)=>assert.equal((await raw(route,b)).status,status,route);

test('owned recovery HTTP: old unindexed files remain, two same-name actors and another account isolated, restart and exact original-name restoration',async t=>{
 const f=createFixture({write:true}),other=createFixture({write:true});let service,otherService;t.after(async()=>{try{await service?.stop();await otherService?.stop();}finally{f.cleanup();other.cleanup();}});
 const a={roleId:'actor-a.png'},b={roleId:'actor-b.png'},name='原历史.jsonl',aFile=path.join(f.chats,'actor-a',name),bFile=path.join(f.chats,'actor-b',name),aBytes=fs.readFileSync(aFile),bBytes=fs.readFileSync(bFile);
 const backups=path.join(f.web,'backups');fs.mkdirSync(path.join(backups,'frost-history','00000000-0000-0000-0000-000000000001'),{recursive:true});
 const oldSolo=path.join(backups,'chat_deleted_'+'a'.repeat(64)+'.jsonl'),oldGroup=path.join(backups,'frost-history','00000000-0000-0000-0000-000000000001','旧记录.jsonl');
 fs.writeFileSync(oldSolo,'旧版无归属证明的独立备份');fs.writeFileSync(oldGroup,'旧版群无归属证明的独立备份');const oldBytes=[fs.readFileSync(oldSolo),fs.readFileSync(oldGroup)];
 service=await startFixture(f);let {get,raw}=await httpLogin(service);
 const empty=await get('history-recovery-list',a);assert.deepEqual(empty.items,[]);assert.equal(empty.unindexedLegacyPreserved,true);assert.deepEqual((await get('history-recovery-list',b)).items,[]);assert.equal(fs.existsSync(path.join(backups,'frost-history-recovery-v1')),false);
 const rev=(await get('history-window',{...a,historyId:name})).revision;
 await get('draft-put',{...a,historyId:name,text:'恢复保留本角色未发送草稿',revision:'missing',operationId:randomUUID()});
 await reject(raw,'history-delete',{...a,historyId:name,revision:rev,confirm:false},400);assert.deepEqual(fs.readFileSync(aFile),aBytes);
 const del=await get('history-delete',{...a,historyId:name,revision:rev,confirm:true});assert.ok(del.recoveryId);assert.equal(fs.existsSync(aFile),false);assert.deepEqual(fs.readFileSync(bFile),bBytes);
 const proof=record(f,a.roleId,del.recoveryId),backup=path.join(backups,del.recoveryFile);assert.equal(proof.state,'deleted');assert.equal(proof.revision,revisionOf(aBytes));assert.equal(proof.locator,del.recoveryFile);assert.deepEqual(fs.readFileSync(backup),aBytes);
 assert.deepEqual((await get('history-recovery-list',b)).items,[]);
 const body={recoveryId:del.recoveryId,revision:rev,confirm:true};await reject(raw,'history-recovery-restore',{...b,...body},404);await reject(raw,'history-recovery-restore',{...a,...body,confirm:false},400);await reject(raw,'history-recovery-restore',{...a,...body,revision:'0'.repeat(64)});assert.equal(fs.existsSync(aFile),false);
 otherService=await startFixture(other);const otherLogin=await httpLogin(otherService);assert.deepEqual((await otherLogin.get('history-recovery-list',a)).items,[]);await reject(otherLogin.raw,'history-recovery-restore',{...a,...body},404);assert.deepEqual(fs.readFileSync(path.join(other.chats,'actor-a',name)),aBytes);await otherService.stop();otherService=null;
 await service.stop();service=await startFixture(f);({get,raw}=await httpLogin(service));
 const listed=await get('history-recovery-list',a);assert.equal(listed.total,1);assert.equal(listed.items[0].state,'ready');assert.equal(listed.items[0].historyId,name);assert.equal(listed.items[0].revision,rev);
 const conflict=Buffer.from('{"chat_metadata":{}}\n{"name":"合成","mes":"不可覆盖的另一个文件"}\n');fs.writeFileSync(aFile,conflict,{flag:'wx'});
 assert.equal((await get('history-recovery-list',a)).items[0].state,'name-conflict');await reject(raw,'history-recovery-restore',{...a,...body});assert.deepEqual(fs.readFileSync(aFile),conflict);fs.unlinkSync(aFile);
 const tampered=Buffer.from(aBytes);tampered[tampered.length-1]^=1;fs.writeFileSync(backup,tampered);await reject(raw,'history-recovery-restore',{...a,...body});assert.equal(fs.existsSync(aFile),false);assert.deepEqual(fs.readFileSync(backup),tampered);fs.writeFileSync(backup,aBytes);
 const restored=await get('history-recovery-restore',{...a,...body});assert.equal(restored.historyId,name);assert.equal(restored.revision,rev);assert.equal(restored.recoveryFileRetained,true);assert.deepEqual(fs.readFileSync(aFile),aBytes);assert.deepEqual(fs.readFileSync(backup),aBytes);assert.deepEqual(fs.readFileSync(bFile),bBytes);assert.equal(record(f,a.roleId,del.recoveryId).state,'restored');await reject(raw,'history-recovery-restore',{...a,...body});
 assert.equal((await get('draft-get',{...a,historyId:name})).text,'恢复保留本角色未发送草稿');
 await service.stop();service=await startFixture(f);({get,raw}=await httpLogin(service));assert.equal((await get('history-window',{...a,historyId:name})).revision,rev);assert.deepEqual((await get('history-recovery-list',a)).items,[]);
 // Re-delete the same physical bytes: new transaction can use the same exact
 // warehouse entry without mixing the identical display name in another role.
 const again=await get('history-delete',{...a,historyId:name,revision:rev,confirm:true});assert.equal(again.recoveryId,del.recoveryId);assert.equal(record(f,a.roleId,again.recoveryId).state,'deleted');await get('history-recovery-restore',{...a,...body});assert.deepEqual(fs.readFileSync(aFile),aBytes);assert.deepEqual(fs.readFileSync(bFile),bBytes);
 assert.deepEqual(fs.readFileSync(oldSolo),oldBytes[0]);assert.deepEqual(fs.readFileSync(oldGroup),oldBytes[1]);assert.equal(service.providerRequests.length,0);
});

test('group recovery uses original transaction, checks member identity and other ownership, persists exact bytes through new service',async t=>{
 const f=createFixture({write:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});s=await startFixture(f);let {get,raw}=await httpLogin(s);
 const id='group-fixture',name=id+'.jsonl',original=fs.readFileSync(f.groupFile),groups=path.join(f.storage,'Data','Conversations','Web','groups'),otherFile=path.join(groups,'other-fixture.json'),groupFile=path.join(groups,id+'.json');
 let g=await get('group-read',{groupId:id}),scope={groupId:id,groupRevision:g.revision},w=await get('group-window',{...scope,historyId:name});
 const del=await get('history-delete',{...scope,historyId:name,revision:w.revision,confirm:true});assert.equal(fs.existsSync(f.groupFile),false);g=await get('group-read',{groupId:id});scope.groupRevision=g.revision;const active=g.active;
 const p=record(f,'group:'+id,del.recoveryId),backup=path.join(f.web,'backups','frost-history',p.locator,name);assert.equal(p.state,'deleted');assert.deepEqual(fs.readFileSync(backup),original);assert.equal(p.revision,revisionOf(original));
 const body={recoveryId:del.recoveryId,revision:w.revision,confirm:true};
 await reject(raw,'history-recovery-restore',{roleId:'actor-a.png',...body},404);
 await reject(raw,'history-recovery-list',{groupId:id,groupRevision:'0'.repeat(64)});
 const changed=await get('group-members',{...scope,members:['actor-a.png','actor-b.png']});scope.groupRevision=changed.revision;assert.equal((await get('history-recovery-list',scope)).items[0].state,'group-members-changed');await reject(raw,'history-recovery-restore',{...scope,...body});assert.equal(fs.existsSync(f.groupFile),false);
 const fixed=await get('group-members',{...scope,members:['actor-a.png']});scope.groupRevision=fixed.revision;
 const otherBytes=Buffer.from(JSON.stringify({id:'other-fixture',name:'独立组',members:['actor-b.png'],chats:[id],chat_id:id}));fs.writeFileSync(otherFile,otherBytes,{flag:'wx'});
 const priorGroup=fs.readFileSync(groupFile);await reject(raw,'history-recovery-restore',{...scope,...body});assert.equal(fs.existsSync(f.groupFile),false);assert.deepEqual(fs.readFileSync(groupFile),priorGroup);assert.deepEqual(fs.readFileSync(otherFile),otherBytes);fs.unlinkSync(otherFile);
 const conflict=Buffer.from('{"chat_metadata":{}}\n{"mes":"不得覆盖"}\n');fs.writeFileSync(f.groupFile,conflict,{flag:'wx'});assert.equal((await get('history-recovery-list',scope)).items[0].state,'name-conflict');await reject(raw,'history-recovery-restore',{...scope,...body});assert.deepEqual(fs.readFileSync(f.groupFile),conflict);fs.unlinkSync(f.groupFile);
 await s.stop();s=await startFixture(f);({get,raw}=await httpLogin(s));g=await get('group-read',{groupId:id});scope.groupRevision=g.revision;assert.equal((await get('history-recovery-list',scope)).items[0].state,'ready');
 const restored=await get('history-recovery-restore',{...scope,...body});assert.equal(restored.active,active);assert.equal(restored.historyId,name);assert.equal(restored.revision,w.revision);assert.deepEqual(fs.readFileSync(f.groupFile),original);assert.deepEqual(fs.readFileSync(backup),original);assert.equal(record(f,'group:'+id,del.recoveryId).state,'restored');
 await s.stop();s=await startFixture(f);({get,raw}=await httpLogin(s));g=await get('group-read',{groupId:id});assert.equal(g.active,active);assert.ok(g.chats.includes(id));assert.deepEqual(g.members,['actor-a.png']);scope.groupRevision=g.revision;assert.deepEqual((await get('history-recovery-list',scope)).items,[]);assert.equal((await get('group-window',{...scope,historyId:name})).revision,w.revision);assert.equal(s.providerRequests.length,0);
});

test('recovery group exclusive publication resumes exact already-linked bytes and never overwrites another reserved name',t=>{
 const f=createFixture({write:true});t.after(()=>f.cleanup());const d={groups:path.join(f.storage,'Data','Conversations','Web','groups'),groupChats:path.dirname(f.groupFile),backups:path.join(f.web,'backups')};
 const before=readGroupSnapshot(d,'group-fixture'),bytes=Buffer.from('{"chat_metadata":{}}\n{"name":"合成","mes":"中断恢复"}\n');let reached=false;
 assert.throws(()=>insertGroupDocument(d,{id:'group-fixture',groupRevision:before.revision,name:'恢复中断',bytes,operationId:'owned-recovery-interruption',recoveryGuard:g=>g.members[0]==='actor-a.png'},stage=>{if(stage==='after-files'){reached=true;throw Error('synthetic interruption');}}),/synthetic interruption/);assert.equal(reached,true);
 assert.deepEqual(fs.readFileSync(path.join(d.groupChats,'恢复中断.jsonl')),bytes);assert.ok(fs.existsSync(path.join(d.groups,'.frost-group-operation')));
 const after=readGroupSnapshot(d,'group-fixture');assert.ok(after.group.chats.includes('恢复中断'));assert.deepEqual(after.group.members,before.group.members);assert.equal(after.group.chat_id,before.group.chat_id);assert.equal(fs.existsSync(path.join(d.groups,'.frost-group-operation')),false);assert.deepEqual(fs.readFileSync(path.join(d.groupChats,'恢复中断.jsonl')),bytes);
 const foreign=path.join(d.groups,'foreign.json');fs.writeFileSync(foreign,JSON.stringify({id:'foreign',members:['actor-b.png'],chats:['已被另群保留'],chat_id:'已被另群保留'}));
 assert.throws(()=>insertGroupDocument(d,{id:'group-fixture',groupRevision:after.revision,name:'已被另群保留',bytes,operationId:'foreign-name-denied',recoveryGuard:()=>true}),/另一群组/);assert.equal(fs.existsSync(path.join(d.groupChats,'已被另群保留.jsonl')),false);
 // A non-cooperating writer can claim the target after the recovery journal
 // was published but before its hardlink. The new journal mode cancels only
 // its untouched staged copy; other group operations remain available.
 const race=path.join(d.groupChats,'同时占用.jsonl'),foreignBytes=Buffer.from('unrelated existing synthetic history');
 assert.throws(()=>insertGroupDocument(d,{id:'group-fixture',groupRevision:after.revision,name:'同时占用',bytes,operationId:'restore-race',recoveryGuard:()=>true},stage=>{if(stage==='before-files')fs.writeFileSync(race,foreignBytes,{flag:'wx'});}),/原历史名称刚被占用/);
 assert.deepEqual(fs.readFileSync(race),foreignBytes);assert.equal(fs.existsSync(path.join(d.groups,'.frost-group-operation')),false);assert.deepEqual(readGroupSnapshot(d,'group-fixture'),after);
});
