import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {writeDrawingPrompt} from '../../../extensions/courtyard-workspace/drawing-prompts.js';
import {createChatProvider} from '../../core/chat-provider.mjs';
import {createDrawingService} from '../../drawing/service.mjs';
const fixture=name=>new URL('./fixtures/'+name,import.meta.url);
const digest=x=>createHash('sha256').update(x).digest('hex');
test('P-09 S0 vs candidate: ordered model request, frozen negative/LoRA/seed/sampler/hires graph; actual task progress -> durable draft -> save -> reopen, synthetic bytes only',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'frost-p09-pipeline-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const oldEnv=process.env.TAVERN_DATA_DIR;process.env.TAVERN_DATA_DIR=path.join(root,'isolated');t.after(()=>{if(oldEnv===undefined)delete process.env.TAVERN_DATA_DIR;else process.env.TAVERN_DATA_DIR=oldEnv});
 const input=JSON.parse(await fs.readFile(fixture('p09-pipeline-input.json'),'utf8')),gold=JSON.parse(await fs.readFile(fixture('p09-s0-golden.json'),'utf8')),png=await fs.readFile(fixture('p09-fake-render-640x960.png'));
 let submits=0,modelCalls=0,emit;
 const prepared='[REFERENCES] {"sources":[],"characters":[]}\n'+input.rawPrompt;
 const provider=createChatProvider({id:'work-synthetic',capabilities:['text','vision'],generate:async function*(r){
   modelCalls++;assert.equal(r.modelId,input.model);assert.equal(r.effort,'fixture-level');assert.equal(r.accountRef,'account-fixture');
   assert.equal(digest(JSON.stringify(r.messages)),gold.orderedMessagesSha256);assert.equal(r.images[0].url,input.reference);
   yield {type:'delta',delta:prepared};yield {type:'done'};
 }});
 const binding={provider,providerId:'work-synthetic',modelId:input.model,accountRef:'account-fixture',effort:'fixture-level',scope:'test/canvas'};
 const ctx={getChatCompletionModel:()=>input.model,mainApi:'openai',courtyardDrawingBinding:()=>binding};
 const {text,model,imageCount}=await writeDrawingPrompt(ctx,{...input.args,referenceImages:[input.reference]});
 assert.equal(text,input.rawPrompt);assert.equal(model,input.model);assert.equal(imageCount,1);
 const engine={contractMajor:1,id:'fake-p09-engine',resourceKey:'comfyui',label:'synthetic',free:async()=>{},queued:async()=>false,catalog:async()=>({}),cancel:async()=>({acknowledged:true}),imageURL:()=>'/synthetic.png',
   openEvents:o=>{emit=o.emit;return {ready:Promise.resolve(),close(){}}},
   async submit(req){submits++;assert.equal(digest(JSON.stringify(req.workflow)),gold.graphSha256);return {externalId:'fake-order'}},
   async query(id){assert.equal(id,'fake-order');emit({type:'progress',phase:'fixture-sampling',step:8,total:18});return {terminal:true,state:'done',output:{filename:'synthetic.png'}}},
   readImage:async()=>png};
 const source=path.join(root,'isolated/web/default-user'),events=[],library=[];
 const opt={root,source,signal:new AbortController().signal,draftDir:path.join(root,'isolated/drafts'),engineAdapter:engine,tasks:{create:()=>({id:'p09',status:'running'}),update:(_id,x)=>events.push(x),onCancel(){}},
   resourceManager:{withGpuLease:async(_l,fn)=>fn({setMeta(){}})},publish(){},addMedia:async m=>{library.push(m);return m;},fetcher(){throw Error('no external call permitted')}};
 let svc=createDrawingService(opt),job=svc.start({...input.recipe,prompt:text,origin:{chatId:'fixture',name:'fixture'}});
 await svc.waitFor(job.id);assert.equal(svc.status(job.id).status,'done');assert.equal(svc.drafts().length,1);assert.ok(events.some(e=>e.progress?.step===8));await svc.close();
 svc=createDrawingService(opt);assert.equal(svc.drafts().length,1);const saved=await svc.save(job.id);assert.equal(saved.result.saved,true);assert.equal(library.length,1);
 for(const [key,value] of Object.entries(gold.preparedRecipe))assert.deepEqual(library[0].recipe[key],value,'recipe.'+key);
 assert.deepEqual(await fs.readFile(path.join(source,saved.result.mediaUrl)),png);await svc.close();
 svc=createDrawingService(opt);assert.equal(svc.status(job.id).result.mediaUrl,saved.result.mediaUrl);assert.equal(svc.drafts().length,0);
 assert.equal(modelCalls,1);assert.equal(submits,1);await svc.close();
});

