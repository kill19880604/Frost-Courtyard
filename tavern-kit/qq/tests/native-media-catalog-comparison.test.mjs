import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import {once} from 'node:events';import {randomBytes,randomUUID,createHash} from 'node:crypto';import {setTimeout as wait} from 'node:timers/promises';
import {createFixture} from './native-workspace-fixture.mjs';
process.env.FROST_MANAGED_INSTALL='1';
const {resolveTavernPaths}=await import('../../config/paths.mjs');
const {WorkspaceStore}=await import('../../workspace/store.mjs');
const {createNativeMediaLibrary}=await import('../../native-workspace/media-library.mjs');
const {createNativeMediaTrashBackplane,createNativeMediaTrashLink}=await import('../../adapters/native-media-trash-link.mjs');
const {createNativeMediaBackplane,createNativeMediaLink}=await import('../../adapters/native-media-link.mjs');
const {createNativeReadonlyRepository}=await import('../../native-workspace/repository.mjs');
const {createNativeWorkspaceServer}=await import('../../native-workspace/server.mjs');
const {TaskHub}=await import('../../tasks/hub.mjs');
const hash=b=>createHash('sha256').update(b).digest('hex');
function fixture(t){
 const f=createFixture({write:true});t.after(f.cleanup);
 const env={FROST_MANAGED_PROFILE:'synthetic',FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:f.storage};
 const paths=resolveTavernPaths({root:f.program,env}),webDir=path.join(f.storage,'Library','Images','Web'),qqDir=path.join(f.storage,'Library','Images','QQ'),qaudio=path.join(f.storage,'Library','Audio','QQ');
 fs.mkdirSync(path.join(paths.qqRuntimeDataDir,'user'),{recursive:true});for(const [dir,name] of [[qqDir,'images'],[qaudio,'files']]){fs.mkdirSync(dir,{recursive:true});fs.symlinkSync(dir,path.join(paths.qqRuntimeDataDir,'user',name),process.platform==='win32'?'junction':'dir');}
 const src=path.join(webDir,'合成封面.png'),png=fs.readFileSync(src),row=(name,account,bindingId,extra={})=>({id:'qq:/user/images/'+name+'.png',channel:'qq',type:'image',url:'/user/images/'+name+'.png',title:name,created:new Date(2025,1,4,12).getTime(),origin:{name:'QQ '+name,account,bindingId,chatId:'QQ-'+account+'-'+bindingId},recipe:{engine:'anima-turbo',width:512,height:512,seed:4,prompt:'visible synthetic',internalToken:'NOT-NATIVE-RECIPE'},tags:['QQ '+name],...extra});
 for(const n of ['one','two','foreign-binding','shared','legacy'])fs.writeFileSync(path.join(qqDir,n+'.png'),png);
 const j=JSON.parse(fs.readFileSync(paths.workspaceFile));j.media[0]={...j.media[0],created:new Date(2025,1,3,12).getTime(),origin:{name:'雪',chatId:'history'},recipe:{engine:'anima-aesthetic',prompt:'原位合成提示词',steps:26,cfg:4.5,seed:41},tags:['雪','封面']};
 j.media.push(row('one','100','binding-1'),row('two','200','binding-2'),row('foreign-binding','100','binding-other'),row('shared','100','binding-1'),row('shared','200','binding-2'),row('legacy','100','binding-1',{origin:{name:'未知历史'}}));
 fs.writeFileSync(paths.workspaceFile,JSON.stringify(j));fs.mkdirSync(paths.drawingOutputDir,{recursive:true});
 let active='100';const getQQScopes=()=>active==='100'?[{account:'100',bindingId:'binding-1'}]:active==='200'?[{account:'200',bindingId:'binding-2'}]:[];
 return {...f,env,paths,src,png,getQQScopes,setAccount:a=>active=a};
}
async function close(s){s.closeAllConnections();await new Promise(r=>s.close(r));}
async function host(t,f,{failure,getQQHistoryRows,regenerateQQ}={}){
 const store=new WorkspaceStore(f.paths.workspaceFile),grant={token:randomBytes(32).toString('hex'),runId:'fixture-'+randomUUID()},hub=new TaskHub();
 const catalog=createNativeMediaTrashBackplane({grant,synthetic:true,paths:f.paths,store,getQQScopes:f.getQQScopes,getQQHistoryRows,previewRegeneration:regenerateQQ?()=>({approval:'a'.repeat(64),warnings:[],engine:'anima-turbo',mode:'preview'}):undefined,regenerateQQ});
 const media=createNativeMediaBackplane({grant,synthetic:true,root:f.program,env:f.env,getDrawing:()=>{throw Error('REAL DRAWING MUST NOT RUN');},getComparison:()=>{throw Error('REAL COMPARISON MUST NOT RUN');},getAgent:()=>{throw Error('REAL AGENT MUST NOT RUN');},source:f.paths.webDataDir,taskHub:hub,addMedia:x=>store.addMedia(x),fixtureComparisonFailure:failure});
 const bridge=http.createServer((q,r)=>{if(q.url==='/_native-backend/v1/health'){if(q.headers['x-frost-native-backend']!==grant.token||q.headers['x-frost-native-run']!==grant.runId){r.writeHead(403);return r.end();}r.writeHead(200,{'content-type':'application/json'});return r.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));}
  void (async()=>{if(await catalog.handle(q,r)||await media.handle(q,r))return;r.writeHead(404);r.end();})();});
 await bindFixtureLoopback(bridge);t.after(()=>close(bridge));
 const port=bridge.address().port,link=createNativeMediaTrashLink({grant,port,synthetic:true}),mediaLink=createNativeMediaLink({grant,port,synthetic:true});
 return {link,mediaLink,store,grant,port,hub};
}
test('actual original filters and scoped QQ facets, recipe, bytes, tags transaction preserve real fixture files',async t=>{
 const f=fixture(t),h=await host(t,f),all=await h.link.catalogList({});assert.equal(all.total,3);assert.deepEqual(all.facets.channels,['web','qq']);assert(all.facets.characters.includes('QQ one'));assert(!all.facets.characters.includes('QQ two'));assert(!all.facets.tags.includes('QQ shared'));
 const filtered=await h.link.catalogList({channel:'web',character:'雪',model:'anima-aesthetic',tag:'封面',from:'2025-02-03',to:'2025-02-03',q:'合成'});assert.equal(filtered.total,1);assert.equal(filtered.items[0].recipe.prompt,'原位合成提示词');assert.equal(filtered.items[0].origin.chatId,'history');await assert.rejects(h.link.catalogList({from:'2025-02-30'}),e=>e.status===400);
 const one=all.items.find(r=>r.channel==='qq');assert.equal(one.title,'one');assert.equal(one.recipe.internalToken,undefined);assert.deepEqual((await h.link.catalogBytes({id:one.id,revision:all.revision})).bytes,f.png);
 const changed=await h.link.catalogTags({id:one.id,revision:all.revision,tags:'临时，合成, 临时'});assert.deepEqual(changed.tags,['临时','合成']);
 await assert.rejects(h.link.catalogTags({id:one.id,revision:all.revision,tags:'stale'}),e=>e.status===409);
 const reopened=createNativeMediaLibrary(f.paths,{store:new WorkspaceStore(f.paths.workspaceFile),getQQScopes:f.getQQScopes});assert.deepEqual((await reopened.list({channel:'qq',tag:'临时'})).items[0].tags,['临时','合成']);assert.deepEqual(fs.readFileSync(f.src),f.png);
 const latest=await h.link.catalogList({channel:'qq'});f.setAccount('200');await assert.rejects(h.link.catalogBytes({id:one.id,revision:latest.revision}),e=>e.status===404);await assert.rejects(h.link.catalogTags({id:one.id,revision:latest.revision,tags:'forbidden'}),e=>e.status===404);const two=await h.link.catalogList({channel:'qq'});assert.deepEqual(two.items.map(r=>r.title),['two']);f.setAccount(null);assert.equal((await h.link.catalogList({channel:'qq'})).total,0);
 const unauthorized=await fetch('http://127.0.0.1:'+h.port+'/_native-backend/v1/media-trash/catalogList',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(unauthorized.status,403);
});
const base={engine:'anima-aesthetic',width:512,height:512,prompt:'synthetic test shared words',negativePrompt:'fixture negative',seed:123,steps:26,cfg:4};
const variants=[{label:'方案A',overrides:{}},{label:'方案B',overrides:{engine:'krea2-turbo',steps:8,cfg:4}},{label:'方案C',overrides:{steps:12}}];
async function settle(link,id){for(let i=0;i<100;i++){const x=await link.comparison('comparison-status',{requestId:id});if(x.status!=='running')return x;await wait(100);}throw Error('timed out');}
test('original comparison planner and sequential slots through owned Bridge, isolated save bytes + index',async t=>{
 const f=fixture(t);let fail=true;const h=await host(t,f,{failure:r=>r.steps===12&&fail?(fail=false,true):false}),m=h.mediaLink;
 const plan=await m.comparison('comparison-plan',{baseRecipe:base,variants});assert.equal(plan.taskCount,3);assert.equal(plan.crossArchitecture,true);assert(plan.slots.every(s=>s.recipe.seed===123));assert(plan.slots[1].inapplicable.some(x=>x.field==='cfg'));assert.equal(plan.slots[1].recipe.cfg,1);assert.equal(plan.slots[0].recipe.prompt,base.prompt);
 await assert.rejects(m.comparison('comparison-plan',{baseRecipe:{...base,model:'C:/not-owned.safetensors'},variants}),e=>e.status===400);
 const id=randomUUID(),b={baseRecipe:base,variants,requestId:id,mode:'fixture'};await assert.rejects(m.comparison('comparison-start',{...b,mode:'generate'}),e=>e.status===403);const start=await m.comparison('comparison-start',b);assert.equal(start.requestId,id);assert.equal(start.slots.filter(x=>x.status==='running').length,1);
 assert.equal((await m.comparison('comparison-start',b)).requestId,id);await assert.rejects(m.comparison('comparison-start',{...b,variants:variants.slice(0,2)}),e=>e.status===409);
 const final=await settle(m,id);assert.equal(final.status,'partial');assert.deepEqual(final.slots.map(x=>x.status),['done','done','failed']);
 const png=await m.comparison('comparison-result',{requestId:id,slotIndex:0}),first=Buffer.from(png.media.base64,'base64');assert.equal(hash(first),png.media.sha256);assert.equal(first.readUInt32BE(16),512);assert.equal(first.readUInt32BE(20),512);
 const saved=await m.comparison('comparison-save',{requestId:id,slotIndex:0});assert(saved.slots[0].saved);assert(!saved.slots[1].saved);const row=(await h.link.catalogList({channel:'web',model:'anima-aesthetic'})).items.find(x=>x.title==='Anima 配图');assert(row);const paths=await h.link.catalogList({channel:'web'});assert.deepEqual((await h.link.catalogBytes({id:row.id,revision:paths.revision})).bytes,first);
 await m.comparison('comparison-retry',{requestId:id,slotIndex:2});const retried=await settle(m,id);assert.equal(retried.status,'done');assert(retried.slots[0].saved);assert.deepEqual(Buffer.from((await m.comparison('comparison-result',{requestId:id,slotIndex:0})).media.base64,'base64'),first);
 const id2=randomUUID();await m.comparison('comparison-start',{...b,requestId:id2});const cancelled=await m.comparison('comparison-cancel',{requestId:id2});assert.equal(cancelled.status,'cancelled');assert(cancelled.slots.every(x=>x.status==='cancelled'));await assert.rejects(m.comparison('comparison-result',{requestId:randomUUID(),slotIndex:0}),e=>e.status===404);
});


test('actual scoped legacy history re-index preserves tags and excludes symlink/foreign QQ, regeneration callback only after explicit selection',async t=>{
 const f=fixture(t);let invocations=0,seen;
 const getQQHistoryRows=scopes=>{seen=scopes;return [{account:'100',bindingId:'binding-1',label:'QQ authorized history',messages:[{time:'2025-02-04T12:00:00Z',output:[{type:'image',url:'/user/images/found.png',title:'authorized QQ scan'},{type:'image',url:'/user/images/two.png',title:'collision'}]}]},{account:'200',bindingId:'binding-2',label:'forbidden history',messages:[{output:[{type:'image',url:'/user/images/foreign.png',title:'forbidden'}]}]}];};
 const h=await host(t,f,{getQQHistoryRows,regenerateQQ:(row,id)=>{invocations++;assert.equal(row.origin.account,'100');assert.equal(row.title,'one');return {ok:true,id};}});
 const webDir=path.join(f.storage,'Library','Images','Web'),qqDir=path.join(f.storage,'Library','Images','QQ');fs.copyFileSync(f.src,path.join(webDir,'found.png'));fs.copyFileSync(f.src,path.join(qqDir,'found.png'));
 const history=path.join(f.chats,'actor-a','原历史.jsonl');fs.appendFileSync(history,'\n'+JSON.stringify({name:'雪',mes:'retained tag source',extra:{image:'/user/images/合成封面.png'}})+'\n'+JSON.stringify({name:'雪',mes:'new Web source',extra:{image:'/user/images/found.png'}})+'\n');
 const outside=path.join(f.base,'OUTSIDE');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'leak.jsonl'),JSON.stringify({name:'private',mes:'forbidden synthetic sentinel',extra:{image:'/user/images/foreign.png'}}));fs.symlinkSync(outside,path.join(f.chats,'quarantined'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(h.link.catalogSync({confirmed:false}),e=>e.status===403);
 const before=await h.link.catalogList({channel:'qq'});const valid=before.items.find(x=>x.title==='one');await assert.rejects(h.link.catalogRegenerate({id:valid.id,revision:before.revision,requestId:randomUUID(),approval:'a'.repeat(64),confirmed:false}),e=>e.status===403);assert.equal(invocations,0);
 assert((await h.link.catalogRegenerate({id:valid.id,revision:before.revision,requestId:randomUUID(),approval:'a'.repeat(64),confirmed:true})).ok);assert.equal(invocations,1);
 const sync=await h.link.catalogSync({confirmed:true});assert(sync.added>=2);assert(sync.ambiguous>=1);assert(sync.skipped>=2);assert.deepEqual(seen,[{account:'100',bindingId:'binding-1'}]);
 const after=await h.link.catalogList({}),touched=after.items.find(x=>x.title==='retained tag source');assert.deepEqual(touched.tags,['雪','封面']);assert(after.items.some(x=>x.title==='new Web source'));assert(after.items.some(x=>x.title==='authorized QQ scan'));assert(!after.items.some(x=>/forbidden|collision/.test(x.title)));
 f.setAccount('200');assert.equal((await h.link.catalogList({channel:'qq'})).items.some(x=>x.title==='two'),false);assert.deepEqual(fs.readFileSync(f.src),f.png);
});
