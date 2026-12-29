import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';import {setTimeout as wait} from 'node:timers/promises';
import {createNativeTools} from '../../native-workspace/tools.mjs';
import {DRAWING_ENGINES,drawingParameters,drawingWorkflow} from '../../drawing/workflow.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
function fixture(t,kind='synthetic'){
 const parent=fs.realpathSync.native(os.tmpdir()),s=fs.mkdtempSync(path.join(parent,'frost-native-toolfx-'));
 t.after(()=>{const r=fs.realpathSync.native(s);if(path.dirname(r)!==parent||!path.basename(r).startsWith('frost-native-toolfx-'))throw Error('test temp moved');fs.rmSync(r,{recursive:true});});
 const w=path.join(s,'Data','Settings','Web','default-user'),settingsFile=()=>path.join(w,'settings.json');fs.mkdirSync(w,{recursive:true});fs.writeFileSync(settingsFile(),JSON.stringify({username:'Synthetic',main_api:'openai',oai_settings:{chat_completion_source:'custom',custom_model:'gpt-6.2-astra',reasoning_effort:'max'}}));
 if(kind==='synthetic')fs.writeFileSync(path.join(s,'.frost-b-synthetic'),'FROST_SYNTHETIC_B_V2');
 const options={paths:{storageRoot:s,webDataDir:w,managed:true,managedProfile:kind,desktopTopology:'native-no-st'},settingsFile};return {opts:options,run:createNativeTools(options),w};
}
async function until(run,id,status='done'){for(let i=0;i<70;i++){const row=(await run('tools-state',{})).recent.find(r=>r.id===id);if(row?.status===status)return row;if(['failed','cancelled'].includes(row?.status)&&status!==row.status)assert.fail('task ended '+row.status);await wait(45);}throw Error('no terminal '+status);}
test('actual native tool desk compiles all six original model graphs, persists scoped CAS drafts and never invokes a real model',async t=>{
 const {run,opts,w}=fixture(t),state=await run('tools-state',{});assert.equal(state.synthetic,true);assert.equal(state.resources.live,false);assert.deepEqual(state.imageModels.map(x=>x.id),Object.keys(DRAWING_ENGINES));assert.equal(fs.existsSync(path.join(w,'frost-tools-v1')),false);
 const spec={...state.drafts.image.recipe,prompt:'Synthetic firefly.',seed:32,engine:'anima-turbo'};
 const d=await run('tools-draft',{kind:'image',recipe:spec,revision:'missing'});assert.deepEqual(d.recipe,spec);
 await assert.rejects(run('tools-draft',{kind:'image',recipe:{...spec,prompt:'stale'},revision:'missing'}),{status:409});
 for(const m of state.imageModels){
   const recipe={...spec,engine:m.id},id=randomUUID(),input={kind:'image',mode:'prepare',recipe,requestId:id};
   const j=await run('tools-run',input);assert.equal(j.id,id);await until(run,id);
   const res=(await run('tools-result',{requestId:id})).result;assert.equal(res.inference,false);assert.equal(res.externalRequest,false);assert.deepEqual(res.payload.workflow,drawingWorkflow(drawingParameters(recipe)));assert.equal(res.sha256,sha(JSON.stringify(res.payload)));
   assert.equal((await run('tools-run',input)).status,'done');await assert.rejects(run('tools-run',{...input,recipe:{...recipe,seed:33}}),{status:409});
 }
 const other=createNativeTools(opts);assert.deepEqual((await other('tools-state',{})).drafts.image.recipe,spec);assert.equal((await other('tools-state',{})).recent.length,6);
});
test('isolated native TaskHub returns real inert PNG/WAV bytes and cancellation; production cannot run QA fixtures',async t=>{
 const {run}=fixture(t),row=await run('tools-state',{});const data={image:{...row.drafts.image.recipe,prompt:'Test only'},voice:{...row.drafts.voice.recipe,text:'测试音色接口，不发音。'}};
 for(const kind of ['image','voice']){
   const requestId=randomUUID();await run('tools-run',{requestId,kind,mode:'fixture',recipe:data[kind]});await until(run,requestId);
   const r=(await run('tools-result',{requestId})).result,buffer=Buffer.from(r.media.base64,'base64');assert.equal(r.media.sha256,sha(buffer));assert.equal(buffer.length,r.media.bytes);assert.equal(r.inference,false);
   if(kind==='image'){assert.equal(buffer.readUInt32BE(16),64);assert.equal(buffer.readUInt32BE(20),32);}else{assert.equal(buffer.toString('ascii',0,4),'RIFF');assert.equal(buffer.subarray(44).some(b=>b!==0),false);}
 }
 const requestId=randomUUID();await run('tools-run',{requestId,kind:'image',mode:'fixture',recipe:data.image});assert.equal((await run('tools-cancel',{requestId})).cancelled,true);await until(run,requestId,'cancelled');await assert.rejects(run('tools-result',{requestId}),{status:409});
 const real=fixture(t,'production');assert.equal((await real.run('tools-state',{})).synthetic,false);await assert.rejects(real.run('tools-run',{requestId:randomUUID(),kind:'voice',mode:'fixture',recipe:data.voice}),{status:403});
 await assert.rejects(real.run('tools-run',{requestId:randomUUID(),kind:'image',mode:'generate',recipe:data.image}),{status:503});
 assert.equal((await real.run('tools-state',{})).total,0);
});
