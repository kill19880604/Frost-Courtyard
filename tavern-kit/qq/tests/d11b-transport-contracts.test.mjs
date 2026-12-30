import {reserveFixturePort} from './test-loopback-ports.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createQQStateStore } from '../state-store.mjs';
import { assignLegacyBindingOwners, bindingId, accountBinding } from '../core.mjs';
import { createDailyBudgetTracker } from '../policy.mjs';
import { workerRequestAllowed } from '../worker-scope.mjs';
import { startQQServer } from '../server.mjs';
import { readMcpResponse } from '../../../extensions/courtyard-workspace/mcp-client.js';
const root=fileURLToPath(new URL('../../..',import.meta.url));
const folder=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'fc-d11b-fixture-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
const A='10001', B='10002', peer='20001';
async function integration(t, options={}) {
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'fc-qq-channel-test-')), writes=[]; let account=A,socket=null,coordinator,port,missingAck=false,worker=false,workerStarts=0,workerToken='',tick=0;
  const runtime={root,base:d,data:d,source:d,characters:()=>[{file:'A.png',name:'A'},{file:'B.png',name:'B'}],
    provisionBinding(){},prepareAdapter(){},prepareWorker:async(_b,_s,k)=>{worker=true;workerStarts++;workerToken=k;},alive:n=>n==='worker-browser'?worker:true,
    stopAll:async()=>{worker=false;},authorizeWorker(){},releaseWorker(){}};
  class Socket extends EventTarget {
    readyState=1;
    payload(v){if(this.readyState===1)this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(v)}));}
    send(body){const{echo,action,params}=JSON.parse(body);
      if(action.startsWith('send_'))writes.push({account,action,params});
      if(missingAck&&action.startsWith('send_'))return;
      const receipt=action==='get_login_info'?{user_id:account}:action==='get_image'?(options.fixtureImage?{base64:options.fixtureImage.toString('base64')}:{}):{message_id:String(writes.length)};
      queueMicrotask(()=>this.payload({status:'ok',echo,data:receipt}));
    }
    close(){if(this.readyState===1){this.readyState=3;this.dispatchEvent(new Event('close'));}}
  }
  async function start(){
    coordinator=startQQServer({runtime,port:await reserveFixturePort(),backend:{mode:'external',onebotUrl:'ws://127.0.0.1:1/fixture'},
      workspaceFile:path.join(d,'workspace.json'),oneBotOptions:{socketFactory:()=>{socket=new Socket();queueMicrotask(()=>socket.dispatchEvent(new Event('open')));return socket;},retryMs:10,timeoutMs:90},
      monitorMs:12,sendPacing:false,...options});
    await once(coordinator.server,'listening');port=coordinator.server.address().port;
  }
  async function req(route,body,who='web'){
    const req=http.request({hostname:'127.0.0.1',port,path:route,method:body===undefined?'GET':'POST',
      headers:{origin:who==='worker'?'http://127.0.0.1:8001':'http://127.0.0.1:8000','Content-Type':'application/json',
        ...(options.bridgeToken&&{'X-Tavern-Token':who==='worker'?workerToken:options.bridgeToken})}});
    const rx=once(req,'response');req.end(body===undefined?undefined:JSON.stringify(body));const [res]=await rx;return {code:res.statusCode,data:JSON.parse((await buffer(res)).toString())};
  }
  const rpc=async(id,method,params)=>{
    const response=await fetch('http://127.0.0.1:'+port+'/mcp',{method:'POST',headers:{Origin:'http://127.0.0.1:8000','Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
    return readMcpResponse(response);
  };
  async function api(...args){const r=await req(...args);assert.equal(r.code,200,JSON.stringify(r));return r.data;}
  const state=()=>api('/api/state');
  const set=async(route,body)=>{const s=await state();return api(route,{...body,account:s.preferenceAccount,revision:s.revision});};
  async function bind(name='A.png',source='custom',settings={}){return set('/api/binding',{kind:'private',target:peer,character:name,source,model:'fixture-no-network',enabled:true,label:name,...(options.qqCorePilot && !options.qqCorePilot.toolContract ? {imageMode:'off',voiceMode:'off'}:{}),...settings});}
  async function login(){await api('/api/prepare',{});await until(state,s=>s.account===account);}
  const stop=async()=>{if(coordinator){await coordinator.close();coordinator=null;}};
  const inject=(id,images=[])=>socket.payload({post_type:'message',message_type:'private',self_id:account,user_id:peer,message_id:id,time:++tick,message:[{type:'text',data:{text:'synthetic message'}},...images]});
  if (options.seed) await options.seed(d); await start();t.after(async()=>{await stop();fs.rmSync(d,{recursive:true,force:true});});
  return {req,api,rpc,state,set,bind,login,inject,writes,dir:d,start,stop,workerStarts:()=>workerStarts,saved:()=>JSON.parse(fs.readFileSync(path.join(d,'store/state.json'))),
    drop:v=>missingAck=v, changeAccount:async a=>{account=a;socket.close();await until(state,s=>s.account===a);}};
}
const pref=(account,enabled,revision=1)=>({account,revision,accounts:{[account]:{enabled,sessions:{}}}});
async function until(fn,check,timeoutMs=12000){const end=performance.now()+timeoutMs;let v;do{v=await fn();if(check(v))return v;await sleep(20);}while(performance.now()<end);throw Error('fixture condition timed out: '+JSON.stringify(v?.queue?{queue:v.queue,status:v.replyStatus,error:v.error,jobs:v.jobs?.slice(0,2)}:v));}

test('R01: refused pause stays effective, unclean boot requires review, explicit recovery and clean boot keep user intent', async t=>{
 const d=folder(t),file=path.join(d,'state.json'), s=createQQStateStore({file});
 await s.commitPreference({prepare:()=>({replyPreferences:pref(A,true)})});
 const original=fs.promises.rename;fs.promises.rename=async(a,b,...r)=>{if(b===file)throw Object.assign(Error('fixture storage full'),{code:'ENOSPC'});return original(a,b,...r)};
 try{await assert.rejects(s.commitPreference({immediatePause:{account:A,globalFalse:true},prepare:()=>({replyPreferences:pref(A,false,2)})}));}finally{fs.promises.rename=original;}
 assert.equal(s.committedPreferences(A).enabled,true);assert.equal(s.effectivePreferences(A).enabled,false);assert.match(s.holdReasons(A).global,/未保存/);
 const crash=createQQStateStore({file});assert.equal(crash.effectivePreferences(A).enabled,false);
 await crash.commitPreference({confirmation:{account:A},prepare:()=>({replyPreferences:pref(A,true,3)})});
 assert.equal(crash.effectivePreferences(A).enabled,true);await crash.closeClean();
 const clean=createQQStateStore({file});assert.equal(clean.effectivePreferences(A).enabled,true); await clean.closeClean();
});
test('R01 Windows: temporary sharing EPERM retries the identical flushed file; no waiting work exists until rename succeeds',async t=>{
 const d=folder(t),file=path.join(d,'state.json'),s=createQQStateStore({file});
 const rename=fs.promises.rename,seen=[];
 let entered,release;const hit=new Promise(r=>entered=r),proceed=new Promise(r=>release=r);
 fs.promises.rename=async function renameFixture(from,to,...extra){
   if(to!==file)return rename.call(this,from,to,...extra);
   seen.push({from,to,bytes:fs.readFileSync(from)});
   if(seen.length===1)throw Object.assign(Error('temporary sharing fixture'),{code:'EPERM',syscall:'rename'});
   if(seen.length===2){entered();await proceed;}
   return rename.call(this,from,to,...extra);
 };
 const job={id:'fixture','eventId':'scoped-event',status:'queued',account:A};
 const commit=s.commitInbound(job,{beforeCommit:()=>true,trim:v=>v});
 try{
   if(process.platform==='win32'){
     await hit;assert.equal(s.state.jobs.length,0);assert.equal(JSON.parse(fs.readFileSync(file)).jobs.length,0);
     assert.equal(seen[0].from,seen[1].from);assert.equal(seen[0].to,seen[1].to);assert.deepEqual(seen[0].bytes,seen[1].bytes);
     release();assert.equal(await commit,true);assert.equal(s.state.jobs.length,1);assert.equal(seen.length,2);
     assert.equal(JSON.parse(fs.readFileSync(file)).jobs[0].id,'fixture');
   }else{await assert.rejects(commit,{code:'EPERM'});assert.equal(seen.length,1);assert.equal(s.state.jobs.length,0);}
 }finally{release();fs.promises.rename=rename;}
 await s.closeClean();
});
test('R01 Windows: persistent EPERM is bounded, fails the commit and keeps pause effective across restart',async t=>{
 const d=folder(t),file=path.join(d,'state.json'),s=createQQStateStore({file});
 await s.commitPreference({prepare:()=>({replyPreferences:pref(A,true)})});
 const rename=fs.promises.rename,attempts=[];
 fs.promises.rename=async function renameFixture(from,to,...extra){
   if(to!==file)return rename.call(this,from,to,...extra);
   attempts.push([from,fs.readFileSync(from).toString('utf8')]);throw Object.assign(Error('persistent sharing fixture'),{code:'EPERM',syscall:'rename'});
 };
 try{
   const stop=s.commitPreference({immediatePause:{account:A,globalFalse:true},prepare:()=>({replyPreferences:pref(A,false,2)})});
   assert.equal(s.effectivePreferences(A).enabled,false);
   await assert.rejects(stop,{code:'EPERM'});
   assert.equal(attempts.length,process.platform==='win32'?6:1);
   assert(attempts.every(a=>a[0]===attempts[0][0] && a[1]===attempts[0][1]));
   assert.equal(s.committedPreferences(A).enabled,true);assert.equal(s.effectivePreferences(A).enabled,false);assert.match(s.holdReasons(A).global,/未保存/);
   assert.equal(JSON.parse(fs.readFileSync(file)).replyPreferences.accounts[A].enabled,true);
 }finally{fs.promises.rename=rename;}
 const restart=createQQStateStore({file});assert.equal(restart.effectivePreferences(A).enabled,false);
 await restart.closeClean();
});
test('P06: two synthetic accounts with the same peer retain distinct roles and separate history over a restart',async t=>{
 const x=await integration(t);await x.login();const a=await x.bind('A.png');await x.set('/api/enabled',{enabled:true});x.inject('1');
 await until(x.state,s=>s.queue.waiting===1);await x.changeAccount(B);const b=await x.bind('B.png');assert.notEqual(a.id,b.id);
 assert.deepEqual((await x.state()).bindings.map(v=>v.character),['B.png']);assert.equal((await x.api('/api/history?id='+a.id)).total,0);
 await x.set('/api/enabled',{enabled:true});x.inject('1');await until(x.state,s=>s.queue.waiting===1);
 assert.equal((await x.api('/api/history?id='+b.id)).total,1);await x.stop();await x.start();await x.login();
 assert.deepEqual((await x.state()).bindings.map(v=>v.character),['B.png']);await x.changeAccount(A);
 assert.deepEqual((await x.state()).bindings.map(v=>v.character),['A.png']);assert.equal((await x.api('/api/history?id='+a.id)).total,1);
 assert.equal(x.writes.length,0);
});
test('R02 ambiguous archive requires explicit same-account association; both originals stay untouched and foreign records are never merged',async t=>{
 const old=bindingId('private',peer), rec=account=>JSON.stringify([{role:'manual',jobId:'old',text:'archived '+account}]);
 const x=await integration(t,{ seed:d=>{const p=path.join(d,'store');fs.mkdirSync(p);fs.writeFileSync(path.join(p,'state.json'),JSON.stringify({jobs:[],bindings:[{kind:'private',target:peer,id:old,character:'A.png'}],seen:[],enabled:false,token:'fixture'}));for(const account of [A,B])fs.writeFileSync(path.join(p,account+'-'+old+'.json'),rec(account));}});
 await x.login();const a=await x.bind();let s=await x.state();assert(s.bindings[0].canAssociateLegacyHistory);assert.equal((await x.api('/api/history?id='+a.id)).total,0);
 await x.api('/api/binding/associate-history',{id:a.id,confirmed:true,account:A,revision:s.revision});
 assert.equal((await x.api('/api/history?id='+a.id)).messages[0].text,'archived '+A);
 await x.changeAccount(B);assert.equal((await x.api('/api/history?id='+a.id)).total,0);
 for(const acc of [A,B]) assert.equal(fs.readFileSync(path.join(x.dir,'store',acc+'-'+old+'.json'),'utf8'),rec(acc));
});
test('R09/R13: rejected history write does not queue/dispatch; replay adds once; missing required image holds before model invocation',async t=>{
 const x=await integration(t);await x.login();const a=await x.bind();await x.set('/api/enabled',{enabled:true});
 const old=fs.writeFileSync;fs.writeFileSync=function(f,...args){if(String(f).startsWith(x.dir)&&String(f).endsWith('.pending.tmp'))throw Object.assign(Error('synthetic'),{code:'ENOSPC'});return old.call(this,f,...args)};
 try{x.inject('receipt');await until(x.state,s=>s.error.includes('未持久化'));assert.equal((await x.state()).queue.waiting,0);}finally{fs.writeFileSync=old;}
 x.inject('receipt',[{type:'image',data:{file:'synthetic-missing'}}]);x.inject('receipt',[{type:'image',data:{file:'synthetic-missing'}}]);
 await until(x.state,s=>s.jobs.length===1&&s.jobs[0].status==='held');assert.equal(x.saved().seen.length,1);
 const h=await x.api('/api/history?id='+a.id);assert.equal(h.total,1);assert.equal(h.messages[0].mediaStatus.missing,1);assert.equal(h.messages[0].mediaStatus.reasons[0].code,'UNAVAILABLE');
 assert.equal((await x.api('/worker/next',{},'worker')).job,null);assert.equal(x.writes.length,0);
});
test('R11: manual delivery with a dropped response is attempted once across repeated requests, refresh and full restart',async t=>{
 const x=await integration(t);await x.login();const a=await x.bind();await x.set('/api/enabled',{enabled:true});x.drop(true);
 const s=await x.state();const body={id:a.id,text:'isolated',account:A,revision:s.revision,operationId:'manual-lost-result'};
 const first=await x.req('/api/manual',body);assert.notEqual(first.code,200);assert.equal(x.writes.length,1);
 assert.equal((await x.req('/api/manual',body)).code,409);await x.stop();await x.start();await x.login();
 assert.equal((await x.req('/api/manual',body)).code,409);assert.equal((await x.state()).manualReview.length,1);assert.equal(x.writes.length,1);
 assert.equal((await x.api('/api/manual/status?account='+A+'&operationId='+body.operationId)).status,'uncertain');
 await x.api('/api/manual/reconcile',{id:a.id,account:A,operationId:body.operationId,decision:'seen'});assert.equal((await x.state()).manualReview.length,0);assert.equal(x.writes.length,1);
 x.drop(false);const v=await x.state();const fresh={...body,text:'another intentional message',revision:v.revision,operationId:'different-id-confirmed'};
 assert.equal((await x.req('/api/manual',fresh)).code,200);assert.equal((await x.req('/api/manual',fresh)).code,200);assert.equal(x.writes.length,2);
});
test('R04: normally authorized legacy worker can read its scoped memory and complete an ordinary turn using its distinct launch credential',async t=>{
 const x=await integration(t,{bridgeToken:'fixture-desktop-only-token'});await x.login();const a=await x.bind();await x.set('/api/enabled',{enabled:true});
 await x.api('/worker/heartbeat',{},'worker');x.inject('scoped');await until(x.state,s=>s.queue.waiting===1);
 const {job}=await x.api('/worker/next',{},'worker');assert.equal(job.binding.id,a.id);
 const memory=await x.api('/api/memory?scope='+encodeURIComponent(JSON.stringify(['qq',A,a.id])),undefined,'worker');assert(Array.isArray(memory.facts));
 await x.api('/worker/complete',{id:job.id,output:[{type:'text',text:'scoped fixture'}]},'worker');assert.equal(x.writes.length,1);
});
test('R12: 250 simultaneous inbound events with the worker held preserve first 200 globally; overload is visible, no call leaks out',async t=>{
 const x=await integration(t);await x.login();await x.bind();await x.set('/api/enabled',{enabled:true});
 for(let i=1;i<=250;i++) x.inject(String(i));
 // Completion is the persisted admission count, not the duration of 200 flushed disk transactions.
 const s=await until(x.state,s=>s.queue.waiting===200&&s.queue.refused===50&&s.queue.used===200,30000);assert.equal(s.queue.refused,50);assert.equal(s.queue.limit,200);assert.equal(x.saved().jobs.length,200);
 assert.deepEqual(x.saved().jobs.map(j=>j.eventId.split(':').at(-1)),Array.from({length:200},(_,i)=>String(i+1)));
 assert.equal(x.writes.length,0);
});
// Independent, pinned fixture for the one plain-text QQ turn; no second model call.
const frozenProfile = {
  resolveInput:async()=>({worldInfos:[],persona:{}}),
  referencePlan:async({scope,providerId,modelId,effort,history,userText,webSearch})=>({
    version:1,scope,providerId,modelId,effort:effort ?? 'auto',messages:[...history,{role:'user',content:userText}],
    activeLoreIds:[],skippedLoreIds:[],tokens:null,tokenBudget:null,loreBudget:null,toolPermissions:{webSearch:Boolean(webSearch),allowOwnerMemory:false}
  }),
};
test('D4 opt-in: one verified account/role/source generates via the common service and delivers once without creating a legacy worker',async t=>{
 const turns=[], provider={async *generate(inputs){turns.push(inputs); yield {type:'delta',text:'synthetic '};yield {type:'done',text:'synthetic reply'};}};
 const x=await integration(t,{qqCorePilot:{ ...frozenProfile,enabled:true,parityVerified:true,account:A,character:'A.png',source:'custom',providerId:'fixture.provider',releaseId:'fixture-R1',
     checkEligibility:async()=>({available:true}) },
   chatProviders:{ get(id){assert.equal(id,'fixture.provider');return provider;},current(){throw Error('must never substitute a different provider');} }});
 await x.login();let {id}=await x.bind();await x.set('/api/enabled',{enabled:true});
 x.inject('one');x.inject('one');await until(x.state,s=>s.jobs[0]?.status==='done');assert.equal(x.workerStarts(),0);
 assert.equal(turns.length,1);assert.equal(turns[0].scope.accountId,A);assert.equal(turns[0].scope.conversationId,id);
 assert.equal(turns[0].toolPermissions.allowOwnerMemory,false);assert.equal(turns[0].modelId,'fixture-no-network');
 assert.equal(x.writes.length,1);assert.equal(x.writes[0].params.message[0].data.text,'synthetic reply');
 await x.stop();await x.start();await x.login();x.inject('one');await sleep(75);assert.equal(x.writes.length,1);assert.equal(x.workerStarts(),0);
});
test('D4 opt-in: partial model stream ends without done => user-visible review and zero transport attempts, no silent fallback',async t=>{
 const p={async *generate(){yield {type:'delta',text:'unfinished'};}};
 const x=await integration(t,{qqCorePilot:{...frozenProfile,enabled:true,parityVerified:true,account:A,character:'A.png',source:'deepseek',providerId:'fixture.deepseek',releaseId:'fixture-R2',checkEligibility:async()=>({available:true})},chatProviders:{get:()=>p}});
 await x.login();await x.bind('A.png','deepseek');await x.set('/api/enabled',{enabled:true});x.inject('partial');
 const s=await until(x.state,s=>s.jobs[0]?.status==='review');assert.match(s.jobs[0].error,/完成回执/);assert.equal(x.workerStarts(),0);assert.equal(x.writes.length,0);
});
test('D4: a changed frozen requirement holds the actual turn before a model or transport call, even with an earlier release parity stamp',async t=>{
 let calls=0;
 const x=await integration(t,{qqCorePilot:{...frozenProfile,referencePlan:async a=>({...await frozenProfile.referencePlan(a),activeLoreIds:['fixture-world:7']}),
      enabled:true,parityVerified:true,account:A,character:'A.png',source:'custom',providerId:'fixture.provider',releaseId:'fixture-R1',checkEligibility:async()=>({available:true})},
   chatProviders:{get:()=>({async *generate(){calls++;yield{type:'done',text:'not expected'};}})}});
 await x.login();await x.bind();await x.set('/api/enabled',{enabled:true});x.inject('mismatch');
 const s=await until(x.state,s=>s.jobs[0]?.status==='review');assert.match(s.jobs[0].error,/activeLoreIds/);
 assert.equal(calls,0);assert.equal(x.writes.length,0);assert.equal(x.workerStarts(),0);
});
test('D4 shared tools: actual Web MCP, QQ Work trial and QQ AGY invoke one orchestration; plan order, scopes, budgets and text/media delivery stay consistent',async t=>{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==','base64');
 let x;const observed=[],sessions=new Map(),providerImages=[],acpImages=[];
 const calls=[
  ['tavern_plan',{steps:['search','image','speech'],goal:'合成资料、画图、朗读'}],
  ['tavern_search',{query:'synthetic public fixture',url:null,requiresLogin:false}],
  ['tavern_image',{prompt:'white dragon',mode:'preview',height:512,width:512,seed:3}],
  ['tavern_speech',{text:'fixture voice',mode:'preview',speed:1}]
 ];
 const turnText='甲'.repeat(75)+'。'+'乙'.repeat(75)+'。';
 async function workflow(invoke){
  const result=[];
  for(let i=0;i<calls.length;i++){
   const [name,args]=calls[i];const v=await invoke(name,args,'call-'+i);result.push(v);
   if(name==='tavern_image'){const duplicate=await invoke(name,args,'another-image-rpc');assert.deepEqual(duplicate,v);}
  }return result;
 }
 const fakeMedia=(type,step)=>async(args,ctx)=>{
  observed.push({step,channel:ctx.channel,origin:{...ctx.origin}});
  const suffix=ctx.channel+'-'+observed.length+(type==='image'?'.png':'.wav'),url='/user/'+(type==='image'?'images/':'files/')+suffix,file=path.join(x.dir,url.slice(1));
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,type==='image'?png:Buffer.from('fixture WAVE'));
  return {artifact:{type,url,title:'synthetic fixture'}};
 };
 const executors={search:async(args,ctx)=>{observed.push({step:'search',channel:ctx.channel,origin:{...ctx.origin}});return {provider:'fixture',sources:[{title:'fixture',url:'https://example.invalid/fixture',text:'synthetic'}]};},image:fakeMedia('image','image'),speech:fakeMedia('audio','speech')};
 const provider={describe:()=>({capabilities:['text','vision','tavern-tools-v1']}),async *generate(input){
  providerImages.push(input.images);assert.equal(input.scope.channel,'qq');assert.equal(input.toolPermissions.allowOwnerMemory,false);
  await workflow((name,args,callId)=>input.metadata.toolPort.invoke({name,arguments:args,callId}));
  yield {type:'done',text:turnText};
 }};
 const quota={config:{defaultModel:'fixture-no-network',groupEnabled:true},async refresh(){},evaluate:modelId=>({allowed:true,modelId}),snapshot:()=>({})};
 const acp={alive:true,generation:1,async createSession(o){
  const id='fixture-acp-'+sessions.size;const env=o.mcpServers?.[0]?.env||[];
  sessions.set(id,Object.fromEntries(env.map(r=>[r.name,r.value])));return {sessionId:id,availableModels:[{modelId:o.modelId||'fixture-no-network',name:'fixture'}]};
 },async setModel(){},async closeSession(){},close(){this.alive=false},async prompt(id,blocks){
  const info=sessions.get(id);assert.equal(info.TAVERN_MCP_ALLOW_OWNER,'0');
  acpImages.push(blocks.filter(b=>b.type==='image'));
  await workflow((name,args,callId)=>x.api('/api/agy/tool',{session:info.TAVERN_TOOL_SESSION,name,args,id:callId}));
  return {text:turnText,stopReason:'end_turn'};
 }};
 const compare={...frozenProfile,referencePlan:async a=>{
   const r=await frozenProfile.referencePlan(a);if(a.images?.length)r.messages.at(-1).content=[{type:'text',text:a.userText},...a.images.map(i=>i.type==='image_url'?i:({type:'image_url',image_url:{url:'data:'+i.mimeType+';base64,'+i.data}}))];return r;
 }};
 x=await integration(t,{fixtureImage:png,agentExecutors:executors,agyOptions:{client:acp,quota},qqCorePilot:{...compare,toolContract:'shared-agent-v1',enabled:true,parityVerified:true,account:A,character:'A.png',source:'custom',providerId:'fixture-work',releaseId:'tavern-tools-v1',checkEligibility:async()=>({available:true})},chatProviders:{get(id){return id==='fixture-work'?provider:undefined;}},seed:d=>{fs.mkdirSync(path.join(d,'characters'),{recursive:true});fs.writeFileSync(path.join(d,'characters','A.png'),png);}});
 await x.login();const cfg={webSearch:true,imageMode:'preview',voiceMode:'preview',segmentLength:80,split:true,policy:{enabled:true,dailyImageLimit:2,dailyVoiceLimit:2}};
 const web=await x.api('/api/agent/session',{origin:{chatId:'fixture-web',avatar:'A.png',name:'A'},config:cfg});
 await workflow(async(name,args,callId)=>{const r=await x.rpc(callId,'tools/call',{name,arguments:args,_meta:{'local.tavern/context':{channel:'web',id:web.id}}});assert.equal(r.isError,false,JSON.stringify(r));return r.structuredContent;});
 assert.deepEqual(observed.map(o=>o.step),['search','image','speech']);
 const binding=await x.bind('A.png','custom',cfg);await x.set('/api/enabled',{enabled:true});
 // No real fetch: fake OneBot get_image returns the local synthetic image bytes.
 x.inject('with-tools',[{type:'image',data:{file:'fixture-img'}}]);x.inject('with-tools',[{type:'image',data:{file:'fixture-img'}}]);
 let s=await until(x.state,s=>s.jobs[0]?.status==='done'||s.jobs[0]?.status==='review',20000);assert.equal(s.jobs[0].status,'done',s.jobs[0].error);
 assert.equal(providerImages.length,1);assert.equal(providerImages[0][0].data,png.toString('base64'));
 assert.deepEqual(x.writes.map(w=>w.params.message[0].type),['text','text','image','record']);
 assert.equal(x.workerStarts(),0);
 const workWrites=x.writes.map(w=>w.params.message[0].type),workBudgets=Object.values(x.saved().policyBudgets);
 assert.equal(workBudgets.length,1);assert.equal(workBudgets[0].image,1);assert.equal(workBudgets[0].voice,1);
 await x.stop();
 x=await integration(t,{fixtureImage:png,agentExecutors:executors,agyOptions:{client:acp,quota},seed:d=>{fs.mkdirSync(path.join(d,'characters'),{recursive:true});fs.writeFileSync(path.join(d,'characters','A.png'),png);}});
 await x.login();const agyBinding=await x.bind('A.png','agy',cfg);assert.equal(agyBinding.id,binding.id);await x.set('/api/enabled',{enabled:true});x.inject('legacy-agy',[{type:'image',data:{file:'fixture-img'}}]);
 s=await until(x.state,s=>s.jobs.at(-1)?.status==='done'||s.jobs.at(-1)?.status==='review',20000);assert.equal(s.jobs.at(-1).status,'done',s.jobs.at(-1).error);
 assert.equal(acpImages.length,1);assert.equal(acpImages[0][0].data,png.toString('base64'));
 assert.deepEqual(x.writes.map(w=>w.params.message[0].type),workWrites);
 assert.deepEqual(observed.map(o=>o.step),['search','image','speech','search','image','speech','search','image','speech']);
 assert(observed.slice(0,3).every(o=>o.channel==='web'&&!o.origin.account));assert(observed.slice(3).every(o=>o.channel==='qq'&&o.origin.account===A&&o.origin.bindingId===binding.id));
 const budgets=Object.values(x.saved().policyBudgets);assert.equal(budgets.length,1);assert.equal(budgets[0].image,1);assert.equal(budgets[0].voice,1);assert.equal(x.writes.length,4);
});
test('D4 unverified tool-enabled route remains on legacy; declared port without a completed plan cannot send',async t=>{
 let calls=0;
 const plain={async *generate(){calls++;yield{type:'done',text:'unaudited'};}};
 const base={...frozenProfile,enabled:true,parityVerified:true,account:A,character:'A.png',source:'custom',providerId:'fixture-work',releaseId:'text-only',checkEligibility:async()=>({available:true})};
 const x=await integration(t,{qqCorePilot:base,chatProviders:{get:()=>plain}});
 await x.login();await x.bind('A.png','custom',{webSearch:true});await x.set('/api/enabled',{enabled:true});x.inject('legacy');
 await until(x.state,s=>s.queue.waiting===1);assert.equal(calls,0);
 await x.api('/worker/heartbeat',{},'worker');const {job}=await x.api('/worker/next',{},'worker');assert(job);await x.api('/worker/complete',{id:job.id,output:[{type:'text',text:'legacy fixture'}]},'worker');
 assert.equal(x.writes.length,1);
 const y=await integration(t,{qqCorePilot:{...base,toolContract:'shared-agent-v1'},chatProviders:{get:()=>({describe:()=>({capabilities:['text','tavern-tools-v1']}),async *generate({metadata}){await metadata.toolPort.invoke({name:'tavern_plan',callId:'plan',arguments:{steps:['image'],goal:'fixture'}});yield{type:'done',text:'finished?'};}})}});
 await y.login();await y.bind();await y.set('/api/enabled',{enabled:true});y.inject('incomplete');
 const s=await until(y.state,s=>s.jobs[0]?.status==='review');assert.match(s.jobs[0].error,/工具计划未确认完成/);assert.equal(y.writes.length,0);
});
test('R02: unambiguous v1 keeps its history ID; ambiguous ownership is inert and separate new profiles get distinct IDs',()=>{
 const old=bindingId('private',peer), b={id:old,kind:'private',target:peer};
 const s={bindings:[{...b}],jobs:[]};assignLegacyBindingOwners(s,[A+'-'+old+'.json']);
 assert.equal(accountBinding(s,A,bindingId('private',peer,A)).id,old);assert.equal(accountBinding(s,B,old),null);
 const ambiguous={bindings:[{...b}],jobs:[{account:A,binding:b},{account:B,binding:b}]};assignLegacyBindingOwners(ambiguous);
 assert.equal(ambiguous.bindings[0].associationPending,true);assert.equal(accountBinding(ambiguous,A,old),null);
 assert.notEqual(bindingId('private',peer,A),bindingId('private',peer,B));
});
test('R08: parallel reservations respect cap before execution, same operation does not reserve twice, failed or unconfirmed outcomes reconcile',()=>{
 const s={},q=createDailyBudgetTracker(s),req={account:A,bindingId:'alpha',kind:'image',limit:1};
 const x=q.reserve({...req,stepKey:'1'});assert(x.allowed);assert.equal(q.reserve({...req,stepKey:'1'}).allowed,false);assert.equal(q.reserve({...req,stepKey:'2'}).allowed,false);
 const res={...req,date:x.date,token:x.token};q.settle({...res,uncertain:true}); assert.equal(q.checkBudget(req).allowed,false);
 assert(q.settle({...res,success:false}));const y=q.reserve({...req,stepKey:'2'});assert(y.allowed);
 assert(q.settle({...req,date:y.date,token:y.token,success:true}));assert.equal(q.settle({...req,date:y.date,token:y.token,success:true}),false);
 assert.equal(q.checkBudget(req).used,1);assert(q.checkBudget({...req,account:B}).allowed);
});
test('R08: interrupted image/voice reservations stay visible across clean restart; owner can charge or release once without executing any tool',async t=>{
 const id=bindingId('private',peer,A), date='2026-12-18', key=A+':'+id+':'+date;
 const x=await integration(t,{seed:d=>{
   const p=path.join(d,'store');fs.mkdirSync(p);fs.writeFileSync(path.join(p,'state.json'),JSON.stringify({jobs:[],seen:[],enabled:false,token:'fixture',bindings:[{account:A,id,kind:'private',target:peer,character:'A.png'}],
     policyBudgets:{[key]:{image:0,voice:0,steps:[],reserved:{'image:one':{kind:'image',at:101},'voice:two':{kind:'voice',at:202,status:'review'}}}}}));
 }});
 await x.login();const entries=(await x.api('/api/budgets/review?account='+A)).entries;assert.equal(entries.length,2);assert(!entries.some(row=>'token' in row));
 await x.stop();await x.start();await x.login();assert.deepEqual((await x.state()).budgetReview,entries);
 const args={id,account:A,receipt:entries[0].receipt,decision:'generated'};
 const rename=fs.promises.rename;fs.promises.rename=async function(a,b){if(String(b)===path.join(x.dir,'store/state.json'))throw Error('synthetic write failure');return rename.call(this,a,b);};
 try{assert.notEqual((await x.req('/api/budgets/reconcile',args)).code,200);}finally{fs.promises.rename=rename;}
 assert.equal((await x.state()).budgetReview.length,2);
 await x.api('/api/budgets/reconcile',args);assert.equal((await x.req('/api/budgets/reconcile',args)).code,409);
 await x.api('/api/budgets/reconcile',{...args,receipt:entries[1].receipt,decision:'not-generated'});const b=x.saved().policyBudgets[key];assert.equal(b.image,1);assert.equal(b.voice,0);assert.deepEqual(b.reserved,{});
 assert.equal((await x.state()).budgetReview.length,0);assert.equal(x.writes.length,0);
});
test('R04: validated worker receives its own active task scope; owner/other roles and expired grants are not selected by the authorization policy',()=>{
 const job={id:'task-1',account:A,binding:{id:'role1'},status:'working',expires:50};
 const q=new URLSearchParams({scope:JSON.stringify(['qq',A,'role1'])});const act={method:'GET',path:'/api/memory',job,now:20,query:q};
 assert(workerRequestAllowed(act));assert.equal(workerRequestAllowed({...act,now:51}),false);
 assert.equal(workerRequestAllowed({...act,query:new URLSearchParams({scope:JSON.stringify(['qq',B,'role1'])})}),false);
 assert.equal(workerRequestAllowed({...act,path:'/api/memory/owner'}),false);
});
