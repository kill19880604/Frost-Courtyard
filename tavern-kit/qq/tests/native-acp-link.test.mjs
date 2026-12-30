import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createNativeAcpBackplane,createNativeAcpLink,withNativeAcpLink,takeNativeBackendGrant} from '../../adapters/native-acp-link.mjs';
const scope={channel:'web',accountId:'default-user',conversationId:'合成会话',roleId:'ordinary.png',actorId:'ordinary.png'};
const modelId='gemini-synthetic-interface',effort='high';
async function open(t,select=null){
 const token=randomBytes(32).toString('hex'),env={FROST_NATIVE_BACKEND_TOKEN:token,FROST_NATIVE_RUN_ID:'run-fixture'},grant=takeNativeBackendGrant(env);assert.equal(env.FROST_NATIVE_BACKEND_TOKEN,undefined);
 const q=new AbortController(),captured=[],count={admission:0,stream:0,wire:[]},s={source:'agy',modelId,effort,revision:'r1'};let mode='normal';
 // A real local byte stream speaks two ACP JSON-RPC methods. Nothing here
 // launches a third-party binary, opens a QQ socket, or uses an external key.
 const peer=net.createServer(socket=>{let buf='';socket.setEncoding('utf8');socket.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){const r=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);count.wire.push(r.method);
  if(r.method==='session/new')socket.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{sessionId:'fixture-session'}})+'\n');
  if(r.method==='session/prompt'){captured.push(r.params);socket.write(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'合成确认'}}}})+'\n');socket.end(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{stopReason:mode==='normal'?'end_turn':'cancelled'}})+'\n');}
 }});});await bindFixtureLoopback(peer);t.after(()=>new Promise(r=>peer.close(r)));
 const svc={quota:{captureAccount:()=>{count.admission++;return {signal:q.signal,generation:8};}},async runNativeTurn(opts){
  count.stream++;const client=net.connect(peer.address().port,'127.0.0.1');await once(client,'connect');const rows=client[Symbol.asyncIterator]();let pending='';
  const line=async()=>{while(!pending.includes('\n')){const d=await rows.next();if(d.done)throw Error('incomplete');pending+=String(d.value);}const i=pending.indexOf('\n'),s=pending.slice(0,i);pending=pending.slice(i+1);return JSON.parse(s);};
  try{client.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'session/new',params:{cwd:'isolated-fixture',mcpServers:[]}})+'\n');const created=await line();
  client.write(JSON.stringify({jsonrpc:'2.0',id:2,method:'session/prompt',params:{sessionId:created.result.sessionId,prompt:opts.messages,currentIndex:opts.currentMessageIndex,model:opts.modelId,effort:opts.effort}})+'\n');const chunk=await line();opts.onChunk(chunk.params.update.content.text);const res=await line();
  assert.equal(opts.webSearch,false);assert.equal(opts.channel,'web');return {stopReason:res.result.stopReason,text:'合成确认'};}finally{client.destroy();}
 }};
 const bp=createNativeAcpBackplane({grant,synthetic:true,getService:()=>svc,readSelected:(scope,preset)=>select?select(scope,preset,s):s});
 const server=http.createServer(async(req,res)=>{if(!await bp.handle(req,res)){res.writeHead(404);res.end();}});await bindFixtureLoopback(server);
 t.after(()=>{bp.close();server.closeAllConnections();return new Promise(r=>server.close(r));});
 const port=server.address().port,link=createNativeAcpLink({grant,port,synthetic:true}),host=withNativeAcpLink(null,link);
 return {host,s,grant,count,scope,port,mode:x=>mode=x,captured,revoke:()=>q.abort()};
}
const turns=async(a,p,cb)=>{const out=[];for await(const x of a.generate(p)){out.push(x);cb?.(x);}return out;};
const req=x=>({scope,modelId,effort,providerId:x.providerId,accountRef:x.accountRef,signal:new AbortController().signal});
const input=a=>({...a,requestId:'normal-1',messages:[{role:'system',content:'合成角色模板'},{role:'user',content:'你好'}],currentMessageIndex:1});
test('real 127.0.0.1 Web→Bridge stream→synthetic ACP JSON-RPC returns delta + exactly one end_turn; no QQ or external model',async t=>{
 const x=await open(t),lease=x.host.allocate({scope,source:'agy',modelId});try{
 const p=req(lease),a=await x.host.get(lease.providerId).admit(p);assert.equal(a.identity.generation,8);const out=await turns(a,input(p));
 assert.deepEqual(out,[{type:'delta',delta:'合成确认'},{type:'done',text:'合成确认'}]);assert.deepEqual(x.count.wire,['session/new','session/prompt']);assert.equal(x.captured[0].model,modelId);assert.equal(x.captured[0].effort,'high');assert.equal(x.captured[0].currentIndex,1);
 }finally{lease.release();}
});
test('changed model/effort/role or changed account selection is not generated; synthetic and production cannot be confused',async t=>{
 const x=await open(t),lease=x.host.allocate({scope,source:'agy',modelId}),p=req(lease),provider=x.host.get(lease.providerId);try{
 await assert.rejects(provider.admit({...p,modelId:'other'}));await assert.rejects(provider.admit({...p,effort:'low'}));const a=await provider.admit(p);
 x.s.revision='r2';await assert.rejects(turns(a,input(p)));assert.equal(x.count.stream,0);
 const wrong=createNativeAcpLink({grant:x.grant,port:x.port,synthetic:false}),l=wrong.allocate({scope,source:'agy',modelId});try{await assert.rejects(wrong.get(l.providerId).admit(req(l)),/同一安装/);}finally{l.release();}
 }finally{lease.release();}
});
test('lost canonical end_turn never becomes a persisted reply, spent ticket cannot start another session, aborted account generation stops before opening wire',async t=>{
 const x=await open(t),l=x.host.allocate({scope,source:'agy',modelId}),p=req(l),provider=x.host.get(l.providerId);
 try{x.mode('no-end');const a=await provider.admit(p);await assert.rejects(turns(a,input(p)));await assert.rejects(turns(a,input(p)));assert.equal(x.count.stream,1);
 const b=await provider.admit(p);x.revoke();await assert.rejects(turns(b,input(p)));assert.equal(x.count.stream,1);}finally{l.release();}
});
test('no grant means no service, health proof is not public, hosted HTTP descriptors cannot change tool or credential scopes',async t=>{
 assert.equal(takeNativeBackendGrant({}),null);assert.throws(()=>takeNativeBackendGrant({FROST_NATIVE_BACKEND_TOKEN:'bad',FROST_NATIVE_RUN_ID:'x'}));
 const x=await open(t);const h=await fetch('http://127.0.0.1:'+x.port+'/_native-backend/v1/health');assert.equal(h.status,403);
 const l=x.host.allocate({scope,source:'agy',modelId}),p=req(l);try{const a=await x.host.get(l.providerId).admit(p);await assert.rejects(turns(a,{...input(p),webSearch:true}));assert.equal(x.count.stream,0);}finally{l.release();}
});
test('protected one-turn role preset and scoped drawing select the role config while drawing execution remains separate and cannot use chat tools',async t=>{
 const seen=[],drawing={channel:'web',accountId:'default-user',roleId:'frost-native-drawing-writer.png',actorId:'drawing-writer',conversationId:'drawing-11111111-1111-4111-a111-111111111111'},id='synthetic-preset';
 const x=await open(t,(selection,preset,s)=>{seen.push({selection,preset});if(preset===id&&selection.roleId===scope.roleId)return {...s,effort:'max'};return s;});
 const l=x.host.allocate({scope,source:'agy',modelId,presetId:id}),p={...req(l),effort:'max'},pr=x.host.get(l.providerId);try{const a=await pr.admit(p);assert.equal((await turns(a,input(p))).at(-1).type,'done');assert.equal(x.captured[0].effort,'max');}finally{l.release();}
 const d=x.host.allocate({scope:drawing,source:'agy',modelId,presetId:id,selectionScope:scope}),q={...req(d),scope:drawing,effort:'max'},dp=x.host.get(d.providerId);try{const a=await dp.admit(q);assert.equal((await turns(a,input(q))).at(-1).type,'done');assert.equal(x.captured[1].effort,'max');const blocked=await dp.admit(q);await assert.rejects(turns(blocked,{...input(q),webSearch:true}));assert.equal(x.count.stream,2);}finally{d.release();}
 assert.ok(seen.every(r=>r.selection.roleId===scope.roleId&&r.preset===id));assert.throws(()=>x.host.allocate({scope,source:'agy',modelId,selectionScope:drawing}));
});

