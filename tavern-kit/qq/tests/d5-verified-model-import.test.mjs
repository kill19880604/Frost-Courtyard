import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {createHash} from 'node:crypto';
import {createLoraCatalog,readSafetensorsHeader} from '../../drawing/loras.mjs';
import {copyModelResponse,modelObject,pinModelFile,permittedModelURL} from '../../drawing/model-transfer.mjs';
import {checkCurlReceipt} from '../../drawing/checked-os-curl.mjs';
import {validModelSystemTool} from '../../config/model-system-tool.mjs';
const digest=x=>createHash('sha256').update(x).digest('hex');
const u='https://modelscope.cn/models/owner/model/resolve/master/sub/fixture.safetensors';
function tmp(t){
  const anchor=fs.realpathSync.native(os.tmpdir()),p=fs.mkdtempSync(path.join(anchor,'frost-d5-fixture-'));
  t.after(()=>{const real=fs.realpathSync.native(p);if(path.dirname(real)!==anchor||!path.basename(real).startsWith('frost-d5-fixture-'))throw Error('test cleanup boundary changed');fs.rmSync(real,{recursive:true});});return p;
}
function file(header,b){const j=Buffer.from(JSON.stringify(header)),sz=Buffer.alloc(8);sz.writeBigUInt64LE(BigInt(j.length));return Buffer.concat([sz,j,b]);}
const tensor=bytes=>file({'net.blocks.0.cross_attn.fixture':{dtype:'U8',shape:[bytes.length],data_offsets:[0,bytes.length]}},Buffer.from(bytes));
test('data-only LoRA geometry matches every type, shape and byte; empty tensors do not borrow payload',t=>{
  const root=tmp(t),p=path.join(root,'shape.safetensors'),write=(h,n)=>fs.writeFileSync(p,file(h,Buffer.alloc(n)));
  const a={dtype:'F4',shape:[4],data_offsets:[0,2]}, b={dtype:'BF16',shape:[],data_offsets:[2,4]}, empty={dtype:'U8',shape:[0,5],data_offsets:[2,2]};
  write({b,a,empty},4);assert.ok(readSafetensorsHeader(p,{verifyData:true}));
  write({a:{...a,shape:[2]},b},4);assert.equal(readSafetensorsHeader(p,{verifyData:true}),null);
  write({a,b:{...b,data_offsets:[3,5]}},5);assert.equal(readSafetensorsHeader(p,{verifyData:true}),null);
  write({a,b},5);assert.equal(readSafetensorsHeader(p,{verifyData:true}),null);
});
test('a branch URL selects one pinned publisher object, not a mutable content URL; CDN and size policies survive redirects',()=>{
  const r=modelObject(u),sha=digest('synthetic'),commit='1'.repeat(40),f={Path:'sub/fixture.safetensors',Revision:commit,Size:'13',Type:'blob',Sha256:sha};
  assert.equal(new URL(r.index).searchParams.get('Root'),'sub');
  const pin=pinModelFile(r,{Data:{Files:[f]}},{expectedSha256:sha});assert.equal(pin.revision,commit);assert.equal(pin.bytes,13);assert.equal(new URL(pin.url).searchParams.get('Revision'),commit);
  assert.throws(()=>pinModelFile(r,{Data:{Files:[{...f,Size:0}]}}),/大小/);assert.throws(()=>pinModelFile(r,{Data:{Files:[f,f]}}),/唯一/);
  assert.throws(()=>pinModelFile(r,{Data:{Files:[f]}},{expectedSha256:'f'.repeat(64)}),/不一致/);
  assert.equal(permittedModelURL('https://cdn-lfs-cn-1.modelscope.cn/data-test').hostname,'cdn-lfs-cn-1.modelscope.cn');
  assert.throws(()=>permittedModelURL('https://other.example/test'),/直连/);
});
test('the actual Windows system publisher must match its separately approved bytes, size, signer, version and recorded review',()=>{
  const sha='a'.repeat(64),thumb='B'.repeat(40);
  const ok={state:'enabled',kind:'windows-inbox-curl-v1',knownFolder:'System',name:'curl.exe',version:'8.1.2',bytes:1024,sha256:sha,signerThumbprint:thumb,reviewSha256:'c'.repeat(64)};
  const observed={status:'Valid',type:'Catalog',subject:'CN=Microsoft Windows, O=Microsoft Corporation, C=US',thumbprint:thumb,bytes:1024,version:'8.1.2',sha256:sha};
  assert.ok(validModelSystemTool(ok));checkCurlReceipt(observed,ok);
  assert.equal(validModelSystemTool({...ok,path:'extra'}),false);assert.throws(()=>checkCurlReceipt({...observed,bytes:1025},ok),/收据/);
  assert.throws(()=>checkCurlReceipt({...observed,status:'Unknown'},ok),/发布者/);
});
test('offline ModelScope fixture: import, no-clobber, replacement, cancel and DB-write rollback leave only approved model bytes',async t=>{
  const p=tmp(t),store=path.join(p,'profile','drawing-loras.json');
  const first=tensor([1,2,3]),next=tensor([3,2,1]);let supply=first,expected=first,requested=0;
  const transfer=async(_url,part,{signal})=>{requested++;return copyModelResponse(Readable.from([supply]),part,{bytes:expected.length,sha256:digest(expected),signal});};
  const cat=createLoraCatalog({root:p,storeFile:store,transfer}),args={url:u,family:'anima',alias:'合成测试'};
  const a=await cat.importFromModelScope(args),actual=path.join(p,'ComfyUI_windows_portable','ComfyUI','models','loras','anima','fixture.safetensors');
  assert.equal(a.importReceipt.sha256,digest(first));assert.equal(a.key,'anima/fixture.safetensors');assert.deepEqual(fs.readFileSync(actual),first);
  await assert.rejects(cat.importFromModelScope(args),{statusCode:409});assert.equal(requested,1);
  supply=next;await assert.rejects(cat.importFromModelScope({...args,overwrite:true}),/不一致/);assert.deepEqual(fs.readFileSync(actual),first);
  expected=next;const b=await cat.importFromModelScope({...args,overwrite:true});assert.equal(b.importReceipt.sha256,digest(next));assert.deepEqual(fs.readFileSync(actual),next);
  await assert.rejects(cat.importFromModelScope({...args,overwrite:true},AbortSignal.abort()));assert.deepEqual(fs.readFileSync(actual),next);
  // Store a fixture directory where JSON would be written so Windows rejects metadata commit.
  const unwritable=path.join(p,'not-a-json-file');fs.mkdirSync(unwritable);
  const badStore=createLoraCatalog({root:p,storeFile:unwritable,transfer});expected=supply=first;
  await assert.rejects(badStore.importFromModelScope({...args,overwrite:true}));assert.deepEqual(fs.readFileSync(actual),next);
  assert.deepEqual(fs.readdirSync(path.dirname(actual)),['fixture.safetensors']);
});
test('a managed, isolated or missing voice package shows a generic name without reading any personal profile',async t=>{
  const saved=process.env.TAVERN_DATA_DIR;process.env.TAVERN_DATA_DIR=tmp(t);
  let mod;try{mod=await import('../../voice/profile.mjs');}finally{if(saved!==undefined)process.env.TAVERN_DATA_DIR=saved;else delete process.env.TAVERN_DATA_DIR;}
  let calls=0;const read=()=>{calls++;return '{"name":"合成旧音色"}';};
  assert.equal(mod.voiceName,'本机音色');
  for(const o of [{managed:true},{isolated:true}])assert.equal(mod.resolveVoiceDisplayName({...o,legacyDirectory:'fixture',read}),'本机音色');
  assert.equal(calls,0);assert.equal(mod.resolveVoiceDisplayName({legacyDirectory:'fixture',read}),'合成旧音色');assert.equal(calls,1);
});

