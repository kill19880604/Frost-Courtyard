import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import tiktoken from 'tiktoken';
import {createFrozenOpenAIBudget,resolveReviewedFrozenTokenizer,frozenPngImageCost,frozenImageCost} from '../../adapters/frozen-openai-budget.mjs';
const f=JSON.parse(fs.readFileSync(new URL('./fixtures/tokenizer-1.19/frozen-source.json',import.meta.url),'utf8'));
const expected={map:'2f45c665c8bd44a55fb42c1f479ce582665f3b7724eee7cf882e78f39ef83ff4',serverCount:'2c153dff416898429a6bd50cca1b4f69a090324147a0b8774f28ae4741839f4e',image:'319b6adcf83b392d43a5b914635dc97b0bd4ca70cdbdc61dd2fc5fc60c332a2c',clientCount:'7c5146c38fd313b9b9705e9104e05946edc064877a2396b4aac8c98d8a1ae655'};
for(const [key,hash] of Object.entries(expected))assert.equal(createHash('sha256').update(f.snippets[key]).digest('hex'),hash);
const legacyMap=new Function('TEXT_COMPLETION_MODELS',f.snippets.map.replace('export ','')+';return getTokenizerModel')([]);
const server=new Function('queryModel','req','getTiktokenTokenizer','model','console','let num_tokens=0;'+f.snippets.serverCount+';return num_tokens');
function oldCounter(model){
 const encoding=tiktoken.encoding_for_model(legacyMap(model));
 const cache={};
 const count=new Function('getTokenizerModel','getTokenCacheObject','getStringHash','jQuery',f.snippets.clientCount.replace('export ','')+';return countTokensOpenAIAsync')(()=>model,()=>cache,s=>s,{ajax:async({data})=>({token_count:server(model,{body:JSON.parse(data)},()=>encoding,legacyMap(model),{warn(){}})})});
 return {count,free:()=>encoding.free()};
}
const sample=[{role:'system',content:'冰原世界。下雨时回到霜庭。'},{role:'system',name:'example_assistant',content:'Hello, 主人。'},{role:'user',content:'能告诉我天气么？'}];
for(const model of ['gpt-6-astra-fixture','gpt-4o','gpt-3.5-turbo-0301'])test('actual locked tiktoken and frozen ST frontend/backend golden budget: '+model,async()=>{
 const p=createFrozenOpenAIBudget({providerModelId:model}),old=oldCounter(model);assert.equal(p.tokenizerModel,legacyMap(model));
 try{assert.equal(p.countTokens('世界书关键词：冰与雪',{modelId:model}),await old.count({content:'世界书关键词：冰与雪'},true));assert.equal(p.countExampleTokens(sample[1],{modelId:model}),await old.count(sample[1]));const totals=await Promise.all(sample.map(m=>old.count(m)));assert.equal(p.countMessageTokens(sample,{modelId:model}),totals.reduce((a,b)=>a+b,0));assert.equal(p.upstreamBillingVerified,false);}
 finally{p.dispose();old.free();}
});
test('image vision cost matches frozen Message method for low/auto/high and bounded synthetic sizes',async()=>{
 const old=new Function('Message','getImageSizeFromDataURL','return ({'+f.snippets.image+'}).getImageTokenCost')({tokensPerImage:85},async url=>{const b=Buffer.from(url.split(',')[1],'base64');return {width:b.readUInt32BE(16),height:b.readUInt32BE(20)};});
 for(const [w,h] of [[64,64],[512,512],[1024,768],[2048,1024]]){
  const b=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(b);b.write('IHDR',12);b.writeUInt32BE(w,16);b.writeUInt32BE(h,20);
  const url='data:image/png;base64,'+b.toString('base64');
  for(const detail of ['low','auto','high'])assert.equal(frozenPngImageCost(url,detail),await old(url,detail));
 }
});
test('unknown real model alias, changed model, or unsupported vision cannot silently select old character-count fallback',()=>{
 assert.equal(legacyMap('gpt-6.2-sol'),'gpt-3.5-turbo');assert.throws(()=>resolveReviewedFrozenTokenizer('gpt-6.2-sol'),/tokenizer/);assert.equal(resolveReviewedFrozenTokenizer('gpt-6.2-sol',{allowVersionedGptAlias:true}),legacyMap('gpt-6.2-sol'));
 const p=createFrozenOpenAIBudget({providerModelId:'gpt-4o'});try{assert.throws(()=>p.countTokens('fixture',{modelId:'different'}),/绑定/);assert.throws(()=>p.countMessageTokens([{role:'user',content:[{type:'image_url',image_url:{url:'https://example.invalid/image'}}]}],{modelId:'gpt-4o'}),/PNG/);}finally{p.dispose();}
});

test('real neutral JPEG/GIF/WebP measure by decoded dimensions, same frozen browser vision formula, never local filenames/remote URLs',async()=>{
 const old=new Function('Message','getImageSizeFromDataURL','return ({'+f.snippets.image+'}).getImageTokenCost')({tokensPerImage:85},async()=>({width:640,height:480}));
 for(const type of ['jpeg','gif','webp']){
  const b=fs.readFileSync(new URL('./fixtures/tokenizer-1.19/neutral-640x480.'+type,import.meta.url)),src='data:image/'+type+';base64,'+b.toString('base64');
  for(const quality of ['low','auto','high'])assert.equal(frozenImageCost(src,quality),await old(src,quality));
  assert.throws(()=>frozenImageCost(src.replace('image/'+type,'image/'+(type==='gif'?'jpeg':'gif'))));
 }assert.throws(()=>frozenImageCost('https://example.invalid/photo.jpg'));
});
