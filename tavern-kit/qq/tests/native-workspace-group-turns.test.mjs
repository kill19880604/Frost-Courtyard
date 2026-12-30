import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
test('explicit two-member native Web group, isolated group memory, current actor, settings, stop, stale member, durable JSONL',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const privateFile=path.join(f.chats,'actor-a','原历史.jsonl'),privateBytes=fs.readFileSync(privateFile),file=path.join(f.storage,'Data','Settings','Bridge','workspace.json');
 async function login(){const headers={Origin:s.origin,'Content-Type':'application/json'};const post=(name,b={})=>fetch(s.origin+'/native-api/'+name,{method:'POST',headers,body:JSON.stringify({version:1,account:'default-user',...b})});
 const a=await post('session',{ticket:s.ticket});headers.Cookie=a.headers.get('set-cookie').split(';')[0];headers['X-Frost-Native-Session']=(await a.json()).proof;
 const get=async(r,b)=>{const o=await post(r,b),j=await o.json();assert.equal(o.status,200,JSON.stringify(j));return j.data;};
 await get('bootstrap');return {get,post,stream:async b=>(await (await post('turn-start',b)).text()).trim().split('\n').map(JSON.parse)};}
 s=await startFixture(f);let {get,post,stream}=await login();let g=await get('group-create',{name:'离线双角色群',members:['actor-a.png','actor-b.png'],operationId:randomUUID()});
 const id=g.active+'.jsonl',groupId=g.id,scope={groupId,historyId:id,groupRevision:g.revision};
 const j=JSON.parse(fs.readFileSync(file,'utf8'));j.memories={[JSON.stringify(['web','',groupId,g.active])]:{revision:1,facts:[{text:'群专属蓝珀'}]},[JSON.stringify(['character','web','actor-a.png'])]:{revision:1,facts:[{text:'A 私下的秘密'}]},[JSON.stringify(['character','web','actor-b.png'])]:{revision:1,facts:[{text:'B 私下的秘密'}]},[JSON.stringify(['web','actor-a.png','','原历史'])]:{revision:1,facts:[{text:'独聊专有'}]}};fs.writeFileSync(file,JSON.stringify(j));
 let w=await get('group-window',scope);const make=(roleId,text,rev=w.revision)=>({...scope,roleId,userText:text,revision:rev,requestId:randomUUID(),createdAt:new Date().toISOString()});
 let first=make('actor-a.png','请第一位成员讲话');let events=await stream(first);assert.equal(events.at(-1).type,'done',JSON.stringify(events));
 const a=JSON.stringify(s.providerRequests[0]);assert.ok(a.includes('群专属蓝珀')&&a.includes('角色 A 原位描述')&&!a.includes('角色 B 不应串入')&&!a.includes('真实原位合成人设')&&!a.includes('私下的秘密')&&!a.includes('独聊专有'),a);
 w=await get('group-window',scope);let second=make('actor-b.png','现在第二位成员讲话');events=await stream(second);assert.equal(events.at(-1).type,'done',JSON.stringify(events));
 const b=JSON.stringify(s.providerRequests[1]);assert.ok(b.includes('角色 B 不应串入')&&b.includes('群专属蓝珀')&&!b.includes('角色 A 原位描述')&&!b.includes('私下的秘密')&&!b.includes('真实原位合成人设'),b);
 assert.equal((await stream(second)).at(-1).result.replayed,true);assert.equal(s.providerRequests.length,2);
 const sameId=make('native-fixture.png','不在该群');assert.equal((await stream(sameId)).at(-1).type,'error');assert.equal(s.providerRequests.length,2);
 w=await get('group-window',scope);assert.equal(w.total,4);const p=path.join(f.storage,'Data','Conversations','Web','group chats',id);let raw=fs.readFileSync(p,'utf8'),rows=raw.trim().split('\n').map(JSON.parse);assert.deepEqual(rows.filter(x=>!x.is_user&&x.original_avatar).map(x=>x.original_avatar),['actor-a.png','actor-b.png']);
 const stopping=make('actor-b.png','停止这一轮合成群');const response=await post('turn-start',stopping),reader=response.body.getReader(),head=await reader.read();assert.ok(Buffer.from(head.value).toString().includes('delta'));assert.equal((await get('turn-cancel',{groupId,historyId:id,roleId:stopping.roleId,requestId:stopping.requestId})).cancelled,true);let tail='';for(;;){const v=await reader.read();if(v.done)break;tail+=Buffer.from(v.value).toString('utf8');}assert.match(tail,/error/);assert.equal(fs.readFileSync(p,'utf8'),raw);
 const draft=await get('group-draft-get',scope);await get('group-draft-put',{...scope,text:'群草稿保存',revision:draft.revision,operationId:randomUUID()});assert.equal((await get('draft-get',{roleId:'actor-a.png',historyId:'原历史.jsonl'})).text,'');assert.deepEqual(fs.readFileSync(privateFile),privateBytes);
 const changed=await get('group-members',{groupId,groupRevision:g.revision,members:['actor-b.png']});assert.equal((await stream(make('actor-a.png','成员变化旧请求'))).at(-1).type,'error');
 await s.stop();s=await startFixture(f);({get,post,stream}=await login());scope.groupRevision=changed.revision;assert.equal((await get('group-window',scope)).total,4);assert.equal((await get('group-draft-get',scope)).text,'群草稿保存');assert.equal(s.providerRequests.length,0);
});

