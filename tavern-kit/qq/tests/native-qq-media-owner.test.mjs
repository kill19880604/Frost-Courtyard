import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import fsp from 'node:fs/promises';import path from 'node:path';import http from 'node:http';import {once} from 'node:events';import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createFixture} from './native-workspace-fixture.mjs';
process.env.FROST_MANAGED_INSTALL='1';
const {resolveTavernPaths}=await import('../../config/paths.mjs');
const {WorkspaceStore}=await import('../../workspace/store.mjs');
const {createQQStateStore}=await import('../state-store.mjs');
const {historyJournal}=await import('../history-journal.mjs');
const {createHistoryCache}=await import('../history.mjs');
const {bindingId}=await import('../core.mjs');
const {trimJobs,claimNext,completeReply}=await import('../queue.mjs');
const {createNativeQQMediaOwner}=await import('../native-media-owner.mjs');
const {createNativeMediaTrashBackplane,createNativeMediaTrashLink}=await import('../../adapters/native-media-trash-link.mjs');
const {createExecutors}=await import('../../agent/executors.mjs');
const {fixtureTile}=await import('../../native-workspace/tools.mjs');
const hash=x=>createHash('sha256').update(x).digest('hex'),A='1000001',B='2000002',aId=bindingId('private','1000010',A),bId=bindingId('private','2000020',B);
const rowRecipe={workflow:'anima-preview.json',mode:'preview',prompt:'original synthetic prompt',resolvedPrompt:'old saved preface, original synthetic prompt',width:512,height:512,seed:912,steps:10,scale:1};
const row=(name,a=A,b=aId,recipe=rowRecipe)=>({id:'qq:/user/images/'+name+'.png',channel:'qq',type:'image',url:'/user/images/'+name+'.png',title:name,created:1234,origin:{name:'synthetic owner',account:a,bindingId:b,chatId:'QQ-'+a+'-'+b},recipe,tags:['keep']});
async function fixture(t){
 const f=createFixture({write:true});t.after(f.cleanup);
 const env={FROST_MANAGED_PROFILE:'synthetic',FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:f.storage};
 const paths=resolveTavernPaths({root:f.program,env}),qqDir=path.join(f.storage,'Library','Images','QQ'),audio=path.join(f.storage,'Library','Audio','QQ'),user=path.join(paths.qqRuntimeDataDir,'user');
 fs.mkdirSync(user,{recursive:true});for(const [dir,n] of [[qqDir,'images'],[audio,'files']]){fs.mkdirSync(dir,{recursive:true});fs.symlinkSync(dir,path.join(user,n),process.platform==='win32'?'junction':'dir');}
 fs.mkdirSync(paths.qqStoreDir,{recursive:true});
 const png=fixtureTile(8,512,512);for(const n of ['own','foreign','ref','collision','sync'])fs.writeFileSync(path.join(qqDir,n+'.png'),png);
 const qqRows=[row('own'),row('foreign',B,bId),row('ref'),row('collision'),row('collision',B,bId),row('unreconstructable',A,aId,{mode:'preview'})];
 const book=JSON.parse(fs.readFileSync(paths.workspaceFile));book.media.push(...qqRows);fs.writeFileSync(paths.workspaceFile,JSON.stringify(book));
 const fsState=path.join(paths.qqStoreDir,'state.json'),bindings=[{id:aId,scopedId:aId,account:A,kind:'private',target:'1000010',character:'actor-a.png',label:'owner',bindingVersion:1,imageMode:'preview',voiceMode:'preview'},{id:bId,scopedId:bId,account:B,kind:'private',target:'2000020',character:'actor-b.png',label:'foreign',bindingVersion:1,imageMode:'preview',voiceMode:'preview'}];
 fs.writeFileSync(fsState,JSON.stringify({enabled:false,bindings,jobs:[],seen:[]}));
 const workspace=new WorkspaceStore(paths.workspaceFile);let stateStore=createQQStateStore({file:fsState}),journal=historyJournal(paths.qqStoreDir,createHistoryCache(),()=>{}),active=A,negative='fixed current negative',launches=0,admissions=0;
 const historyFile=(id,a)=>path.join(paths.qqStoreDir,a+'-'+id+'.json');
 const aFile=historyFile(aId,A),bFile=historyFile(bId,B);fs.writeFileSync(aFile,JSON.stringify([{role:'assistant',output:[{type:'image',url:'/user/images/ref.png',title:'referenced'},{type:'image',url:'/user/images/sync.png',title:'found by sync'}]}]));
 const owner=()=>createNativeQQMediaOwner({paths,workspaceStore:workspace,getActiveAccount:()=>active,getBindings:()=>stateStore.state.bindings,getPendingJobs:()=>stateStore.state.jobs,getHistoryFile:historyFile,peekPending:file=>journal.peekPending(file),getDefaults:()=>({prefix:'CURRENT PREFIX MUST NOT REPLACE SAVED',negative,loras:[],voiceName:'synthetic voice'}),selectLoras:()=>{throw Error('no real lora');},commitMediaRegeneration:stateStore.commitMediaRegeneration,trimJobs,capacityUsed:()=>stateStore.state.jobs.length,maxBacklog:100,admitEngine:()=>{admissions++;},launchQueue:()=>{launches++;}});
 let currentOwner=owner();
 const grant={token:randomBytes(32).toString('hex'),runId:'QQ-media-qa-'+randomUUID()},back=createNativeMediaTrashBackplane({grant,synthetic:true,paths,store:workspace,getQQScopes:()=>currentOwner.getQQScopes(),getQQHistoryRows:x=>currentOwner.getQQHistoryRows(x),checkQQRetention:x=>currentOwner.checkQQRetention(x),previewRegeneration:x=>currentOwner.previewRegeneration(x),regenerateQQ:(x,y,z)=>currentOwner.regenerateQQ(x,y,z)});
 const bridge=http.createServer((q,r)=>{if(q.url==='/_native-backend/v1/health'){if(q.headers['x-frost-native-backend']!==grant.token||q.headers['x-frost-native-run']!==grant.runId){r.writeHead(403);return r.end();}r.writeHead(200,{'Content-Type':'application/json'});return r.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));}void back.handle(q,r).then(x=>{if(!x){r.writeHead(404);r.end();}});});await bindFixtureLoopback(bridge);t.after(async()=>{await journal.flush();bridge.closeAllConnections();await new Promise(r=>bridge.close(r));});
 const link=createNativeMediaTrashLink({grant,port:bridge.address().port,synthetic:true});
 return {f,paths,env,qqDir,png,workspace,link,back,aFile,bFile,get state(){return stateStore.state;},get owner(){return currentOwner;},get launches(){return launches;},get admissions(){return admissions;},setAccount:a=>{active=a;},setNegative:n=>negative=n,changeBinding:()=>{stateStore.state.bindings[0].character='another-role.png';stateStore.state.bindings[0].bindingVersion++;},restoreBinding:()=>{stateStore.state.bindings[0].character='actor-a.png';stateStore.state.bindings[0].bindingVersion--;},updatePolicy:()=>{stateStore.state.bindings[0].bindingVersion++;},restorePolicy:()=>{stateStore.state.bindings[0].bindingVersion--;},historyFile,get journal(){return journal;},persist:()=>stateStore.saveNow(),async reopen(){await stateStore.closeClean();stateStore=createQQStateStore({file:fsState});await journal.flush();journal=historyJournal(paths.qqStoreDir,createHistoryCache(),()=>{});currentOwner=owner();}};
}
test('real scoped QQ journal + private HTTP trash: owner-only, reference/foreign unknown deny, physical move/restore and account change',async t=>{
 const f=await fixture(t),l=f.link,items=await l.catalogList({channel:'qq'}),owned=items.items.find(x=>x.title==='own'),ref=items.items.find(x=>x.title==='ref');assert(owned.canTrash);assert(!items.items.some(x=>['foreign','collision'].includes(x.title)));
 assert.equal((await l.catalogSync({confirmed:true})).added>=1,true);const latest=await l.catalogList({channel:'qq'});assert(latest.items.some(x=>x.title==='found by sync'));
 const request=randomUUID();await assert.rejects(l.remove({id:ref.id,revision:latest.revision,requestId:request,confirmed:true}),e=>e.status===409&&e.code==='media-trash-reference');assert(fs.existsSync(path.join(f.qqDir,'ref.png')));
 // A foreign physical journal must not be opened (invalid sentinel), and shared ownership is not guessed.
 fs.writeFileSync(f.bFile,'FOREIGN PRIVATE SYNTHETIC DO NOT PARSE');await assert.rejects(l.remove({id:owned.id,revision:latest.revision,requestId:randomUUID(),confirmed:true}),e=>e.status===409&&e.code==='media-trash-retention-incomplete');assert.equal(fs.readFileSync(f.bFile,'utf8'),'FOREIGN PRIVATE SYNTHETIC DO NOT PARSE');
 fs.unlinkSync(f.bFile);f.setAccount(B);await assert.rejects(l.remove({id:owned.id,revision:latest.revision,requestId:randomUUID(),confirmed:true}),e=>e.status===404);assert(!((await l.catalogList({channel:'qq'})).items.some(x=>x.title==='own')));
 f.setAccount(A);const trashId=randomUUID(),deleted=await l.remove({id:owned.id,revision:latest.revision,requestId:trashId,confirmed:true});assert(deleted.changed);assert(!fs.existsSync(path.join(f.qqDir,'own.png')));
 const payload=path.join(f.f.storage,'Library','Trash','QQ',A,aId,'Images',trashId,'payload.png');assert.equal(hash(fs.readFileSync(payload)),hash(f.png));assert.equal((await l.list({})).items[0].channel,'qq');
 f.setAccount(B);assert.equal((await l.list({})).total,0);await assert.rejects(l.restore({trashId,revision:(await l.list({})).revision,requestId:randomUUID(),confirmed:true}),e=>e.status===403);
 f.setAccount(A);f.updatePolicy();assert.equal((await l.list({})).total,1);f.restorePolicy();f.changeBinding();assert.equal((await l.list({})).total,0);await assert.rejects(l.restore({trashId,revision:(await l.list({})).revision,requestId:randomUUID(),confirmed:true}),e=>e.status===403);f.restoreBinding();
 await f.reopen();const list=await l.list({});assert.equal(list.items[0].trashId,trashId);assert((await l.restore({trashId,revision:list.revision,requestId:randomUUID(),confirmed:true})).changed);assert.deepEqual(fs.readFileSync(path.join(f.qqDir,'own.png')),f.png);assert.equal(fs.existsSync(payload),false);
});
test('explicit same QQ journal output can move/restore while general historical retention and other references remain strict',async t=>{
 const f=await fixture(t),url='/user/images/ref.png',target={account:A,bindingId:aId,type:'image',url},before=fs.readFileSync(f.aFile),revision=hash(Buffer.from(JSON.stringify(JSON.parse(before)))),ref={...target,rowIndex:0,outputIndex:0,revision},asset=await f.back.historyAsset(target),file=path.join(f.qqDir,'ref.png');assert.equal(asset.status,'active');assert.deepEqual((await f.back.historyBytes({id:asset.id,revision:asset.revision})).bytes,f.png);
 const input={id:asset.id,revision:asset.revision,requestId:randomUUID(),confirmed:true};await assert.rejects(f.link.remove(input),e=>e.status===409&&e.code==='media-trash-reference');
 fs.writeFileSync(f.bFile,'FOREIGN SYNTHETIC — DO NOT ACCESS');await assert.rejects(f.back.historyRemove({...input,requestId:randomUUID()},ref),e=>e.status===409&&e.code==='media-trash-retention-incomplete');assert.equal(fs.readFileSync(f.bFile,'utf8'),'FOREIGN SYNTHETIC — DO NOT ACCESS');assert(fs.existsSync(file));fs.unlinkSync(f.bFile);
 const other=JSON.parse(before);other.push({role:'assistant',output:[{type:'image',url}]});fs.writeFileSync(f.aFile,JSON.stringify(other));await assert.rejects(f.back.historyRemove({...input,requestId:randomUUID()},{...ref,revision:hash(Buffer.from(JSON.stringify(other)))}),e=>e.status===409&&e.code==='media-trash-reference');assert(fs.existsSync(file));fs.writeFileSync(f.aFile,before);
 await assert.rejects(f.back.historyRemove({...input,requestId:randomUUID()},{...ref,outputIndex:1}),e=>e.status===409);assert(fs.existsSync(file));
 const done=await f.back.historyRemove({...input,requestId:randomUUID()},ref);assert(done.changed);assert(!fs.existsSync(file));assert.deepEqual(fs.readFileSync(f.aFile),before);const trashed=await f.back.historyAsset(target);assert.equal(trashed.status,'trashed');
 f.setAccount(B);await assert.rejects(f.back.historyAsset(target),e=>e.status===403);f.setAccount(A);assert((await f.back.historyRestore({trashId:trashed.trashId,revision:trashed.revision,requestId:randomUUID(),confirmed:true})).changed);assert.deepEqual(fs.readFileSync(file),f.png);assert.deepEqual(fs.readFileSync(f.aFile),before);
});
test('actual durable QQ state and known old recipe: explicit warning, same request across restart no duplicate, exact graph synthetic renderer and no send',async t=>{
 const f=await fixture(t),l=f.link,items=await l.catalogList({channel:'qq'}),owned=items.items.find(x=>x.title==='own'),badRow=items.items.find(x=>x.title==='unreconstructable');
 await assert.rejects(l.catalogRegeneratePreview({id:badRow.id,revision:items.revision}),e=>e.status===409);
 const pre=await l.catalogRegeneratePreview({id:owned.id,revision:items.revision});assert(pre.warnings.some(x=>x.includes('负词'))&&pre.warnings.some(x=>x.includes('LoRA')));assert.equal(pre.engine,'anima-turbo');
 const id=randomUUID(),input={id:owned.id,revision:items.revision,requestId:id,approval:pre.approval,confirmed:true};
 f.setNegative('CHANGED');await assert.rejects(l.catalogRegenerate(input),e=>e.status===409);assert.equal(f.state.jobs.length,0);f.setNegative('fixed current negative');
 f.setAccount(B);await assert.rejects(l.catalogRegenerate(input),e=>e.status===404);f.setAccount(A);
 const ret=await Promise.all([l.catalogRegenerate(input),l.catalogRegenerate(input)]);assert.equal(f.state.jobs.length,1);assert.equal(f.launches,1);await assert.rejects(l.remove({id:owned.id,revision:items.revision,requestId:randomUUID(),confirmed:true}),e=>e.status===409&&e.code==='media-trash-reference');assert(ret.some(x=>x.existing));const other=items.items.find(x=>x.title==='ref'),otherPre=await l.catalogRegeneratePreview({id:other.id,revision:items.revision});await assert.rejects(l.catalogRegenerate({id:other.id,revision:items.revision,requestId:id,approval:otherPre.approval,confirmed:true}),e=>e.status===409);assert.equal(f.state.jobs.length,1);const original=f.state.jobs[0];assert.equal(original.nativeMediaReplay.args.nativeReplay.seed,912);assert.equal(original.nativeMediaReplay.args.nativeReplay.prompt,rowRecipe.resolvedPrompt);assert.equal(original.nativeMediaReplay.args.nativeReplay.negativePrompt,'fixed current negative');
 f.updatePolicy();assert.throws(()=>f.owner.verifyRunning(original),e=>e.status===409);f.restorePolicy();f.changeBinding();assert.throws(()=>f.owner.verifyRunning(original),e=>e.status===403);f.restoreBinding();
 const run={current:null,manual:false},claimed=claimNext(f.state.jobs,run,{enabled:false,online:true,account:A,bindings:f.state.bindings});assert.equal(claimed.id,id);
 const verified=f.owner.verifyRunning(claimed);let graph,sends=0,legacyCalls=0;
 const fake={id:'synthetic',resourceKey:'comfyui',contractMajor:1,catalog:async()=>({}),free:async()=>{},submit:async input=>{graph=input.workflow;return {externalId:'synthetic'};},query:async()=>({terminal:true,state:'done',output:{filename:'fake.png'}}),cancel:async()=>({}),queued:async()=>false,imageURL:()=>'',readImage:async()=>f.png,openEvents:()=>{}};
 const oldEnv={};for(const [k,v] of Object.entries(f.env)){oldEnv[k]=process.env[k];process.env[k]=v;}t.after(()=>{for(const [k,v] of Object.entries(oldEnv))if(v===undefined)delete process.env[k];else process.env[k]=v;});
 const executor=createExecutors({root:f.f.program,drawingEngine:fake,managedResources:true,chatWorkflow:{id:'never',contractMajor:1,build:()=>{legacyCalls++;throw Error('unverified template');}}});
 await assert.rejects(executor.image(verified.args,{channel:'qq',config:{imageMode:'preview'}},{signal:new AbortController().signal,phase:()=>{}}));
 const output=await executor.image(verified.args,{channel:'qq',nativeMediaReplayApproved:true,config:{imageMode:'preview',image:{prefix:'WRONG'}},origin:original.binding},{signal:new AbortController().signal,phase:()=>{}});
 assert.equal(legacyCalls,0);assert(Object.values(graph).some(n=>n.class_type==='KSampler'&&n.inputs.seed===912&&n.inputs.steps===10&&n.inputs.cfg===1));assert(JSON.stringify(graph).includes(rowRecipe.resolvedPrompt));assert(!JSON.stringify(graph).includes('WRONG'));
 await f.workspace.addMedia({...output.artifact,channel:'qq',origin:{account:A,bindingId:aId,chatId:'QQ-'+A+'-'+aId,name:'owner'}});
 await completeReply(claimed,{output:[output.artifact]},run,{prepareOutput:x=>x,append:(job,m)=>{const file=f.historyFile(job.binding.id,job.account),rows=[...f.journal.read(file),m];f.journal.write(file,rows);},persist:f.persist,send:()=>{sends++;throw Error('REAL SEND FORBIDDEN');}});
 assert.equal(claimed.status,'done');assert.equal(sends,0);assert.equal(f.workspace.data.media.filter(r=>r.recipe?.workflowAdapter==='frost-native-replay-v1').length,1);assert(fs.existsSync(path.join(f.qqDir,output.artifact.url.split('/').at(-1))));
 // Actual jobs trim/removal does not discard the durable media request receipt.
 f.state.jobs=[];await f.persist();await f.reopen();const now=await l.catalogList({channel:'qq'}),retry=await l.catalogRegenerate({...input,revision:now.revision});assert(retry.existing);assert.equal(f.state.jobs.length,0);assert.equal(f.launches,1);
});


test('actual QQ account switches immediately after physical rename: exact rollback without cross-account disclosure',async t=>{
 const f=await fixture(t),l=f.link,p=await l.catalogList({channel:'qq'}),row=p.items.find(x=>x.title==='own'),id=randomUUID(),source=path.join(f.qqDir,'own.png'),move=fsp.rename;let hit=false;
 fsp.rename=async function(a,b){const result=await move.call(this,a,b);if(String(a)===source&&String(b).includes(id)){hit=true;f.setAccount(B);}return result;};
 try{await assert.rejects(l.remove({id:row.id,revision:p.revision,requestId:id,confirmed:true}),e=>e.status===403&&e.code==='media-trash-scope');}finally{fsp.rename=move;}
 assert(hit);assert.deepEqual(fs.readFileSync(source),f.png);assert.equal(f.workspace.data.removedMedia['qq:/user/images/own.png'],undefined);assert.equal((await l.list({})).total,0);assert(!(await l.catalogList({channel:'qq'})).items.some(x=>x.title==='own'));
 f.setAccount(A);assert((await l.catalogList({channel:'qq'})).items.some(x=>x.title==='own'));assert.equal((await l.list({})).total,0);
});
