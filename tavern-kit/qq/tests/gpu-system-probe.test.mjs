import test from 'node:test';
import assert from 'node:assert/strict';
import {checkGpuReceipt,validGpuSystemTool,gpuQueryArguments,NVIDIA_SYSTEM_EXE,querySystemGpu} from '../../config/gpu-system-tool.mjs';
import {createNvidiaSmiProbe,createEngineResourceHandlers} from '../resource-probes.mjs';

const approval={state:'enabled',kind:'windows-nvidia-smi-v1',knownFolder:'System',name:'nvidia-smi.exe',version:'8.17.16.2147',bytes:1713896,sha256:'a'.repeat(64),signerThumbprint:'b'.repeat(40),reviewSha256:'c'.repeat(64)};
const evidence={status:'Valid',type:'Catalog',subject:'CN=Microsoft Windows Hardware Compatibility Publisher, O=Microsoft Corporation, C=US',company:'NVIDIA Corporation',product:'NVIDIA-SMI 621.47',version:approval.version,bytes:approval.bytes,sha256:approval.sha256,thumbprint:approval.signerThumbprint};
test('Windows GPU receipt is one exact, separately pinned driver tool',()=>{
 assert.equal(validGpuSystemTool(approval),true);
 assert.doesNotThrow(()=>checkGpuReceipt(evidence,approval));
 for(const [key,value] of [['state','disabled'],['kind','another-kind'],['name','other.exe'],['knownFolder','Custom'],['version','other'],['sha256','bad'],['signerThumbprint','bad'],['reviewSha256','bad'],['bytes',-1]]){
   assert.equal(validGpuSystemTool({...approval,[key]:value}),false);
 }
 assert.equal(validGpuSystemTool({...approval,path:'custom'}),false);
});
test('Changed driver bytes or authorization do not become usable telemetry',()=>{
 for(const [key,value] of [['status','UnknownError'],['type','NotSigned'],['subject','CN=Other Publisher'],['company','Other Vendor'],['product','Other Product'],['version','9.0.0.1'],['sha256','d'.repeat(64)],['bytes',1],['thumbprint','d'.repeat(40)]]){
   assert.throws(()=>checkGpuReceipt({...evidence,[key]:value},approval),e=>e.code==='ENGINE_UNVERIFIED');
 }
});
test('Only the previous two fixed queries are available',async()=>{
 assert.deepEqual(gpuQueryArguments('hardware'),['--query-gpu=name,memory.total,memory.used','--format=csv,noheader,nounits']);
 assert.deepEqual(gpuQueryArguments('free'),['--query-gpu=name,memory.free,memory.total','--format=csv,noheader,nounits']);
 assert.throws(()=>gpuQueryArguments('other'));
 await assert.rejects(querySystemGpu('other'));
 assert.equal(Object.isFrozen(gpuQueryArguments('free')),true);
});
test('Offline ComfyUI uses the first device telemetry and preserves cache and unavailable semantics',async()=>{
 let calls=0;let output='NVIDIA GeForce Test, 2400, 8192\n';
 const probe=createNvidiaSmiProbe({env:{},cacheTtlMs:1000,now:()=>2000,execFile:(exe,args,opts,cb)=>{
   calls++;assert.equal(exe,NVIDIA_SYSTEM_EXE);assert.deepEqual(args,gpuQueryArguments('free'));cb(null,output);
 }});
 const handlers=createEngineResourceHandlers({env:{},endpoints:{comfyUrl:'http://127.0.0.1:1',voiceUrl:'http://127.0.0.1:2'},probeDeviceVram:probe,
   fetcher:async()=>{throw Object.assign(Error('offline'),{code:'ECONNREFUSED'});}});
 const value=await handlers.probeComfyVram();assert.deepEqual(value,{status:'ready',source:'nvidia-smi',device:'NVIDIA GeForce Test',freeBytes:2400*1024**2,totalBytes:8192*1024**2,primaryStatus:'engine_offline'});
 await handlers.probeComfyVram();assert.equal(calls,1);
 const bad=createNvidiaSmiProbe({env:{},execFile:(_exe,_args,_opts,cb)=>cb(null,'unknown')});
 assert.equal((await bad()).status,'probe_unavailable');
 const offline=createEngineResourceHandlers({env:{},endpoints:{comfyUrl:'http://127.0.0.1:1',voiceUrl:'http://127.0.0.1:2'},probeDeviceVram:bad,
   fetcher:async()=>{throw Object.assign(Error('offline'),{code:'ECONNREFUSED'});}});
 assert.deepEqual(await offline.probeComfyVram(),{status:'engine_offline',source:'comfyui',reason:'connection_refused',freeBytes:null,totalBytes:null});
});
