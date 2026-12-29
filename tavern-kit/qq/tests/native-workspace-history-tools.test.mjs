import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
test('managed native recent, original group identity/window, rename display, scoped import/export/fork and selection survive restart',async t=>{
 const f=createFixture({write:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 async function login(){const h={Origin:s.origin,'Content-Type':'application/json'};const raw=(name,p={})=>fetch(s.origin+'/native-api/'+name,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...p})});
 const sess=await raw('session',{ticket:s.ticket});h.Cookie=sess.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await sess.json()).proof;
 const get=async(r,p)=>{const result=await raw(r,p),j=await result.json();assert.equal(result.status,200,JSON.stringify(j));return j.data;};await get('bootstrap');return {raw,get};}
 s=await startFixture(f);let{get,raw}=await login();const gid='group-fixture',role='actor-b.png',hist='原历史.jsonl';
 const groups=await get('group-list'),recent=await get('recent-list');assert.equal(groups[0].id,gid);assert.ok(recent.items.some(x=>x.roleId===role&&x.historyId===hist));assert.ok(recent.items.some(x=>x.groupId===gid&&x.historyId===gid+'.jsonl'));
 const original=fs.readFileSync(f.groupFile),g=await get('group-read',{groupId:gid});const group={groupId:gid,groupRevision:g.revision},win=await get('group-window',{...group,historyId:gid+'.jsonl'});assert.equal(win.rows[0].mes,'群原文件，禁止写');
 const title=await get('group-title',{...group,title:'已命名合成群'});assert.equal(title.active,g.active);assert.equal(title.title,'已命名合成群');assert.equal((await raw('group-title',{...group,title:'冲突旧名'})).status,409);group.groupRevision=title.revision;
 const groupExport=await get('history-export',{...group,historyId:gid+'.jsonl',revision:win.revision});assert.deepEqual(Buffer.from(groupExport.data,'base64'),original);
 const imported={...group,operationId:randomUUID(),data:Buffer.from('\ufeff{"chat_metadata":{"vendor":9007199254740993}}\r\n{"name":"我","is_user":true,"mes":"导入测试","extra":{"unseen":false}}\r\n').toString('base64')};
 const made=await get('history-import',imported);assert.deepEqual((await get('history-import',imported)).historyId,made.historyId);group.groupRevision=made.groupRevision;
 const first=await get('group-window',{...group,historyId:made.historyId});assert.equal(first.rows[0].mes,'导入测试');
 const bytes=Buffer.from((await get('history-export',{...group,historyId:made.historyId,revision:first.revision})).data,'base64');assert.ok(bytes.toString('utf8').startsWith('\ufeff'));assert.match(bytes.toString(),/9007199254740993/);assert.match(bytes.toString(),/\r\n/);assert.ok(bytes.toString().includes(imported.operationId));
 const branch=await get('history-branch',{...group,historyId:made.historyId,revision:first.revision,operationId:randomUUID(),end:0});group.groupRevision=branch.groupRevision;
 const w=await get('group-window',{...group,historyId:branch.historyId});assert.equal(w.total,0);const selected=await get('group-choose',{...group,historyId:made.historyId});assert.equal(selected.active,made.historyId.slice(0,-6));
 const solo={roleId:role,historyId:hist},sw=await get('history-window',solo),src=fs.readFileSync(path.join(f.chats,'actor-b',hist)),exp=await get('history-export',{...solo,revision:sw.revision});assert.deepEqual(Buffer.from(exp.data,'base64'),src);
 const child=await get('history-branch',{...solo,revision:sw.revision,end:2,operationId:randomUUID()});assert.equal((await get('history-window',{roleId:role,historyId:child.historyId})).total,2);assert.deepEqual(fs.readFileSync(path.join(f.chats,'actor-b',hist)),src);assert.deepEqual(fs.readFileSync(f.groupFile),original);
 await s.stop();s=await startFixture(f);({get,raw}=await login());assert.equal((await get('group-read',{groupId:gid})).active,selected.active);assert.ok((await get('recent-list')).items.some(x=>x.groupId===gid&&x.historyId===made.historyId));assert.equal(s.providerRequests.length,0);
});

