import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatProvider } from '../../core/chat-provider.mjs';
import { completeDrawing } from '../../../extensions/courtyard-workspace/drawing-model.js';
import { writeDrawingPrompt } from '../../../extensions/courtyard-workspace/drawing-prompts.js';
const mockText='A quiet library at dusk, a single silver firefly illuminating a jade figurine, cool layered paper and warm reflected light.';
const report='[REFERENCES] {"sources":[],"characters":[]}\n'+mockText;
const model='configured-sol-fixture', img='data:image/png;base64,aW1hZ2VmaXh0dXJl';
function fixture(mode='ok') {
  const requests=[], legacy=[];
  const provider=createChatProvider({id:'owner-model-fixture',capabilities:['text','vision'],generate:async r=>{
    requests.push(r);
    return (async function *(){
      yield {type:'start'};
      if(mode==='fail')yield {type:'error',message:'synthetic failure'};
      else {yield {type:'delta',delta:report};yield {type:'done',text:report};}
    })();
  }});
  const binding={provider,providerId:provider.describe().id,accountRef:'synthetic/account',modelId:model,effort:'configured-effort',scope:'synthetic/drawing'};
  const old={mainApi:'openai',getChatCompletionModel:()=>model,generateRawData:async r=>{legacy.push(r);return {text:report}},extractMessageFromData:r=>r.text};
  return {legacy,requests,old,next:{...old,courtyardDrawingBinding:()=>binding},binding};
}
test('P-09 one frozen model binding: existing prompt writer and independent provider receive identical ordered role/text/image inputs, no second or weaker provider',async()=>{
  const {old,next,legacy,requests}=fixture();
  const args={engine:'anima-aesthetic',aspect:'832×1216',description:'玻璃瓶旁的一只银色萤火虫，请保留深紫色调',activeLoras:[{name:'fixture.safetensors',strength:.75}],referenceImages:[img]};
  const a=await writeDrawingPrompt(old,args),b=await writeDrawingPrompt(next,args);
  assert.equal(a.text,mockText);assert.equal(b.text,mockText);assert.equal(a.imageCount,1);assert.equal(b.imageCount,1);assert.equal(a.model,b.model);assert.equal(a.model,model);
  assert.equal(requests.length,legacy.length);assert.ok(requests.length>=1);
  for (let i=0;i<requests.length;i++){
    assert.equal(requests[i].effort,'configured-effort');assert.equal(requests[i].modelId,model);assert.equal(requests[i].accountRef,'synthetic/account');
    assert.deepEqual(requests[i].messages,[{role:'system',content:legacy[i].systemPrompt},...legacy[i].prompt]);assert.deepEqual(requests[i].toolPermissions,[]);
  }
  const p=[{role:'user',content:[{type:'image_url',image_url:{url:img,detail:'high'}},{type:'text',text:'Keep ordered parts'}]}];
  assert.equal(await completeDrawing(next,{systemPrompt:'same',prompt:p}),report);
  assert.equal(requests.at(-1).images.length,1);assert.deepEqual(requests.at(-1).messages[1],p[0]);
});
test('P-09 failing or mismatched binding never makes a hidden second request',async()=>{
  const {next,binding,legacy,requests}=fixture('fail');
  await assert.rejects(completeDrawing(next,{systemPrompt:'fixture',prompt:[{role:'user',content:'fixture'}]}),/synthetic failure/);
  assert.equal(legacy.length,0);assert.equal(requests.length,1);
  binding.modelId='not-selected';
  await assert.rejects(completeDrawing(next,{systemPrompt:'fixture',prompt:[]}),/不一致/);
  assert.equal(requests.length,1);assert.equal(legacy.length,0);
});


import {createDrawingSession,drawingRequest} from '../../../extensions/courtyard-workspace/drawing-model.js';
test('P-09 existing AGY 6.2 Sol selection and candidate preserve complete effort, roles, local image bytes and requested graph; weaker binding is rejected before generation',async t=>{
 const id='gpt-6.2-sol-max',legacy=[];t.mock.method(globalThis,'fetch',async(input,opts)=>{assert.equal(new URL(input).pathname,'/api/agy/drawing');legacy.push(JSON.parse(opts.body));return Response.json({text:report})});
 const {next,binding,requests}=fixture();binding.modelId=id;binding.effort='max';const ctx={...next,extensionSettings:{courtyardWorkspace:{agyModel:id}}};
 const plain={...ctx,courtyardDrawingBinding:undefined},args={engine:'anima-aesthetic',description:'一枚玻璃萤火虫',aspect:'832×1216',referenceImages:[img]};
 const a=await writeDrawingPrompt(plain,args),b=await writeDrawingPrompt(ctx,args);assert.equal(legacy.length,1);assert.equal(requests.length,1);assert.equal(a.model,id);assert.equal(a.text,b.text);
 const r=requests[0];assert.equal(r.modelId,id);assert.equal(r.effort,'max');assert.equal(r.images[0].url,img);assert.deepEqual(legacy[0],drawingRequest(id,r.messages[0].content,r.messages.slice(1)));
 binding.effort='low';await assert.rejects(writeDrawingPrompt(ctx,args),/档位/);assert.equal(requests.length,1);assert.equal(legacy.length,1);
});
test('P-09 one multi-round session admits account and credential generation only once; rotation never switches identity between search and final draft',async()=>{
 const {next,binding}=fixture();let rev=1,admitted=0,generated=0;
 binding.provider=createChatProvider({id:binding.providerId,generate(){throw Error('unbound call not permitted')},admit:async()=>{
   const captured=rev;admitted++;return {assertCurrent(){if(captured!==rev)throw Error('fixture credential rotated')},generate:async function*(){generated++;yield {type:'done',text:'fixture complete'}}};
 }});
 const s=createDrawingSession(next);const opts={session:s,systemPrompt:'fixture',prompt:[{role:'user',content:'fixture'}]};
 assert.equal(await completeDrawing(next,opts),'fixture complete');assert.equal(await completeDrawing(next,opts),'fixture complete');rev++;
 await assert.rejects(completeDrawing(next,opts),/credential rotated/);assert.equal(admitted,1);assert.equal(generated,2);
});
