import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createHash,randomUUID,randomBytes} from 'node:crypto';
import {removeFixture} from '../../../tools/cleanup-fixture.mjs';
// Never load the user's unmanaged legacy voice display profile.
process.env.FROST_MANAGED_INSTALL='1';
const {WorkspaceStore}=await import('../../workspace/store.mjs');
const {createNativeMediaTrash}=await import('../../workspace/native-media-trash.mjs');
const {inspectMediaRetention}=await import('../../workspace/media-retention.mjs');
const {createNativeMediaLibrary}=await import('../../native-workspace/media-library.mjs');
const {createNativeMediaTrashBackplane,createNativeMediaTrashLink}=await import('../../adapters/native-media-trash-link.mjs');
const {createNativeMediaTrashRoutes}=await import('../../native-workspace/media-trash.mjs');

const hash=b=>createHash('sha256').update(b).digest('hex');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO3Z5xQAAAAASUVORK5CYII=','base64');
const wav=Buffer.alloc(44+16);wav.write('RIFF');wav.writeUInt32LE(52,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(16,40);
const put=(p,b)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,b);return p;};
const maprow=(type,name,extra={})=>{const url='/user/'+(type==='image'?'images':'files')+'/'+name;return {id:'web:'+url,channel:'web',type,url,title:name,origin:{name:'Synthetic',chatId:'first'},created:1728000000000,...extra};};
function fixture(t,{rows=[maprow('image','asset.png'),maprow('audio','voice.wav')]}={}){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'frost-native-media-trash-'));t.after(()=>removeFixture(tmp));
 const root=path.join(tmp,'synthetic-storage');fs.mkdirSync(root);
 const web=path.join(root,'Data','Settings','Web','default-user'),workspaceFile=path.join(root,'Data','Settings','Bridge','workspace.json');
 const physical={
  images:path.join(root,'Library','Images','Web'),files:path.join(root,'Library','Audio','Web'),
  chats:path.join(root,'Data','Conversations','Web','chats'),'group chats':path.join(root,'Data','Conversations','Web','group chats')
 };
 fs.mkdirSync(path.join(web,'user'),{recursive:true});for(const [k,target] of Object.entries(physical)){
  fs.mkdirSync(target,{recursive:true});const logical=path.join(web,['images','files'].includes(k)?'user':'',k);
  fs.symlinkSync(target,logical,process.platform==='win32'?'junction':'dir');
 }
 const a=put(path.join(physical.images,'asset.png'),png),b=put(path.join(physical.files,'voice.wav'),wav);
 put(path.join(physical.chats,'Synthetic','no-reference.jsonl'),JSON.stringify({mes:'only synthetic text'})+'\n');
 put(path.join(physical['group chats'],'no-reference.jsonl'),JSON.stringify({mes:'synthetic group'})+'\n');
 fs.mkdirSync(path.join(web,'backups','frost-history'),{recursive:true});
 put(workspaceFile,JSON.stringify({version:1,memories:{},presets:[],media:rows,removedMedia:{}}));
 const paths={managed:true,managedProfile:'synthetic',desktopTopology:'native-no-st',storageRoot:root,webDataDir:web,workspaceFile};
 const store=new WorkspaceStore(workspaceFile),service=createNativeMediaTrash({paths,store}),library=createNativeMediaLibrary(paths);
 return {root,web,physical,workspaceFile,paths,store,service,library,a,b,trashRoot:path.join(root,'Library','Trash','Web','default-user'),reopen(){const store=new WorkspaceStore(workspaceFile);return {store,service:createNativeMediaTrash({paths,store}),library:createNativeMediaLibrary(paths)};}};
}
const revision=f=>hash(fs.readFileSync(f.workspaceFile));
async function itemFor(f,name){const list=await f.library.list();const item=list.items.find(x=>x.title===name);assert.ok(item,name);return {...item,revision:list.revision};}
async function remove(f,name,requestId=randomUUID()){const i=await itemFor(f,name);return f.service.remove({id:i.id,revision:i.revision,requestId,confirmed:true});}
async function restore(f,id,requestId=randomUUID()){const l=await f.service.list();return f.service.restore({trashId:id,revision:l.revision,requestId,confirmed:true});}
const rejectCode=code=>e=>e?.code===code;
const payload=(f,kind,id,ext)=>path.join(f.trashRoot,kind,id,'payload'+ext);

test('actual native junctions: old logical retention refuses, new guarded physical scan succeeds; exact image/audio trash/reopen/recover bytes',async t=>{
 const f=fixture(t),beforeA=fs.readFileSync(f.a),beforeB=fs.readFileSync(f.b);
 assert.equal((await inspectMediaRetention(f.web,['asset.png'])).complete,false);
 assert.equal(fs.existsSync(f.trashRoot),false);
 const initial=await f.service.list();assert.equal(initial.total,0);assert.equal(fs.existsSync(f.trashRoot),false);
 const item=await itemFor(f,'asset.png');assert.equal((await f.library.bytes({id:item.id,revision:item.revision})).bytes.equals(beforeA),true);
 await assert.rejects(f.service.remove({id:item.id,revision:item.revision,requestId:randomUUID(),confirmed:false}),rejectCode('media-trash-confirm'));assert.equal(fs.existsSync(f.a),true);
 const rid=randomUUID(),removed=await remove(f,'asset.png',rid);
 assert.equal(removed.item.state,'trashed');assert.equal(fs.existsSync(f.a),false);
 assert.deepEqual(fs.readFileSync(payload(f,'Images',rid,'.png')),beforeA);
 assert.equal(f.store.data.removedMedia['web:/user/images/asset.png'],true);
 assert.equal((await f.library.list()).items.some(x=>x.title==='asset.png'),false);
 assert.equal((await f.service.remove({id:item.id,revision:item.revision,requestId:rid,confirmed:true})).changed,false);
 assert.deepEqual(fs.readFileSync(f.b),beforeB);
 const r=f.reopen(),tl=await r.service.list();assert.equal(tl.total,1);
 const restored=await r.service.restore({trashId:rid,revision:tl.revision,requestId:randomUUID(),confirmed:true});
 assert.equal(restored.item.state,'restored');assert.deepEqual(fs.readFileSync(f.a),beforeA);assert.equal(fs.existsSync(payload(f,'Images',rid,'.png')),false);
 assert.equal(r.store.data.removedMedia['web:/user/images/asset.png'],undefined);
 assert.ok((await r.library.list()).items.some(x=>x.title==='asset.png'));
 const fresh=f.reopen(),audio={...f,...fresh},v=await remove(audio,'voice.wav');assert.deepEqual(fs.readFileSync(payload(f,'Audio',v.item.trashId,'.wav')),beforeB);
 await restore(audio,v.item.trashId);assert.deepEqual(fs.readFileSync(f.b),beforeB);
 assert.equal((await audio.service.list()).total,0);
});

test('active, group, backup and malformed history references all deny without touching the asset or index',async t=>{
 const f=fixture(t),item=await itemFor(f,'asset.png'),original=fs.readFileSync(f.workspaceFile),bytes=fs.readFileSync(f.a);
 const files=[
  path.join(f.physical.chats,'Synthetic','reference.jsonl'),
  path.join(f.physical['group chats'],'reference.jsonl'),
  path.join(f.web,'backups','frost-history','tx-fixture','reference.jsonl'),
  path.join(f.physical.chats,'Synthetic','malformed.jsonl')
 ];
 for(let i=0;i<files.length;i++){
  put(files[i],i===3?'not JSONL':JSON.stringify({extra:{image:'/user/images/asset.png'}})+'\n');
  await assert.rejects(f.service.remove({id:item.id,revision:item.revision,requestId:randomUUID(),confirmed:true}),e=>e.code===(i===3?'media-trash-retention-incomplete':'media-trash-reference') && (i===3?e.message.includes('无法完整核对'):e.message.includes('仍引用')));
  assert.deepEqual(fs.readFileSync(f.workspaceFile),original);assert.deepEqual(fs.readFileSync(f.a),bytes);assert.equal(fs.existsSync(f.trashRoot),false);
  fs.unlinkSync(files[i]); // exact synthetic test fixture only
 }
});

test('channel/account isolation and unsafe physical junction/corrupted index deny with no file move',async t=>{
 const f=fixture(t,{rows:[maprow('image','asset.png'),maprow('image','other.png',{origin:{accountId:'other-user'}}),{...maprow('image','qq.png'),channel:'qq',id:'qq:/user/images/qq.png'},maprow('image','alias/private.png')]});
 const source=put(path.join(f.root,'Other','private.png'),png),alias=path.join(f.physical.images,'alias');fs.symlinkSync(path.dirname(source),alias,process.platform==='win32'?'junction':'dir');
 const other=put(path.join(f.physical.images,'other.png'),png);
 const list=await f.library.list();assert.ok(!list.items.some(x=>x.title==='other.png'||x.title==='qq.png'));
 const rev=revision(f);
 for(const url of ['/user/images/other.png','/user/images/qq.png']){
  await assert.rejects(f.service.remove({id:hash('default-user\0web\0'+url),revision:rev,requestId:randomUUID(),confirmed:true}),rejectCode('media-trash-not-found'));
 }
 const a=await itemFor(f,'alias/private.png');
 await assert.rejects(f.service.remove({id:a.id,revision:a.revision,requestId:randomUUID(),confirmed:true}),rejectCode('media-trash-scope'));
 assert.equal(fs.existsSync(source),true);assert.equal(fs.existsSync(other),true);assert.equal(fs.existsSync(f.trashRoot),false);
 const good=await itemFor(f,'asset.png');fs.writeFileSync(f.workspaceFile,'not valid JSON');
 await assert.rejects(f.service.remove({id:good.id,revision:good.revision,requestId:randomUUID(),confirmed:true}),rejectCode('media-trash-index'));
 assert.equal(fs.existsSync(f.a),true);
});

test('stale revision, actual queued duplicate, restore conflict without overwrite and explicit retry',async t=>{
 const f=fixture(t),i=await itemFor(f,'asset.png');
 await f.store.commit(current=>({nextData:{...current,unrelatedSynthetic:1}}));
 await assert.rejects(f.service.remove({id:i.id,revision:i.revision,requestId:randomUUID(),confirmed:true}),rejectCode('media-trash-conflict'));
 const next=await itemFor(f,'asset.png'),jobs=await Promise.allSettled([randomUUID(),randomUUID()].map(requestId=>f.service.remove({id:next.id,revision:next.revision,requestId,confirmed:true})));
 assert.equal(jobs.filter(x=>x.status==='fulfilled').length,1);const rid=jobs.find(x=>x.status==='fulfilled').value.item.trashId;
 assert.equal((await f.service.list()).total,1);
 const conflict=Buffer.from('synthetic unrelated existing destination');put(f.a,conflict);
 await assert.rejects(restore(f,rid),rejectCode('media-trash-restore-conflict'));assert.deepEqual(fs.readFileSync(f.a),conflict);assert.deepEqual(fs.readFileSync(payload(f,'Images',rid,'.png')),png);
 fs.unlinkSync(f.a); // remove only exact synthetic conflicting file
 const recovered=f.reopen(),n={...f,...recovered};
 await restore(n,rid);assert.deepEqual(fs.readFileSync(f.a),png);assert.equal(fs.existsSync(payload(f,'Images',rid,'.png')),false);
});

test('actual file move with injected store commit failure retains recoverable pending journal; new process store reopen restores exact bytes',async t=>{
 const f=fixture(t),real=f.store._writeAtomic.bind(f.store);let count=0;
 f.store._writeAtomic=async data=>{if(++count===2)throw Error('synthetic disk failure after move');return real(data);};
 const rid=randomUUID();await assert.rejects(remove(f,'asset.png',rid),e=>e.code==='media-trash-move');
 assert.equal(fs.existsSync(f.a),false);assert.deepEqual(fs.readFileSync(payload(f,'Images',rid,'.png')),png);
 const re=f.reopen(),n={...f,...re};assert.equal((await n.service.list()).items[0].state,'moving');
 await restore(n,rid);assert.deepEqual(fs.readFileSync(f.a),png);assert.equal(fs.existsSync(payload(f,'Images',rid,'.png')),false);
});

test('actual failure after exclusive restore copy, new request after reopen resumes without overwriting either file',async t=>{
 const f=fixture(t),rid=(await remove(f,'asset.png')).item.trashId,real=f.store._writeAtomic.bind(f.store);let count=0;
 f.store._writeAtomic=async data=>{if(++count===3)throw Error('synthetic disk failure after restore copy');return real(data);};
 await assert.rejects(restore(f,rid),/synthetic disk failure/);assert.deepEqual(fs.readFileSync(f.a),png);assert.deepEqual(fs.readFileSync(payload(f,'Images',rid,'.png')),png);
 const re=f.reopen(),n={...f,...re};assert.equal((await n.service.list()).items[0].state,'restoring');
 await restore(n,rid);assert.deepEqual(fs.readFileSync(f.a),png);assert.equal(fs.existsSync(payload(f,'Images',rid,'.png')),false);
});

test('real localhost protected Bridge link and exact native dispatcher, no unauthenticated or browser-origin operation',async t=>{
 const f=fixture(t),grant={token:randomBytes(32).toString('hex'),runId:'native-trash-fixture'},back=createNativeMediaTrashBackplane({grant,synthetic:true,paths:f.paths,store:f.store});
 const server=http.createServer(async(req,res)=>{
  if(req.url==='/_native-backend/v1/health'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));return;}
  if(!await back.handle(req,res)){res.writeHead(404);res.end();}
 });
 await bindFixtureLoopback(server);t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 const port=server.address().port,link=createNativeMediaTrashLink({grant,port,synthetic:true}),api=createNativeMediaTrashRoutes(link);
 const endpoint='http://127.0.0.1:'+port+'/_native-backend/v1/media-trash/list';
 assert.equal((await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);
 assert.equal((await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId,Origin:'http://example.invalid'},body:'{}'})).status,403);
 assert.equal((await api('media-trash-list',{})).total,0);
 const i=await itemFor(f,'asset.png'),rid=randomUUID();
 await api('media-trash-remove',{version:1,account:'default-user',id:i.id,revision:i.revision,requestId:rid,confirmed:true});
 const l=await api('media-trash-list',{});assert.equal(l.items[0].trashId,rid);assert.equal(fs.existsSync(f.a),false);
 await api('media-trash-restore',{version:1,account:'default-user',trashId:rid,revision:l.revision,requestId:randomUUID(),confirmed:true});assert.deepEqual(fs.readFileSync(f.a),png);
 await assert.rejects(createNativeMediaTrashRoutes(null)('media-trash-list',{}),e=>e.status===503);
});


test('reference arriving immediately after actual move triggers physical rollback before reporting refusal',async t=>{
 const f=fixture(t),old=fsp.rename,rid=randomUUID();let injected=false;
 fsp.rename=async function(a,b){const result=await old.call(this,a,b);if(String(a)===f.a&&String(b).includes(rid)){injected=true;put(path.join(f.physical.chats,'Synthetic','late-reference.jsonl'),JSON.stringify({image:'/user/images/asset.png'})+'\n');}return result;};
 try{await assert.rejects(remove(f,'asset.png',rid),rejectCode('media-trash-reference'));}finally{fsp.rename=old;}
 assert.equal(injected,true);assert.deepEqual(fs.readFileSync(f.a),png);assert.equal(f.store.data.removedMedia['web:/user/images/asset.png'],undefined);assert.equal(fs.existsSync(payload(f,'Images',rid,'.png')),false);assert.equal((await f.service.list()).total,0);assert.ok((await f.library.list()).items.some(x=>x.title==='asset.png'));
});

test('same media id cannot authorize a different row under a reused in-flight request; missing original subdirectory is restored only in correct root',async t=>{
 const f=fixture(t,{rows:[maprow('image','nested/deep.png'),maprow('audio','voice.wav')]}),nested=put(path.join(f.physical.images,'nested','deep.png'),png);
 const im=await itemFor(f,'nested/deep.png'),au=await itemFor(f,'voice.wav'),rid=randomUUID();
 const pair=await Promise.allSettled([f.service.remove({id:im.id,revision:im.revision,requestId:rid,confirmed:true}),Promise.resolve().then(()=>f.service.remove({id:au.id,revision:au.revision,requestId:rid,confirmed:true}))]);
 assert.equal(pair[0].status,'fulfilled');assert.equal(pair[1].status,'rejected');assert.equal(fs.existsSync(f.b),true);assert.equal(fs.existsSync(nested),false);
 fs.rmdirSync(path.dirname(nested)); // exact empty synthetic folder only
 await restore(f,rid);assert.deepEqual(fs.readFileSync(nested),png);assert.equal(fs.existsSync(payload(f,'Images',rid,'.png')),false);
});
test('a malformed trash root cannot hide the original row, write through a junction, or change index bytes',async t=>{
 const f=fixture(t),target=path.join(f.root,'Synthetic-unrelated'),canary=put(path.join(target,'keep.txt'),'never modify this fixture');
 fs.symlinkSync(target,path.join(f.root,'Library','Trash'),process.platform==='win32'?'junction':'dir');
 const i=await itemFor(f,'asset.png'),before=fs.readFileSync(f.workspaceFile),original=fs.readFileSync(f.a);
 await assert.rejects(f.service.remove({id:i.id,revision:i.revision,requestId:randomUUID(),confirmed:true}),rejectCode('media-trash-scope'));
 assert.deepEqual(fs.readFileSync(f.workspaceFile),before);assert.deepEqual(fs.readFileSync(f.a),original);assert.equal(fs.readFileSync(canary,'utf8'),'never modify this fixture');assert.deepEqual(fs.readdirSync(target),['keep.txt']);
});