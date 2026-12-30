import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {createNativeDrawingArchive} from '../../native-workspace/native-drawing-archive.mjs';
import {createCharacterArchive} from '../../drawing/characters.mjs';
const archivePath=f=>path.join(f.storage,'Data','Settings','Bridge','drawing-characters.json');
const a={id:'fixture-actor-a',name:'银辉',englishName:'Silver Light',japaneseName:'銀光',work:'合成作品甲',booruTag:'silver_light',slots:{identity:'年轻女性',hairEyes:'合成银发紫眼',upper:'白色外衣',lower:'长裙',legsShoes:'短靴',accessories:'银质发夹',unknownSlot:'原槽保留'},worldHint:'合成舞台',sources:[{title:'合成来源',url:'https://example.invalid/source',opaque:'来源未知保留'}],updatedAt:1,opaque:{keep:123}};
const b={id:'fixture-actor-b',name:'龙',englishName:'',work:'合成银河',booruTag:'fixture_dragon',slots:{identity:'异域龙'},updatedAt:2,unknown:'另条保留'};
const legacy={version:1,characters:[a,b],opaqueTop:{exact:'保留原顶层'}};
const write=(f,v)=>fs.writeFileSync(f,JSON.stringify(v,null,2));
test('native archive old schema/matching, pins first, explicit CAS editor/undo with unknown data, live other instance, no legacy writes',t=>{
 const f=createFixture({write:true});t.after(f.cleanup);const file=archivePath(f);write(file,legacy);const bytes=fs.readFileSync(file),service=createNativeDrawingArchive({storageRoot:f.storage}),other=createNativeDrawingArchive({storageRoot:f.storage}),call=service.handle;
 const first=call('tools-drawing-archive-list');assert.deepEqual(fs.readFileSync(file),bytes);assert.equal(first.characters.length,2);assert.equal(first.characters[1].slots.hairEyes,a.slots.hairEyes);assert.equal(Object.hasOwn(first.characters[1],'opaque'),false);assert.equal(Object.hasOwn(first.characters[1].slots,'unknownSlot'),false);
 assert.deepEqual(service.resolve(null,'x'.repeat(200)+' 銀光画面').archiveCharacters.map(r=>r.id),[a.id]);assert.deepEqual(service.resolve(null,'合成银河：龙').archiveCharacters.map(r=>r.id),[b.id]);
 const held=service.resolve({revision:first.revision,ids:[b.id]},'Silver Light');assert.deepEqual(held.archiveCharacters.map(r=>r.id),[b.id,a.id]);
 assert.throws(()=>call('tools-drawing-archive-save',{revision:first.revision,mode:'create',character:{name:'重复标签',booruTag:a.booruTag}}),e=>e.status===409);assert.deepEqual(fs.readFileSync(file),bytes);
 assert.throws(()=>service.archive.upsert({name:'不应隐式写'}),e=>e.status===409);assert.throws(()=>service.archive.remove(a.id),e=>e.status===409);
 const edited=call('tools-drawing-archive-save',{revision:first.revision,mode:'edit',character:{id:a.id,name:'银辉',englishName:'',slots:{hairEyes:'合成改色'}}});
 assert.equal(edited.result.englishName,'');assert.equal(other.archive.list()[0].slots.hairEyes,'合成改色');assert.throws(held.assertCurrent,e=>e.status===409);
 const after=JSON.parse(fs.readFileSync(file));assert.deepEqual(after.opaqueTop,legacy.opaqueTop);assert.deepEqual(after.characters.find(x=>x.id===b.id),b);const actualA=after.characters.find(x=>x.id===a.id);assert.deepEqual(actualA.opaque,a.opaque);assert.equal(actualA.slots.unknownSlot,a.slots.unknownSlot);assert.deepEqual(actualA.sources,a.sources);
 const editedRaw=fs.readFileSync(file);assert.throws(()=>other.handle('tools-drawing-archive-save',{revision:first.revision,mode:'edit',character:{id:a.id,name:'过期覆盖'}}),e=>e.status===409);assert.deepEqual(fs.readFileSync(file),editedRaw);
 assert.throws(()=>call('tools-drawing-archive-delete',{revision:edited.revision,id:a.id,confirmed:false}),e=>e.status===400);
 const del=call('tools-drawing-archive-delete',{revision:edited.revision,id:a.id,confirmed:true});assert.equal(del.result.removed,1);assert.equal(other.archive.list().length,1);
 assert.throws(()=>other.handle('tools-drawing-archive-undo',{revision:del.revision,undoToken:del.undoToken,confirmed:true}),e=>e.status===409);
 const undo=call('tools-drawing-archive-undo',{revision:del.revision,undoToken:del.undoToken,confirmed:true});assert.deepEqual(JSON.parse(fs.readFileSync(file)).characters.find(r=>r.id===a.id),actualA);assert.equal(undo.result.slots.hairEyes,'合成改色');
 assert.throws(()=>call('tools-drawing-archive-undo',{revision:undo.revision,undoToken:del.undoToken,confirmed:true}),e=>e.status===409);
 assert.deepEqual(service.resolve({revision:undo.revision,ids:[a.id]},'').archiveCharacters.map(r=>r.id),[a.id]);
});
test('managed missing/corrupt/changed link never creates, backs up, reads unrelated or writes on inspection; legacy mode still uses old upsert on own fixture',t=>{
 const f=createFixture({write:true});t.after(f.cleanup);const file=archivePath(f),dir=path.dirname(file),service=createNativeDrawingArchive({storageRoot:f.storage});
 assert.equal(service.archive.list().length,0);assert.equal(fs.existsSync(file),false);const first=service.archive.read();
 const added=service.handle('tools-drawing-archive-save',{revision:first.revision,mode:'create',character:{name:'首次原位',slots:{identity:'合成'}}});assert.equal(added.result.name,'首次原位');assert.equal(fs.existsSync(file),true);
 fs.writeFileSync(file,'{corrupt synthetic');const original=fs.readFileSync(file),names=fs.readdirSync(dir);
 assert.throws(()=>service.archive.list(),e=>e.status===422);assert.throws(()=>service.archive.matchText('合成'),e=>e.status===422);assert.throws(()=>service.handle('tools-drawing-archive-save',{revision:added.revision,mode:'create',character:{name:'禁止覆盖'}}),e=>e.status===422);assert.deepEqual(fs.readdirSync(dir),names);assert.deepEqual(fs.readFileSync(file),original);
 const elsewhere=path.join(f.base,'other-archive.json');write(elsewhere,legacy);assert.throws(()=>createNativeDrawingArchive({storageRoot:f.storage,charactersFile:elsewhere}),e=>e.status===403);
 const held=path.join(dir,'own-archive-test-only.json');fs.renameSync(file,held);let linked=false;try{fs.linkSync(elsewhere,file);linked=true;assert.throws(()=>service.archive.read(),e=>e.status===403);assert.deepEqual(JSON.parse(fs.readFileSync(elsewhere)),legacy);}finally{if(linked)fs.unlinkSync(file);fs.renameSync(held,file);}
 assert.deepEqual(fs.readFileSync(file),original);const oldFile=path.join(f.base,'legacy-test-only.json'),old=createCharacterArchive({file:oldFile});const row=old.upsert({name:'原非受管合成'});assert.equal(old.matchText('原非受管合成')[0].id,row.id);assert.deepEqual(old.remove(row.id),{removed:1});
});
async function session(s){const req=(route,b={},auth={})=>fetch(s.origin+'/native-api/'+route,{method:'POST',headers:{'Content-Type':'application/json',Origin:s.origin,...auth},body:JSON.stringify({version:1,account:'default-user',...b})});const r=await req('session',{ticket:s.ticket}),auth={Cookie:r.headers.get('set-cookie').split(';')[0],'X-Frost-Native-Session':(await r.json()).proof};return (route,b={})=>req(route,b,auth);}
async function ok(call,route,b={}){const r=await call(route,b),data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data.data;}
test('actual authenticated native HTTP custom archive explicit CRUD/match and restart; no other original files or model calls',async t=>{
 const f=createFixture({write:true});let s;t.after(async()=>{await s?.stop();f.cleanup();});const file=archivePath(f),before=f.snapshot();s=await startFixture(f);const call=await session(s);await ok(call,'bootstrap');const original=await ok(call,'tools-drawing-archive-list');assert.deepEqual(original.characters,[]);assert.equal(fs.existsSync(file),false);assert.deepEqual(f.snapshot(),before);
 const created=await ok(call,'tools-drawing-archive-save',{revision:original.revision,mode:'create',character:{name:'合成银辉',englishName:'Synthetic Light',slots:{hairEyes:'合成紫眼',upper:'白衣'}}});
 const match=await ok(call,'tools-drawing-archive-match',{revision:created.revision,text:'画面包含 Synthetic Light',ids:[]});assert.equal(match.characters[0].id,created.result.id);assert.equal(match.characters[0].slots.hairEyes,'合成紫眼');
 const denied=await call('tools-drawing-archive-save',{revision:original.revision,mode:'edit',character:{id:created.result.id,name:'过期'}});assert.equal(denied.status,409);await s.stop();s=await startFixture(f);const next=await session(s);await ok(next,'bootstrap');const read=await ok(next,'tools-drawing-archive-list');assert.deepEqual(read.characters,[created.result]);const saved=fs.readFileSync(file);assert.equal(read.revision,created.revision);assert.deepEqual(fs.readFileSync(file),saved);assert.deepEqual(f.snapshot(),before);assert.equal(s.providerRequests.length,0);
});
