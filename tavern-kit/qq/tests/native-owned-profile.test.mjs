import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {crc32,deflateSync} from 'node:zlib';
import {write as writeCard} from '../../characters/card.mjs';
import {createAgyService} from '../../agy/service.mjs';
import {createConversationService} from '../../core/conversation.mjs';
import {checkedNativeRequestParams} from '../../adapters/openai-compatible-provider.mjs';
import {createNativeTurnAssembler} from '../../adapters/native-turn-profile.mjs';
import {loadNativeLoreState,nativeLoreRng} from '../../adapters/native-lore-clock.mjs';
import {createNativeConnections} from '../../adapters/native-connections.mjs';
import {provisionNativeQQBinding} from '../native-binding.mjs';
import {readRoleAuxBindings,writeRoleAuxBindings} from '../../core/role-world-bindings.mjs';
const root=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'fc-native-profile-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
function paths(d,name){const base=path.join(d,name),r={root:base};for(const k of ['characters','worlds','chats']){r[k]=path.join(base,k);fs.mkdirSync(r[k],{recursive:true});}return r;}
function chunk(type,body){const a=Buffer.alloc(12+body.length);a.writeUInt32BE(body.length);a.write(type,4);body.copy(a,8);a.writeUInt32BE(crc32(a.subarray(4,-4)),a.length-4);return a;}
const h=Buffer.alloc(13);h.writeUInt32BE(1,0);h.writeUInt32BE(1,4);h[8]=8;h[9]=6;
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',h),chunk('IDAT',deflateSync(Buffer.from([0,0,127,63,255]))),chunk('IEND',Buffer.alloc(0))]);
function putRole(d,data){fs.writeFileSync(path.join(d.characters,'R.png'),writeCard(png,JSON.stringify({spec:'chara_card_v2',spec_version:'2.0',data:{name:'霜',...data}})));}
function book(d,name,text){fs.writeFileSync(path.join(d.worlds,name+'.json'),JSON.stringify({entries:{1:{uid:1,key:[],keysecondary:[],constant:true,order:100,position:0,content:text}}}));}
const id='9f'.repeat(10),binding={id,character:'R.png'};
const scope={channel:'web',accountId:'owner-test',conversationId:'chat',roleId:'R.png',actorId:'synthetic'};
test('only bound role/primary/extra are copied; independent QQ snapshot is not overwritten, empty owned list beats old settings',t=>{
 const d=root(t),w=paths(d,'web'),q=paths(d,'qq'),q2=paths(d,'qq2');
 fs.writeFileSync(path.join(w.root,'settings.json'),JSON.stringify({world_info:{charLore:[{name:'R',extraBooks:['Extra']}]}}));
 putRole(w,{extensions:{world:'Main'}});book(w,'Main','main');book(w,'Extra','extra');book(w,'Private','private');fs.writeFileSync(path.join(w.root,'secrets.json'),'synthetic must never be read/copied');
 assert.deepEqual(provisionNativeQQBinding({webRoot:w.root,qqRoot:q.root,binding}),{created:true,worlds:2});assert.deepEqual(fs.readdirSync(q.worlds).sort(),['Extra.json','Main.json']);assert.deepEqual(readRoleAuxBindings(q,id+'.png').additional,['Extra']);assert.equal(fs.existsSync(path.join(q.root,'secrets.json')),false);
 const r=readRoleAuxBindings(w,'R.png');writeRoleAuxBindings(w,'R.png',r.revision,[]);book(w,'Main','changed');assert.deepEqual(provisionNativeQQBinding({webRoot:w.root,qqRoot:q.root,binding}),{created:false});assert.match(fs.readFileSync(path.join(q.worlds,'Main.json'),'utf8'),/"content":"main"/);
 assert.equal(provisionNativeQQBinding({webRoot:w.root,qqRoot:q2.root,binding}).worlds,1);assert.deepEqual(readRoleAuxBindings(q2,id+'.png').additional,[]);assert.equal(fs.existsSync(path.join(q2.worlds,'Extra.json')),false);
});
test('conflicting unrelated QQ book remains intact; failed binding never publishes an incomplete card',t=>{
 const d=root(t),w=paths(d,'web'),q=paths(d,'qq');putRole(w,{extensions:{world:'X'}});book(w,'X','new');book(q,'X','old');
 assert.throws(()=>provisionNativeQQBinding({webRoot:w.root,qqRoot:q.root,binding}),/同名/);assert.equal(fs.existsSync(path.join(q.characters,id+'.png')),false);assert.match(fs.readFileSync(path.join(q.worlds,'X.json'),'utf8'),/"content":"old"/);
});
test('native non-fixture card includes embedded V2 lore, depth and post-history at expected positions; explicit portable budget does not replace model',async t=>{
 const w=paths(root(t),'web');
 putRole(w,{description:'来自霜庭',post_history_instructions:'结尾称{{user}}',extensions:{depth_prompt:{depth:0,prompt:'深度{{char}}',role:'assistant'}},
  character_book:{entries:[{id:7,keys:['雪'],enabled:true,position:'before_char',insertion_order:14,content:'原书雪夜'}]}});
 const a={scope,providerId:'deepseek-native',modelId:'deepseek-chat',effort:'auto',history:[],userText:'雪',webSearch:false};
 const assemble=createNativeTurnAssembler({resolveProfile:()=>({scope,format:'frost-native-v1',dataRoot:w.root,providerId:a.providerId,modelId:a.modelId,tokenBudget:4096,budgetMode:'portable-native-v1',userName:'小禾',assertCurrent(){}})});
 const out=await assemble(a);assert.equal(out.promptRoute,'frost-native-v1');assert.equal(out.budget.unit,'frost-o200k-planning-units');assert.equal(out.budget.upstreamBillingVerified,false);assert.equal(out.messages[0].content,'原书雪夜');assert.deepEqual(out.messages.slice(-2),[{role:'assistant',content:'深度霜'},{role:'system',content:'结尾称小禾'}]);
 putRole(w,{description:'发生实改'});assert.throws(()=>out.assertCurrent(),/变化/);
});
test('timer range/role/account cannot move; only QQ group may change speaker, deterministic retry does not share the next turn',()=>{
 const g={channel:'qq',accountId:'10001',conversationId:id,roleId:'R.png',actorId:'member1'},state={scope:g,timedWorldInfo:{sticky:{'main.1':{hash:1,start:1,end:4,protected:false}},cooldown:{}}};
 assert.equal(loadNativeLoreState(state,{...g,actorId:'m2'},{group:true}).timedWorldInfo.sticky['main.1'].end,4);assert.throws(()=>loadNativeLoreState(state,{...g,actorId:'m2'}));assert.throws(()=>loadNativeLoreState(state,{...g,accountId:'20002'},{group:true}));
 assert.equal(nativeLoreRng(g,'same')(),nativeLoreRng(g,'same')());assert.notEqual(nativeLoreRng(g,'same')(),nativeLoreRng(g,'different')());
});
test('synthetic connection never tries to read real keys; unselected credential does not fall back, scope cannot use another lease; rotating configuration invalidates the capture',async t=>{
 const w=paths(root(t),'web');let transport=0;const source='custom',modelId='gpt-4o',args={scope,source,modelId};
 const off=createNativeConnections({dataRoot:path.join(w.root,'does-not-exist'),synthetic:true});
 assert.throws(()=>off.allocate(args),/账号/);
 const set=(name,obj)=>fs.writeFileSync(path.join(w.root,name),JSON.stringify(obj));
 set('settings.json',{oai_settings:{custom_url:'http://127.0.0.1:1/v1'}});set('secrets.json',{api_key_custom:[{value:'a'},{value:'b'}]});
 const host=createNativeConnections({dataRoot:w.root,fetcher:()=>{transport++;throw Error('unexpected network');}});assert.throws(()=>host.allocate(args),/唯一/);
 set('secrets.json',{api_key_custom:[{active:true,value:'fixture'}]});const lease=host.allocate(args),p=host.get(lease.providerId);
 await assert.rejects(p.admit({...args,scope:{...scope,conversationId:'other'},accountRef:lease.accountRef}),/已授权/);
 const a=await p.admit({...args,accountRef:lease.accountRef});a.assertCurrent();set('secrets.json',{api_key_custom:'fixture-new'});assert.throws(()=>a.assertCurrent(),/更改/);lease.release();
 await assert.rejects(p.admit({...args,accountRef:lease.accountRef}),/已授权/);assert.equal(transport,0);
});

test('only host-safe bounded request knobs are allowed, never model/stream/tools/headers',()=>{
 assert.deepEqual({...checkedNativeRequestParams({max_tokens:192,temperature:0,top_p:.8,presence_penalty:-1})},{max_tokens:192,temperature:0,top_p:.8,presence_penalty:-1});
 for(const v of [{model:'other'},{tools:[]},{max_tokens:-1},{max_tokens:1,max_completion_tokens:2},{temperature:'1'},{top_p:1.1}])assert.throws(()=>checkedNativeRequestParams(v),/参数|范围/);
});
test('actual Web ConversationService to fake ACP accepts pinned account, role, prior image + depth/post-history; no tools or real engine used',async t=>{
 const d=root(t),w=paths(d,'web');putRole(w,{description:'合成普通角色',extensions:{depth_prompt:{depth:1,prompt:'深度角色提示',role:'system'}},post_history_instructions:'保留末尾提示'});
 const opts=[],prompts=[],closed=[],ctrl=new AbortController();
 const quota={config:{groupEnabled:true},captureAccount:()=>({generation:7,signal:ctrl.signal}),refresh:async()=>{},evaluate:()=>({allowed:true}),snapshot:()=>({})};
 const client={alive:true,generation:2,async createSession(x){opts.push(x);return {sessionId:'in-process-fixture',availableModels:[]};},async prompt(id,parts){prompts.push(parts);return {text:'合成 ACP 确认',stopReason:'end_turn'};},async closeSession(id){closed.push(id);},close(){this.alive=false;}};
 const engine=createAgyService({root:d,source:w.root,data:w.root,configFile:path.join(d,'isolated-agy.json'),agyBin:'fixture-never-spawned',client,quota});t.after(()=>engine.close());
 const host=createNativeConnections({dataRoot:w.root,agyService:engine}),modelId='gemini-test-local-interface',providerId='agy-native',effort='high';
 const assemble=createNativeTurnAssembler({resolveProfile:()=>({scope,format:'frost-native-v1',dataRoot:w.root,providerId,modelId,effort,tokenBudget:4096,budgetMode:'portable-native-v1',userName:'合成主人',assertCurrent(){}})});
 const lease=host.allocate({scope,source:'agy',modelId});let persisted;try{
 const service=createConversationService({chatProviders:host,tavernAdapter:{assemblePrompt:assemble},persistTurn:r=>{persisted=r;}});
 await service.executeTurn({scope,providerId,modelId,effort,accountRef:lease.accountRef,requestId:'web-acp',userText:'新的问题',history:[{role:'user',content:[{type:'text',text:'前一轮照片'},{type:'image_url',image_url:{url:'data:image/png;base64,'+png.toString('base64')}}]},{role:'assistant',content:'已经看过'}]});
 assert.equal(persisted.text,'合成 ACP 确认');assert.equal(opts.length,1);assert.equal(opts[0].modelId,modelId);assert.equal(opts[0].thoughtLevel,effort);assert.deepEqual(opts[0].mcpServers,[]);
 assert.match(opts[0].systemPromptAppend,/深度角色提示/);assert.match(opts[0].systemPromptAppend,/保留末尾提示/);
 assert.match(prompts[0][0].text,/history-image-0/);assert.equal(prompts[0].at(-1).text,'新的问题');assert.equal(prompts[0].find(p=>p.type==='image').data,png.toString('base64'));assert.deepEqual(closed,['in-process-fixture']);
 }finally{lease.release();}
});

test('web group owned prompt preserves active-role identity and excludes persona/private memories; unapproved group fails',async t=>{
 const w=paths(root(t),'web');putRole(w,{description:'选定角色信息',mes_example:'<START>\n霜: 角色示例\n另一个成员: 群成员示例'});
 const group={channel:'web',accountId:'default-user',conversationId:'shared-chat',roleId:'R.png',actorId:'group:groupA'},modelId='gpt-4o',providerId='custom-native',calls=[];
 const k=JSON.stringify(['web','','groupA','shared-chat']);const profile={scope:group,format:'frost-native-v1',dataRoot:w.root,providerId,modelId,tokenBudget:4096,userName:'群聊用户',webGroupApproved:true,groupName:'合成群甲',groupNames:['霜','另一个成员'],dialogueMarkerEnabled:true,newChatSeparator:'<example>',memoryPolicy:{mode:'fixed-st',webGroupId:'groupA'},memoryStore:{memory(q){calls.push(q);assert.equal(q,k);return {revision:1,facts:[{text:'群专属事实'}]};}},assertCurrent(){}};
 const args={scope:group,providerId,modelId,effort:'auto',kind:'group',userText:'当前话题',history:[{role:'assistant',name:'另一个成员',content:'上一条本群历史'}]};
 const assemble=createNativeTurnAssembler({resolveProfile:()=>profile});const result=await assemble(args);const serialized=JSON.stringify(result.messages);assert.match(serialized,/群专属事实/);assert.match(serialized,/合成群甲/);assert.match(serialized,/选定成员/);assert.match(serialized,/另一个成员/);assert(calls.every(x=>x===k));
 await assert.rejects(createNativeTurnAssembler({resolveProfile:()=>({...profile,webGroupApproved:false})})(args),/多人角色群/);
 await assert.rejects(createNativeTurnAssembler({resolveProfile:()=>({...profile,persona:{description:'私人设定'}})})(args),/多人角色群/);
 await assert.rejects(createNativeTurnAssembler({resolveProfile:()=>profile})({...args,kind:'private'}),/独聊模板/);
});
