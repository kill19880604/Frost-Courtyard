import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
async function login(s){const h={Origin:s.origin,'Content-Type':'application/json'};const route=(r,body)=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...body})});
const first=await route('session',{ticket:s.ticket});h.Cookie=first.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await first.json()).proof;
const get=async(r,body)=>{const p=await route(r,body),o=await p.json();assert.equal(p.status,200,JSON.stringify(o));return o.data;};await get('bootstrap');return {route,get};}
test('ordinary role, original conversation, actual owned formatter, offline tokenizer and local HTTP SSE; persistent isolated draft, stop and reopen',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const ws=path.join(f.storage,'Data','Settings','Bridge','workspace.json'),w=JSON.parse(fs.readFileSync(ws,'utf8'));w.memories={[JSON.stringify(['character','web','actor-b.png'])]:{revision:1,facts:[{text:'此角色的冰原事实'}]},[JSON.stringify(['web','actor-b.png','','原历史'])]:{revision:2,facts:[{text:'本聊天的青石'}]},[JSON.stringify(['web','actor-a.png','','原历史'])]:{revision:2,facts:[{text:'其他聊天的秘密'}]}};fs.writeFileSync(ws,JSON.stringify(w));
 s=await startFixture(f);let {get,route}=await login(s);const who={roleId:'actor-b.png',historyId:'原历史.jsonl'};
 assert.ok((await get('bootstrap')).ownedGenerationEnabled);const snap=await get('history-window',who),d=await get('draft-get',who);assert.equal(d.revision,'missing');
 const saved=await get('draft-put',{...who,revision:d.revision,text:'未送出的文字',operationId:randomUUID()});
 assert.equal((await route('draft-put',{...who,revision:d.revision,text:'另一窗的修改',operationId:randomUUID()})).status,409);
 assert.equal((await get('draft-get',{...who,roleId:'actor-a.png'})).text,'');const turn={...who,revision:snap.revision,createdAt:new Date().toISOString(),requestId:randomUUID(),userText:'角色 B 的合成问候'};
 const stream=async b=>(await (await route('turn-start',b)).text()).trim().split('\n').map(JSON.parse);
 const events=await stream(turn);assert.equal(events.at(-1).type,'done',JSON.stringify(events));assert.ok(events.some(e=>e.type==='delta'));assert.equal(events.at(-1).result.modelId,'gpt-6.2-sol');assert.equal(s.providerRequests.length,1);const req=s.providerRequests[0];assert.equal(req.model,'gpt-6.2-sol');assert.equal(req.reasoning_effort,'high');assert.equal(req.max_tokens,undefined);assert.ok(JSON.stringify(req.messages).includes('此角色的冰原事实'));assert.ok(JSON.stringify(req.messages).includes('本聊天的青石'));assert.ok(!JSON.stringify(req.messages).includes('其他聊天的秘密'));assert.ok(JSON.stringify(req.messages).includes('角色 B 不应串入'));assert.ok(!JSON.stringify(req.messages).includes('角色 A 原位描述'));assert.ok(JSON.stringify(req.messages).includes('真实原位合成人设'));
 const complete=fs.readFileSync(path.join(f.chats,'actor-b','原历史.jsonl'),'utf8');assert.ok(complete.includes('合成回复：角色 B 的合成问候'));assert.equal((await stream(turn)).at(-1).result.replayed,true);assert.equal(s.providerRequests.length,1);
 const stop={...turn,revision:events.at(-1).result.revision,userText:'停止本次普通角色回复',requestId:randomUUID()};const response=await route('turn-start',stop),reader=response.body.getReader();const head=await reader.read();assert.ok(Buffer.from(head.value).toString().includes('delta'));assert.equal((await get('turn-cancel',{...who,requestId:stop.requestId})).cancelled,true);
 let rest='';for(;;){const r=await reader.read();if(r.done)break;rest+=Buffer.from(r.value).toString('utf8');}assert.match(rest,/error/);
 assert.equal(fs.readFileSync(path.join(f.chats,'actor-b','原历史.jsonl'),'utf8'),complete);
 await s.stop();s=await startFixture(f);({get,route}=await login(s));assert.equal((await get('draft-get',who)).text,'未送出的文字');assert.equal(s.providerRequests.length,0);
 const cleared=await get('draft-put',{...who,revision:saved.revision,text:'',operationId:randomUUID()});assert.equal(cleared.text,'');assert.equal((await get('history-window',who)).total,snap.total+2);assert.equal(s.providerRequests.length,0);
});

test('native Web manual and real auto threshold use same selected model, keep history, isolate scopes and reuse persisted summary',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const a={roleId:'actor-a.png',historyId:'原历史.jsonl'},b={roleId:'actor-b.png',historyId:'原历史.jsonl'},af=path.join(f.chats,'actor-a',a.historyId),bf=path.join(f.chats,'actor-b',b.historyId);
 const seed=fs.readFileSync(af,'utf8').split('\n').filter(Boolean).map(JSON.parse);const long=[seed[0],...Array.from({length:9},(_,i)=>({name:i%2?'角色':'用户',is_user:i%2===0,mes:'甲私有自动历史。'.repeat(300)}))];fs.writeFileSync(af,long.map(JSON.stringify).join('\n')+'\n');
 const oldA=fs.readFileSync(af),oldB=fs.readFileSync(bf);s=await startFixture(f);const {get,route}=await login(s);
 const turn=async(body)=>{const p=await route('turn-start',body),rows=(await p.text()).trim().split('\n').map(JSON.parse);assert.equal(rows.at(-1).type,'done',JSON.stringify(rows));return rows.at(-1).result;};
 const make=async(w,text)=>({...w,revision:(await get('history-window',w)).revision,userText:text,requestId:randomUUID(),createdAt:new Date().toISOString()});
 const request=await make(b,'/compact'),manual=await turn(request);assert.equal(manual.compaction.changed,true);assert.deepEqual(fs.readFileSync(bf),oldB);
 assert.equal((await turn(request)).replayed,true);assert.equal(s.providerRequests.length,1);assert.doesNotMatch(JSON.stringify(s.providerRequests[0]),/甲私有自动历史/);
 const answer=await turn(await make(b,'乙新的请求'));assert.match(JSON.stringify(s.providerRequests[1].messages),/合成已确认的本会话摘要/);
 const auto=await turn(await make(a,'甲新的请求'));assert.equal(auto.compaction.changed,true);assert(s.providerRequests.length>=4);assert(s.providerRequests.every(p=>p.model==='gpt-6.2-sol'&&p.reasoning_effort==='high'));
 assert(fs.readFileSync(af).subarray(0,oldA.length).equals(oldA));assert(fs.readFileSync(bf).subarray(0,oldB.length).equals(oldB));
});


