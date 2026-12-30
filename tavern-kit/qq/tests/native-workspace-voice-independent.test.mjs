// Independent actual loopback fixture; wrong account, scope and revision are
// tested only against synthetic application records, never the user's profile.
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';

test('independent exact voice history scope: wrong role, group revision, file id and account fail without altering original records',async t=>{
 const f=createFixture({write:true});let svc;t.after(async()=>{await svc?.stop();f.cleanup();});
 const original=path.join(f.chats,'actor-a','原历史.jsonl');const before=f.snapshot();
 svc=await startFixture(f);const h={Origin:svc.origin,'Content-Type':'application/json'};
 const raw=(route,b={},override={})=>fetch(svc.origin+'/native-api/'+route,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b,...override})});
 const s=await raw('session',{ticket:svc.ticket});assert.equal(s.status,200);h.Cookie=s.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await s.json()).proof;
 const get=async(r,b)=>{const x=await raw(r,b);assert.equal(x.status,200);return (await x.json()).data};
 await get('bootstrap',{});
 const a=await get('history-window',{roleId:'actor-a.png',historyId:'原历史.jsonl',limit:24});
 const b=await get('history-window',{roleId:'actor-b.png',historyId:'原历史.jsonl',limit:24});assert.notEqual(a.revision,b.revision);
 const input={roleId:'actor-a.png',historyId:'原历史.jsonl',revision:a.revision,line:42};
 const ok=await get('voice-message-text',input);assert.equal(ok.text,'A 原位消息 42');
 const bad=[{...input,roleId:'actor-b.png',line:4},{...input,historyId:'missing-voice-fixture.jsonl'},{...input,roleId:'missing-voice-role.png'},{...input,groupRevision:'a'.repeat(64)},{...input,groupId:'group-fixture'},{...input,line:43}];
 for(const r of bad){const x=await raw('voice-message-text',r);assert.ok([400,404,409,422].includes(x.status));const result=await x.json();assert.equal(result.data,undefined);}
 const badAccount=await raw('voice-message-text',input,{account:'other-fixture-account'});assert.ok([400,403].includes(badAccount.status));
 const group=await get('group-read',{groupId:'group-fixture'});const g=await get('group-window',{groupId:group.id,groupRevision:group.revision,historyId:'group-fixture.jsonl'});
 const groupInput={groupId:group.id,groupRevision:group.revision,historyId:'group-fixture.jsonl',revision:g.revision,line:1};
 assert.equal((await get('voice-message-text',groupInput)).text,'群原文件，禁止写');
 for(const r of [{...groupInput,groupId:'unknown-group'},{...groupInput,groupRevision:a.revision},{...groupInput,revision:a.revision},{...groupInput,historyId:'原历史.jsonl'},{...groupInput,roleId:'actor-a.png'}]){
   const x=await raw('voice-message-text',r);assert.ok([400,404,409,422].includes(x.status));assert.equal((await x.json()).data,undefined);
 }
 assert.deepEqual(f.snapshot(),before);assert.equal(svc.providerRequests.length,0);
 fs.appendFileSync(original,JSON.stringify({name:'合成角色',is_user:false,mes:'独立测试变更后'})+String.fromCharCode(10));
 const stale=await raw('voice-message-text',input);assert.equal(stale.status,409);
 const a2=await get('history-window',{roleId:'actor-a.png',historyId:'原历史.jsonl',limit:24});assert.notEqual(a2.revision,a.revision);
 assert.equal((await get('voice-message-text',{...input,revision:a2.revision,line:43})).text,'独立测试变更后');
 assert.equal(svc.providerRequests.length,0);
});

test('independent global latest voice metadata across >70 trailing rows, scope and revision verified; no body exposed until explicit line action',async t=>{
 const f=createFixture({write:true});let svc;t.after(async()=>{await svc?.stop();f.cleanup();});
 const original=path.join(f.chats,'actor-a','原历史.jsonl'),tail=Array.from({length:70},(_,i)=>i%2?{is_user:false,is_system:true,mes:'合成系统 '+i}:{is_user:true,mes:'合成用户 '+i}),media={is_user:false,mes:'逐条可朗读媒体正文',extra:{media:[{}]}},jsonl=rows=>rows.map(x=>JSON.stringify(x)).join('\n')+'\n';
 fs.appendFileSync(original,jsonl([{is_user:false,mes:'单角最近原始合成正文',extra:{reasoning:'合成'}},...tail,media]));
 fs.writeFileSync(f.groupFile,jsonl([{chat_metadata:{integrity:'group-fixture'}},{is_user:false,mes:'群最近原始合成正文',original_avatar:'actor-a.png'},...tail,media]));
 const noAssistant=path.join(f.chats,'actor-b','仅合成用户.jsonl');fs.writeFileSync(noAssistant,jsonl([{chat_metadata:{}},...tail]));f.files.push(noAssistant);const baseline=f.snapshot();
 svc=await startFixture(f);const h={Origin:svc.origin,'Content-Type':'application/json'},raw=(route,b={},account='default-user')=>fetch(svc.origin+'/native-api/'+route,{method:'POST',headers:h,body:JSON.stringify({version:1,account,...b})});
 const s=await raw('session',{ticket:svc.ticket});h.Cookie=s.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await s.json()).proof;
 const get=async(r,b)=>{const x=await raw(r,b);assert.equal(x.status,200);return (await x.json()).data;};await get('bootstrap',{});
 const a=await get('history-window',{roleId:'actor-a.png',historyId:'原历史.jsonl',limit:24}),scope={roleId:'actor-a.png',historyId:'原历史.jsonl',revision:a.revision};assert.equal((await get('voice-latest',scope)).line,43);const old=await get('history-window',{...scope,end:a.start,limit:24});assert.ok(old.start>43);const meta=await get('voice-latest',scope);assert.equal(meta.line,43);assert.equal(meta.lookupBytes,0);assert.ok(!Object.hasOwn(meta,'text'));assert.equal((await get('voice-message-text',{...scope,line:meta.line})).text,'单角最近原始合成正文');
 const group=await get('group-read',{groupId:'group-fixture'}),g=await get('group-window',{groupId:group.id,groupRevision:group.revision,historyId:'group-fixture.jsonl'}),groupScope={groupId:group.id,groupRevision:group.revision,historyId:'group-fixture.jsonl',revision:g.revision};
 assert.equal((await get('voice-latest',groupScope)).line,1);assert.equal((await get('voice-message-text',{...groupScope,line:1})).text,'群最近原始合成正文');
 const b=await get('history-window',{roleId:'actor-b.png',historyId:'仅合成用户.jsonl',limit:24});assert.equal((await get('voice-latest',{roleId:'actor-b.png',historyId:'仅合成用户.jsonl',revision:b.revision})).line,null);
 for(const invalid of [{...scope,roleId:'actor-b.png'},{...scope,groupId:group.id},{...scope,line:43},{...groupScope,groupRevision:a.revision},{...groupScope,historyId:'原历史.jsonl'}]){const reply=await raw('voice-latest',invalid);assert.ok([400,403,404,409,422].includes(reply.status));assert.equal((await reply.json()).data,undefined);}
 assert.ok([400,403].includes((await raw('voice-latest',scope,'other-synthetic-account')).status));assert.deepEqual(f.snapshot(),baseline);assert.equal(svc.providerRequests.length,0);
 fs.appendFileSync(original,jsonl([{is_user:false,mes:'新合成回复'}]));assert.equal((await raw('voice-latest',scope)).status,409);
});
