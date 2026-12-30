import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {readNativeWorldOptions,readNativeWorldScanTexts} from '../../native-workspace/world-bindings.mjs';
async function login(s){
 const h={Origin:s.origin,'Content-Type':'application/json'},route=(r,b)=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b})});
 const first=await route('session',{ticket:s.ticket});h.Cookie=first.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await first.json()).proof;
 const get=async(r,b)=>{const p=await route(r,b),j=await p.json();assert.equal(p.status,200,JSON.stringify(j));return j.data;};
 const stream=async b=>{const p=await route('turn-start',b),rs=(await p.text()).trim().split('\n').map(JSON.parse);assert.equal(rs.at(-1).type,'done',JSON.stringify(rs));return rs.at(-1).result;};
 await get('bootstrap');return {get,route,stream};
}
const scope={roleId:'actor-a.png',historyId:'原历史.jsonl'};
function entryMap(specs){return Object.fromEntries(specs.map(([key,content,opts],uid)=>[uid,{uid,key:Array.isArray(key)?key:[key],keysecondary:[],content,order:100,position:0,constant:false,disable:false,selective:false,useProbability:false,probability:100,...opts}]));}
const sys=r=>r.messages.filter(x=>x.role==='system').map(x=>x.content).join('\n');
test('legacy root and nested global defaults/strict scan order and raw chronological names',()=>{
 const d=readNativeWorldOptions({});assert.equal(d.strategy,1);assert.equal(d.includeNames,true);assert.equal(d.scanDepth,2);assert.equal(d.budgetPercent,25);
 const n=readNativeWorldOptions({world_info_depth:8,world_info_settings:{world_info_depth:'4',world_info_budget:400,world_info_match_whole_words:true}});assert.equal(n.scanDepth,4);assert.equal(n.budgetPercent,25);assert.equal(n.matchWholeWords,true);
 const old=[{}, {name:'原始发言人',mes:'甲'}, {name:'原始角色',mes:'乙'}, {name:'原始发言人',mes:'丙'}, {name:'原始角色',mes:'丁'}];
 assert.deepEqual(readNativeWorldScanTexts(old,{userName:'本轮用户',userText:'新',includeNames:true}),['原始发言人: 甲','原始角色: 乙','原始发言人: 丙','原始角色: 丁','本轮用户: 新']);
 assert.deepEqual(readNativeWorldScanTexts(old,{regenerateLine:4,userName:'当前用户',userText:'丙',includeNames:false}),['甲','乙','丙']);
});
test('actual account global settings CAS controls subsequent ordinary provider request, name inclusion, recursion and overflow event',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const settings=path.join(f.web,'settings.json'),data=JSON.parse(fs.readFileSync(settings));
 data.world_info_settings={world_info:{globalSelect:[],originalMirror:'preserve'},originalUnknown:{keep:427},world_info_depth:2};
 fs.writeFileSync(settings,JSON.stringify(data));const book=path.join(f.worlds,'A 世界书.json');
 const entries=entryMap([['MoonKey','MARK_CASE'],['moonkey','MARK_LOWER'],['sub','MARK_SUB'],['合成主人','MARK_NAME'],['OLDER_UNIQUE_KEY','MARK_OLDER'],['MoonKey','MARK_FIRST RECURSE_SECOND'],['RECURSE_SECOND','MARK_SECOND RECURSE_THIRD'],['RECURSE_THIRD','MARK_THIRD'],['OVER_BUDGET','MARK_LARGE '+('蓝色书籍 '.repeat(85))]]);
 fs.writeFileSync(book,JSON.stringify({entries}));const bookBytes=fs.readFileSync(book);
 const p=path.join(f.chats,'actor-a',scope.historyId),original=fs.readFileSync(p,'utf8').split('\n').filter(Boolean);
 fs.writeFileSync(p,[original[0],JSON.stringify({name:'较早用户',is_user:true,is_system:false,mes:'OLDER_UNIQUE_KEY'}),JSON.stringify({name:'旧角色',is_user:false,is_system:false,mes:'较早原答复'})].join('\n'));
 s=await startFixture(f);let {get,route,stream}=await login(s);
 const save=async patch=>{const w=await get('world-bindings-read');return get('world-global-save',{revision:w.settingsRevision,names:w.global,activation:patch,operationId:randomUUID()});};
 const make=async userText=>({...scope,revision:(await get('history-window',scope)).revision,userText,requestId:randomUUID(),createdAt:new Date().toISOString()});
 const initial=await get('world-bindings-read');assert.equal(initial.activation.strategy,1);
 await save({scanDepth:1,caseSensitive:true,matchWholeWords:true,includeNames:true,recursive:true,maxRecursionSteps:2,strategy:2,groupScoring:true});
 const saved=await get('world-bindings-read');assert.equal(saved.activation.strategy,2);assert.equal(saved.activation.groupScoring,true);
 const stale=await route('world-global-save',{revision:initial.settingsRevision,names:[],activation:{scanDepth:4},operationId:randomUUID()});assert.equal(stale.status,409);
 const before=fs.readFileSync(settings),bad=await route('world-global-save',{revision:saved.settingsRevision,names:[],activation:{minActivations:1},operationId:randomUUID()});assert.equal(bad.status,400);assert.deepEqual(fs.readFileSync(settings),before);
 await stream(await make('MoonKey submarine'));let wire=sys(s.providerRequests.at(-1));
 for(const x of ['MARK_CASE','MARK_NAME','MARK_FIRST','MARK_SECOND'])assert.match(wire,new RegExp(x));
 for(const x of ['MARK_LOWER','MARK_SUB','MARK_OLDER','MARK_THIRD'])assert.doesNotMatch(wire,new RegExp(x));
 await save({scanDepth:1,caseSensitive:false,matchWholeWords:false,includeNames:false,recursive:false,maxRecursionSteps:0});
 await stream(await make('MOONKEY submarine'));wire=sys(s.providerRequests.at(-1));
 for(const x of ['MARK_CASE','MARK_LOWER','MARK_SUB'])assert.match(wire,new RegExp(x));
 for(const x of ['MARK_NAME','MARK_SECOND','MARK_THIRD','MARK_OLDER'])assert.doesNotMatch(wire,new RegExp(x));
 await save({scanDepth:1,minActivations:1,minActivationDepthMax:12});
 await stream(await make('没有当前激活词'));wire=sys(s.providerRequests.at(-1));assert.match(wire,/MARK_(?:CASE|OLDER)/);
 await save({minActivations:0,budgetCap:2,overflowAlert:true});
 const overflow=await stream(await make('OVER_BUDGET'));assert.equal(overflow.loreOverflow,true);assert.doesNotMatch(sys(s.providerRequests.at(-1)),/MARK_LARGE/);
 await save({overflowAlert:false});const muted=await stream(await make('OVER_BUDGET'));assert.equal(muted.loreOverflow,undefined);assert.doesNotMatch(sys(s.providerRequests.at(-1)),/MARK_LARGE/);
 const now=JSON.parse(fs.readFileSync(settings));assert.equal(now.world_info_settings.originalUnknown.keep,427);assert.equal(now.world_info_settings.world_info.originalMirror,'preserve');
 assert.equal(now.world_info_depth,undefined);assert.equal(now.world_info_settings.world_info_budget_cap,2);assert.deepEqual(fs.readFileSync(book),bookBytes);
 const expected=await get('world-bindings-read');await s.stop();s=await startFixture(f);({get,route,stream}=await login(s));assert.deepEqual((await get('world-bindings-read')).activation,expected.activation);assert.equal(s.providerRequests.length,0);
});

test('actual selected insertion order, group scoring and min activation depth change frozen selection',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const settings=path.join(f.web,'settings.json'),data=JSON.parse(fs.readFileSync(settings));data.world_info_settings={world_info:{globalSelect:['Lore']},world_info_include_names:false};fs.writeFileSync(settings,JSON.stringify(data));
 const role=path.join(f.worlds,'A 世界书.json'),global=path.join(f.worlds,'Lore.json');
 fs.writeFileSync(role,JSON.stringify({entries:entryMap([['PRIORITY','ROLE_PRIORITY alpha beta gamma delta epsilon zeta eta theta iota'],['score-one','GROUP_LOW',{group:'score-group',groupOverride:true}], [['score-one','score-two'],'GROUP_HIGH',{group:'score-group'}],['DEEP_EXACT_KEY','DEEP_MARKER']])}));
 fs.writeFileSync(global,JSON.stringify({entries:entryMap([['PRIORITY','GLOBAL_PRIORITY alpha beta gamma delta epsilon zeta eta theta iota']])}));
 const p=path.join(f.chats,'actor-a',scope.historyId),header=fs.readFileSync(p,'utf8').split('\n')[0];fs.writeFileSync(p,[header,JSON.stringify({name:'历史用户',is_user:true,is_system:false,mes:'DEEP_EXACT_KEY'}),JSON.stringify({name:'历史角色',is_user:false,is_system:false,mes:'不含关键词'})].join('\n'));
 s=await startFixture(f);const {get,stream}=await login(s);
 const save=async patch=>{const w=await get('world-bindings-read');return get('world-global-save',{revision:w.settingsRevision,names:w.global,activation:patch,operationId:randomUUID()});};
 const ask=async userText=>{const w=await get('history-window',scope);await stream({...scope,revision:w.revision,userText,createdAt:new Date().toISOString(),requestId:randomUUID()});return sys(s.providerRequests.at(-1));};
 await save({scanDepth:1,strategy:1,budgetCap:20});let wire=await ask('PRIORITY');assert.match(wire,/ROLE_PRIORITY/);assert.doesNotMatch(wire,/GLOBAL_PRIORITY/);
 await save({strategy:2});wire=await ask('PRIORITY');assert.match(wire,/GLOBAL_PRIORITY/);assert.doesNotMatch(wire,/ROLE_PRIORITY/);
 await save({budgetCap:0,groupScoring:true});wire=await ask('score-one score-two');assert.match(wire,/GROUP_HIGH/);assert.doesNotMatch(wire,/GROUP_LOW/);
 await save({groupScoring:false});wire=await ask('score-one score-two');assert.match(wire,/GROUP_LOW/);assert.doesNotMatch(wire,/GROUP_HIGH/);
 await save({scanDepth:1,minActivations:1,minActivationDepthMax:1});wire=await ask('没有激活词');assert.doesNotMatch(wire,/DEEP_MARKER/);
 await save({minActivationDepthMax:100,minActivations:4});wire=await ask('仍无当前激活词');assert.match(wire,/DEEP_MARKER/);
});
