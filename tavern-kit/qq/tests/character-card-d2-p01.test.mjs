import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { read as legacyRead, write as legacyWrite } from '../../../SillyTavern/src/character-card-parser.js';
import { importCard, exportCard, editCardField, read, write } from '../../characters/card.mjs';

const sign=Buffer.from([137,80,78,71,13,10,26,10]);
function chunk(type,body){
 const b=Buffer.alloc(body.length+12);b.writeUInt32BE(body.length);b.write(type,4);body.copy(b,8);b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);return b;
}
const text=(keyword,value)=>chunk('tEXt',Buffer.from(keyword+'\0'+value,'latin1'));
const tagged=(key,value)=>text(key,Buffer.from(typeof value==='string'?value:JSON.stringify(value),'utf8').toString('base64'));
const pixels=Buffer.from([0,255,0,0,255,0,0,255,128]); // scanline filter, then two 8-bit RGBA pixels
function png(...meta){
 const head=Buffer.alloc(13);head.writeUInt32BE(2,0);head.writeUInt32BE(1,4);head[8]=8;head[9]=6;
 return Buffer.concat([sign,chunk('IHDR',head),text('Comment','independent non-card metadata'),chunk('iTXt',Buffer.from('Title\0\0\0\0\0霜庭 fixture','utf8')),chunk('vpAg',Buffer.from([1,2,99,128,255])),
 chunk('IDAT',deflateSync(pixels)),...meta,chunk('IEND',Buffer.alloc(0))]);
}
function inspect(b){
 let index=8;const a=[];
 while(index<b.length){
  const size=b.readUInt32BE(index),end=index+size+12,type=b.toString('ascii',index+4,index+8),body=b.subarray(index+8,end-4);
  assert.equal(crc32(b.subarray(index+4,end-4)),b.readUInt32BE(end-4));
  a.push({type,body,raw:b.subarray(index,end)});index=end;
 }
 assert.equal(index,b.length);return a;
}
const cardRows=(b)=>inspect(b).filter(c=>c.type==='tEXt').map(c=>{
 const separator=c.body.indexOf(0);return {key:c.body.toString('latin1',0,separator),payload:c.body.subarray(separator+1)};
}).filter(r=>/^(chara|ccv3)$/i.test(r.key)).map(r=>({key:r.key,raw:Buffer.from(r.payload.toString('ascii'),'base64').toString('utf8')}));
const untouchedChunks=b=>inspect(b).filter(c=>c.type!=='tEXt'||!c.body.toString('latin1').match(/^(chara|ccv3)\0/i)).map(c=>c.raw);
const data=(name,suffix)=>({name,description:'合成角色'+suffix,first_mes:'开场',alternate_greetings:['开场 '+suffix,'你好'],
  character_book:{name:'world '+suffix,extensions:{private_format:[0,{flag:true}]},entries:[{id:1,keys:['fixture'],content:'world '+suffix,extensions:{extra:{nested:[1,2]}}}]},
  extensions:{future_tag:{version:19,tree:[null,{opaque:'保留'+suffix}]}}});
const v2={spec:'chara_card_v2',spec_version:'2.0',data:data('old name','v2'),root_future:{v2:[1,2]}};
const v3={spec:'chara_card_v3',spec_version:'3.0',data:{...data('preferred name','v3'),assets:[{type:'icon',uri:'ccdefault:',name:'main'}],group_only_greetings:['group'],nickname:'little dragon'},root_future:{v3:true}};
const copy=x=>structuredClone(x);

test('P01 PNG: selected V3 wins over V2 in either order/case; untouched export is byte-identical and process reads same as legacy',()=>{
 const old=JSON.stringify(v2,null,2), current=JSON.stringify(v3,null,1);
 const a=png(tagged('ChArA',old),tagged('CcV3',current));const reverse=png(tagged('CcV3',current),tagged('ChArA',old));
 for(const b of [a,reverse]){
  const doc=importCard(b);assert.equal(doc.version,'v3');assert.equal(doc.card.data.name,'preferred name');
  assert.equal(read(b),current);assert.equal(read(b),legacyRead(b));assert.deepEqual(exportCard(doc),b);
  assert.deepEqual(exportCard(doc,{format:'json'}),Buffer.from(current));
 }
 const lone=png(tagged('chara',old));assert.equal(read(lone),old);assert.equal(read(lone),legacyRead(lone));assert.equal(importCard(lone).version,'v2');
});
test('P01 PNG: one editable field is changed in both supported records but all competing unknown fields, original image and non-card chunks stay intact',()=>{
 const original=png(tagged('Chara',v2),tagged('CCV3',v3));const saved=Buffer.from(original);
 const before=importCard(original),after=editCardField(before,'name','新角色');const changed=exportCard(after);
 assert.equal(before.card.data.name,'preferred name');assert.deepEqual(exportCard(before),saved);assert.deepEqual(original,saved);
 const expected=[copy(v2),copy(v3)];expected.forEach(r=>r.data.name='新角色');
 assert.deepEqual(cardRows(changed).map(r=>JSON.parse(r.raw)),expected);
 assert.deepEqual(cardRows(changed).map(r=>r.key),['Chara','CCV3']);
 assert.deepEqual(untouchedChunks(changed),untouchedChunks(original));
 assert.deepEqual(inflateSync(inspect(changed).find(c=>c.type==='IDAT').body),pixels);
 const again=importCard(changed);assert.equal(again.version,'v3');
 assert.deepEqual(again.card.data.alternate_greetings,v3.data.alternate_greetings);
 assert.deepEqual(again.card.data.character_book,v3.data.character_book);
});
test('P01 JSON V2/V3 preserve original UTF-8 bytes untouched, unknown extensions, nested lore, assets, alternate greetings; conversion needs original explicit pixels',()=>{
 for(const record of [v2,v3]){
   const raw=Buffer.from('\uFEFF'+JSON.stringify(record,null,4)+'\r\n');
   const doc=importCard(raw,{format:'json'});assert.deepEqual(exportCard(doc),raw);
   const edited=editCardField(doc,'description','只改描述');const e=copy(record);e.data.description='只改描述';
   assert.deepEqual(importCard(exportCard(edited),{format:'json'}).card,e);
   const image=png(), asPng=exportCard(edited,{format:'png',image});
   assert.deepEqual(importCard(asPng).card,e);
   assert.deepEqual(untouchedChunks(asPng),untouchedChunks(image));
   assert.throws(()=>exportCard(edited,{format:'png',image:asPng}),/already has card metadata/);
 }
});
test('P01 unknown raw JSON properties are not reserialized on a field edit, even large numeric IDs and duplicate unfamiliar labels',()=>{
 const raw='\uFEFF{ "spec":"chara_card_v3", "spec_version":"3.0", "data":{ "name":"old", "big-id":90071992547409939999, "foreign":1, "foreign":2, "nested":{"string":"} [ \\\" quoted"}} }\r\n';
 const doc=importCard(Buffer.from(raw),{format:'json'});const result=exportCard(editCardField(doc,'name','new')).toString('utf8');
 assert.equal(result,raw.replace('"old"','"new"'));
 const pic=png(tagged('ccv3',raw));assert.equal(read(exportCard(editCardField(importCard(pic),'name','new'))),result);
 const extended=editCardField(doc,'scenario','new field');assert.equal(extended.card.data.scenario,'new field');
 assert.match(exportCard(extended).toString('utf8'),/90071992547409939999/);
 const duplicate=importCard(raw.replace('"name":"old"','"name":"old","name":"other"'),{format:'json'});
 assert.throws(()=>editCardField(duplicate,'name','new'),{code:'UNSUPPORTED_CARD_VERSION'});
});
test('P01 invalid or unsupported metadata is never silently repaired or replaced; unknown JSON and V3+V2 competition remain read-only raw assets',()=>{
 const unknown={spec:'chara_card_v4',spec_version:'4.0',data:{name:'future',custom:[99]}};
 const future=png(tagged('chara',v2),tagged('ccv3',unknown));
 const doc=importCard(future);assert.equal(doc.version,'unknown');assert.equal(doc.editable,false);assert.deepEqual(exportCard(doc),future);
 assert.throws(()=>editCardField(doc,'name','not now'),{code:'UNSUPPORTED_CARD_VERSION'});
 assert.throws(()=>write(future,JSON.stringify(v2)),{code:'UNSUPPORTED_CARD_VERSION'});assert.equal(read(future),JSON.stringify(unknown));
 const raw=JSON.stringify(unknown), json=importCard(raw,{format:'json'});assert.deepEqual(exportCard(json),Buffer.from(raw));
 assert.throws(()=>editCardField(json,'name','no'),{code:'UNSUPPORTED_CARD_VERSION'});
 const known=png(tagged('chara',v2),tagged('ccv3',v3));
 const broken=Buffer.from(known); const p=broken.indexOf(Buffer.from('IDAT'));broken[p+4]^=1;
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fc-card-bad-'));
 try{
  const file=path.join(dir,'corrupt.png');fs.writeFileSync(file,broken);
  assert.throws(()=>write(fs.readFileSync(file),JSON.stringify(v2)),/CRC/);
  assert.throws(()=>importCard(fs.readFileSync(file)),/CRC/);assert.deepEqual(fs.readFileSync(file),broken);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
 assert.throws(()=>importCard(known.subarray(0,known.length-1)),/Incomplete/);
 assert.throws(()=>importCard(png(tagged('chara',v2),tagged('ccv3','{incomplete'))),/Invalid character JSON/);
 const dup=png(tagged('chara',v2),tagged('ccv3',v3),tagged('CCV3',unknown));
 const ambiguous=importCard(dup);assert.equal(read(dup),JSON.stringify(v3));assert.equal(ambiguous.editable,false);assert.deepEqual(exportCard(ambiguous),dup);
 assert.throws(()=>write(dup,JSON.stringify(v2)),{code:'UNSUPPORTED_CARD_VERSION'});
});
test('P01 bridge compatibility: existing valid ST raw read/write byte-for-byte including the legacy generated ccv3 lane and unrelated PNG metadata',()=>{
 for(const picture of [png(),png(tagged('CHARA',v2)),png(tagged('chara',v2),tagged('CcV3',v3))]){
  for(const json of [JSON.stringify(v2,null,2),JSON.stringify(v3),JSON.stringify({name:'flat historical record',description:'legacy'})]){
   const expected=legacyWrite(picture,json),actual=write(picture,json);
   assert.deepEqual(actual,expected);assert.equal(read(actual),legacyRead(expected));
   assert.equal(cardRows(actual)[0].raw,json);assert.deepEqual(untouchedChunks(actual),untouchedChunks(picture));
   assert.deepEqual(write(actual,json),actual);
  }
 }
});
test('P01 native module runs in a clean child folder with only Node builtins, no SillyTavern tree or node_modules',()=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'fc-card-native-'));
 try{
  fs.copyFileSync(fileURLToPath(new URL('../../characters/card.mjs',import.meta.url)),path.join(d,'card.mjs'));
  fs.writeFileSync(path.join(d,'input.png'),png(tagged('chara',v2),tagged('ccv3',v3)));
  fs.writeFileSync(path.join(d,'check.mjs'),`import fs from 'node:fs';import assert from 'node:assert/strict';import { importCard,editCardField,exportCard,read } from './card.mjs';const doc=importCard(fs.readFileSync('input.png'));assert.equal(doc.version,'v3');const saved=exportCard(editCardField(doc,'name','child'));assert.equal(JSON.parse(read(saved)).data.name,'child');assert.equal(JSON.parse(read(saved)).data.character_book.entries[0].id,1);console.log('independent PNG and card JSON OK');`);
  const child=spawnSync(process.execPath,['check.mjs'],{cwd:d,encoding:'utf8',timeout:15000});
  assert.equal(child.status,0,child.stderr);assert.match(child.stdout,/independent PNG and card JSON OK/);
 }finally{fs.rmSync(d,{recursive:true,force:true});}
});
