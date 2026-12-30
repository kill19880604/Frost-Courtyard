import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {compilePromptPlan} from '../../core/prompt-compiler.mjs';
import {getPromptPosition,getPromptRole,injectIntoMain,promptManagerDefaultPromptOrder,resolveCanonicalRelativeMain} from '../../adapters/frozen-prompt-relative-1_19/index.mjs';
const order=(main=true)=>promptManagerDefaultPromptOrder.map((x,i)=>i?{...x}:{...x,enabled:main});
const canonical=(main=true)=>({prompt_order:[{character_id:100001,order:order(main)}],prompts:[{identifier:'main',system_prompt:true,role:'system',content:'CANONICAL-MAIN'}]});
const scope={channel:'web',accountId:'default-user',conversationId:'original',roleId:'actor-b.png',actorId:'actor-b.png'};
test('upstream main start/end DTO, strict canonical order, role/empty anchor; actual plan budget equals final emitted message counts',async()=>{
 assert.equal(getPromptPosition(2),'start');assert.equal(getPromptPosition(0),'end');assert.equal(getPromptPosition(1),false);assert.equal(getPromptRole(1),'user');assert.equal(getPromptRole(2),'assistant');
 assert.deepEqual(injectIntoMain([{role:'system',content:'M'}],{role:'assistant',content:'N'},'start'),[{role:'assistant',content:'N'},{role:'system',content:'M'}]);
 assert.deepEqual(injectIntoMain([],{role:'user',content:'N'},'end'),[{role:'user',content:'N'}]);
 const countMessageTokens=ms=>ms.reduce((s,m)=>s+m.role.length+(typeof m.content==='string'?m.content.length:JSON.stringify(m.content).length),0);
 const main=resolveCanonicalRelativeMain({settings:canonical(),position:2}),base={scope,modelId:'gpt-fixture',character:{name:'角色',promptBlock:'CARD'},persona:{name:'用户',description:'PERSONA'},systemPrompt:'CANONICAL-MAIN',userText:'ASK',countTokens:s=>String(s).length,countMessageTokens,authorNote:{scope,depth:1,role:1,content:'NOTE',relativeMain:main}};
 const plan=await compilePromptPlan({...base,tokenBudget:10000});assert.deepEqual(plan.messages,[{role:'user',content:'NOTE'},{role:'system',content:'CANONICAL-MAIN'},{role:'system',content:'PERSONA\n\nCARD'},{role:'user',content:'ASK'}]);assert.equal(plan.tokens,countMessageTokens(plan.messages));
 assert.equal((await compilePromptPlan({...base,tokenBudget:plan.tokens})).tokens,plan.tokens);await assert.rejects(()=>compilePromptPlan({...base,tokenBudget:plan.tokens-1}),e=>e.code==='context_budget_exceeded');
 const empty=resolveCanonicalRelativeMain({settings:canonical(false),position:0}),p=await compilePromptPlan({...base,tokenBudget:10000,authorNote:{...base.authorNote,relativeMain:empty,role:2}});assert.equal(p.messages[0].content,'NOTE');assert.equal(p.messages[0].role,'assistant');assert.ok(!p.messages.some(m=>m.content==='CANONICAL-MAIN'));
 const templ=resolveCanonicalRelativeMain({settings:canonical(),position:0,template:'{{character}}\n{{system}}\n{{persona}}'}),pt=await compilePromptPlan({...base,systemTemplate:'{{character}}\n{{system}}\n{{persona}}',tokenBudget:10000,authorNote:{...base.authorNote,relativeMain:templ}});
 assert.deepEqual(pt.messages.map(m=>m.content),['CARD\n','CANONICAL-MAIN','NOTE','\nPERSONA','ASK']);
 assert.throws(()=>resolveCanonicalRelativeMain({settings:{...canonical(),main_prompt:'OTHER'},position:2}),/两份|不同/);
 assert.throws(()=>resolveCanonicalRelativeMain({settings:{...canonical(),prompt_order:[{character_id:100001,order:order().reverse()}]},position:2}),/官方固定顺序/);
 assert.throws(()=>resolveCanonicalRelativeMain({settings:{...canonical(),prompts:[{identifier:'main',content:'M',injection_position:1}]},position:0}),/绝对位置/);
 assert.throws(()=>resolveCanonicalRelativeMain({settings:canonical(),position:0,template:'prefix {{system}} suffix'}),/独立占一行/);
});
async function login(s){
 const h={Origin:s.origin,'Content-Type':'application/json'},post=(r,b)=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b})});
 const a=await post('session',{ticket:s.ticket});h.Cookie=a.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await a.json()).proof;
 const get=async(r,b)=>{const p=await post(r,b),j=await p.json();assert.equal(p.status,200,JSON.stringify(j));return j.data;};await get('bootstrap');
 return {get,stream:async b=>(await(await post('turn-start',b)).text()).trim().split('\n').map(JSON.parse)};
}
test('actual isolated owned fake HTTP wire relative note before/after main, selected roles, exact default macro, empty main, custom ambiguity denied, group scope unaffected',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const settingsFile=path.join(f.web,'settings.json'),who={roleId:'actor-b.png',historyId:'原历史.jsonl'};
 const marker='F11-RELATIVE-AUTHOR-NOTE';
 function set(n,role,opts={}){
  const v=JSON.parse(fs.readFileSync(settingsFile,'utf8'));v.extension_settings??={};v.extension_settings.note={default:marker,defaultInterval:1,defaultDepth:2,defaultPosition:n,defaultRole:role};
  const o=v.oai_settings;delete o.main;delete o.main_prompt;delete o.prompt_order;delete o.prompts;
  if(opts.defaultMain!==true)Object.assign(o,canonical(opts.mainEnabled!==false));
  if(opts.conflict)o.main_prompt='UNRESOLVED-NATIVE-MAIN';
  if(opts.customOrder)o.prompt_order[0].order.reverse();
  if(opts.template)v.extension_settings.courtyardWorkspace={...(v.extension_settings.courtyardWorkspace??{}),nativeFormattingV1:{systemTemplate:opts.template}};
  else if(v.extension_settings.courtyardWorkspace)delete v.extension_settings.courtyardWorkspace.nativeFormattingV1;
  fs.writeFileSync(settingsFile,JSON.stringify(v));
 }
 set(2,1);s=await startFixture(f);const {get,stream}=await login(s);
 async function turn(text,expected='done'){const w=await get('history-window',who),ev=await stream({...who,revision:w.revision,userText:text,requestId:randomUUID(),createdAt:new Date().toISOString()});assert.equal(ev.at(-1).type,expected,JSON.stringify(ev));return s.providerRequests.at(-1)?.messages;}
 let m=await turn('canonical start');assert.deepEqual(m.slice(0,2),[{role:'user',content:marker},{role:'system',content:'CANONICAL-MAIN'}]);assert.ok(m[2].content.includes('同名角色'));
 set(0,2);m=await turn('canonical end');assert.deepEqual(m.slice(0,2),[{role:'system',content:'CANONICAL-MAIN'},{role:'assistant',content:marker}]);assert.ok(m[2].content.includes('同名角色'));
 set(0,0,{mainEnabled:false});m=await turn('disabled main anchor');assert.deepEqual(m[0],{role:'system',content:marker});assert.ok(!m.some(x=>x.content==='CANONICAL-MAIN'));
 set(2,0,{defaultMain:true});m=await turn('official default macro');assert.equal(m[0].content,marker);assert.match(m[1].content,/同名角色.*同名角色.*合成主人/);assert.doesNotMatch(m[1].content,/\{\{/);
 set(0,1,{template:'{{character}}\n{{system}}\n{{persona}}'});m=await turn('explicit native template anchor');assert.ok(m[0].content.includes('同名角色'));assert.deepEqual(m[1],{role:'system',content:'CANONICAL-MAIN'});assert.deepEqual(m[2],{role:'user',content:marker});assert.match(m[3].content,/真实原位合成人设/);
 const calls=s.providerRequests.length;
 set(0,1,{conflict:true});await turn('guard main conflict','error');assert.equal(s.providerRequests.length,calls);
 set(2,0,{customOrder:true});await turn('guard custom order','error');assert.equal(s.providerRequests.length,calls);
 set(2,0,{template:'{{character}} {{system}}'});await turn('guard ambiguous template','error');assert.equal(s.providerRequests.length,calls);
 set(0,0);
 const g=await get('group-create',{name:'相对作者注群隔离',members:['actor-a.png','actor-b.png'],operationId:randomUUID()}),b={groupId:g.id,groupRevision:g.revision,historyId:g.active+'.jsonl',roleId:who.roleId};
 const w=await get('group-window',{groupId:b.groupId,groupRevision:b.groupRevision,historyId:b.historyId});assert.equal((await stream({...b,revision:w.revision,userText:'group clean',requestId:randomUUID(),createdAt:new Date().toISOString()})).at(-1).type,'done');assert.doesNotMatch(JSON.stringify(s.providerRequests.at(-1).messages),new RegExp(marker));
});
