import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
async function login(s){
 const h={Origin:s.origin,'Content-Type':'application/json'},route=(r,body)=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...body})});
 const first=await route('session',{ticket:s.ticket});h.Cookie=first.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await first.json()).proof;
 const get=async(r,b)=>{const p=await route(r,b),j=await p.json();assert.equal(p.status,200,JSON.stringify(j));return j.data;};
 await get('bootstrap');return {route,get,stream:async b=>(await(await route('turn-start',b)).text()).trim().split('\n').map(JSON.parse)};
}
const who={roleId:'actor-b.png',historyId:'原历史.jsonl'};
const ts='2026-01-01T00:00:00.000Z',header=JSON.stringify({chat_metadata:{integrity:'old-synthetic'},user_name:'合成主',character_name:'合成旧角色',unknownHeader:{preserve:true}});
const user=mes=>JSON.stringify({name:'合成主',is_user:true,is_system:false,mes,send_date:ts});
const answer=mes=>JSON.stringify({name:'合成旧角色',is_user:false,is_system:false,mes,send_date:ts});
function readRows(p){return fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(Boolean).map(JSON.parse);}
function request(base,revision,extra){return {...base,revision,createdAt:new Date().toISOString(),requestId:randomUUID(),...extra};}
test('legacy original candidates: scoped search and stale cursor, precise candidate selection, actual regenerate done/replay, continue from selected only, restart',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const p=path.join(f.chats,'actor-b',who.historyId),other=path.join(f.chats,'actor-a',who.historyId),otherRaw=fs.readFileSync(other);
 const oldPrefix='\uFEFF'+[header,user('较早隐藏的定位关键词'),answer('较早回答'),...Array.from({length:24},(_,i)=>i%2?answer('早轮'+i):user('早轮'+i)),user('原始合成问题')].join('\r\n')+'\r\n';
 const oldAnswer='{"name":"合成旧角色","is_user":false,"is_system":false,"send_date":"'+ts+'","mes":"未选候选甲","swipes":["未选候选甲","旧选候选乙"],"swipe_id":0,"swipe_info":[{"send_date":"'+ts+'","extra":{"legacyBig":123456789012345678901,"model":"old-A"},"futureInfo":"保留甲"},{"send_date":"'+ts+'","extra":{"futureCandidate":987654321098765432109,"model":"old-B"},"futureInfo":"保留乙"}],"extra":{"legacyBig":123456789012345678901,"model":"old-A"},"futureRoot":{"deep":234567890123456789012}}';
 fs.writeFileSync(p,oldPrefix+oldAnswer);s=await startFixture(f);let {get,route,stream}=await login(s);
 let w=await get('history-window',who),line=w.total;
 assert.deepEqual(w.rows.at(-1).candidate,{total:2,index:0});
 const match=await get('history-message-search',{...who,revision:w.revision,q:'隐藏的定位关键词'});assert.deepEqual(match.rows.map(x=>x.line),[1]);assert.equal(match.next,null);
 const actual=await get('history-window',{...who,revision:w.revision,end:match.rows[0].line});assert.equal(actual.rows[0].mes,'较早隐藏的定位关键词');
 const scoped=await get('history-window',{...who,roleId:'actor-a.png'});assert.equal((await get('history-message-search',{...who,roleId:'actor-a.png',revision:scoped.revision,q:'隐藏的定位关键词'})).rows.length,0);
 const selected=await get('history-swipe',{...who,revision:w.revision,line,index:1});let raw=fs.readFileSync(p,'utf8');
 assert.ok(raw.startsWith(oldPrefix));assert.match(raw,/123456789012345678901/);assert.match(raw,/987654321098765432109/);assert.match(raw,/234567890123456789012/);assert.match(raw,/保留甲/);assert.match(raw,/保留乙/);assert.equal(readRows(p).at(-1).mes,'旧选候选乙');
 assert.equal((await route('history-swipe',{...who,revision:w.revision,line,index:0})).status,409);
 assert.equal((await route('history-message-search',{...who,revision:w.revision,q:'隐藏'})).status,409);
 const regen=request(who,selected.revision,{regenerateLine:line});const r=await stream(regen);assert.equal(r.at(-1).type,'done',JSON.stringify(r));assert.equal(r.at(-1).result.regenerated,true);
 assert.equal(s.providerRequests.length,1);assert.equal(s.providerRequests[0].messages.at(-1).content,'原始合成问题');assert.doesNotMatch(JSON.stringify(s.providerRequests[0].messages),/未选候选甲|旧选候选乙/);
 let rows=readRows(p);assert.equal(rows.length,line+1);assert.deepEqual(rows.at(-1).swipes,['未选候选甲','旧选候选乙','合成回复：原始合成问题']);assert.equal(rows.at(-1).mes,'合成回复：原始合成问题');assert.equal(rows.at(-1).swipe_info[2].extra.model,'gpt-6.2-sol');
 raw=fs.readFileSync(p,'utf8');assert.ok(raw.startsWith(oldPrefix));for(const str of ['123456789012345678901','987654321098765432109','234567890123456789012','保留甲','保留乙'])assert.match(raw,new RegExp(str));
 assert.equal((await stream(regen)).at(-1).result.replayed,true);assert.equal(s.providerRequests.length,1);
 w=await get('history-window',who);const switched=await get('history-swipe',{...who,revision:w.revision,line,index:0});assert.equal(readRows(p).at(-1).mes,'未选候选甲');
 const replay=(await stream(regen)).at(-1).result;assert.equal(replay.text,'合成回复：原始合成问题');assert.equal(replay.replayed,true);
 const normal=request(who,switched.revision,{userText:'下一次普通生成'});const n=await stream(normal);assert.equal(n.at(-1).type,'done',JSON.stringify(n));assert.equal(s.providerRequests.length,2);
 const wire=JSON.stringify(s.providerRequests[1]);assert.match(wire,/未选候选甲/);assert.doesNotMatch(wire,/旧选候选乙|合成回复：原始合成问题/);
 w=await get('history-window',who);const r2=request(who,w.revision,{regenerateLine:w.total});assert.equal((await stream(r2)).at(-1).type,'done');w=await get('history-window',who);
 assert.equal((await get('history-swipe',{...who,revision:w.revision,line:w.total,index:0})).index,0);
 const originalReplay=(await stream(normal)).at(-1);assert.equal(originalReplay.result.replayed,true);assert.equal(originalReplay.result.text,'合成回复：下一次普通生成');assert.equal(s.providerRequests.length,3);
 const final=fs.readFileSync(p);assert.deepEqual(fs.readFileSync(other),otherRaw);
 await s.stop();s=await startFixture(f);({get,route,stream}=await login(s));assert.deepEqual(fs.readFileSync(p),final);assert.equal((await get('history-window',who)).total,line+2);assert.equal((await stream(regen)).at(-1).result.replayed,true);assert.equal(s.providerRequests.length,0);
});
test('cancel after actual first synthetic SSE delta never changes original row/bytes and complex legacy tool history rejects without provider',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const p=path.join(f.chats,'actor-b',who.historyId);fs.writeFileSync(p,[header,user('停止重生成这条原问题'),answer('原回复不应被覆盖')].join('\n'));const before=fs.readFileSync(p);
 s=await startFixture(f);const {get,route,stream}=await login(s);let w=await get('history-window',who),b=request(who,w.revision,{regenerateLine:w.total});
 const res=await route('turn-start',b),reader=res.body.getReader(),head=await reader.read();assert.match(Buffer.from(head.value).toString(),/delta/);
 assert.equal((await get('turn-cancel',{...who,requestId:b.requestId})).cancelled,true);let tail='';for(;;){const v=await reader.read();if(v.done)break;tail+=Buffer.from(v.value).toString('utf8');}assert.match(tail,/error/);assert.deepEqual(fs.readFileSync(p),before);
 const complex=JSON.stringify({name:'旧工具角色',is_user:false,mes:'旧工具答复',extra:{tool_invocations:[{id:'no-execute'}]}});fs.writeFileSync(p,[header,user('旧工具记录'),complex].join('\n'));
 w=await get('history-window',who);const n=await stream(request(who,w.revision,{userText:'下一条问题'}));assert.equal(n.at(-1).type,'error');assert.equal(s.providerRequests.length,1);assert.match(fs.readFileSync(p,'utf8'),/no-execute/);
});
test('group original speaker candidate navigation and regenerate are scoped; old selected history continues, other members cannot reuse receipt',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const privateFile=path.join(f.chats,'actor-a','原历史.jsonl'),privateBefore=fs.readFileSync(privateFile);
 s=await startFixture(f);const {get,route,stream}=await login(s);
 const group=await get('group-create',{name:'F11候选隔离群',members:['actor-a.png','actor-b.png'],operationId:randomUUID()});
 const p=path.join(f.storage,'Data','Conversations','Web','group chats',group.active+'.jsonl'),scope={groupId:group.id,groupRevision:group.revision,historyId:group.active+'.jsonl'};
 const seed=fs.readFileSync(p,'utf8').split('\n').filter(Boolean)[0],previous=JSON.stringify({name:'原成员',is_user:false,is_system:false,original_avatar:'actor-b.png',mes:'群甲候选',swipes:['群甲候选','群乙候选'],swipe_id:0,swipe_info:[{},{}],extra:{futureGroup:'仍然保留'}});
 fs.writeFileSync(p,[seed,user('群旧问题'),previous].join('\n'));let w=await get('group-window',scope),a={...scope,roleId:'actor-a.png'},b={...scope,roleId:'actor-b.png'};
 assert.equal((await route('history-swipe',{...a,revision:w.revision,line:2,index:1})).status,403);
 const selected=await get('history-swipe',{...b,revision:w.revision,line:2,index:1});assert.equal(readRows(p).at(-1).mes,'群乙候选');
 assert.deepEqual((await get('history-message-search',{...a,revision:selected.revision,q:'群旧问题'})).rows.map(m=>m.line),[1]);
 const regen=request(b,selected.revision,{regenerateLine:2});assert.equal((await stream(regen)).at(-1).type,'done');assert.equal(readRows(p).at(-1).original_avatar,'actor-b.png');assert.equal(readRows(p).length,3);
 assert.equal((await stream({...regen,roleId:'actor-a.png'})).at(-1).type,'error');assert.equal(s.providerRequests.length,1);
 w=await get('group-window',scope);const keep=await get('history-swipe',{...b,revision:w.revision,line:2,index:0});
 const n=await stream(request(a,keep.revision,{userText:'另一成员的普通续聊'}));assert.equal(n.at(-1).type,'done',JSON.stringify(n));assert.match(JSON.stringify(s.providerRequests[1]),/群甲候选/);assert.doesNotMatch(JSON.stringify(s.providerRequests[1]),/群乙候选/);
 assert.deepEqual(fs.readFileSync(privateFile),privateBefore);
});