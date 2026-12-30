import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomUUID,randomBytes} from 'node:crypto';
import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import {createTemporaryTurns} from '../../native-workspace/temporary-turns.mjs';
import {createChatCompletionsProvider} from '../../adapters/openai-compatible-provider.mjs';
import {createNativeAcpBackplane,createNativeAcpLink,withNativeAcpLink} from '../../adapters/native-acp-link.mjs';
import {createSyntheticWorkHost} from '../../adapters/native-work-service.mjs';
const setting=source=>({source,modelId:source==='agy'?'gemini-synthetic-temporary':'gpt-6.2-sol',effort:'high',tokenBudget:4096,output:200,systemPrompt:'Fixture global system {{char}} and {{user}}. No character data.',params:{},privateRole:'NEVER-PRIVATE-ROLE',privateHistory:'NEVER-PRIVATE-HISTORY'});
const payload=(s,text,requestId=randomUUID())=>({sessionId:s.sessionId,revision:s.revision,requestId,userText:text});
function owned(config,connections){
 let reads=0;const f=createTemporaryTurns({trusted:new Proxy({settings(){reads++;return structuredClone(config.current);}}, {get(target,prop){assert.equal(prop,'settings','temporary must not read role, persona, world or storage path');return target[prop];}}),connections,synthetic:true,selectConfig:s=>s});return {f,reads:()=>reads};
}
async function loopback(t){const seen=[],leases=new Map(),mode={value:'normal'};let startedResolve,started=new Promise(r=>startedResolve=r);
 const server=http.createServer(async(req,res)=>{let input='';for await(const ch of req)input+=ch;const body=JSON.parse(input);seen.push(body);
  res.writeHead(200,{'content-type':'text/event-stream'});const frame=(delta={},finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
  if(mode.value==='partial'){res.end(frame({content:'partial-only'}));return;}
  if(mode.value==='cancel'){res.write(frame({content:'uncommitted'}));startedResolve();return;}
  res.end(frame({content:'Actual loopback '})+frame({content:String(seen.length)})+frame({},'stop')+'data: [DONE]\n\n');
 });await bindFixtureLoopback(server);t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const id='fixture-temporary-http',provider=createChatCompletionsProvider({id,capabilities:['text'],reasoningField:'reasoning_effort',expectedTerminal:'finish-and-marker',resolveBinding(ref,admission){const x=leases.get(ref);assert.ok(x);assert.deepEqual(admission.scope,x.scope);assert.equal(admission.modelId,x.modelId);return {baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',accountId:'synthetic-only',credentialRevision:'fixture',allowedModels:[x.modelId],assertCurrent:x.assertCurrent};}});
 const connections={get:x=>x===id?provider:null,allocate(a){assert.equal(a.scope.roleId,'frost-native-temporary-chat.png');assert.equal(a.scope.actorId,a.scope.roleId);assert.match(a.scope.conversationId,/^temporary-[a-f0-9-]{36}$/);assert.equal(a.source,'custom');const ref=randomUUID();leases.set(ref,a);return {providerId:id,accountRef:ref,release(){leases.delete(ref);}};}};
 return {connections,seen,leases,mode,started};
}
test('actual isolated HTTP stream uses current model/effort and only ephemeral neutral transcript; explicit open/reset/close and idempotent request',async t=>{
 const x=await loopback(t),config={current:setting('custom')},before=JSON.stringify(config.current),{f,reads}=owned(config,x.connections);t.after(()=>f.dispose());
 const a=f.open();assert.equal(reads(),0);assert.equal(a.revision,0);assert.deepEqual(a.messages,[]);assert.equal(a.available,true);
 const event=[],first=payload(a,'first temporary only'),r=await f.execute(first,m=>event.push(m));assert.equal(r.revision,1);assert.equal(r.text,'Actual loopback 1');assert.equal(r.effort,'high');
 assert.equal(event.at(-1).text,r.text);assert.equal(x.seen[0].model,config.current.modelId);assert.equal(x.seen[0].reasoning_effort,'high');assert.ok(!x.seen[0].tools);
 assert.deepEqual(x.seen[0].messages,[{role:'system',content:'Fixture global system 助手 and 用户. No character data.'},{role:'user',content:first.userText}]);
 assert.deepEqual(f.read({sessionId:a.sessionId}).messages,[{role:'user',content:first.userText},{role:'assistant',content:r.text,modelId:r.modelId,effort:'high'}]);
 assert.equal((await f.execute(first)).replayed,true);assert.equal(x.seen.length,1);await assert.rejects(f.execute({...first,userText:'different'}),{status:409});
 const second=await f.execute(payload(r,'second temporary only'));assert.equal(second.revision,2);assert.deepEqual(x.seen[1].messages.slice(1),[{role:'user',content:first.userText},{role:'assistant',content:r.text},{role:'user',content:'second temporary only'}]);
 assert.equal(x.leases.size,0);assert.equal(JSON.stringify(config.current),before);
 const reset=f.open();assert.notEqual(reset.sessionId,a.sessionId);assert.deepEqual(reset.messages,[]);assert.throws(()=>f.read({sessionId:a.sessionId}),{status:409});assert.throws(()=>f.close({sessionId:a.sessionId}),{status:409});
 assert.deepEqual(f.close({sessionId:reset.sessionId}),{closed:true});assert.throws(()=>f.read({sessionId:reset.sessionId}),{status:409});
});
test('incomplete transport, cancel, stale session and settings mutation never commit partial temporary content',async t=>{
 const x=await loopback(t),config={current:setting('custom')},{f}=owned(config,x.connections);t.after(()=>f.dispose());let a=f.open();
 await assert.rejects(f.execute({...payload(a,'disallowed'),roleId:'private.png'}),{status:400});await assert.rejects(f.execute(payload(a,'   ')),{status:400});
 x.mode.value='partial';await assert.rejects(f.execute(payload(a,'cutoff')));assert.deepEqual(f.read({sessionId:a.sessionId}).messages,[]);assert.equal(x.leases.size,0);
 x.mode.value='cancel';const req=payload(a,'cancel me'),pending=f.execute(req);await x.started;assert.deepEqual(f.cancel({sessionId:a.sessionId,requestId:randomUUID()}),{cancelled:false});
 assert.deepEqual(f.cancel({sessionId:a.sessionId,requestId:req.requestId}),{cancelled:true});await assert.rejects(pending);assert.equal(f.read({sessionId:a.sessionId}).revision,0);assert.equal(x.leases.size,0);
 x.mode.value='normal';await assert.rejects(f.execute(payload(a,'switch settings'),()=>{config.current.effort='low';}),{status:409});assert.equal(f.read({sessionId:a.sessionId}).revision,0);assert.equal(x.leases.size,0);
 const next=await f.execute(payload(a,'fresh explicit after failure'));assert.equal(next.effort,'low');assert.equal(next.revision,1);
 a=f.open();assert.deepEqual(a.messages,[]);
});
test('actual local native private Bridge admits only sentinel and new same selected AGY/Work session, no tool or memory request',async t=>{
 const seen=[],grant={token:randomBytes(32).toString('hex'),runId:'temp-synthetic'},config={current:setting('agy')},controller=new AbortController(),workHost=createSyntheticWorkHost();t.after(()=>workHost.close());
 const select=(scope,presetId)=>{assert.equal(scope.channel,'web');assert.equal(scope.accountId,'default-user');assert.equal(scope.roleId,'frost-native-temporary-chat.png');assert.equal(scope.actorId,scope.roleId);assert.match(scope.conversationId,/^temporary-[a-f0-9-]{36}$/);assert.equal(presetId,undefined);return {...config.current,revision:'current-settings-'+config.current.source};};
 const agyService={quota:{captureAccount:()=>({generation:1,signal:controller.signal})},async runNativeTurn(opts){seen.push(opts);assert.equal(opts.allowOwner,false);assert.equal(opts.webSearch,false);assert.equal(opts.toolPort,undefined);opts.onChunk('Actual synthetic ACP');return {text:'Actual synthetic ACP',stopReason:'end_turn'};}};
 const a=createNativeAcpBackplane({grant,synthetic:true,readSelected:select,getService:()=>agyService}),w=createNativeAcpBackplane({grant,synthetic:true,source:'work',readSelected:select,getService:()=>workHost.getService()});
 const server=http.createServer(async(req,res)=>{if(await w.handle(req,res))return;if(await a.handle(req,res))return;res.writeHead(404);res.end();});
 await bindFixtureLoopback(server);t.after(()=>{w.close();a.close();controller.abort();server.closeAllConnections();return new Promise(r=>server.close(r));});
 const port=server.address().port,connections=withNativeAcpLink(null,createNativeAcpLink({grant,port,synthetic:true}),createNativeAcpLink({grant,port,synthetic:true,source:'work'}));
 const {f}=owned(config,connections);t.after(()=>f.dispose());let start=f.open(),first=await f.execute(payload(start,'ACP temporary'));
 assert.equal(first.text,'Actual synthetic ACP');assert.equal(seen[0].nativeFormat,'frost-native-v1');assert.equal(seen[0].currentMessageIndex,1);assert.equal(seen[0].modelId,config.current.modelId);assert.equal(seen[0].effort,'high');assert.ok(JSON.stringify(seen[0].messages).includes('ACP temporary'));assert.ok(!JSON.stringify(seen[0].messages).includes('NEVER-PRIVATE'));
 config.current=setting('work');start=f.open();const r=await f.execute(payload(start,'Work new temporary'));
 assert.equal(r.source,'work');assert.equal(r.modelId,'gpt-6.2-sol');assert.match(r.text,/合成 Work/);assert.equal(f.read({sessionId:start.sessionId}).messages.length,2);
});


test('authenticated native HTTP temporary routes stream only selected local fixture, no role/history/asset changes or restart restoration',async t=>{
 const {createFixture,startFixture}=await import('./native-workspace-fixture.mjs');
 const fs=await import('node:fs'),path=await import('node:path'),{createHash}=await import('node:crypto');
 const fixture=createFixture({write:true,owned:true});let service;t.after(async()=>{await service?.stop();fixture.cleanup();});
 const footprint=()=>{
  const out={};function walk(root,rel){for(const name of fs.readdirSync(root,{withFileTypes:true})){const full=path.join(root,name.name),key=rel+'/'+name.name;if(name.isSymbolicLink()){out[key]='link:'+fs.readlinkSync(full);continue;}if(name.isDirectory()){out[key]='dir';walk(full,key);}else if(name.isFile())out[key]=createHash('sha256').update(fs.readFileSync(full)).digest('hex');else throw Error('Unexpected synthetic physical object');}}
  for(const name of ['Data','Library'])walk(path.join(fixture.storage,name),name);return out;
 };
 const original=footprint(),originalFiles=fixture.snapshot();
 async function login(s){
  const request=(route,body={},headers={})=>fetch(s.origin+'/native-api/'+route,{method:'POST',headers:{'Content-Type':'application/json',Origin:s.origin,...headers},body:JSON.stringify({version:1,account:'default-user',...body})});
  assert.equal((await request('temporary-open')).status,401);
  const redeem=await request('session',{ticket:s.ticket});assert.equal(redeem.status,200);const auth={Cookie:redeem.headers.get('set-cookie').split(';')[0],'X-Frost-Native-Session':(await redeem.json()).proof};
  const call=(route,body={})=>request(route,body,auth);
  assert.equal((await call('temporary-open')).status,401);
  const data=async(route,body={})=>{const res=await call(route,body),j=await res.json();assert.equal(res.status,200,JSON.stringify(j));return j.data;};
  const boot=await data('bootstrap');assert.equal(boot.temporaryGenerationEnabled,true);return {call,data};
 }
 service=await startFixture(fixture);let a=await login(service);const afterBoot=footprint();assert.deepEqual(afterBoot,original);
 const first=await a.data('temporary-open');assert.equal(first.revision,0);assert.deepEqual(first.messages,[]);
 assert.equal((await a.call('temporary-read',{sessionId:first.sessionId,roleId:'actor-a.png'})).status,400);
 const stream=async(input)=>{const response=await a.call('temporary-turn-start',input);assert.equal(response.status,200);const raw=await response.text();return raw.trim().split('\n').map(JSON.parse);};
 const input=payload(first,'temporary isolated exact'),events=await stream(input),done=events.at(-1);
 assert.equal(done.type,'done',JSON.stringify(events));assert.equal(done.result.text,'合成回复：temporary isolated exact');assert.equal(done.result.modelId,'gpt-6.2-sol');assert.equal(done.result.effort,'high');assert.ok(events.some(e=>e.type==='delta'));
 const firstWire=service.providerRequests[0];assert.equal(firstWire.model,'gpt-6.2-sol');assert.equal(firstWire.reasoning_effort,'high');assert.equal(firstWire.messages.at(-1).content,input.userText);assert.ok(!/角色 A 原位描述|角色 B 不应串入|真实原位世界书标记|A 原位消息|合成主人/.test(JSON.stringify(firstWire.messages)));assert.ok(!firstWire.tools);
 const second=await stream(payload(done.result,'second temporary only'));assert.equal(second.at(-1).type,'done');const raw=service.providerRequests.at(-1).messages;assert.equal(raw.at(-3).content,input.userText);assert.equal(raw.at(-2).content,done.result.text);
 const stale=await stream(payload(first,'must not stale'));assert.equal(stale.at(-1).type,'error');assert.equal(service.providerRequests.length,2);
 const cancelledInput=payload(second.at(-1).result,'停止临时'),response=await a.call('temporary-turn-start',cancelledInput),reader=response.body.getReader();assert.equal(response.status,200);const partial=await reader.read();assert.ok(!partial.done);assert.equal((await a.data('temporary-cancel',{sessionId:first.sessionId,requestId:cancelledInput.requestId})).cancelled,true);
 let tail='';const decoder=new TextDecoder();while(true){const next=await reader.read();if(next.done)break;tail+=decoder.decode(next.value,{stream:true});}tail+=decoder.decode();assert.ok(tail.includes('error'));
 const state=await a.data('temporary-read',{sessionId:first.sessionId});assert.equal(state.revision,2);assert.equal(state.messages.length,4);assert.equal(JSON.stringify(state.messages).includes('停止临时'),false);
 assert.deepEqual(await a.data('temporary-close',{sessionId:first.sessionId}),{closed:true});assert.equal((await a.call('temporary-read',{sessionId:first.sessionId})).status,409);
 assert.deepEqual(footprint(),afterBoot);assert.deepEqual(fixture.snapshot(),originalFiles);
 await service.stop();service=await startFixture(fixture);a=await login(service);assert.equal((await a.call('temporary-read',{sessionId:first.sessionId})).status,409);
 const fresh=await a.data('temporary-open');assert.deepEqual(fresh.messages,[]);assert.equal(fresh.revision,0);assert.deepEqual(footprint(),original);assert.deepEqual(fixture.snapshot(),originalFiles);
});

