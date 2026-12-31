import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import http from 'node:http';import {randomUUID,createHash,randomBytes} from 'node:crypto';import {setTimeout as wait} from 'node:timers/promises';
import {createNativeMediaBackplane,createNativeMediaLink} from '../../adapters/native-media-link.mjs';
import {createNativeTools,fixtureTile,silentFixture} from '../../native-workspace/tools.mjs';
import {TaskHub} from '../../tasks/hub.mjs';import {digestFiles,validateExecution} from '../../../deployment/Programs-B/files.mjs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const sha=b=>createHash('sha256').update(b).digest('hex'),j=x=>JSON.stringify(x);
function fixture(t,synthetic){
 const temp=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'frost-medialink-')),storage=path.join(temp,'storage'),root=path.join(temp,'Programs',synthetic?'Frost Courtyard QA':'Frost Courtyard','versions','r1'),source=path.join(storage,'Data','Settings','Web','default-user');
 fs.mkdirSync(root,{recursive:true});fs.mkdirSync(source,{recursive:true});fs.writeFileSync(path.join(source,'settings.json'),'{"username":"QA"}');if(synthetic)fs.writeFileSync(path.join(storage,'.frost-b-synthetic'),'FROST_SYNTHETIC_B_V2');
 t.after(()=>{const p=fs.realpathSync.native(temp);if(p===temp&&path.basename(p).startsWith('frost-medialink-'))fs.rmSync(p,{recursive:true});});
 const profile=synthetic?'synthetic':'production',env={FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:storage};
 const files={},components={},engines={},plugins={},add=(n,content,id)=>{const f=path.join(root,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,content);files[n]={bytes:Buffer.byteLength(content),sha256:sha(content),component:id};};
 // Inert independently ledgered component bytes only; the voice contract is identical to F9's fixed
 // protected entry. No Python, FFmpeg, model, GPU or real voice is executed by this fixture.
 const cb='engines/comfyui',ce=cb+'/python/python.exe',cs=cb+'/source',cp=cs+'/custom_nodes',plugin=cp+'/comfyui-anima-3-8B',bootstrap='tavern-kit/drawing/managed_comfy_entry.py';
 components.comfyui={kind:'vendor-authenticated',roots:[cb,'tavern-kit/drawing'],dependencies:['anima-fixture'],sourceSha256:sha('comfyui')};
 components['anima-fixture']={kind:'vendor-authenticated',roots:[plugin],dependencies:[],sourceSha256:sha('anima-fixture')};
 add(ce,'inert mock program','comfyui');add(cs+'/main.py','inert test file','comfyui');add(bootstrap,'inert canonical bootstrap','comfyui');
 add(plugin+'/__init__.py','inert plugin','anima-fixture');
 plugins['anima-fixture']={state:'enabled',component:'anima-fixture',root:plugin,entryFiles:[plugin+'/__init__.py']};
 engines.comfyui={state:'enabled',component:'comfyui',executable:ce,sha256:files[ce].sha256,cwd:'.',fixedArgs:['-I','-B','-S','tavern-kit/drawing/managed_comfy_entry.py','--listen','127.0.0.1','--port','@FROST_SERVICE_PORT@','--disable-auto-launch','--disable-partner-nodes','--offline'],entryFiles:[bootstrap,cs+'/main.py'],pluginRoot:cp,pluginIds:['anima-fixture']};
 const voiceExe='engines/voice/python/python.exe',vb='engines/voice/source/';
 const voiceEntry=['tavern-kit/voice/managed_voice_entry.py','tavern-kit/voice/managed_voice_backend.py','engines/media/ffmpeg.exe','engines/media/ffprobe.exe','engines/voice/model-receipt.json',vb+'frost-managed-voice-overlay.json'];
 components.voice={kind:'vendor-authenticated',roots:['engines/voice','engines/media','tavern-kit/voice'],dependencies:[],sourceSha256:sha('voice')};
 add(voiceExe,'inert mock program','voice');for(const n of voiceEntry.slice(0,4))add(n,'inert approved entry','voice');
 add(voiceEntry[4],j({schema:1,kind:'frost-local-voice-model-receipt',loader:'forced-weights-only-v1',version:'v5turbo',backend:'gpt-sovits-v5',files:{},speaker:{},presets:{}}),'voice');
 const overlayNames=['tools/portable_runtime.py','GPT_SoVITS/TTS_infer_pack/TTS.py','GPT_SoVITS/process_ckpt.py','GPT_SoVITS/text/LangSegmenter/langsegmenter.py','GPT_SoVITS/text/chinese2.py','GPT_SoVITS/text/g2pw/onnx_api.py','GPT_SoVITS/text/g2pw/utils.py'],patches={};
 for(const n of overlayNames){const rel=vb+n;add(rel,'inert overlay '+n,'voice');patches[rel]={patchedSha256:files[rel].sha256,patchedBytes:files[rel].bytes};}
 add(voiceEntry.at(-1),j({schema:1,kind:'frost-managed-voice-v1',loader:'forced-weights-only-v1',sourceCommit:'b4570b876f5c086819ba84e3215472733c6a7b70',patches}),'voice');
 engines.voice={state:'enabled',component:'voice',executable:voiceExe,sha256:files[voiceExe].sha256,cwd:'.',fixedArgs:['-I','-B','-S',voiceEntry[0]],entryFiles:voiceEntry,dataLoaderVerified:true};
 function enroll(){
  const rows=Object.entries(files).map(([n,x])=>[n,x.sha256]).sort(([a],[b])=>a.localeCompare(b,'en'));const distributionDigest=sha(j(rows)),execution={schema:2,releaseId:'r1',engines,plugins};
  const distribution=j({schema:1,digest:distributionDigest,files:Object.fromEntries(rows)}),marker=j({schema:2,releaseId:'r1',mode:'managed',profile,storageRoot:storage,distributionDigest});
  const exec=j(execution),book={schema:2,releaseId:'r1',profile,approvalSha256:sha('inert-fake-approved'),sourceDigest:sha(j(Object.entries(components).map(([k,v])=>[k,v.kind,v.sourceSha256]).sort(([a],[b])=>a.localeCompare(b,'en')))),contentDigest:digestFiles(files),distributionDigest,files,components,installSha256:sha(marker),executionSha256:sha(exec),distributionLedgerFileSha256:sha(distribution)};
  for(const [f,c] of [['frost-install-v2.json',marker],['frost-execution-v2.json',exec],['.frost-program-v2.json',j(book)],['.frost-distribution.json',distribution]])fs.writeFileSync(path.join(root,f),c);
 }
 enroll();const paths={managed:true,managedProfile:profile,desktopTopology:'native-no-st',storageRoot:storage,webDataDir:source};
 return {paths,root,source,env,engines,enroll,files,components,plugins};
}
async function paired(t,f,synthetic,{drawing,agent}={}){
 const grant={token:randomBytes(32).toString('hex'),runId:randomUUID()},hub=new TaskHub();
 const backend=createNativeMediaBackplane({grant,synthetic,root:f.root,env:f.env,source:f.source,taskHub:hub,getDrawing:()=>drawing,getAgent:()=>agent,getResourceManager:()=>({snapshot:()=>({})})});
 const host=http.createServer((req,res)=>{if(req.url==='/_native-backend/v1/health'){
  res.end(j({appIdentity:'frost-native-bridge',runId:grant.runId,protocol:1,synthetic}));return;
 }void backend.handle(req,res).then(handled=>{if(!handled){res.statusCode=404;res.end();}});});
 await bindFixtureLoopback(host);t.after(()=>{host.close();host.closeAllConnections();});
 const port=host.address().port,link=createNativeMediaLink({grant,port,synthetic});
 const run=createNativeTools({paths:f.paths,settingsFile:()=>path.join(f.source,'settings.json'),mediaLink:link});
 return {run,link,grant,port,hub};
}
const ready=(run,requestId,status='done')=>{return (async()=>{for(let i=0;i<80;i++){const row=(await run('tools-state',{})).recent.find(x=>x.id===requestId);if(row?.status===status)return row;await wait(40);}throw Error('task did not reach '+status);})();};
test('same nonce-bound canonical HTTP media route for isolated native work: state, generation, cancellation and output SHA; no real peers',async t=>{
 const f=fixture(t,true),p=await paired(t,f,true,{drawing:{start(){assert.fail('no real drawing');}},agent:{executeSingleStep(){assert.fail('no real voice');}}});
 const {run,link,port,grant}=p;
 let imageDiscardId,voiceDiscardId;
 assert.equal((await (await fetch('http://127.0.0.1:'+port+'/_native-backend/v1/media/state',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status),403);
 assert.equal((await fetch('http://127.0.0.1:'+port+'/_native-backend/v1/media/state',{method:'POST',headers:{'Content-Type':'application/json','X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId,'Origin':'http://127.0.0.1'},body:'{}'})).status,403);
 const state=await run('tools-state',{});assert.equal(state.resources.backendOwned,true);assert.equal(state.resources.live,false);
 for(const kind of ['image','voice']){
  const r=kind==='image'?{...state.drafts.image.recipe,prompt:'Synthetic',seed:23}:{...state.drafts.voice.recipe,text:'合成夹具'};
  const requestId=randomUUID();await run('tools-run',{kind,recipe:r,mode:'fixture',requestId});await ready(run,requestId);
  const res=await run('tools-result',{requestId}),b=Buffer.from(res.result.media.base64,'base64');
  assert.equal(res.result.inference,false);assert.equal(sha(b),res.result.media.sha256);
  assert.deepEqual(b,kind==='image'?fixtureTile(23):silentFixture());if(kind==='image')imageDiscardId=requestId;else voiceDiscardId=requestId;
 }
 await assert.rejects(run('tools-discard',{requestId:imageDiscardId,confirmed:false}),{status:400});await assert.rejects(link.discard(voiceDiscardId),{status:409});
 assert.equal((await run('tools-result',{requestId:imageDiscardId})).task.canDiscard,true);const removed=await run('tools-discard',{requestId:imageDiscardId,confirmed:true});assert.equal(removed.status,'discarded');assert.equal((await link.status(imageDiscardId)).status,'discarded');assert.equal((await run('tools-discard',{requestId:imageDiscardId,confirmed:true})).status,'discarded');await assert.rejects(run('tools-result',{requestId:imageDiscardId}),{status:409});await assert.rejects(link.result(imageDiscardId),{status:409});
 const requestId=randomUUID(),recipe={...state.drafts.image.recipe,prompt:'Cancel fixture'};
 await run('tools-run',{kind:'image',mode:'fixture',recipe,requestId});await run('tools-cancel',{requestId});await ready(run,requestId,'cancelled');
 await assert.rejects(run('tools-result',{requestId}),{status:409});await assert.rejects(link.start({kind:'image',mode:'generate',recipe,requestId:randomUUID()}),{status:403});
});
test('production-shaped independently ledgered inert components open the same route to original drawing/voice contracts, not a permanent 503',async t=>{
 const f=fixture(t,false),calls=[],jobs=new Map(),bytes=fixtureTile(17);
 const discardedBindings=new Map(),drawing={startNative(r,binding){calls.push(['drawing.start',r]);const id=binding.requestId;jobs.set(id,{id,status:'done',phase:'fake engine result',result:{saved:false},recipe:r,owner:binding});return jobs.get(id);},
  recoverNative(binding){const id=binding.requestId,row=jobs.get(id),deleted=discardedBindings.get(id);if(deleted&&deleted.proof===binding.proof)return {id,status:'discarded'};if(!row||row.owner.proof!==binding.proof)throw Error('owner mismatch');return {id,status:'done',saved:row.result.saved,recipe:row.recipe};},
  status:id=>jobs.get(id),draft:()=>bytes,async save(id){calls.push(['drawing.save',id]);const url='/user/images/drawing-'+id+'.png',p=path.join(f.source,url.slice(1));fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,bytes);jobs.get(id).result={saved:true,mediaUrl:url};return jobs.get(id);},discard(id){calls.push(['drawing.discard',id]);const r=jobs.get(id);if(!r||r.result.saved)assert.fail('saved must not reach discard');discardedBindings.set(id,r.owner);jobs.delete(id);return {ok:true};},cancel(){assert.fail('not active')}};
 const agent={async executeSingleStep(o){calls.push(['agent.executeSingleStep',o.args,o.task.kind]);const url='/user/files/agent-'+randomUUID()+'.wav',p=path.join(f.source,url.slice(1));fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,silentFixture());return {artifact:{type:'audio',url},duration:.125};}};
 const {run,link}=await paired(t,f,false,{drawing,agent}),state=await run('tools-state',{});
 assert.deepEqual(state.resources.capabilities,{image:true,voice:true});
 let requestId=randomUUID(),recipe={...state.drafts.image.recipe,prompt:'Mock frozen image recipe',seed:17};await run('tools-run',{kind:'image',mode:'generate',recipe,requestId});
 const image=await run('tools-result',{requestId});assert.equal(image.task.canConfirm,true);assert.equal(image.result.inference,true);assert.equal(image.result.media.sha256,sha(bytes));
 assert.equal((await run('tools-confirm',{requestId})).saved,true);assert.equal((await run('tools-result',{requestId})).result.media.sha256,sha(bytes));
 await assert.rejects(run('tools-discard',{requestId,confirmed:true}),{status:409});await assert.rejects(link.discard(requestId),{status:409});
 requestId=randomUUID();const vr={mode:'quality',speed:.85,text:'Mock voice request'};await run('tools-run',{kind:'voice',mode:'generate',recipe:vr,requestId});await ready(run,requestId);
 assert.equal((await run('tools-result',{requestId})).result.media.sha256,sha(silentFixture()));
 assert.equal(calls[0][0],'drawing.start');assert.equal(calls[0][1].seed,17);assert.equal(calls[1][0],'drawing.save');assert.deepEqual(calls[2],['agent.executeSingleStep',vr,'audio']);
 f.engines.voice={state:'disabled',reason:'fixture disables reviewed voice'};f.enroll();const disabled=await run('tools-state',{});assert.equal(disabled.resources.capabilities.voice,false);
 await assert.rejects(run('tools-run',{kind:'voice',mode:'generate',recipe:vr,requestId:randomUUID()}),{status:503});assert.equal(calls.length,3);
 const discarded=randomUUID();await run('tools-run',{kind:'image',mode:'generate',recipe,requestId:discarded});assert.equal((await run('tools-result',{requestId:discarded})).task.canDiscard,true);assert.equal((await run('tools-discard',{requestId:discarded,confirmed:true})).status,'discarded');assert.equal(calls.at(-1)[0],'drawing.discard');assert.equal((await link.status(discarded)).status,'discarded');await assert.rejects(run('tools-result',{requestId:discarded}),{status:409});
 const unsaved=randomUUID();await run('tools-run',{kind:'image',mode:'generate',recipe,requestId:unsaved});assert.equal((await run('tools-result',{requestId:unsaved})).task.canDiscard,true);
 const durable=JSON.parse(fs.readFileSync(path.join(f.source,'frost-tools-v1','job-'+unsaved+'.json'),'utf8'));assert.equal(durable.ownerBinding.requestId,unsaved);assert.match(durable.ownerBinding.proof,/^[a-f0-9]{64}$/);
 const beforeRecovery=calls.length,next=await paired(t,f,false,{drawing,agent});await assert.rejects(next.link.resume({...durable.ownerBinding,proof:'0'.repeat(64)}),{status:409});
 const recovered=(await next.run('tools-state',{})).recent.find(x=>x.id===unsaved);assert.equal(recovered.status,'done');assert.equal(recovered.canDiscard,true);assert.equal((await next.run('tools-result',{requestId:unsaved})).result.media.sha256,sha(bytes));assert.equal(calls.length,beforeRecovery);
 assert.equal((await next.run('tools-discard',{requestId:unsaved,confirmed:true})).status,'discarded');const after=await paired(t,f,false,{drawing,agent});assert.equal((await after.run('tools-state',{})).recent.find(x=>x.id===unsaved).status,'discarded');assert.equal(calls.filter(x=>x[0]==='drawing.start').length,3);
});
test('F7 executable-host admission emits only the frozen slot-relative media contract and denies changes, never runs engines',t=>{
 const f=fixture(t,false),dir=path.join(f.root,'tavern-kit/config');fs.mkdirSync(dir,{recursive:true});
 for(const leaf of ['managed-engine-launch.mjs','managed-execution.mjs','managed-layout.mjs','model-system-tool.mjs','local-media-qualification.mjs','gpu-system-tool.mjs'])fs.copyFileSync(fileURLToPath(new URL('../../config/'+leaf,import.meta.url)),path.join(dir,leaf));
 const cli=path.join(dir,'managed-engine-launch.mjs'),env={...f.env,FROST_MANAGED_PROFILE:'production',SystemRoot:process.env.SystemRoot};
 const installerFiles={...f.files,'tavern-kit/config/managed-engine-launch.mjs':{component:'comfyui',sha256:sha('inert-validator'),bytes:15}};
 const execution={schema:2,releaseId:'r1',engines:f.engines,plugins:f.plugins};
 validateExecution(execution,installerFiles,f.components,'r1');
 const good=f.engines.comfyui;
 for(const change of [{fixedArgs:[...good.fixedArgs,'--base-directory','Data']},{cwd:'engines/comfyui/source'},{entryFiles:[good.entryFiles[1]]}]){
   f.engines.comfyui={...good,...change};assert.throws(()=>validateExecution(execution,installerFiles,f.components,'r1'));
 }
 f.engines.comfyui=good;
 const invoke=id=>spawnSync(process.execPath,[cli,id],{cwd:f.root,env,windowsHide:true,encoding:'utf8'});
 for(const id of ['comfyui','voice']){const r=invoke(id);assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),{schema:1,releaseId:'r1',id,executable:f.engines[id].executable,cwd:f.engines[id].cwd,fixedArgs:f.engines[id].fixedArgs});}
 assert.notEqual(invoke('qq').status,0);
 fs.appendFileSync(path.join(f.root,'tavern-kit/drawing/managed_comfy_entry.py'),'changed');assert.notEqual(invoke('comfyui').status,0);
 fs.appendFileSync(path.join(f.root,'tavern-kit/voice/managed_voice_entry.py'),'changed');const changed=invoke('voice');assert.notEqual(changed.status,0);assert.equal(changed.stdout,'');
});
test('native media reads only the fixed synthetic LoRA directory, distinguishes Anima 2B/3.8B and revalidates selected actual files at bridge admission',async t=>{
 const f=fixture(t,true),modelRoot=path.join(f.paths.storageRoot,'Models','LoRA');
 function add(relative,meta,key='net.blocks.0.cross_attn.lora_up.weight'){
   const target=path.join(modelRoot,...relative.split('/'));fs.mkdirSync(path.dirname(target),{recursive:true});
   const h=Buffer.from(JSON.stringify({__metadata__:meta,[key]:{dtype:'U8',shape:[2],data_offsets:[0,2]}})),sz=Buffer.alloc(8);sz.writeBigUInt64LE(BigInt(h.length));fs.writeFileSync(target,Buffer.concat([sz,h,Buffer.from([1,2])]));return target;
 }
 const a=add('anima/fixture.safetensors',{'modelspec.architecture':'Anima 2B','modelspec.trigger_phrase':'synthetic tags'});
 add('anima/fixture-38.safetensors',{'modelspec.architecture':'Anima 3.8B'});
 add('krea2/example.safetensors',{'modelspec.architecture':'Krea 2'},'single_stream_dit.lora_down.weight');
 add('moss/mislabeled.safetensors',{'modelspec.architecture':'Anima 2B'});
 const invalid=path.join(modelRoot,'anima','truncated.safetensors');fs.writeFileSync(invalid,'synthetic bad data');
 const localOutside=path.join(f.paths.storageRoot,'synthetic-outside');fs.mkdirSync(localOutside);fs.writeFileSync(path.join(localOutside,'not-a-weight.safetensors'),'synthetic only');
 fs.symlinkSync(localOutside,path.join(modelRoot,'linked'),process.platform==='win32'?'junction':'dir');
 const {link}=await paired(t,f,true,{drawing:{start(){assert.fail('no real model');}},agent:{executeSingleStep(){assert.fail('no speech');}}});
 const v=await link.loras(),a2=v.items.find(x=>x.name==='anima/fixture.safetensors'),a38=v.items.find(x=>x.name==='anima/fixture-38.safetensors');
 assert.deepEqual(a2.compatibleEngines,['anima-aesthetic','anima-turbo']);assert.deepEqual(a38.compatibleEngines,['anima-3.8b']);
 assert.deepEqual(a2.triggers,['synthetic tags']);assert.equal(a2.engineName,path.join('anima','fixture.safetensors'));
 assert.deepEqual(v.items.find(x=>x.name==='moss/mislabeled.safetensors').compatibleEngines,[]);
 assert.equal(v.partial,true);assert.ok(v.errors.some(x=>x.name==='linked'));assert.ok(v.errors.some(x=>x.name==='anima/truncated.safetensors'));
 const before=sha(fs.readFileSync(a)),recipe={engine:'anima-turbo',width:832,height:1216,prompt:'synthetic',seed:9};
 const good={kind:'image',mode:'fixture',requestId:randomUUID(),recipe:{...recipe,loras:[{name:a2.name,strength:.65,trigger:'synthetic tags'}]}};
 await link.start(good);for(let i=0;i<60;i++){const x=await link.status(good.requestId);if(x.status==='done')break;await wait(40);}
 const result=await link.result(good.requestId);assert.deepEqual(result.recipe.loras,[{name:a2.engineName,strength:.65,trigger:'synthetic tags'}]);assert.equal(sha(fs.readFileSync(a)),before);
 for(const l of [{name:a38.name,strength:.8},{name:'../guard.safetensors',strength:.8},{name:'anima/truncated.safetensors',strength:.7},{name:a2.name,strength:.8,family:'anima'}]){
   await assert.rejects(link.start({...good,requestId:randomUUID(),recipe:{...recipe,loras:[l]}}));
 }
 await assert.rejects(link.start({...good,requestId:randomUUID(),recipe:{...recipe,loras:[{name:a2.name,strength:.5},{name:a2.name,strength:.7}]}}));
 fs.unlinkSync(a);await assert.rejects(link.start({...good,requestId:randomUUID()}));assert.equal((await link.loras()).items.some(x=>x.name===a2.name),false);
 assert.equal(fs.readFileSync(path.join(localOutside,'not-a-weight.safetensors'),'utf8'),'synthetic only');
});

