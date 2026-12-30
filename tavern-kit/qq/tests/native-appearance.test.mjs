import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {createNativeSettings} from '../../native-workspace/native-settings.mjs';

async function session(s){const req=(route,body={},auth={})=>fetch(s.origin+'/native-api/'+route,{method:'POST',headers:{'Content-Type':'application/json',Origin:s.origin,...auth},body:JSON.stringify({version:1,account:'default-user',...body})});const r=await req('session',{ticket:s.ticket});assert.equal(r.status,200);const auth={Cookie:r.headers.get('set-cookie').split(';')[0],'X-Frost-Native-Session':(await r.json()).proof};return (route,b={})=>req(route,b,auth);}
async function read(call,route,body={}){const r=await call(route,body),data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data.data;}
const defaults={chat_width:50,font_scale:1,blur_strength:10,shadow_width:2,fast_ui_mode:false,reduced_motion:false};
test('actual native HTTP settings CAS stores only old power_user appearance fields, legacy reads, stale/invalid rejected, all other original fixture files unchanged, restart',async t=>{
 const f=createFixture({write:true}),file=path.join(f.web,'settings.json');let s;t.after(async()=>{await s?.stop();f.cleanup();});
 const original=JSON.parse(fs.readFileSync(file));original.power_user.opaqueLegacyStyle={text:'fixture: keep original style data'};original.power_user.chat_width=63;original.power_user.font_scale=1.15;original.power_user.fast_ui_mode=true;original.opaqueTop={x:1};fs.writeFileSync(file,JSON.stringify(original));
 const others=()=>f.files.filter(x=>x!==file).map(p=>fs.readFileSync(p));const originalOther=others();s=await startFixture(f);
 const call=await session(s);await read(call,'bootstrap');const first=await read(call,'settings-read');
 assert.deepEqual(first.appearance,{...defaults,chat_width:63,font_scale:1.15,fast_ui_mode:true});const unchanged=fs.readFileSync(file);
 for(const patch of [{chat_width:24},{chat_width:50.5},{font_scale:1.001},{blur_strength:Infinity},{shadow_width:6},{fast_ui_mode:'false'},{reduced_motion:0},{unrelated:true},{__proto__:null}]){
  const r=await call('settings-save',{revision:first.revision,section:'format',patch:{appearance:patch}});assert.equal(r.status,400);assert.deepEqual(fs.readFileSync(file),unchanged);
 }
 const change={chat_width:35,font_scale:1.35,blur_strength:22,shadow_width:4,fast_ui_mode:false,reduced_motion:true};
 const saved=await read(call,'settings-save',{revision:first.revision,section:'format',patch:{appearance:change}});assert.deepEqual(saved.appearance,change);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),{...original,power_user:{...original.power_user,...change}});assert.deepEqual(others(),originalOther);
 const after=fs.readFileSync(file);assert.equal((await call('settings-save',{revision:first.revision,section:'format',patch:{appearance:{chat_width:88}}})).status,409);assert.deepEqual(fs.readFileSync(file),after);
 await s.stop();s=await startFixture(f);const fresh=await session(s);const boot=await read(fresh,'bootstrap');assert.deepEqual(boot.appearance,change);assert.equal((await read(fresh,'settings-read')).revision,saved.revision);assert.deepEqual(others(),originalOther);assert.equal(s.providerRequests.length,0);
});
test('empty defaults are native visual defaults and appearance-only merge does not create other settings structures; malformed old settings stay byte intact',t=>{
 const f=createFixture({write:true}),file=path.join(f.web,'settings.json');t.after(()=>f.cleanup());const api=createNativeSettings({settingsFile:()=>file}),data={username:'Fixture',unknown:{keep:1}};fs.writeFileSync(file,JSON.stringify(data));
 const first=api('settings-read');assert.deepEqual(first.appearance,defaults);
 const next=api('settings-save',{revision:first.revision,section:'format',patch:{appearance:{font_scale:.83}}});assert.deepEqual(JSON.parse(fs.readFileSync(file)),{...data,power_user:{font_scale:.83}});assert.equal(next.appearance.font_scale,.83);
 fs.writeFileSync(file,JSON.stringify({...data,power_user:'opaque original'}));const before=fs.readFileSync(file),old=api('settings-read');assert.throws(()=>api('settings-save',{revision:old.revision,section:'format',patch:{appearance:{shadow_width:3}}}),{status:422});assert.deepEqual(fs.readFileSync(file),before);
});
