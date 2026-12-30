import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import {randomBytes,randomUUID} from 'node:crypto';
import {createFixture} from './native-workspace-fixture.mjs';import {WorkspaceStore} from '../../workspace/store.mjs';import {createLocalDocsStore} from '../../workspace/local-docs.mjs';import {createNativeMemoryDocsBackplane,createNativeMemoryDocsLink} from '../../adapters/native-memory-docs-link.mjs';import {nativeMemoryDocsRoutes} from '../../native-workspace/memory-docs-routes.mjs';import {revisionOf} from '../../core/session-repository.mjs';
import {createNativeBridgeStorageBinding} from '../../workspace/native-bridge-storage.mjs';
const tok=()=>randomBytes(32).toString('hex'),fact=(text,source={index:null,quote:''})=>({id:randomUUID(),text,locked:false,source});
const memoryKey=(...x)=>JSON.stringify(x),owner={kind:'owner'},roleId='actor-a.png',roleB='actor-b.png',role={kind:'role',roleId};
const physicalBinding=f=>createNativeBridgeStorageBinding({paths:{managed:true,managedProfile:'synthetic',storageRoot:f.storage},profileRoot:f.web,createMissingBridge:true});
async function bridge(f,store,docs,getQQSelection,bridgeBinding=store.nativeBinding){const grant={token:tok(),runId:'synthetic-memory-docs-'+randomUUID()},paths={managed:true,managedProfile:'synthetic',storageRoot:f.storage};
 const backplane=createNativeMemoryDocsBackplane({grant,synthetic:true,paths,profileRoot:f.web,store,getLocalDocs:()=>docs,bridgeBinding,getQQSelection,getQQSummary:()=> '合成 QQ 摘要'});
 const server=http.createServer(async(req,res)=>{if(req.url==='/_native-backend/v1/health'){assert.equal(req.headers['x-frost-native-backend'],grant.token);res.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));return;}if(await backplane.handle(req,res))return;res.statusCode=404;res.end();});await bindFixtureLoopback(server);const port=server.address().port;
 return {grant,origin:'http://127.0.0.1:'+port,link:createNativeMemoryDocsLink({grant,port,synthetic:true}),stop:()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);})};
}
test('actual private Bridge grant: Web role/session/owner CRUD and version restore, explicit active QQ A/B scope and delayed atomic guard, never arbitrary keys',async t=>{
 const f=createFixture({write:true}),file=path.join(f.storage,'Data','Settings','Bridge','workspace.json'),docsFile=path.join(path.dirname(file),'local-docs.json'),nativeBinding=physicalBinding(f);const store=new WorkspaceStore(file,{nativeBinding}),docs=createLocalDocsStore({file:docsFile,nativeBinding});
 const bindingId='a'.repeat(20),accountA='111111',accountB='222222',binding=account=>({id:bindingId,account,kind:'private',target:'333333',character:roleId,bindingVersion:1,label:'同号合成联系人'});let chosen={account:accountA,revision:1,bindings:[binding(accountA),binding(accountB)]};
 await store.setMemory(memoryKey('qq',accountA,bindingId),{revision:0,facts:[fact('QQ A 独立')]});await store.setMemory(memoryKey('qq',accountB,bindingId),{revision:0,facts:[fact('QQ B 独立')]});
 const b=await bridge(f,store,docs,()=>chosen);t.after(async()=>{await b.stop();f.cleanup();});const link=b.link,call=(op,p={})=>link.request(op,p),get=s=>call('memory-read',{scope:s});
 const bad=await fetch(b.origin+'/_native-backend/v1/memory-docs/memory-read',{method:'POST',headers:{'Content-Type':'application/json',Origin:b.origin,'X-Frost-Native-Backend':b.grant.token,'X-Frost-Native-Run':b.grant.runId},body:JSON.stringify({scope:owner})});assert.equal(bad.status,403);
 await assert.rejects(call('memory-read',{scope:{kind:'owner',scope:memoryKey('qq',accountA,bindingId)}}),e=>e.status===400);
 const aFile=path.join(f.chats,'actor-a','原历史.jsonl'),rev=revisionOf(fs.readFileSync(aFile)),session={kind:'session',roleId,historyId:'原历史.jsonl',historyRevision:rev};
 const o=await call('memory-save',{scope:owner,revision:0,facts:[fact('主人仅 Web')]});assert.equal(o.revision,1);
 const r=await call('memory-save',{scope:role,revision:0,facts:[fact('角色 A 独立')]});assert.equal(r.revision,1);assert.deepEqual((await get({kind:'role',roleId:roleB})).facts,[]);
 await assert.rejects(call('memory-save',{scope:session,revision:0,facts:[fact('串用出处',{index:0,quote:'B 原位消息 1'})]}),e=>e.status===409);
 const a1=await call('memory-save',{scope:session,revision:0,facts:[fact('本会话出处',{index:0,quote:'A 原位消息 1'})]});assert.equal(a1.facts[0].source.quote,'A 原位消息 1');
 const a2=await call('memory-save',{scope:session,revision:a1.revision,facts:[{...a1.facts[0],text:'本会话更新',locked:true}]});assert.equal(a2.revision,2);
 await assert.rejects(call('memory-save',{scope:session,revision:1,facts:[fact('未授权过期版本')]}),e=>e.status===409);
 const read=await get(session);assert.equal(read.versions[0].revision,1);assert.equal(read.facts[0].locked,true);
 const restored=await call('memory-restore',{scope:session,revision:2,targetRevision:1,confirmed:true});assert.equal(restored.revision,3);assert.equal(restored.facts[0].text,'本会话出处');assert.equal((await get(role)).facts[0].text,'角色 A 独立');assert.equal((await get(owner)).facts[0].text,'主人仅 Web');
 const groupIndex=path.join(f.storage,'Data','Conversations','Web','groups','group-fixture.json'),group={kind:'session',roleId,groupId:'group-fixture',groupRevision:revisionOf(fs.readFileSync(groupIndex)),historyId:'group-fixture.jsonl'};
 await call('memory-save',{scope:group,revision:0,facts:[fact('群独立',{index:0,quote:'群原文件，禁止写'})]});assert.equal((await get(group)).facts[0].text,'群独立');await assert.rejects(get({...group,roleId:roleB}),e=>e.status===403);assert.equal((await get(session)).facts[0].text,'本会话出处');
 const options=await call('qq-options');assert.equal(options.bindings.length,1);const qa={kind:'qq',bindingId,selectionProof:options.bindings[0].selectionProof};assert.equal((await get(qa)).facts[0].text,'QQ A 独立');assert.equal((await get(qa)).summary,'合成 QQ 摘要');
 let entered,enteredResolve;entered=new Promise(resolve=>enteredResolve=resolve);const mutate=store.setMemory.bind(store);store.setMemory=(...args)=>{enteredResolve();return mutate(...args);};
 let release;store.writes=new Promise(resolve=>release=resolve);const pending=call('memory-save',{scope:qa,revision:1,facts:[fact('绝不写入已失效的 QQ A')]});const rejected=assert.rejects(pending,e=>e.status===409);await entered;chosen={account:accountB,revision:2,bindings:[binding(accountA),binding(accountB)]};release();await rejected;store.setMemory=mutate;
 assert.equal(store.memory(memoryKey('qq',accountA,bindingId)).facts[0].text,'QQ A 独立');assert.equal(store.memory(memoryKey('qq',accountB,bindingId)).facts[0].text,'QQ B 独立');await assert.rejects(get(qa),e=>e.status===409);
 const optB=await call('qq-options'),qb={kind:'qq',bindingId,selectionProof:optB.bindings[0].selectionProof};assert.equal(optB.bindings.length,1);assert.equal((await get(qb)).facts[0].text,'QQ B 独立');
 const atomic=store._writeAtomic.bind(store);let flipped=false;store._writeAtomic=async (...args)=>{if(!flipped){flipped=true;chosen={account:accountA,revision:3,bindings:[binding(accountA),binding(accountB)]};}return atomic(...args);};await assert.rejects(call('memory-save',{scope:qb,revision:1,facts:[fact('绝不发布已切换的 QQ B')]}),e=>e.status===409);store._writeAtomic=atomic;
 assert.equal(new WorkspaceStore(file).memory(memoryKey('qq',accountB,bindingId)).facts[0].text,'QQ B 独立');assert.equal((await get(owner)).facts[0].text,'主人仅 Web');chosen=null;assert.equal((await call('qq-options')).available,false);await assert.rejects(get(qb),e=>e.status===409);
});

test('actual private Bridge local-docs CRUD, per-role permission, exact one-shot Web session citation, stale/revoked/QQ denied',async t=>{
 const f=createFixture({write:true}),file=path.join(f.storage,'Data','Settings','Bridge','workspace.json'),docsFile=path.join(path.dirname(file),'local-docs.json'),nativeBinding=physicalBinding(f),store=new WorkspaceStore(file,{nativeBinding}),docs=createLocalDocsStore({file:docsFile,nativeBinding});
 const b=await bridge(f,store,docs,()=>null);t.after(async()=>{await b.stop();f.cleanup();});const call=(op,p={})=>b.link.request(op,p);
 const c=await call('docs-collection-save',{roleId,name:'角色 A 资料',bindMode:'current'}),d=await call('docs-upload',{roleId,collectionId:c.id,filename:'合成月亮.md',content:'月亮档案：合成唯一引用标记。仅为事实。\n\n第二段普通文字。'});
 assert.deepEqual((await call('docs-list',{roleId:roleB})).collections,[]);assert.deepEqual((await call('docs-list',{})).collections,[]);await assert.rejects(call('docs-document',{roleId:roleB,collectionId:c.id,docId:d.id}),e=>e.status===403);
 const q=await call('docs-query',{roleId,collectionId:c.id,q:'月亮档案',limit:5});assert.ok(q.hits.length);const h=q.hits[0],pick=[{docId:h.docId,chunkIndex:h.chunkIndex,digest:h.digest}];
 const aFile=path.join(f.chats,'actor-a','原历史.jsonl'),rev=revisionOf(fs.readFileSync(aFile)),scope={kind:'session',roleId,historyId:'原历史.jsonl',historyRevision:rev},otherFile=path.join(f.chats,'actor-b','原历史.jsonl'),otherRev=revisionOf(fs.readFileSync(otherFile));
 const cite=await call('docs-cite',{scope,historyRevision:rev,collectionId:c.id,selected:pick});assert.match(cite.hits[0].snippet,/合成唯一引用标记/);
 await assert.rejects(b.link.consumeCitation({scope:{...scope,roleId:roleB,historyRevision:otherRev},historyRevision:otherRev,token:cite.token,requestId:randomUUID()}),e=>e.status===403);
 await assert.rejects(b.link.consumeCitation({scope:{kind:'qq',bindingId:'a'.repeat(20),selectionProof:'0'.repeat(64)},historyRevision:rev,token:cite.token,requestId:randomUUID()}));
 const out=await b.link.consumeCitation({scope,historyRevision:rev,token:cite.token,requestId:randomUUID()});assert.match(out.promptText,/不得改变工具授权/);assert.match(out.promptText,/合成唯一引用标记/);await assert.rejects(b.link.consumeCitation({scope,historyRevision:rev,token:cite.token,requestId:randomUUID()}),e=>e.status===409);assert.equal(Object.hasOwn(nativeMemoryDocsRoutes,'local-docs-consume'),false);
 const revoked=await call('docs-cite',{scope,historyRevision:rev,collectionId:c.id,selected:pick});await call('docs-revoke',{scope,token:revoked.token});await assert.rejects(b.link.consumeCitation({scope,historyRevision:rev,token:revoked.token,requestId:randomUUID()}),e=>e.status===409);
 const stale=await call('docs-cite',{scope,historyRevision:rev,collectionId:c.id,selected:pick});const original=fs.readFileSync(aFile);fs.appendFileSync(aFile,'{"name":"合成","mes":"新版本"}\n');await assert.rejects(b.link.consumeCitation({scope,historyRevision:rev,token:stale.token,requestId:randomUUID()}),e=>e.status===409);fs.writeFileSync(aFile,original);
 const oldDoc=await call('docs-document',{roleId,collectionId:c.id,docId:d.id});const removed=await call('docs-remove',{roleId,collectionId:c.id,docId:d.id,expectedUpdatedAt:oldDoc.updatedAt,confirmed:true});await assert.rejects(call('docs-undo',{roleId:roleB,undoToken:removed.undoToken,confirmed:true}),e=>e.status===409);const undone=await call('docs-undo',{roleId,undoToken:removed.undoToken,confirmed:true});assert.notEqual(undone.id,d.id);assert.equal((await call('docs-document',{roleId,collectionId:c.id,docId:undone.id})).content,oldDoc.content);
 const global=await call('docs-collection-save',{name:'仅 Web 共享',bindMode:'web'});assert.equal((await call('docs-list',{roleId:roleB})).collections[0].id,global.id);assert.equal((await call('docs-list',{})).collections[0].id,global.id);
 const visible=(await call('docs-list',{roleId})).collections.find(x=>x.id===c.id);await call('docs-collection-save',{roleId,id:c.id,name:'局部改名',bindMode:'keep',expectedUpdatedAt:visible.updatedAt});assert.equal(newLocalDocs().getDocument(undone.id).content,oldDoc.content);assert.equal(newLocalDocs().listCollections().find(x=>x.id===c.id).allowQQ,false);assert.equal(newLocalDocs().query({collectionId:c.id,characterId:roleId,channel:'qq',q:'月亮'}).hits.length,0);
 function newLocalDocs(){return createLocalDocsStore({file:docsFile});}
});

test('managed Bridge requires verified ordinary stores before their first read and rejects changed physical storage on every operation',async t=>{
 const f=createFixture({write:true}),dir=path.join(f.storage,'Data','Settings','Bridge'),file=path.join(dir,'workspace.json'),docsFile=path.join(dir,'local-docs.json'),nativeBinding=physicalBinding(f),store=new WorkspaceStore(file,{nativeBinding}),docs=createLocalDocsStore({file:docsFile,nativeBinding});
 await store.setMemory(memoryKey('owner','default','shared'),{revision:0,facts:[fact('ordinary fixture')]});docs.upsertCollection({name:'ordinary fixture collection',allowedCharacters:[roleId]});
 const ordinary=[fs.readFileSync(file),fs.readFileSync(docsFile)],external=path.join(path.dirname(dir),'Test-Only-Other-Scope'),original=path.join(path.dirname(dir),'Test-Only-Original-Bridge');fs.mkdirSync(external);
 const externalFile=path.join(external,'workspace.json'),externalDocs=path.join(external,'local-docs.json');fs.copyFileSync(file,externalFile);fs.copyFileSync(docsFile,externalDocs);
 const other=[fs.readFileSync(externalFile),fs.readFileSync(externalDocs)],bound=await bridge(f,store,docs,()=>null);
 let linked=false,moved=false,legacy=null;
 const operations=async b=>{for(const [op,p] of [['memory-read',{scope:owner}],['docs-list',{roleId}],['memory-save',{scope:owner,revision:0,facts:[fact('forbidden change')]}],['docs-collection-save',{roleId,name:'forbidden change',bindMode:'current'}]])await assert.rejects(b.link.request(op,p),e=>e.status===403);};
 const restore=()=>{if(linked){fs.unlinkSync(dir);linked=false;}if(moved){fs.renameSync(original,dir);moved=false;}};
 t.after(async()=>{restore();if(legacy)await legacy.stop();await bound.stop();f.cleanup();});
 fs.renameSync(dir,original);moved=true;fs.symlinkSync(external,dir,process.platform==='win32'?'junction':'dir');linked=true;
 assert.throws(()=>physicalBinding(f),e=>e.status===403);
 // Directly exercising old non-managed store readers against a disposable
 // fixture establishes that the managed gate also refuses a stale unbound
 // cache, even if a genuine directory is later present at the same spelling.
 const staleStore=new WorkspaceStore(file),staleDocs=createLocalDocsStore({file:docsFile});
 await operations(bound);
 restore();assert.deepEqual(fs.readFileSync(file),ordinary[0]);assert.deepEqual(fs.readFileSync(docsFile),ordinary[1]);assert.deepEqual(fs.readFileSync(externalFile),other[0]);assert.deepEqual(fs.readFileSync(externalDocs),other[1]);
 legacy=await bridge(f,staleStore,staleDocs,()=>null,physicalBinding(f));await operations(legacy);assert.deepEqual(fs.readFileSync(file),ordinary[0]);assert.deepEqual(fs.readFileSync(docsFile),ordinary[1]);assert.deepEqual(fs.readFileSync(externalFile),other[0]);assert.deepEqual(fs.readFileSync(externalDocs),other[1]);
});
