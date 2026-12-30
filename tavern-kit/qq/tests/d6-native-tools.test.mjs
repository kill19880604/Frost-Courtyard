import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';import {setTimeout as wait} from 'node:timers/promises';
import {createNativeTools} from '../../native-workspace/tools.mjs';
import {DRAWING_ENGINES,drawingParameters,drawingWorkflow} from '../../drawing/workflow.mjs';
import {drawingSeedForRequest,legacyDrawingState} from '../../../extensions/courtyard-workspace/drawing-preferences.js';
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
 const {run,opts,w}=fixture(t),state=await run('tools-state',{});assert.equal(state.synthetic,true);assert.equal(state.resources.live,false);assert.deepEqual(state.imageModels.map(x=>x.id),Object.keys(DRAWING_ENGINES));assert.equal(state.drafts.image.recipe.engine,'mossyume','never-configured native account uses original Frost MossYume default');assert.deepEqual([state.drafts.image.recipe.width,state.drafts.image.recipe.height],[832,1216]);assert.equal(fs.existsSync(path.join(w,'frost-tools-v1')),false);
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

test('native drawing writer is durable, bound to the exact settings/model, explicit and cancel-safe',async t=>{
 const {opts,w}=fixture(t);
 const records=[];let pending=false;
 const writer=async({requestId,engine,description,referenceImages,expected,signal})=>{
   records.push({requestId,engine,description,referenceImages,expected});
   if(pending)await wait(5000,undefined,{signal});
   return {source:expected.source,effort:expected.effort,modelId:expected.modelId,prompt:'synthetic complete neutral landscape',negativePrompt:'synthetic blur'};
 };
 const run=createNativeTools({...opts,drawingWriter:()=>writer});
 const initial=await run('tools-state',{});assert.equal(initial.writing.available,true);assert.equal(initial.writing.recent.length,0);assert.equal(initial.writing.selection.modelId,'gpt-6.2-astra');
 const {source,modelId,effort,settingsRevision}=initial.writing.selection,expected={source,modelId,effort,settingsRevision};
 const make=()=>({requestId:randomUUID(),engine:'anima-aesthetic',description:'合成中性山间场景',referenceImages:[],expected});
 const p=make();assert.equal((await run('tools-writer-start',p)).status,'queued');assert.equal(records.length,0);
 const untilWriter=async(id,terminal)=>{for(let i=0;i<60;i++){const v=await run('tools-writer-status',{requestId:id});if(v.status===terminal)return v;await wait(40);}throw Error('no writer state '+terminal);};
 const done=await untilWriter(p.requestId,'done');assert.equal(done.result.prompt,'synthetic complete neutral landscape');assert.equal(done.modelId,modelId);
 assert.equal(records.length,1);assert.deepEqual(records[0].expected,expected);
 assert.equal((await run('tools-writer-start',p)).status,'done');assert.equal(records.length,1);
 await assert.rejects(run('tools-writer-start',{...p,description:'different'}),{status:409});
 assert.equal(fs.readFileSync(path.join(w,'frost-tools-v1','writer-'+p.requestId+'.json'),'utf8').includes(p.description),false);
 assert.equal((await run('tools-state',{})).drafts.image.revision,'missing');
 const reopened=createNativeTools({...opts,drawingWriter:()=>writer});assert.deepEqual((await reopened('tools-writer-status',{requestId:p.requestId})).result,done.result);
 const bad=make();bad.referenceImages=[{mimeType:'image/png',data:Buffer.from('malformed').toString('base64')}];
 await assert.rejects(run('tools-writer-start',bad),e=>e.status===422||e.status===400);
 pending=true;const c=make();await run('tools-writer-start',c);await untilWriter(c.requestId,'running');
 assert.equal((await reopened('tools-writer-status',{requestId:c.requestId})).status,'not-owned');assert.equal((await reopened('tools-writer-start',c)).status,'not-owned');
 assert.equal((await run('tools-writer-cancel',{requestId:c.requestId})).cancelled,true);assert.equal((await untilWriter(c.requestId,'cancelled')).result,null);
 assert.equal(records.length,2);
 fs.writeFileSync(opts.settingsFile(),JSON.stringify({username:'Synthetic',main_api:'openai',oai_settings:{chat_completion_source:'custom',custom_model:'other',reasoning_effort:'high'}}));
 await assert.rejects(run('tools-writer-start',make()),{status:409});
 assert.equal(records.length,2);
 const noWriter=createNativeTools(opts),state=await noWriter('tools-state',{});assert.equal(state.writing.available,false);
 const s=state.writing.selection;await assert.rejects(noWriter('tools-writer-start',{...make(),expected:{source:s.source,modelId:s.modelId,effort:s.effort,settingsRevision:s.settingsRevision}}),{status:503});
});

test('native LoRA partial catalog preserves draft selections and compiles exact owned engine names',async t=>{
 const {opts}=fixture(t);let available=true,writerCalls=[];
 const loraName='anima/synthetic.safetensors',engineName=path.join('anima','synthetic.safetensors');
 const mediaLink={state:async()=>({synthetic:true,values:{image:{state:'fixture'},voice:{state:'fixture'}},resources:{}}),loras:async()=>({items:available?[{name:loraName,engineName,label:'Synthetic A',family:'anima',compatibleEngines:['anima-aesthetic','anima-turbo'],triggers:['synthetic cue']}]:[],partial:true,errorCount:1})};
 const writer=async r=>{writerCalls.push(r);return {...r.expected,prompt:'synthetic mountain landscape',synthetic:true};};
 const run=createNativeTools({...opts,mediaLink,drawingWriter:()=>writer});
 const state=await run('tools-state',{});assert.equal(state.loras.available,true);assert.equal(state.loras.partial,true);assert.equal(state.loras.items[0].name,loraName);
 const selected=[{name:loraName,strength:.75,trigger:'synthetic cue'}],design={...state.drafts.image.recipe,engine:'anima-aesthetic',prompt:'synthetic trees',loras:selected};
 const draft=await run('tools-draft',{kind:'image',recipe:design,revision:'missing'});assert.deepEqual(draft.recipe.loras,selected);
 const id=randomUUID();await run('tools-run',{kind:'image',mode:'prepare',requestId:id,recipe:design});await until(run,id);
 const graph=(await run('tools-result',{requestId:id})).result.payload.workflow;
 assert(Object.values(graph).some(x=>x.class_type==='LoraLoaderModelOnly'&&x.inputs.lora_name===engineName&&x.inputs.strength_model===.75));
 await assert.rejects(run('tools-run',{kind:'image',mode:'prepare',requestId:randomUUID(),recipe:{...design,engine:'krea2-turbo'}}),{status:409});
 await assert.rejects(run('tools-run',{kind:'image',mode:'prepare',requestId:randomUUID(),recipe:{...design,loras:[{...selected[0],name:'../bad.safetensors'}]}}),{status:400});
 const {source,modelId,effort,settingsRevision}=state.writing.selection,expected={source,modelId,effort,settingsRevision};
 const writeId=randomUUID(),payload={requestId:writeId,engine:'anima-aesthetic',description:'中性合成树景',loras:selected,expected};
 await run('tools-writer-start',payload);
 for(let i=0;i<40;i++){const x=await run('tools-writer-status',{requestId:writeId});if(x.status==='done')break;await wait(50);}
 assert.equal((await run('tools-writer-status',{requestId:writeId})).status,'done');assert.deepEqual(writerCalls[0].loras,selected);
 available=false;await run('tools-loras',{});
 await assert.rejects(run('tools-run',{kind:'image',mode:'prepare',requestId:randomUUID(),recipe:design}),{status:409});
 await assert.rejects(run('tools-writer-start',{...payload,requestId:randomUUID()}),{status:409});
 assert.equal(writerCalls.length,1);assert.deepEqual((await run('tools-state',{})).drafts.image.recipe.loras,selected);
});


test('original blank seed persists separately; explicit generation emits a real fixed numeric seed and exact rerun retains it',async t=>{
 const {run,opts,w}=fixture(t),initial=(await run('tools-state',{})).drafts.image;
 assert.equal(initial.preferences.randomSeed,true);assert.equal(initial.recipe.seed,0);assert.equal(drawingSeedForRequest(''),0);
 const old={extension_settings:{courtyardDrawing:{pipelineRev:7,engine:'mossyume',seed:''}}},before=JSON.stringify(old);
 assert.equal(legacyDrawingState(old).preferences.randomSeed,true);assert.equal(JSON.stringify(old),before);
 assert.equal(legacyDrawingState({extension_settings:{courtyardDrawing:{pipelineRev:7,engine:'mossyume',seed:'0'}}}).preferences.randomSeed,undefined);
 const draft={...initial.recipe,prompt:'Synthetic seed test.'};
 const saved=await run('tools-draft',{kind:'image',recipe:draft,revision:initial.revision,preferences:initial.preferences});
 assert.equal(saved.preferences.randomSeed,true);const reopened=await createNativeTools(opts)('tools-state',{});assert.equal(reopened.drafts.image.preferences.randomSeed,true);assert.equal(reopened.drafts.image.recipe.seed,0);
 let calls=0;const seed=drawingSeedForRequest('',{generate:true,randomUint32:()=>{calls++;return 123456;}});assert.equal(seed,123457);assert.equal(calls,1);assert.equal(drawingSeedForRequest('42',{generate:true,randomUint32:()=>{throw Error('fixed seed must not randomize');}}),42);
 const spec={...draft,seed},id=randomUUID();await run('tools-run',{kind:'image',mode:'fixture',recipe:spec,requestId:id});await until(run,id);
 const result=(await run('tools-result',{requestId:id})).result;assert.equal(result.payload.seed??result.payload.recipe?.seed,seed);assert.equal(result.inference,false);
 const fixed=await run('tools-draft',{kind:'image',recipe:spec,revision:saved.revision,preferences:{...saved.preferences,randomSeed:false}});assert.equal(fixed.recipe.seed,seed);assert.equal(fixed.preferences.randomSeed,undefined);
 const latest=(await createNativeTools(opts)('tools-state',{})).drafts.image;assert.equal(latest.recipe.seed,seed);assert.equal(latest.preferences.randomSeed,undefined);
 await assert.rejects(run('tools-draft',{kind:'image',recipe:spec,revision:latest.revision,preferences:{randomSeed:'true'}}),{status:400});
});


test('owned completed unsaved synthetic image discard requires explicit confirmation, remains durable and cannot delete saved/voice/prepare',async t=>{
 const {run,opts}=fixture(t),state=await run('tools-state',{}),recipe={...state.drafts.image.recipe,prompt:'Synthetic discard fixture'};
 const id=randomUUID();await run('tools-run',{kind:'image',recipe,mode:'fixture',requestId:id});await assert.rejects(run('tools-discard',{requestId:id,confirmed:true}),{status:409});await until(run,id);
 assert.equal((await run('tools-result',{requestId:id})).task.canDiscard,true);
 await assert.rejects(run('tools-discard',{requestId:id}),{status:400});await assert.rejects(run('tools-discard',{requestId:id,confirmed:false}),{status:400});
 const r=await run('tools-discard',{requestId:id,confirmed:true});assert.equal(r.status,'discarded');assert.equal(r.result,false);assert.equal(r.saved,false);
 assert.equal((await run('tools-discard',{requestId:id,confirmed:true})).status,'discarded');await assert.rejects(run('tools-result',{requestId:id}),{status:409});
 const reopened=createNativeTools(opts);assert.equal((await reopened('tools-state',{})).recent.find(x=>x.id===id).status,'discarded');assert.equal((await reopened('tools-discard',{requestId:id,confirmed:true})).status,'discarded');
 const compile=randomUUID();await run('tools-run',{kind:'image',recipe,mode:'prepare',requestId:compile});await until(run,compile);await assert.rejects(run('tools-discard',{requestId:compile,confirmed:true}),{status:409});
 const voice=randomUUID();await run('tools-run',{kind:'voice',recipe:{...state.drafts.voice.recipe,text:'Synthetic local voice'},mode:'fixture',requestId:voice});await until(run,voice);await assert.rejects(run('tools-discard',{requestId:voice,confirmed:true}),{status:409});
});
