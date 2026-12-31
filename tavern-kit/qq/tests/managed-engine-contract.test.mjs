import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {requireManagedEngine,managedInstallation,managedEngineStatus,managedChildEnvironment,assertManagedProtocol} from '../../config/managed-execution.mjs';
import {createEngineEnsurer} from '../engine-ensure.mjs';
import {createEngineResourceHandlers,createNvidiaSmiProbe} from '../resource-probes.mjs';
import {createComfyDrawingAdapter} from '../../drawing/engine-adapter.mjs';
import {createGptSovitsClient} from '../../voice/engine-client.mjs';
import {AgyAcpClient} from '../../agy/acp-client.mjs';
import {createAgyQuotaGuard} from '../../agy/quota.mjs';
import {loadBackend} from '../backend.mjs';
import {resolveTavernPaths} from '../../config/paths.mjs';
import {readSafetensorsHeader} from '../../drawing/loras.mjs';
import {verifyDistribution} from '../../../deployment/Programs-B/authority.mjs';
import {digestFiles,validateExecution} from '../../../deployment/Programs-B/files.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
function fixture(t){
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'fc-managed-engine-')),root=path.join(temp,'Programs','Frost Courtyard QA','versions','fixture-R1'),storage=path.join(temp,'storage');
 fs.mkdirSync(root,{recursive:true});fs.mkdirSync(storage);fs.writeFileSync(path.join(storage,'.frost-b-synthetic'),'FROST_SYNTHETIC_B_V2');t.after(()=>{if(path.dirname(temp)===path.resolve(os.tmpdir()) && path.basename(temp).startsWith('fc-managed-engine-') && fs.existsSync(temp))fs.rmSync(temp,{recursive:true,force:true});});
 const env={FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:storage,TAVERN_COMFY_PORT:'19108',TAVERN_VOICE_PORT:'19109',TAVERN_SUPERVISOR_URL:'http://127.0.0.1:19107',TAVERN_SUPERVISOR_TOKEN:'synthetic',PATH:'fixture-untrusted',NODE_OPTIONS:'fixture-untrusted',PYTHONPATH:'fixture-untrusted'};
 const ledger={schema:2,releaseId:'fixture-R1',profile:'synthetic',sourceDigest:sha('source'),approvalSha256:sha('approval'),contentDigest:sha('content'),files:{},components:{}};
 const execution={schema:2,releaseId:'fixture-R1',engines:{},plugins:{}};
 const marker={schema:2,mode:'managed',storageRoot:storage,profile:'synthetic',releaseId:'fixture-R1',distributionDigest:sha('approved synthetic fixture distribution')};
 const add=(rel,data,component)=>{
  const f=path.join(root,rel);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,data);
  ledger.files[rel]={sha256:sha(data),bytes:Buffer.byteLength(data),component};
 };
 const component=(id,roots,dependencies=[],extra={})=>{ledger.components[id]={kind:'vendor-authenticated',sourceSha256:sha(id),reference:'synthetic-only',roots,dependencies,...extra};};
 const enable=(id,component,exe,cwd,fixedArgs=[],entryFiles=[],extra={})=>{
  execution.engines[id]={state:'enabled',component,executable:exe,sha256:ledger.files[exe].sha256,cwd,fixedArgs,entryFiles,...extra};
 };
 const save=()=>{
  const rows=Object.entries(ledger.files).map(([name,x])=>[name,x.sha256]).sort(([a],[b])=>a.localeCompare(b,'en'));
  marker.distributionDigest=sha(JSON.stringify(rows));ledger.distributionDigest=marker.distributionDigest;
  ledger.contentDigest=digestFiles(ledger.files);ledger.sourceDigest=sha(JSON.stringify(Object.entries(ledger.components).map(([id,c])=>[id,c.kind,c.sourceSha256]).sort(([a],[b])=>a.localeCompare(b,'en'))));
  const distribution=JSON.stringify({schema:1,digest:marker.distributionDigest,files:Object.fromEntries(rows)},null,2)+'\n';
  fs.writeFileSync(path.join(root,'.frost-distribution.json'),distribution);ledger.distributionLedgerFileSha256=sha(distribution);
  const exec=JSON.stringify(execution,null,2)+'\n';ledger.executionSha256=sha(exec);fs.writeFileSync(path.join(root,'frost-execution-v2.json'),exec);
  const install=JSON.stringify(marker,null,2)+'\n';ledger.installSha256=sha(install);fs.writeFileSync(path.join(root,'frost-install-v2.json'),install);fs.writeFileSync(path.join(root,'.frost-program-v2.json'),JSON.stringify(ledger));
  verifyDistribution(path.join(root,'.frost-distribution.json'),ledger);validateExecution(execution,ledger.files,ledger.components,marker.releaseId);
 };
 return {root,temp,storage,env,ledger,execution,marker,add,component,enable,save};
}
function agy(t){
 const x=fixture(t);x.component('agy',['runtime/agy']);x.add('runtime/agy/agy.exe','synthetic not executable','agy');x.add('runtime/agy/support.dll','synthetic dll','agy');
 for(const [id,args] of [['agy-acp',['acp']],['agy-usage',['usage','--json']],['agy-login',['login']]])x.enable(id,'agy','runtime/agy/agy.exe','runtime/agy',args);
 x.save();return x;
}
function comfy(t){
 const x=fixture(t);x.component('comfy',['runtime/comfy']);x.add('runtime/comfy/python.exe','synthetic not executable','comfy');x.add('runtime/comfy/main.py','# fixture not executed','comfy');fs.mkdirSync(path.join(x.root,'runtime/comfy/custom_nodes'));
 x.enable('comfyui','comfy','runtime/comfy/python.exe','runtime/comfy',['main.py'],['runtime/comfy/main.py'],{pluginRoot:'runtime/comfy/custom_nodes',pluginIds:[]});
 x.execution.engines.voice={state:'disabled',reason:'missing trusted vendor and loader'};x.save();return x;
}
test('B managed marker cannot fall back when host env or independent distribution/slot map is missing',t=>{
 const x=fixture(t);
 assert.equal(managedInstallation(x.root,{}),true);assert.throws(()=>requireManagedEngine('agy-acp',{root:x.root,env:{}}),{code:'ENGINE_UNVERIFIED'});
 const standalone=path.join(x.temp,'ordinary-r6');fs.mkdirSync(standalone);fs.writeFileSync(path.join(standalone,'.frost-distribution.json'),'{}');assert.equal(managedInstallation(standalone,{}),false);assert.equal(requireManagedEngine('agy-acp',{root:standalone,env:{}}),null);
 assert.throws(()=>requireManagedEngine('agy-acp',{root:x.root,env:x.env}),{code:'ENGINE_UNVERIFIED'});
 x.save();assert.equal(managedInstallation(x.root,{}),true);
 assert.throws(()=>requireManagedEngine('agy-acp',{root:x.root,env:{}}),/宿主/);
 fs.writeFileSync(path.join(x.root,'.frost-distribution.json'),'changed');
 assert.throws(()=>requireManagedEngine('agy-acp',{root:x.root,env:x.env}),/发行字节/);
});
test('B installer semantic distribution digest differs from raw JSON hash; same exact schema positive, altered map and raw bytes negative',t=>{
 const x=agy(t),opts={root:x.root,env:x.env},df=path.join(x.root,'.frost-distribution.json');
 assert.notEqual(x.ledger.distributionLedgerFileSha256,x.marker.distributionDigest);
 assert.ok(verifyDistribution(df,x.ledger));assert.ok(requireManagedEngine('agy-acp',opts));
 const original=fs.readFileSync(df,'utf8'),d=JSON.parse(original);
 fs.writeFileSync(df,JSON.stringify(d));assert.throws(()=>requireManagedEngine('agy-acp',opts),/发行字节/);
 x.ledger.distributionLedgerFileSha256=sha(fs.readFileSync(df));fs.writeFileSync(path.join(x.root,'.frost-program-v2.json'),JSON.stringify(x.ledger));
 assert.ok(requireManagedEngine('agy-acp',opts)); // exact updated raw pin, same canonical approval
 d.files['runtime/agy/agy.exe']=sha('wrong');const forged=JSON.stringify(d);fs.writeFileSync(df,forged);
 x.ledger.distributionLedgerFileSha256=sha(forged);fs.writeFileSync(path.join(x.root,'.frost-program-v2.json'),JSON.stringify(x.ledger));
 assert.throws(()=>requireManagedEngine('agy-acp',opts),/发行文件映射/);assert.throws(()=>verifyDistribution(df,x.ledger));
});
test('B installer allows root dot only for independently reviewed product core; runtime verifies whole file population, not metadata as executable',t=>{
 const x=fixture(t);
 x.component('core',['.'],[],{kind:'independently-reviewed-source',productCore:true});x.add('tavern-kit/agy/tavern-mcp.mjs','fixture','core');
 x.component('node',['node'],['core']);x.add('node/node.exe','fake','node');
 x.enable('agy-mcp','node','node/node.exe','node',['tavern-kit/agy/tavern-mcp.mjs'],['tavern-kit/agy/tavern-mcp.mjs']);x.save();
 assert.ok(requireManagedEngine('agy-mcp',{root:x.root,env:x.env}));
 fs.writeFileSync(path.join(x.root,'unapproved.js'),'fixture');assert.throws(()=>requireManagedEngine('agy-mcp',{root:x.root,env:x.env}),/未核准文件/);
 fs.unlinkSync(path.join(x.root,'unapproved.js'));x.ledger.components.core.kind='vendor-authenticated';x.save();
 assert.throws(()=>requireManagedEngine('agy-mcp',{root:x.root,env:x.env}),/整个程序槽/);
});
test('B installed known binary requires exact operation, ordinary complete closure, no custom exe/cwd or interpreter environment',t=>{
 const x=agy(t),opts={root:x.root,env:x.env},s=requireManagedEngine('agy-acp',opts);
 assert.equal(s.exe,path.join(x.root,'runtime/agy/agy.exe'));assert.deepEqual(s.args,['acp']);
 assert.throws(()=>requireManagedEngine('agy-acp',{...opts,requestedExe:path.join(x.storage,'old.exe')}),/自定义/);
 assert.throws(()=>requireManagedEngine('agy-acp',{...opts,requestedCwd:x.storage}),/工作目录/);
 assert.throws(()=>requireManagedEngine('agy-acp',{...opts,expected:['login']}),/参数/);
 const clean=managedChildEnvironment(s,x.env);assert.equal(clean.PATH,path.dirname(s.exe));assert.equal(clean.NODE_OPTIONS,undefined);assert.equal(clean.PYTHONPATH,undefined);assert.equal(clean.PYTHONNOUSERSITE,'1');
 fs.writeFileSync(path.join(x.root,'runtime/agy/added.dll'),'unapproved fixture');assert.throws(()=>requireManagedEngine('agy-acp',opts),/未核准文件/);
 fs.unlinkSync(path.join(x.root,'runtime/agy/added.dll'));fs.writeFileSync(path.join(x.root,'runtime/agy/support.dll'),'modified');
 assert.throws(()=>requireManagedEngine('agy-acp',opts),/字节/);
});
test('B actual ACP constructor rejects custom executable before spawn; approved fixture reaches fake launcher with fixed args',async t=>{
 const x=agy(t),calls=[];
 const rejected=new AgyAcpClient({managedRoot:x.root,env:x.env,agyBin:path.join(x.storage,'unapproved.exe'),spawnFn:()=>{calls.push('unexpected');throw Error('fixture');}});
 await assert.rejects(rejected.ensureReady(),{code:'ENGINE_UNVERIFIED'});assert.equal(calls.length,0);
 const fake=new AgyAcpClient({managedRoot:x.root,env:x.env,agyBin:path.join(x.root,'runtime/agy/agy.exe'),cwd:x.storage,spawnFn:(...args)=>{calls.push(args);throw Error('fixture-launch-only');}});
 await assert.rejects(fake.ensureReady(),/fixture-launch-only/);
 assert.equal(calls.length,1);assert.equal(calls[0][0],path.join(x.root,'runtime/agy/agy.exe'));assert.deepEqual(calls[0][1],['acp']);assert.equal(calls[0][2].cwd,path.join(x.root,'runtime/agy'));
 const q=createAgyQuotaGuard({managedRoot:x.root,env:x.env,agyBin:path.join(x.storage,'not-real.exe')});
 await q.refresh({force:true});assert.match(q.snapshot().lastError,/未执行该引擎/);
});
test('B scoped component dependency may host Node+script; extra plugin/link cannot be adopted from data',t=>{
 const x=fixture(t);
 x.component('node',['runtime/node']);x.add('runtime/node/node.exe','fixture node','node');
 x.component('mcp',['tavern-kit/agy'],['node']);x.add('tavern-kit/agy/tavern-mcp.mjs','// fixture only','mcp');
 x.enable('agy-mcp','mcp','runtime/node/node.exe','runtime/node',['tavern-kit/agy/tavern-mcp.mjs'],['tavern-kit/agy/tavern-mcp.mjs']);x.save();
 assert.ok(requireManagedEngine('agy-mcp',{root:x.root,env:x.env}));
 const old=path.join(x.storage,'old-plugin');fs.mkdirSync(old);fs.symlinkSync(old,path.join(x.root,'tavern-kit/agy/fake-plugin'),process.platform==='win32'?'junction':'dir');
 assert.throws(()=>requireManagedEngine('agy-mcp',{root:x.root,env:x.env}),/链接/);
});
test('B unverified engine cannot use online port/probe or fake ensure override; verified-owned fake host required',async t=>{
 const x=comfy(t),ep={comfyUrl:'http://127.0.0.1:19108',voiceUrl:'http://127.0.0.1:19109'};
 let probes=0,requests=0,overrides=0;
 const opts={root:x.root,env:x.env,endpoints:ep,probeOnline:async()=>{probes++;return true;},injectedEnsureEngine:async()=>{overrides++;return {ok:true};},fetcher:async(url,opts)=>{requests++;assert.equal(url,'http://127.0.0.1:19107/internal/services/ensure');assert.equal(JSON.parse(opts.body).serviceId,'comfyui');return Response.json({ok:true,serviceId:'comfyui',status:'ready',ownership:'owned',port:19108});}};
 const ensure=createEngineEnsurer(opts);
 await assert.rejects(ensure('voice'),{code:'ENGINE_UNVERIFIED'});assert.deepEqual([probes,requests,overrides],[0,0,0]);
 assert.throws(()=>assertManagedProtocol('comfyui',ep.comfyUrl,{root:x.root,env:x.env}),/回执/);
 await ensure('comfyui');assert.deepEqual([probes,requests,overrides],[0,1,0]);assert.doesNotThrow(()=>assertManagedProtocol('comfyui',ep.comfyUrl,{root:x.root,env:x.env}));
 assert.throws(()=>assertManagedProtocol('comfyui','http://127.0.0.1:19110',{root:x.root,env:x.env}),/回执/);
 const y=comfy(t),fallback=createEngineEnsurer({...opts,root:y.root,env:y.env,fetcher:async()=>Response.json({ok:true,serviceId:'comfyui',status:'ready',ownership:'external',port:19108})});
 await assert.rejects(fallback('comfyui'),/受管引擎/);
});
test('B Comfy custom_nodes must be approved, managed direct image/voice/resource calls do not contact ungranted engines',async t=>{
 const x=comfy(t),ep={comfyUrl:'http://127.0.0.1:19108',voiceUrl:'http://127.0.0.1:19109'};let requests=0;
 const engine=createComfyDrawingAdapter({origin:ep.comfyUrl,root:x.root,env:x.env,request:()=>{requests++;throw Error('never');},createSocket:()=>{requests++;throw Error('never');}});
 const voice=createGptSovitsClient({origin:ep.voiceUrl,root:x.root,env:x.env,fetcher:()=>{requests++;throw Error('never');}});
 await assert.rejects(async()=>engine.free(),{code:'ENGINE_UNVERIFIED'});await assert.rejects(voice.health(),{code:'ENGINE_UNVERIFIED'});
 const resources=createEngineResourceHandlers({endpoints:ep,root:x.root,env:x.env,fetcher:()=>{requests++;throw Error('never');}});
 assert.equal((await resources.unloadComfy()).status,'failed');assert.equal(requests,0);
 fs.mkdirSync(path.join(x.root,'runtime/comfy/custom_nodes/unverified'));fs.writeFileSync(path.join(x.root,'runtime/comfy/custom_nodes/unverified/node.py'),'# fixture no execution');
 assert.throws(()=>requireManagedEngine('comfyui',{root:x.root,env:x.env}),/未批准动态程序/);
 const probe=createNvidiaSmiProbe({root:x.root,env:x.env,execFile:()=>{requests++;throw Error('never');}});
 assert.equal((await probe()).reason,'engine_unverified');assert.equal(requests,0);
});
test('B private QQ backend keeps transport semantics only; no custom launcher executable/cwd/args, no PATH node',t=>{
 const x=fixture(t);x.save();const base=path.join(x.root,'tavern-kit/qq');fs.mkdirSync(base,{recursive:true});
 const paths=resolveTavernPaths({root:x.root,env:x.env}),file=paths.managed||paths.customDataDir?paths.qqBackendFile:path.join(base,'backend.json');fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,JSON.stringify({mode:'external',provider:'llbot',transport:'reverse',onebotUrl:'ws://127.0.0.1:19129/onebot/v11/ws',launcher:{exe:path.join(x.storage,'old.exe'),cwd:x.storage,args:['fixture-only'],autoStart:true},node:'fixture.exe',mediaDir:'other'}));
 const b=loadBackend(base,x.env);assert.equal(b.mode,'external');assert.equal(b.transport,'reverse');assert.equal(b.transportEnabled,false);assert.equal(b.onebotUrl,'ws://127.0.0.1:1/frost-synthetic-disabled');assert.equal(b.launcher.autoStart,false);assert.equal(b.launcher.exe,'');assert.deepEqual(b.launcher.args,[]);assert.equal(b.node,'');assert.equal(b.mediaDir,'');
});
test('B model data format test only: real safetensors header parser accepts benign tensor, rejects incompatible bytes without executing anything',t=>{
 const x=fixture(t),header=Buffer.from(JSON.stringify({a:{dtype:'F32',shape:[1],data_offsets:[0,4]}}));const prefix=Buffer.alloc(8);prefix.writeBigUInt64LE(BigInt(header.length));const f=path.join(x.storage,'synthetic.safetensors');fs.writeFileSync(f,Buffer.concat([prefix,header,Buffer.alloc(4)]));
 assert.ok(readSafetensorsHeader(f,{verifyData:true}));
 const wrong=path.join(x.storage,'synthetic-invalid.safetensors');fs.writeFileSync(wrong,'synthetic-not-a-valid-tensor-container');assert.equal(readSafetensorsHeader(wrong,{verifyData:true}),null);
 const state=managedEngineStatus('voice',{root:x.root,env:x.env});assert.equal(state.state,'disabled');
});

test('B managed native voice requires exact fixed entry, protected media tools, approved model receipt and all seven source overlay hashes',t=>{
 const x=fixture(t),base='engines/voice/source/';
 const entry=['tavern-kit/voice/managed_voice_entry.py','tavern-kit/voice/managed_voice_backend.py','engines/media/ffmpeg.exe','engines/media/ffprobe.exe','engines/voice/model-receipt.json',base+'frost-managed-voice-overlay.json'];
 const exe='engines/voice/python/python.exe',args=['-I','-B','-S',entry[0]];
 x.component('voice',['engines/voice','engines/media','tavern-kit/voice']);
 x.add(exe,'synthetic executable bytes (never launched)','voice');
 for(const leaf of entry.slice(0,4))x.add(leaf,'synthetic entry fixture','voice');
 x.add(entry[4],JSON.stringify({schema:1,kind:'frost-local-voice-model-receipt',loader:'forced-weights-only-v1',version:'v5turbo',backend:'gpt-sovits-v5',speaker:{gpt:'Speakers/qa.ckpt',sovits:'Speakers/qa.pth'},files:{},presets:{preview:{steps:4,cfg:1},quality:{steps:16,cfg:2}}}),'voice');
 const names=['tools/portable_runtime.py','GPT_SoVITS/TTS_infer_pack/TTS.py','GPT_SoVITS/process_ckpt.py','GPT_SoVITS/text/LangSegmenter/langsegmenter.py','GPT_SoVITS/text/chinese2.py','GPT_SoVITS/text/g2pw/onnx_api.py','GPT_SoVITS/text/g2pw/utils.py'];
 const patches={};
 for(const rel of names){const full=base+rel;const v='synthetic overlay '+rel;x.add(full,v,'voice');patches[full]={patchedSha256:sha(v),patchedBytes:Buffer.byteLength(v)};}
 const overlay={schema:1,kind:'frost-managed-voice-v1',loader:'forced-weights-only-v1',sourceCommit:'b4570b876f5c086819ba84e3215472733c6a7b70',patches};
 x.add(entry.at(-1),JSON.stringify(overlay),'voice');
 x.enable('voice','voice',exe,'.',args,entry,{dataLoaderVerified:true});
 x.save();
 const spec=requireManagedEngine('voice',{root:x.root,env:x.env});assert.deepEqual(spec.args,args);
 const row=x.execution.engines.voice;
 for(const change of [{dataLoaderVerified:false},{fixedArgs:['-I','-B','-S','tavern-kit/voice/server.py']},{cwd:'engines/voice'},{entryFiles:entry.slice(0,-1)}]){
  x.execution.engines.voice={...row,...change};assert.throws(()=>validateExecution(x.execution,x.ledger.files,x.ledger.components,x.marker.releaseId));
 }
 x.execution.engines.voice=row;
 overlay.patches[base+names[0]].patchedSha256=sha('not the installed source');
 x.add(entry.at(-1),JSON.stringify(overlay),'voice');x.save();
 assert.throws(()=>requireManagedEngine('voice',{root:x.root,env:x.env}),{code:'ENGINE_UNVERIFIED'});
});

test('B bounded read-only per-use admission still checks every declared direct entry',t=>{
 const x=fixture(t),entry='tavern-kit/agy/tavern-mcp.mjs',other='engines/other/unrelated.bin';
 x.component('core',['.'],[],{kind:'independently-reviewed-source',productCore:true});x.add(entry,'fixture entry','core');x.add(other,'fixture unrelated package file','core');
 x.component('node',['node'],['core']);x.add('node/node.exe','synthetic binary placeholder','node');
 x.enable('agy-mcp','node','node/node.exe','node',[entry],[entry]);x.save();
 const scope={root:x.root,env:x.env,verifyClosure:false};
 assert.ok(requireManagedEngine('agy-mcp',scope));
 // A telemetry-style check pins its actual entry without walking an unrelated payload.
 fs.writeFileSync(path.join(x.root,other),'other test bytes');
 assert.ok(requireManagedEngine('agy-mcp',scope));
 assert.throws(()=>requireManagedEngine('agy-mcp',{...scope,verifyClosure:true}),{code:'ENGINE_UNVERIFIED'});
 fs.writeFileSync(path.join(x.root,entry),'different declared entry bytes');
 assert.throws(()=>requireManagedEngine('agy-mcp',scope),{code:'ENGINE_UNVERIFIED'});
});
