import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createAgentService} from '../../agent/service.mjs';
import {createScopedToolPort} from '../channel.mjs';
import {createChatCompletionsProvider} from '../../adapters/openai-compatible-provider.mjs';
import {createConversationService} from '../../core/conversation.mjs';
import {compilePromptPlan} from '../../core/prompt-compiler.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const modelId='fixture-exact';
const scopeA={channel:'qq',accountId:'fixture-A',conversationId:'talk',roleId:'role',actorId:'speaker'};
const scopeB={...scopeA,accountId:'fixture-B'};
const frame=(delta={},finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
const marker='data: [DONE]\n\n';
const argument=(index,value)=>({index,function:{arguments:value}});
const head=(index,id,name,args='')=>({index,id,type:'function',function:{name,arguments:args}});
const tool=(calls,markerPresent=true)=>frame({tool_calls:calls})+frame({},'tool_calls')+(markerPresent?marker:'');
const plan=(steps=[])=>head(0,'plan-1','tavern_plan',JSON.stringify({steps,goal:'合成测试'}));
const argSearch={query:'fixture question',url:null,requiresLogin:false};
const argImage={prompt:'blue cloud',mode:null,width:null,height:null,seed:null};
const argSpeech={text:'合成语音',mode:null,speed:null};
async function server(t,respond){
 const posts=[],requestHeaders=[];
 const h=http.createServer(async(req,res)=>{let buf='';for await(const byte of req)buf+=byte;const body=JSON.parse(buf);posts.push(body);requestHeaders.push(req.headers);
  try{const answer=await respond(body,posts.length);if(typeof answer==='function')return answer(res);const bytes=Buffer.from(answer);res.setHeader('Content-Type','text/event-stream');const splitChinese=bytes.indexOf(Buffer.from('合'));const i=splitChinese>=0?splitChinese+1:bytes.length<4?1:Math.floor(bytes.length/2);res.write(bytes.subarray(0,i));setImmediate(()=>res.end(bytes.subarray(i)));}
  catch(error){res.writeHead(500);res.end('fixture error');}
 });
 await bindFixtureLoopback(h);t.after(()=>{h.closeAllConnections();return new Promise(resolve=>h.close(resolve));});
 return {posts,requestHeaders,baseUrl:'http://127.0.0.1:'+h.address().port+'/v1'};
}
function host(t,{scope=scopeA,search=true,hook}={}){
 const steps=[],context={key:JSON.stringify(scope),channel:'qq',origin:{name:'fixture',account:scope.accountId,bindingId:scope.conversationId,characterAvatar:scope.roleId},config:{webSearch:search,imageMode:'preview',voiceMode:'preview'},state:{}};
 let seq=0;const tasks={create:o=>({...o,id:'fixture-'+(++seq),status:'working'}),update(){},heartbeat(){},async acquire(){},release(){}};
 const media=[];const agent=createAgentService({root,tasks,workspace:{async addMedia(a){media.push(a);}},resolveContext:()=>context,executors:{
  async search(args){steps.push(['search',args]);await hook?.('search',args);return {provider:'exa',sources:[{title:'fixture',url:'https://example.invalid/public',text:'fixture'}]};},
  async image(args){steps.push(['image',args]);return {artifact:{type:'image',url:'/user/images/fixture.png',title:'fixture'},width:512,height:512};},
  async speech(args){steps.push(['speech',args]);return {artifact:{type:'audio',url:'/user/files/fixture.wav',title:'fixture'},duration:1};},
 }});
 t.after(()=>agent.close());
 return {steps,media,context,port:createScopedToolPort({agent,resolveContext:()=>context,scope}),agent};
}
const turn=(port,patch={})=>({requestId:'fixture-request',scope:scopeA,providerId:'fixture-work',modelId,effort:'high',userText:'合成测试',
  webSearch:true,metadata:{toolPort:port},...patch});
function makeProvider(h,{binding,toolsEnabled=true,extras={}}={}){
 return createChatCompletionsProvider({id:'fixture-work',capabilities:['text','vision'],reasoningField:'reasoning_effort',toolProtocol:toolsEnabled?'shared-agent-v1':null,
    expectedTerminal:'finish-and-marker',resolveBinding:async ref=>binding?.(ref) || ({baseUrl:h.baseUrl,accountId:'fixture-upstream',credentialRevision:'r1',generation:1,assertCurrent(){}}),...extras});
}
function service(p,counts={saved:0,delivered:0}){
 return createConversationService({chatProviders:{get:()=>p},persistTurn:()=>counts.saved++,deliverTurn:()=>counts.delivered++});
}
test('D4 native incremental tool_calls, split arguments and ordered real host Port with fake executors, one final text + authoritative artifacts',async t=>{
 const h=await server(t,(body,n)=>{
  assert.equal(body.model,modelId);assert.equal(body.reasoning_effort,'high');
  if(n===1)return tool([plan(['search','image','speech'])]);
  if(n===2){
   const a=JSON.stringify(argSearch),b=JSON.stringify(argImage),c=JSON.stringify(argSpeech);
   return frame({tool_calls:[head(1,'call-image','tavern_image',b.slice(0,16)),head(0,'call-search','tavern_search',a.slice(0,19))]})
    +frame({tool_calls:[argument(0,a.slice(19)),argument(1,b.slice(16)),head(2,'call-voice','tavern_speech',c.slice(0,13))]})
    +frame({tool_calls:[argument(2,c.slice(13))]})+frame({},'tool_calls')+marker;
  }
  if(n===3)return tool([head(0,'call-search','tavern_search',JSON.stringify(argSearch))]); // repeated receipt must not execute again
  return frame({content:'已完成'})+frame({},'stop')+marker;
 });
 const hostA=host(t),counts={saved:0,delivered:0},p=makeProvider(h);
 const svc=service(p,counts),req=turn(hostA.port);
 const [a,b]=await Promise.all([svc.executeTurn(req),svc.executeTurn(req)]);
 assert.equal(p.describe().capabilities.includes('tavern-tools-v1'),true);assert.deepEqual(a,b);
 assert.deepEqual(hostA.steps,[['search',argSearch],['image',argImage],['speech',argSpeech]]);
 assert.deepEqual(a.output,[{type:'text',text:'已完成'},{type:'image',url:'/user/images/fixture.png'},{type:'audio',url:'/user/files/fixture.wav'}]);assert.deepEqual(counts,{saved:1,delivered:1});
 assert.equal(h.posts.length,4);
 assert.deepEqual(h.posts[0].tools.map(x=>x.function.name).sort(),['tavern_image','tavern_plan','tavern_search','tavern_speech']);
 const history=h.posts[2].messages;const batch=history.find(m=>m.tool_calls?.length===3);
 assert.deepEqual(batch.tool_calls.map(c=>[c.id,JSON.parse(c.function.arguments)]),[['call-search',argSearch],['call-image',argImage],['call-voice',argSpeech]]);
 assert.deepEqual(history.filter(m=>m.role==='tool').map(m=>m.tool_call_id),['plan-1','call-search','call-image','call-voice']);
 assert.equal(hostA.media.length,2);
});
test('D4 incomplete tool terminal and malformed/unknown call never execute; no ordinary text silent upgrade',async t=>{
 let answer=tool([plan(['search'])],false);const h=await server(t,()=>answer);
 const a=host(t),p=makeProvider(h),counts={saved:0,delivered:0},svc=service(p,counts);
 await assert.rejects(svc.executeTurn(turn(a.port)),{code:'incomplete_stream'});
 assert.equal(a.agent.report(a.context).runs.length,0);
 answer=tool([head(0,'wrong','arbitrary_tool','{}')]);await assert.rejects(svc.executeTurn(turn(a.port,{requestId:'unknown'})),/未授权|工具/);
 answer=tool([head(0,'bad','tavern_plan','{')]);await assert.rejects(svc.executeTurn(turn(a.port,{requestId:'malformed'})));
 assert.equal(a.agent.report(a.context).runs.length,0);assert.deepEqual(counts,{saved:0,delivered:0});
 const off=makeProvider(h,{toolsEnabled:false});const n=h.posts.length;
 await assert.rejects(service(off).executeTurn(turn(a.port)),/工具/);assert.equal(h.posts.length,n);
 answer=frame({content:'普通文字'})+frame({},'stop')+marker;
 const plain=await service(off).executeTurn(turn(undefined,{webSearch:false,metadata:null}));assert.equal(plain.text,'普通文字');assert.equal(h.posts.at(-1).tools,undefined);
});
test('D4 after a consumed search loses local receipt, identical request is quarantined without inference or tool replay',async t=>{
 const h=await server(t,(_b,n)=>n===1?tool([plan(['search'])]):tool([head(0,'lost-search','tavern_search',JSON.stringify(argSearch))]));
 const a=host(t),counts={saved:0,delivered:0};const p=makeProvider(h),svc=service(p,counts);
 const uncertain={...a.port,async invoke(x){const value=await a.port.invoke(x);if(x.name==='tavern_search')throw Error('simulated lost host receipt');return value;}};
 const req=turn(uncertain);
 await assert.rejects(svc.executeTurn(req),err=>err.code==='tool_receipt_unknown');
 assert.deepEqual(a.steps,[['search',argSearch]]);assert.equal(h.posts.length,2);
 await assert.rejects(svc.executeTurn(req),{code:'tool_review_required'});
 assert.equal(h.posts.length,2);assert.equal(a.steps.length,1);assert.deepEqual(counts,{saved:0,delivered:0});
});
test('D4 after account revision changes during tool, late completion is not forwarded and same request never restarts',async t=>{
 let gen=1;const started=Promise.withResolvers(),release=Promise.withResolvers();const h=await server(t,(_b,n)=>n===1?tool([plan(['search'])]):tool([head(0,'search-a','tavern_search',JSON.stringify(argSearch))]));
 const a=host(t,{hook:async()=>{started.resolve();await release.promise;}});
 const p=makeProvider(h,{binding:()=>{const observed=gen;return {baseUrl:h.baseUrl,accountId:'upstream-A',credentialRevision:'rev'+gen,assertCurrent(){if(observed!==gen)throw Object.assign(Error('账号已切换'),{statusCode:409});}}}});
 const c={saved:0,delivered:0},svc=service(p,c),req=turn(a.port);
 const active=svc.executeTurn(req);await started.promise;gen=3;release.resolve();await assert.rejects(active);
 await assert.rejects(svc.executeTurn(req),{code:'tool_review_required'});assert.equal(h.posts.length,2);assert.deepEqual(c,{saved:0,delivered:0});
});
test('D4 strict scoped port, unauthorized step, same-account other speaker, and no speculative web login fetch',async t=>{
 const h=await server(t,body=>body.messages.some(x=>x.role==='tool')?frame({content:'完成'})+frame({},'stop')+marker:tool([plan(['search'])]));
 const a=host(t),b=host(t,{scope:scopeB}),p=makeProvider(h),svc=service(p);
 await assert.rejects(svc.executeTurn(turn(b.port)),/工具端口/);assert.equal(h.posts.length,0);
 await assert.rejects(svc.executeTurn(turn(a.port,{requestId:'no-search',webSearch:false})),/未经授权/);
 assert.equal(a.agent.report(a.context).runs.length,0);assert.equal(h.posts[0].tools.some(x=>x.function.name==='tavern_search'),false);
 const altered={...scopeA,actorId:'other-speaker'};
 await assert.rejects(svc.executeTurn(turn(a.port,{scope:altered,requestId:'wrong-actor'})),/工具端口/);
 // A port bound to a different real host context cannot proceed after a generated plan.
 const compromised=host(t);compromised.context.origin.bindingId='other-conversation';
 await assert.rejects(svc.executeTurn(turn(compromised.port,{requestId:'context-race'})),{code:'tool_receipt_unknown'});
 assert.equal(compromised.agent.report(compromised.context).runs.length,0);
});
test('D4 hard finite calls/rounds, duplicate ID conflict, and missing final receipt after consumed tool all stop, not replay',async t=>{
 for(const mode of ['round-cap','call-cap','id-conflict','final-eof']){
  const h=await server(t,(_body,n)=>{
   if(n===1)return tool([plan(['search'])]);
   if(n===2)return tool([head(0,'same-id','tavern_search',JSON.stringify(argSearch))]);
   if(mode==='id-conflict')return tool([head(0,'same-id','tavern_search',JSON.stringify({...argSearch,query:'different'}))]);
   return frame({content:'未确认'}); // no final stop or [DONE]
  });
  const a=host(t),p=makeProvider(h,{extras:mode==='round-cap'?{maxToolRounds:1}:mode==='call-cap'?{maxToolCalls:1}:{}}),svc=service(p);
  const req=turn(a.port,{requestId:mode});await assert.rejects(svc.executeTurn(req));const calls=h.posts.length;
  assert.equal(a.steps.length,['round-cap','call-cap'].includes(mode)?0:1);
  await assert.rejects(svc.executeTurn(req),{code:'tool_review_required'});assert.equal(h.posts.length,calls);
 }
});
test('D4 locked provider snapshot freezes headers/model/effort before wait and disallows changed explicit admission',async t=>{
 const h=await server(t,body=>body.messages.some(x=>x.role==='tool')?frame({content:'完成'})+frame({},'stop')+marker:tool([plan([])]));
 const a=host(t),headers={'x-fixture-account':'original'},binding={baseUrl:h.baseUrl,headers,credentialRevision:'r1',assertCurrent(){}};
 const p=makeProvider(h,{binding:()=>binding});const entered=Promise.withResolvers(),release=Promise.withResolvers();
 const svc=createConversationService({chatProviders:{get:()=>p},quotaCheck:async()=>{entered.resolve();await release.promise;return {allowed:true};}});
 const pending=svc.executeTurn(turn(a.port));await entered.promise;headers['x-fixture-account']='changed';release.resolve();await pending;
 assert.deepEqual(h.requestHeaders.map(x=>x['x-fixture-account']),['original','original']);
 const accepted=await p.admit({scope:scopeA,modelId,effort:'high',accountRef:'bound'});
 await assert.rejects(async()=>{for await(const e of accepted.generate({scope:scopeA,accountRef:'bound',modelId:'other-model',effort:'high'})){void e;}},{statusCode:409});
});
test('D4 two independently configured fake vision providers preserve image/text order, exact model/effort and shared tools; text-only DeepSeek does not claim vision',async t=>{
 const image={type:'image_url',image_url:{url:'data:image/png;base64,QQ==',detail:'high'}};
 const userContent=[{type:'text',text:'第一段'},image,{type:'text',text:'第二段'}];
 const retained=[{role:'system',content:'合成角色'},{role:'assistant',content:'既有历史'},{role:'user',content:userContent}];
 const h=await server(t,(body)=>{
  assert.deepEqual(body.messages.slice(0,3),retained);
  return body.messages.some(m=>m.role==='tool')?frame({content:'图文保真'})+frame({},'stop')+marker:tool([plan([])]);
 });
 const cases=[['fake-work','fixture-work-sol','high','reasoning_effort'],['fake-local','fixture-local-model','auto',null]];
 for(const [id,model,effort,field] of cases){
  const a=host(t),p=makeProvider(h,{extras:{id,reasoningField:field}}),n=h.posts.length;
  const svc=createConversationService({chatProviders:{get:which=>{assert.equal(which,id);return p;}},
   tavernAdapter:{assemblePrompt:args=>compilePromptPlan({...args,history:[{role:'assistant',content:'既有历史'}],systemPrompt:'合成角色',userText:'',images:[],userContent})}});
  const output=await svc.executeTurn(turn(a.port,{providerId:id,modelId:model,effort,images:[{data:'QQ==',mimeType:'image/png'}],requestId:id}));
  assert.equal(output.text,'图文保真');
  for(const post of h.posts.slice(n)){assert.equal(post.model,model);assert.equal(post.reasoning_effort,field?'high':undefined);assert.deepEqual(post.messages.slice(0,3),retained);}
 }
 const textOnly=makeProvider(h,{extras:{id:'fake-deepseek',capabilities:['text']}});
 await assert.rejects(service(textOnly).executeTurn(turn(host(t).port,{images:[image],providerId:'fake-deepseek',requestId:'text-only'})),/不支持图片/);
});
test('D4 same short request ID across two QQ accounts is isolated; cancel during an unacknowledged tool never emits done',async t=>{
 const a=host(t),b=host(t,{scope:scopeB}),h=await server(t,(body)=>{
  const n=body.messages.filter(x=>x.role==='tool').length;
  return n===0?tool([plan([])]):frame({content:'各自完成'})+frame({},'stop')+marker;
 });
 const p=makeProvider(h),svc=service(p);
 const [x,y]=await Promise.all([svc.executeTurn(turn(a.port)),svc.executeTurn(turn(b.port,{scope:scopeB}))]);
 assert.equal(x.scope.accountId,scopeA.accountId);assert.equal(y.scope.accountId,scopeB.accountId);
 assert.equal(a.agent.report(a.context).runs.length,1);assert.equal(b.agent.report(b.context).runs.length,1);
 const enter=Promise.withResolvers(),settle=Promise.withResolvers();
 const c=host(t);const fake={...c.port,async invoke(args){enter.resolve();await settle.promise;return c.port.invoke(args);}};
 const req=turn(fake,{requestId:'cancel-receipt'}), pending=svc.executeTurn(req);await enter.promise;
 const cancel=await p.cancel('cancel-receipt',scopeA);assert.equal(cancel.cancelledLocally,true);
 const outcome=assert.rejects(pending); settle.resolve();await outcome;
 await assert.rejects(svc.executeTurn(req),{code:'tool_review_required'});
});
