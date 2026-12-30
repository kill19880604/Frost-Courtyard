import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import os from 'node:os';import fs from 'node:fs';import {createHash} from 'node:crypto';
import {createNativeMediaLibrary} from '../../native-workspace/media-library.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
test('only listed Web media from the published Libraries; filters/refetch, actual bytes, stale protection and unrelated original files unchanged',async t=>{
 const s=fs.mkdtempSync(path.join(os.tmpdir(),'frost-native-library-'));t.after(()=>{assert.equal(path.dirname(s),os.tmpdir());fs.rmSync(s,{recursive:true,force:true});});
 const web=path.join(s,'Data','Settings','Web','default-user'),index=path.join(s,'Data','Settings','Bridge','workspace.json'),dirs={images:path.join(s,'Library','Images','Web'),files:path.join(s,'Library','Audio','Web')};fs.mkdirSync(path.dirname(index),{recursive:true});fs.mkdirSync(path.join(web,'user'),{recursive:true});
 for(const [k,v] of Object.entries(dirs)){fs.mkdirSync(v,{recursive:true});fs.symlinkSync(v,path.join(web,'user',k),'junction');}
 const get=()=>createNativeMediaLibrary({managed:true,managedProfile:'synthetic',storageRoot:s,webDataDir:web,workspaceFile:index});assert.equal((await get().list()).total,0);
 const png=Buffer.from('89504e470d0a1a0a00000000','hex'),wav=Buffer.from('RIFF....WAVEfmt sample-sized QA-only file');fs.writeFileSync(path.join(dirs.images,'合成封面.png'),png);fs.writeFileSync(path.join(dirs.files,'试听.wav'),wav);
 const rows=[{channel:'web',type:'image',url:'/user/images/'+encodeURIComponent('合成封面.png'),title:'刚确认的封面',tags:['霜色'],created:2},{channel:'web',type:'audio',url:'/user/files/试听.wav',title:'样音',created:3},{channel:'qq',type:'image',url:'/user/images/另一账号.png',title:'QQ Private Test'},{channel:'web',type:'image',url:'/user/images/stale.png',origin:{diagnostic:true}}];
 const original=JSON.stringify({media:rows,memories:{synthetic:'fixture memory never exposed'}});fs.writeFileSync(index,original);
 const lib=get(),a=await lib.list();assert.equal(a.total,2);assert.deepEqual(a.items.map(i=>i.type),['audio','image']);assert.equal(a.revision,sha(original));assert.ok(!JSON.stringify(a).includes('fixture memory'));assert.ok(!JSON.stringify(a).includes('QQ Private'));assert.ok(!JSON.stringify(a).includes('/user/'));
 const b=await lib.list({q:'霜色',type:'image'});assert.equal(b.total,1);const im=await lib.bytes({id:b.items[0].id,revision:b.revision});assert.deepEqual(im.bytes,png);assert.equal(im.mime,'image/png');
 const au=await lib.bytes({id:a.items[0].id,revision:a.revision});assert.deepEqual(au.bytes,wav);assert.equal(au.mime,'audio/wav');assert.equal(fs.readFileSync(index,'utf8'),original);
 fs.writeFileSync(index,original+' ');await assert.rejects(lib.bytes({id:a.items[0].id,revision:a.revision}),{status:409});const newer=await get().list();assert.deepEqual(newer.items.map(r=>r.id),a.items.map(r=>r.id));fs.writeFileSync(path.join(dirs.files,'试听.wav'),'not audio');await assert.rejects(lib.bytes({id:a.items[0].id,revision:newer.revision}),{status:415});
 fs.unlinkSync(path.join(dirs.images,'合成封面.png'));await assert.rejects(lib.bytes({id:b.items[0].id,revision:newer.revision}),{status:404});assert.equal(fs.readFileSync(index,'utf8'),original+' ');
});
