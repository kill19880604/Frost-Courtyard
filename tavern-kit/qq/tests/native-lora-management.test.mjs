import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import {once} from 'node:events';
import {randomBytes,createHash} from 'node:crypto';import {Readable} from 'node:stream';
import {createFixture} from './native-workspace-fixture.mjs';
import {createLoraCatalog} from '../../drawing/loras.mjs';
import {createNativeLoraCatalog} from '../../drawing/native-lora-catalog.mjs';
import {createNativeLoraManagement} from '../../drawing/native-lora-management.mjs';
import {createNativeLoraManagementBackplane,createNativeLoraManagementLink} from '../../adapters/native-lora-management-link.mjs';
import {resolveTavernPaths} from '../../config/paths.mjs';
import {legacyChatDrawingWorkflow} from '../../drawing/chat-workflow.mjs';
import {copyModelResponse} from '../../drawing/model-transfer.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
function bytes(meta={}){const h=Buffer.from(JSON.stringify({__metadata__:meta,'net.blocks.0.cross_attn.fixture':{dtype:'U8',shape:[2],data_offsets:[0,2]}})),l=Buffer.alloc(8);l.writeBigUInt64LE(BigInt(h.length));return Buffer.concat([l,h,Buffer.from([1,2])]);}
function fixture(t){const f=createFixture({write:true,owned:true});t.after(()=>f.cleanup());const paths=resolveTavernPaths({root:f.program});const root=paths.lorasDir,a=path.join(root,'anima','paper.safetensors'),b=path.join(root,'anima','paper38.safetensors');
 fs.mkdirSync(path.dirname(a),{recursive:true});fs.writeFileSync(a,bytes({'modelspec.architecture':'Anima 2B','modelspec.trigger_phrase':'paper moon'}));fs.writeFileSync(b,bytes({'modelspec.architecture':'Anima 3.8B','modelspec.trigger_phrase':'silver book'}));
 fs.writeFileSync(b.slice(0,-'.safetensors'.length)+'.civitai.info',JSON.stringify({baseModel:'MossYume',trainedWords:['old sidecar tag']}));
 const thumb=path.join(root,'anima','paper.png');fs.copyFileSync(path.join(f.roles,'actor-a.png'),thumb);
 fs.mkdirSync(paths.dataDir,{recursive:true});fs.writeFileSync(paths.lorasFile,JSON.stringify({version:1,overrides:{},chatBindings:{},unknown:{preserve:true}}));
 return {f,paths,root,a,b,thumb};}
async function port(t,invoke){const grant={token:randomBytes(32).toString('hex'),runId:'synthetic-lora-management'},backend=createNativeLoraManagementBackplane({grant,synthetic:true,invoke});
 const server=http.createServer((q,r)=>{if(q.url==='/_native-backend/v1/health'){r.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));return;}void backend.handle(q,r).then(ok=>{if(!ok){r.writeHead(404);r.end();}});});await bindFixtureLoopback(server);t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});return createNativeLoraManagementLink({grant,port:server.address().port,synthetic:true});}
test('managed native LoRA typed port shares original metadata and per-avatar Anima2B chat binding; zero strength no-loss and original graph',async t=>{
 const {f,paths,a,b,thumb}=fixture(t),catalog=createLoraCatalog({root:f.program}),call=await port(t,(op,b,s)=>catalog.nativeManagement(op,b,{synthetic:true,signal:s})),roleId='actor-a.png',other='actor-b.png',base={roleId},originalA=fs.readFileSync(a),originalB=fs.readFileSync(b);
 let r=await call('list',base);assert.equal(r.canImport,false);assert.equal(r.loras.length,2);const paper=r.loras.find(x=>x.name==='anima/paper.safetensors'),paper38=r.loras.find(x=>x.name==='anima/paper38.safetensors');
 assert.deepEqual([...paper.compatibleEngines].sort(),['anima-aesthetic','anima-turbo']);assert.ok(!paper38.compatibleEngines.includes('anima-turbo'));assert.ok(paper38.compatibleEngines.includes('anima-3.8b'));assert.equal(paper38.trigger,'old sidecar tag, silver book');assert.equal(paper.trigger,'paper moon');assert.equal(paper.hasThumb,true);
 const art=await call('thumb',{...base,name:paper.name});assert.equal(art.sha256,sha(fs.readFileSync(thumb)));assert.deepEqual(Buffer.from(art.base64,'base64'),fs.readFileSync(thumb));
 const meta=await call('meta',{...base,name:paper.name,revision:r.revision,kind:'style',trigger:'neutral library',defaultStrength:0});assert.equal(meta.lora.defaultStrength,0);assert.equal(meta.lora.kind,'style');assert.equal(meta.lora.trigger,'neutral library');
 r=await call('list',base);assert.equal(r.loras.find(x=>x.name===paper.name).defaultStrength,0);const slot=createNativeLoraCatalog({paths,synthetic:true}).list().items.find(x=>x.name===paper.name);assert.equal(slot.defaultStrength,0);assert.deepEqual(slot.triggers,['neutral library']);
 await assert.rejects(call('bind',{...base,name:paper38.name,strength:.75,revision:r.revision}),{statusCode:409});
 const binding=await call('bind',{...base,name:paper.name,strength:.75,revision:r.revision});assert.equal(binding.binding.strength,.75);
 const same=catalog.getChatBinding(roleId);assert.equal(same.name.replaceAll('\\','/'),paper.name);assert.equal(same.trigger,'neutral library');assert.equal(catalog.getChatBinding(other),null);
 const otherView=await call('list',{roleId:other});assert.deepEqual(otherView.chatBindings,{});
 const d=JSON.parse(fs.readFileSync(paths.lorasFile));assert.deepEqual(d.unknown,{preserve:true});assert.equal(d.overrides[paper.name].defaultStrength,0);
 const reopened=createLoraCatalog({root:f.program});const current=await reopened.nativeManagement('list',base,{synthetic:true});assert.equal(current.chatBindings[roleId].strength,.75);assert.equal(current.loras.find(x=>x.name===paper.name).defaultStrength,0);
 const workflowDir=path.join(f.web,'user','workflows');fs.mkdirSync(workflowDir,{recursive:true});fs.copyFileSync(new URL('../../../deployment/release-inputs/seeds/anima-preview.json',import.meta.url),path.join(workflowDir,'anima-preview.json'));
 const graph=await legacyChatDrawingWorkflow.build({directory:f.web,mode:'preview',prompt:'neutral library',negative:'',width:832,height:1216,seed:11,boundLora:same});
 assert.equal(graph.workflow['900'].class_type,'LoraLoaderModelOnly');assert.equal(graph.workflow['900'].inputs.lora_name.replaceAll('\\','/'),paper.name);assert.equal(graph.workflow['900'].inputs.strength_model,.75);
 r=await call('list',base);const detached=await call('bind',{...base,name:'',strength:.85,revision:r.revision});assert.equal(detached.binding,null);assert.equal(catalog.getChatBinding(roleId),null);
 await assert.rejects(call('import',{...base,revision:detached.revision,url:'https://modelscope.cn/models/fixture/book/resolve/main/ordinary.safetensors',family:'anima',kind:'character',alias:'合成',trigger:'',confirmed:true}),{statusCode:403});
 assert.deepEqual(fs.readFileSync(a),originalA);assert.deepEqual(fs.readFileSync(b),originalB);
});
test('isolated management fake download transport is explicit and no-clobber, using actual bounded model-byte copy; production catalog does not admit fake',async t=>{
 const {paths,root}=fixture(t);let calls=0;const target=path.join(root,'anima','ordinary.safetensors'),payload=bytes({'modelspec.architecture':'Anima 2B','modelspec.trigger_phrase':'neutral'}),state={overrides:{},revision:'missing',binding:null};
 const invoke=createNativeLoraManagement({paths,synthetic:true,canImport:()=>true,domain:{readNativeState:()=>state,nativeMeta(){},nativeBind(){},async nativeImport(b,signal){
  if(fs.existsSync(target))throw Object.assign(Error('fixture no-clobber'),{statusCode:409});calls++;assert.equal(b.overwrite,false);assert.equal(b.url,'https://modelscope.cn/models/fixture/book/resolve/main/ordinary.safetensors');const receipt=await copyModelResponse(Readable.from([payload]),target,{bytes:payload.length,sha256:sha(payload),signal});
  state.overrides['anima/ordinary.safetensors']={alias:b.alias,kind:b.kind,trigger:b.trigger};state.revision=sha(Buffer.from(JSON.stringify(state.overrides)));return {key:'anima/ordinary.safetensors',importReceipt:receipt};
 }}});
 const call=await port(t,(op,b,s)=>invoke(op,b,s));let v=await call('list'),args={revision:v.revision,url:'https://modelscope.cn/models/fixture/book/file/view/main?fileName=ordinary.safetensors',family:'anima',kind:'style',alias:'合成权重',trigger:'neutral',confirmed:false};
 await assert.rejects(call('import',args),{statusCode:403});assert.equal(calls,0);
 const out=await call('import',{...args,confirmed:true});assert.equal(out.lora.alias,'合成权重');assert.equal(out.importReceipt.sha256,sha(payload));assert.deepEqual(fs.readFileSync(target),payload);
 v=await call('list');await assert.rejects(call('import',{...args,revision:v.revision,confirmed:true}));assert.deepEqual(fs.readFileSync(target),payload);assert.equal(calls,1);
});
