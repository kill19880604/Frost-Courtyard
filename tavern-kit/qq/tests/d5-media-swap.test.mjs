import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createDrawingService } from '../../drawing/service.mjs';
import { frostedWorkflowAdapter, drawingParameters, drawingWorkflow } from '../../drawing/workflow.mjs';
import { saveDrawingImage } from '../../drawing/save.mjs';
import { randomUUID } from 'node:crypto';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGikAAAAASUVORK5CYII=','base64');
test('D5 replace engine and compiler together: external receipt, independent preview, confirm, abandon/reopen and same bytes without Comfy or changing a real profile', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'d5-ports-')), iso=path.join(root,'isolation'), source=path.join(iso,'web/default-user'), draftDir=path.join(iso,'data/drafts');
  const prev=process.env.TAVERN_DATA_DIR; process.env.TAVERN_DATA_DIR=iso;
  t.after(()=>{if(prev===undefined)delete process.env.TAVERN_DATA_DIR;else process.env.TAVERN_DATA_DIR=prev;fs.rmSync(root,{recursive:true,force:true});});
  const events=[], queries=[],media=[], changes=[];
  const fixtureEngine={
    contractMajor:1,id:'offline-canvas-fixture',resourceKey:'comfyui',label:'合成测试',catalog:async()=>({connected:true,fixture:true}),
    free:async()=>({}),cancel:async()=>({acknowledged:true}),queued:async()=>false,
    imageURL:()=>'/fixture/preview',readImage:async()=>png,
    openEvents({emit}){return {ready:Promise.resolve(),close(){},get emit(){return emit}};},
    async submit(req){assert.deepEqual(req.workflow,{operation:'paint',seed:42,prompt:'一枚银色萤火虫'});return {externalId:'fixture-order-31'};},
    async query(id){queries.push(id);return {terminal:true,state:'done',output:{filename:'prepared.png',metadata:{width:1,height:1}}};},
  };
  const compiler={contractMajor:1,id:'fixture-paint',revision:3,prepare:r=>r,build:r=>({operation:'paint',seed:r.seed,prompt:r.prompt})};
  const tasks={create(){return {id:'fixture-task',status:'running'}},update(_id,update){changes.push(update);},onCancel(){}};
  const rm={async withGpuLease(_lease,fn){return fn({setMeta:m=>events.push(m)})}};
  const opts={root,source,draftDir,engineAdapter:fixtureEngine,workflowAdapter:compiler,tasks,signal:new AbortController().signal,resourceManager:rm,
    publish(){},addMedia:async x=>{media.push(x);return x;},fetcher(){throw Error('No network expected');}};
  const main=createDrawingService(opts);assert.deepEqual(await main.encoders({wake:false}),{connected:true,fixture:true});
  const j=main.start({engine:'anima-aesthetic',width:1,height:1,prompt:'一枚银色萤火虫',seed:42});
  await main.waitFor(j.id);
  assert.equal(main.status(j.id).status,'done');assert.deepEqual(queries,['fixture-order-31']);
  assert.deepEqual(events.map(x=>[x.submission,x.promptId]),[['awaiting_receipt',j.id],['accepted','fixture-order-31']]);
  assert.equal(main.drafts().length,1);
  await main.close();
  const after=createDrawingService(opts);const receipt=await after.save(j.id),again=await after.save(j.id);
  assert.equal(receipt.result.saved,true);assert.equal(again.result.mediaUrl,receipt.result.mediaUrl);assert.equal(media.length,1);
  assert.equal(media[0].recipe.engineAdapter,'offline-canvas-fixture');assert.equal(media[0].recipe.workflowAdapter,'fixture-paint');
  await after.close();const restarted=createDrawingService(opts);
  assert.equal(restarted.status(j.id).result.url,receipt.result.mediaUrl);assert.equal(restarted.drafts().length,0);
  assert.deepEqual(fs.readFileSync(path.join(source,receipt.result.mediaUrl.slice(1))),png);
  assert.deepEqual(fs.readFileSync(path.join(iso,'data/drawing-output',receipt.result.file)),png);
  assert.equal(fs.existsSync(path.join(root,'ComfyUI_windows_portable')),false);
  fs.unlinkSync(path.join(source,receipt.result.mediaUrl.slice(1)));
  const now=createDrawingService(opts);assert.equal(now.latest(),null);
  await now.close();await restarted.close();
});
test('D5 built-in compiler stays equivalent for the original recipe, seed and weights',()=>{
  const raw={engine:'anima-aesthetic',width:832,height:1216,prompt:'One synthetic firefly, violet sky',seed:8123,steps:14};
  const old=drawingParameters(raw), current=frostedWorkflowAdapter.prepare(raw);
  assert.deepEqual(current,old);assert.deepEqual(frostedWorkflowAdapter.build(current),drawingWorkflow(old));
});
test('D5 same artifact identifier never overwrites a different existing file, including failed retry',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'d5-conflict-')), source=path.join(root,'profile'), id=randomUUID();
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(source,'user/images','drawing-'+id+'.png');
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'original fixture');
  let called=0;
  await assert.rejects(saveDrawingImage({ root,source,id,png,origin:{},recipe:{engine:'anima-aesthetic',width:1,height:1},addMedia(){++called}}),/不同内容/);
  assert.equal(fs.readFileSync(file,'utf8'),'original fixture');assert.equal(called,0);
});


import {createExecutors} from '../../agent/executors.mjs';
import {createFrostMediaMessages} from '../../../extensions/courtyard-workspace/media-runtime.js';
import {drawingDrafts} from '../../drawing/drafts.mjs';
test('D5 Chat and QQ use configured image engine and voice engine with the scoped receipt, recipe and original bytes; no model invocation',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'frost-exec-swap-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const calls=[], metadata=[],phase=()=>{};const signal=AbortSignal.timeout(4000);
  const wf={contractMajor:1,id:'test-compiled',build:async args=>({workflow:{text:args.prompt},recipe:{steps:14,scale:1}})};
  const drawing={id:'synthetic-path',contractMajor:1,resourceKey:'comfyui',catalog(){},free(){},queued(){return false},cancel(){return {acknowledged:true}},imageURL(){return 'fixture'},openEvents(){},
    submit:async args=>{calls.push(args);return {externalId:'existing-engine-order'}},query:async id=>{assert.equal(id,'existing-engine-order');return {terminal:true,state:'done',output:{opaque:'png'}}},readImage:async token=>{assert.deepEqual(token,{opaque:'png'});return png}};
  const raw=Buffer.alloc(52);raw.write('RIFF',0);raw.write('WAVE',8);raw.write('fmt ',12);raw.writeUInt32LE(16,16);raw.writeUInt32LE(32000,28);raw.write('data',36);raw.writeUInt32LE(8,40);
  let voiceCalls=0;
  const voice={health:async()=>({reference:true,models:{preview:true}}),free:async()=>{},synthesize:async()=>{voiceCalls++;return new Response(raw)},cancel:async()=>({})};
  const exec=createExecutors({root,drawingEngine:drawing,voiceEngine:voice,chatWorkflow:wf,managedResources:true,fetcher:()=>{throw Error('network not permitted')}});
  for(const channel of ['web','qq']){
    const context={channel,config:{voiceMode:'preview',imageMode:'preview',image:{prefix:'original'}}},ops={signal,phase,setMeta:m=>metadata.push(m)};
    const im=await exec.image({prompt:'fixture firefly',width:1,height:1,seed:42},context,ops);const vo=await exec.speech({text:'合成测试'},context,ops);
    const dir=path.join(root,channel==='qq'?'tavern-kit/qq/runtime/default-user':'SillyTavern/data/default-user');
    assert.deepEqual(fs.readFileSync(path.join(dir,im.artifact.url)),png);assert.deepEqual(fs.readFileSync(path.join(dir,vo.artifact.url)),raw);
    assert.equal(im.artifact.recipe.engineAdapter,'synthetic-path');assert.equal(im.artifact.recipe.workflowAdapter,'test-compiled');assert.equal(im.artifact.recipe.steps,14);
    assert.deepEqual(calls.at(-1).workflow,{text:'original, fixture firefly'});assert.equal(metadata.at(-2).promptId,'existing-engine-order');assert.equal(metadata.at(-1).submission,'awaiting_receipt');
  }assert.equal(voiceCalls,2);
});
test('D5 standalone media presentation keeps recipe, channel visibility, origin, time, audio and gallery attachment without importing ST',()=>{
 const p=createFrostMediaMessages({now:()=> 'clock',renderImageText:d=>d.name+' '+d.resolved,imageVisible:d=>d.initiator==='explicit'});
 const img=p.image(['brief','/user/images/fixture.png',2,'negative','explicit','resolved','png',{prompt:'raw',seed:16}],{name:'fixture'});
 assert.equal(img.is_system,false);assert.equal(img.mes,'fixture resolved');assert.equal(img.send_date,'clock');assert.equal(img.extra.media[0].url,'/user/images/fixture.png');assert.deepEqual(img.extra.cw_recipe,{prompt:'brief',seed:16,resolvedPrompt:'raw'});
 const note=p.audio({url:'/user/files/fixture.wav',text:'readout',origin:{name:'fixture'},recipe:{voice:'unchanged'}});assert.equal(note.extra.media[0].type,'audio');assert.equal(note.extra.media[0].url,'/user/files/fixture.wav');assert.equal(note.extra.media_display,'gallery');assert.equal(note.extra.cw_recipe.voice,'unchanged');
});
test('D5 reopening an older confirmation cannot hide a newer unsaved draft',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'frost-sorted-drafts-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const store=drawingDrafts(path.join(dir,'drafts'));
 const saved=randomUUID(),draft=randomUUID(),url='/user/images/drawing-'+saved+'.png';fs.mkdirSync(path.join(dir,'user/images'),{recursive:true});fs.writeFileSync(path.join(dir,url),png);
 await store.confirm({id:saved,startedAt:100,status:'done',result:{saved:true,mediaUrl:url}});await store.write({id:draft,startedAt:200,status:'done',recipe:{width:1,height:1},result:{saved:false},previewOutput:{filename:'fixture.png'}},png);
 const service=createDrawingService({draftDir:path.join(dir,'drafts'),root:dir,source:dir,publish(){}});assert.equal(service.latest().id,draft);await service.close();
});


test('canonical owned native draft persists exact owner+recipe, rejects unknown prior legacy orphan, and discards across actual service restart without inference',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'frost-native-draft-owner-')),dir=path.join(root,'drafts'),source=path.join(root,'profile');fs.mkdirSync(source,{recursive:true});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=drawingDrafts(dir),id=randomUUID(),orphan=randomUUID(),binding={schema:1,requestId:id,proof:'a'.repeat(64)},recipe={engine:'mossyume',seed:42,prompt:'Synthetic owned persistent drawing'};
 const meta=(id,owner)=>({id,status:'done',phase:'待确认',width:1,height:1,seed:42,startedAt:1,result:{saved:false,width:1,height:1,url:'/old'},previewOutput:{filename:'fixture.png'},recipe,...(owner?{nativeOwner:owner}:{})});
 await store.write(meta(id,binding),png);await store.write(meta(orphan,null),png);
 const options={draftDir:dir,root,source,publish(){},addMedia(){throw Error('no save expected');},fetcher(){throw Error('no real inference/network');}};
 let svc=createDrawingService(options);assert.equal(svc.recoverNative(binding).status,'done');assert.deepEqual(svc.recoverNative(binding).recipe,recipe);assert.deepEqual(await svc.draft(id),png);assert.throws(()=>svc.recoverNative({...binding,proof:'b'.repeat(64)}),/不是此窗口拥有的绘图草稿/);
 assert.throws(()=>svc.recoverNative({schema:1,requestId:orphan,proof:'a'.repeat(64)}),/不是此窗口拥有的绘图草稿/);await svc.close();
 svc=createDrawingService(options);assert.equal(svc.recoverNative(binding).status,'done');assert.equal(svc.discard(id).ok,true);assert.equal(svc.recoverNative(binding).status,'discarded');assert.deepEqual(await svc.draft(orphan),png);await svc.close();
 svc=createDrawingService(options);assert.equal(svc.recoverNative(binding).status,'discarded');assert.equal(svc.drafts().length,1);assert.equal(svc.drafts()[0].id,orphan);assert.deepEqual(await svc.draft(orphan),png);await svc.close();
});
