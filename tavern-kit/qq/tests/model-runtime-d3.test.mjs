import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { AgyAcpClient } from '../../agy/acp-client.mjs';
import { createAgyQuotaGuard } from '../../agy/quota.mjs';
import { compilePromptPlan, comparePromptPlans, createGuardedPromptAssembler } from '../../core/prompt-compiler.mjs';
import { createChatProvider } from '../../core/chat-provider.mjs';
import { createConversationService } from '../../core/conversation.mjs';
import { createChatCompletionsProvider } from '../../adapters/openai-compatible-provider.mjs';

import {createAgyChatProvider} from '../../adapters/agy-chat-provider.mjs';
import {evaluateFrozenWorldInfo} from '../../adapters/frozen-lore-1_19/index.mjs';
import {createCredentialObservations,createProviderEvidence,quotaText,classifyCustomEndpoint} from '../../core/provider-status.mjs';
const web={channel:'web',conversationId:'fixture'}, qq={channel:'qq',accountId:'A',actorId:'local.contact',conversationId:'fixture'};
const base={scope:web,providerId:'fixture-work',modelId:'fixture-exact',effort:'high'};
const turn={...base,requestId:'fixture-1',userText:'冰 云',character:{name:'雪'},persona:{name:'客'}};
const events=async it=>{const a=[];for await(const e of it)a.push(e);return a;};
const testWords=(s,{modelId})=>{assert.equal(modelId,'fixture-exact');return s.trim().split(/\s+/).filter(Boolean).length;};
const line=(delta='',finish=null)=>'data: '+JSON.stringify({choices:[{index:0,delta:{content:delta},finish_reason:finish}]})+'\r\n\r\n';
async function localhost(t){
  let mode='ok';const posts=[];
  const server=http.createServer(async(req,res)=>{
    if(req.url==='/v1/models'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({data:[{id:'fixture-exact'}]}));}
    if(req.url!=='/v1/chat/completions'){res.writeHead(404);return res.end();}
    let body='';for await(const c of req)body+=c;posts.push(JSON.parse(body));
    res.setHeader('Content-Type','text/event-stream');
    if(mode==='abort'){res.write(line('待'));return;}
    const data=Buffer.from(line('霜')+(mode==='bare-marker' || mode==='eof'?'':line('',mode==='limit'?'length':'stop'))+(mode==='eof'?'':'data: [DONE]\r\n\r\n'));
    const offset=data.indexOf(Buffer.from('霜'))+1;res.write(data.subarray(0,offset));
    setImmediate(()=>res.end(data.subarray(offset)));
  });
  await bindFixtureLoopback(server);t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
  return {baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',posts,mode:v=>mode=v};
}

test('P02 stable worldbook match: 4 secondary logics, constant/disabled, before/after/depth, immutable order',async()=>{
  const opts={...turn,worldInfos:[
    {uid:1,order:100,key:['冰'],selective:true,keysecondary:['云','月'],selectiveLogic:0,position:0,content:'之前 {{char}}'},
    {uid:2,order:90,key:['冰'],selective:true,keysecondary:['云','月'],selectiveLogic:1,position:1,content:'之后'},
    {uid:3,order:80,key:['冰'],selective:true,keysecondary:['雨','月'],selectiveLogic:2,position:4,depth:1,role:2,content:'深度'},
    {uid:4,order:70,key:['冰'],selective:true,keysecondary:['云','月'],selectiveLogic:3,content:'不进'},
    {uid:5,order:60,constant:true,content:'常驻'},
    {uid:6,disable:true,constant:true,content:'禁用'},
  ],systemPrompt:'{{user}}，{{char}}。'};
  const original=structuredClone(opts),p=await compilePromptPlan(opts);
  assert.deepEqual(p.activeLoreIds,['1','2','3','5']);
  assert.deepEqual(p.messages,[{role:'system',content:'常驻\n之前 雪'},{role:'system',content:'客，雪。'},{role:'system',content:'之后'},{role:'assistant',content:'深度'},{role:'user',content:'冰 云'}]);
  assert.deepEqual(opts,original);
});
test('P02/P03 use injected model tokenizer, exact lore limit rejected per frozen algorithm; context limit exact accepted',async()=>{
  const args={...base,userText:'冰',worldInfos:[{uid:1,constant:true,content:'one two'}],loreBudget:2,countTokens:testWords,tokenBudget:13,countMessageTokens:async(m,o)=>{assert.equal(m.length,1);return testWords('a',{...o})+12;}};
  const p=await compilePromptPlan(args);
  assert.deepEqual(p.skippedLoreIds,['1']);assert.equal(p.tokens,13);
  await assert.rejects(compilePromptPlan({...args,tokenBudget:12}),{code:'context_budget_exceeded'});
  await assert.rejects(compilePromptPlan({...args,countTokens:null}),/tokenizer/);
  await assert.rejects(compilePromptPlan({...base,worldInfos:[{uid:1,key:['冰'],cooldown:2}]}),/冻结版/);
  await assert.rejects(compilePromptPlan({...base,systemPrompt:'{{random::a::b}}'}),/此宏/);
});
test('P03 preserves image parts/unknown structured message fields, checks scope per account and forbids owner memory from QQ',async()=>{
  const picture={type:'image_url',image_url:{url:'data:image/png;base64,YA==',detail:'high'}};
  const history=[{role:'assistant',content:'旧',name:'角色',extension:{opaque:1}}];
  const userContent=[picture,{type:'text',text:'第一段'},picture,{type:'text',text:'第二段'}];
  const accepted=await compilePromptPlan({...base,history,userContent,memory:[{scope:web,content:'归给 {{char}}',ownerOnly:true}],allowOwnerMemory:true});
  assert.deepEqual(accepted.messages.at(-1).content,userContent);assert.deepEqual(accepted.messages.at(-2),history[0]);
  assert.ok(accepted.toolPermissions.allowOwnerMemory);
  await assert.rejects(compilePromptPlan({...base,scope:qq,memory:[{scope:qq,ownerOnly:true,content:'private'}],allowOwnerMemory:true}),{code:'scope_mismatch'});
  await assert.rejects(compilePromptPlan({...base,scope:qq,memory:[{scope:{...qq,accountId:'B'},content:'other'}]}),{code:'scope_mismatch'});
});
test('P03 two cold plans / ONE generate; divergent or unsupported candidate explicitly preserves frozen route',async()=>{
  const fixture={version:1,...base,messages:[{role:'system',content:'系统'},{role:'user',content:'问'}],activeLoreIds:[],skippedLoreIds:[],tokens:null,tokenBudget:null,loreBudget:null,toolPermissions:{webSearch:false,allowOwnerMemory:false}};
  const reports=[];let approved=false,profile={systemPrompt:'系统'};let calls=0,saved=0,delivered=0;
  const assemble=createGuardedPromptAssembler({referencePlan:async()=>structuredClone(fixture),resolveInput:async()=>profile,enabledFor:()=>approved,observe:x=>reports.push(x)});
  const provider=createChatProvider({id:base.providerId,async *generate(req){calls++;assert.deepEqual(req.messages,fixture.messages);assert.equal(req.effort,'high');yield {type:'delta',delta:'完成'};yield {type:'done'};}});
  const service=createConversationService({tavernAdapter:{assemblePrompt:assemble},chatProviders:{get:()=>provider},persistTurn:()=>saved++,deliverTurn:()=>delivered++});
  for (const [id,gate,prof,expected] of [['a',false,{systemPrompt:'系统'},'frozen'],['b',true,{systemPrompt:'系统'},'candidate'],['c',true,{systemPrompt:'其他'},'frozen'],['d',true,{systemPrompt:'{{unsupported}}'},'frozen']]) {
    approved=gate;profile=prof;
    const req={...base,requestId:id,userText:'问'};await Promise.all([service.executeTurn(req),service.executeTurn(req)]);
    assert.equal(reports.at(-1).route,expected);
  }
  assert.deepEqual([calls,saved,delivered],[4,4,4]);assert.deepEqual(comparePromptPlans(fixture,{...fixture,effort:'low'}).differences,['effort']);
  assert.ok(!JSON.stringify(reports).includes('系统'));
});
test('P05 real local HTTP against synthetic Work/DeepSeek/LM provider protocols; no default inference probing or model substitution',async t=>{
  const upstream=await localhost(t);
  for(const cfg of [{id:'fake-work',field:'reasoning_effort',effort:'high'},{id:'fake-deepseek',field:null,effort:'auto'},{id:'fake-local',field:null,effort:'auto'}]){
    const p=createChatCompletionsProvider({id:cfg.id,reasoningField:cfg.field,capabilities:['text','vision'],expectedTerminal:'finish-and-marker',resolveBinding:async()=>({baseUrl:upstream.baseUrl,allowedModels:['fixture-exact']})});
    const n=upstream.posts.length;const st=await p.checkAvailability('fixture','connection');assert.equal(st.callability,'unprobed');assert.equal((await p.checkAvailability('fixture','modelProbe')).state,'unprobed');assert.equal((await p.getUsage()).state,'unsupported');assert.equal(upstream.posts.length,n);
    const messages=[{role:'user',content:[{type:'text',text:'画'},{type:'image_url',image_url:{url:'data:image/png;base64,YA=='}}]}];
    const ev=await events(p.generate({...base,messages,effort:cfg.effort,images:['fixture'],requestId:cfg.id}));
    assert.deepEqual(ev.map(x=>x.type),['start','delta','done']);assert.equal(ev.at(-1).text,'霜');
    const request=upstream.posts.at(-1);assert.equal(request.model,base.modelId);assert.deepEqual(request.messages,messages);
    assert.equal(request.reasoning_effort,cfg.field?'high':undefined);
    await assert.rejects(events(p.generate({...base,modelId:'different',messages})),/未授权/);
    if(!cfg.field)await assert.rejects(events(p.generate({...base,messages})),/思考档/);
    assert.equal(upstream.posts.length,n+1);
  }
});
test('P05 EOF, bare [DONE], length stop and mid-stream cancel: zero persistence/delivery; only local abort promised',async t=>{
 const h=await localhost(t), p=createChatCompletionsProvider({id:'fixture',resolveBinding:async()=>({baseUrl:h.baseUrl})});
 let saved=0,delivered=0;
 const svc=createConversationService({chatProviders:{get:()=>p},persistTurn:()=>saved++,deliverTurn:()=>delivered++});
 for(const mode of ['eof','bare-marker','limit']){
   h.mode(mode);await assert.rejects(svc.executeTurn({...base,requestId:mode,effort:'auto',userText:'问'}),e=>e.partialDraft==='霜' && !Object.keys(e).includes('partialDraft'));
 }
 h.mode('abort');const wait=Promise.withResolvers();
 const inFlight=svc.executeTurn({...base,requestId:'cancel',effort:'auto',userText:'问',onChunk:()=>wait.resolve()});
 await wait.promise;
 assert.deepEqual(await p.cancel('cancel'),{cancelledLocally:true,remote:'unconfirmed'});await assert.rejects(inFlight);
 assert.deepEqual([saved,delivered],[0,0]);assert.equal(h.posts.length,4);
});
test('P05 admission freezes provider account A before async quota; a later A→B→A may not generate against any identity',async t=>{
 const h=await localhost(t), barrier=Promise.withResolvers(),entered=Promise.withResolvers();let generation=1;let inspected;
 const p=createChatCompletionsProvider({id:'bound',resolveBinding:async()=>{const g=generation;return {baseUrl:h.baseUrl,accountId:'A',credentialRevision:'r1',generation:g,headers:{'X-Fixture':'synthetic-only'},assertCurrent(){if(g!==generation)throw Object.assign(Error('账号代次过期'),{statusCode:409});}};}});
 const svc=createConversationService({chatProviders:{get:()=>p},quotaCheck:async x=>{inspected=x.identity;entered.resolve();await barrier.promise;return{allowed:true};}});
 const pending=svc.executeTurn({...base,effort:'auto',requestId:'stale',userText:'问'});
 await entered.promise;generation=3;barrier.resolve();await assert.rejects(pending,{statusCode:409});
 assert.deepEqual(inspected,{providerId:'bound',accountId:'A',credentialRevision:'r1',generation:1});assert.equal(h.posts.length,0);
});
test('P02 actual six frozen ST declarations: recursion/delay, sticky→cooldown→release; scope isolation; original timer bytes unchanged',async()=>{
 const args={scope:web,modelId:'fixture-exact',sortedEntries:[
  {world:'A',uid:1,hash:1,key:['冰'],content:'moon',sticky:2,cooldown:2,order:100},
  {world:'A',uid:2,hash:2,key:['moon'],content:'recursive',delayUntilRecursion:1,order:90},
  {world:'A',uid:3,hash:3,constant:true,content:'delayed',delay:4,order:80},
 ],options:{recursive:true,budgetPercent:100,budgetCap:50},maxContext:50,countTokens:async s=>s.trim()?s.trim().split(/\s+/).length:0,substituteParams:x=>x};
 const activations=[],effectWindows=[];
 for(let i=1;i<=5;i++){
   const original=JSON.stringify(args.scopedTimers), out=await evaluateFrozenWorldInfo({...args,conversation:Array(i).fill(i===2?'无':'冰')});
   activations.push(out.activeIds);effectWindows.push(out.nextTimers.timedWorldInfo);
   assert.equal(JSON.stringify(args.scopedTimers),original);args.scopedTimers=out.nextTimers;
 }
 assert.deepEqual(activations,[['A:1','A:2'],['A:1','A:2'],[],['A:3'],['A:1','A:3','A:2']]);
 assert.deepEqual(effectWindows[2].cooldown['A.1'],{hash:1,start:3,end:5,protected:true});
 await assert.rejects(evaluateFrozenWorldInfo({...args,scope:qq,conversation:['冰']}),{code:'scope_mismatch'});
});
test('P02 frozen source positions 0–7, exact budget equality, deterministic probability and named outlet metadata',async()=>{
 const shape=Array.from({length:8},(_,i)=>({world:'A',uid:i,hash:i,order:100-i,constant:true,content:'pos'+i,position:i,...(i===7?{outletName:'detail'}:{})}));
 const args={scope:web,modelId:'fixture-exact',conversation:['最新'],sortedEntries:shape,maxContext:50,countTokens:async s=>s.trim()?s.trim().split(/\s+/).length:0,substituteParams:v=>v,options:{budgetPercent:100}};
 const out=await evaluateFrozenWorldInfo(args);assert.equal(out.before,'pos0');assert.equal(out.after,'pos1');assert.deepEqual(out.authorBefore,['pos2']);assert.deepEqual(out.authorAfter,['pos3']);assert.deepEqual(out.depth[0].entries,['pos4']);assert.deepEqual(out.examples,[{position:1,content:'pos6'},{position:0,content:'pos5'}]);assert.deepEqual(out.outlets,{detail:['pos7']});
 const roll={world:'A',uid:9,key:['最新'],content:'ok',useProbability:true,probability:50,position:0};
 assert.deepEqual((await evaluateFrozenWorldInfo({...args,sortedEntries:[roll],rng:()=>.49})).activeIds,['A:9']);
 assert.deepEqual((await evaluateFrozenWorldInfo({...args,sortedEntries:[roll],rng:()=>.51})).activeIds,[]);
 await assert.rejects(evaluateFrozenWorldInfo({...args,sortedEntries:[roll]}),/RNG/);
 assert.deepEqual((await evaluateFrozenWorldInfo({...args,maxContext:1,sortedEntries:[shape[0]]})).activeIds,[]);
});
test('P03 frozen scanner integrated into PromptCompiler: actual depth/author-note/turn timers captured in plan only',async()=>{
 const args={...base,userText:'问',character:{name:'雪'},authorNote:{scope:web,depth:0,content:'作者注'},countTokens:testWords,
   worldInfos:[{world:'A',uid:1,hash:77,constant:true,position:2,content:'注前',sticky:1},{world:'A',uid:2,hash:78,constant:true,position:4,depth:1,role:2,content:'{{char}}'}],
   frozenLoreScanner:evaluateFrozenWorldInfo,frozenLoreProfile:{maxContext:100,options:{budgetPercent:100}}};
 const p=await compilePromptPlan(args);
 assert.deepEqual(p.messages,[{role:'assistant',content:'雪'},{role:'user',content:'问'},{role:'system',content:'注前\n作者注'}]);assert.equal(p.loreState.timedWorldInfo.sticky['A.1'].end,2);
 const wrong={...p,loreState:{...p.loreState,scope:qq}};assert.deepEqual(comparePromptPlans(p,wrong).differences,['loreState']);
});
test('D3 model-center evidence: directory, auth, callability, reset freshness, local resource and A→B→A stay separate',()=>{
 let clock=10;const l=createCredentialObservations({now:()=>clock++}),rev='gateway1:A:1';
 l.setState(l.ticket(),{credentialRevision:rev,authenticated:true});l.listModels(l.ticket(),{credentialRevision:rev,data:[{id:'m'}]});
 let state=createProviderEvidence({...l.forModel('m'),modelId:'m',quota:{source:'headers',fiveHourPct:null,fiveHourFreshness:'expired',weeklyPct:0,weeklyFreshness:'observed'}});
 assert.deepEqual(Object.keys(state),['service','auth','model','callability','usage','resource']);assert.equal(state.model.state,'observed');assert.equal(state.auth.state,'configured');assert.equal(state.callability.state,'unprobed');
 assert.equal(state.usage.fiveHour.value,null);assert.equal(state.usage.weekly.value,0);assert.equal(quotaText({fiveHourFreshness:'expired',weeklyPct:0}),'5h 过期 / 周 0%');
 assert.ok(l.successfulCall(l.ticket(),'m',{credentialRevision:rev}));assert.equal(l.forModel('m').authState,'verified');
 const stale=l.ticket();l.invalidate();l.setState(l.ticket(),{credentialRevision:'gateway1:A:3',authenticated:true});assert.equal(l.successfulCall(stale,'m',{credentialRevision:rev}),false);assert.equal(l.forModel('m').callAt,0);assert.equal(l.forModel('m').listed,false);
 assert.equal(classifyCustomEndpoint('http://localhost:9090/v1','http://127.0.0.1:9090'),'codex');assert.equal(classifyCustomEndpoint('http://127.0.0.1:1234/v1','http://127.0.0.1:9090'),'local');
 assert.equal(classifyCustomEndpoint('https://sample.invalid/v1','http://127.0.0.1:9090'),'custom');
});
test('P05 AGY unified provider uses exact QQ identity/model/effort, emits delta/done, partial cancellation is not a result',async()=>{
 const q=createAgyQuotaGuard({execUsage:async()=>({})});const requests=[];
 const wait=Promise.withResolvers(),started=Promise.withResolvers();
 const agy={acp:{alive:true},quota:q,directory:()=>({observed:false}),async runTurn(x){
   requests.push(x);x.onChunk('初');if(x.text==='等待'){started.resolve();await wait.promise;}return {text:'初终',stopReason:'end_turn',artifacts:[]};
 }};
 const p=createAgyChatProvider({service:agy});const input={scope:qq,modelId:'fixture-agy',effort:'high',requestId:'stable',userText:'问',toolPermissions:{allowOwnerMemory:true}};
 const out=await events(p.generate(input));assert.deepEqual(out.map(x=>x.type),['start','delta','done']);assert.equal(requests[0].scope,JSON.stringify(['qq','A','fixture']));assert.equal(requests[0].allowOwner,false);
 assert.equal(requests[0].effort,'high');assert.equal(requests[0].modelId,'fixture-agy');assert.equal((await p.listModels()).state,'unverified');
 const pending=events(p.generate({...input,userText:'等待'}));await started.promise;q.invalidateAccount();await assert.rejects(pending,{statusCode:409});wait.resolve();
});
test('P05 ACP terminal requires real end_turn; missing/cancelled/max_tokens are not delivered, AGY account switch aborts old captures',async()=>{
 const c=new AgyAcpClient({agyBin:'fake-do-not-spawn'}); c.ensureReady=async()=>{};let reason;
 c.request=async()=>{c.sessionListeners.get('s')?.({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'草稿'}});return {stopReason:reason};};
 for(const value of [undefined,'cancelled','max_tokens']){reason=value;await assert.rejects(c.prompt('s',[]),err=>err.partialDraft==='草稿');}
 reason='end_turn';assert.equal((await c.prompt('s',[])).text,'草稿');
 const g=createAgyQuotaGuard({fetchUsage:async()=>null});const first=g.captureAccount();g.invalidateAccount();assert.equal(first.signal.aborted,true);assert.equal(g.captureAccount().signal.aborted,false);
});
