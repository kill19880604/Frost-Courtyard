import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
async function session(s){
 const base={version:1,account:'default-user'},headers={'Content-Type':'application/json',Origin:s.origin};
 const post=(route,b={},auth={})=>fetch(s.origin+'/native-api/'+route,{method:'POST',headers:{...headers,...auth},body:JSON.stringify({...base,...b})});
 const r=await post('session',{ticket:s.ticket});assert.equal(r.status,200);const auth={Cookie:r.headers.get('set-cookie').split(';')[0],'X-Frost-Native-Session':(await r.json()).proof};
 return {post:(name,b={})=>post(name,b,auth),async data(name,b={},status=200){const response=await post(name,b,auth),value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value.data??value;}};
}
test('actual native first-run saves in existing profile, gates business before readiness, rejects stale and reopens durable exact state',async t=>{
 const f=createFixture({write:true,firstRun:true});let service;t.after(async()=>{try{await service?.stop()}finally{f.cleanup()}});
 const file=path.join(f.web,'settings.json'),old=JSON.parse(fs.readFileSync(file,'utf8')),all=f.snapshot();service=await startFixture(f);const a=await session(service);
 assert.equal((await a.post('first-run-save',{name:'不应写入'})).status,409);
 const first=(await a.data('bootstrap')).onboarding;assert.equal(first.locked,false);assert.equal(first.initialName,'');assert.equal(first.languages.length,18);
 assert.equal((await a.post('role',{roleId:'actor-a.png'})).status,409);assert.equal((await a.post('persona-list')).status,401);
 const initial={avatarId:first.avatarId,revision:first.revision,name:'',language:'ja-jp'};
 await a.data('first-run-save',initial,400);assert.deepEqual(f.snapshot(),all);
 const newer={...old,firstRunFixtureNewer:true};fs.writeFileSync(file,JSON.stringify(newer,null,2));
 await a.data('first-run-save',{...initial,name:'合成主人新'},409);
 const second=(await a.data('bootstrap')).onboarding;assert.notEqual(second.revision,first.revision);
 const req={...initial,revision:second.revision,name:' 合成主人新 '};
 assert.equal((await a.data('first-run-save',req)).state,'saved');
 const committed=fs.readFileSync(file);assert.equal((await a.data('first-run-save',{...req,name:'不要覆盖'})).state,'already-complete');assert.deepEqual(fs.readFileSync(file),committed);
 const resulting=JSON.parse(committed);assert.equal(resulting.firstRun,false);assert.equal(resulting.username,'合成主人新');
 assert.equal(resulting.power_user.personas['fixture.png'],'合成主人新');assert.deepEqual(resulting.power_user.persona_descriptions,old.power_user.persona_descriptions);
 assert.deepEqual(resulting.onboardingFixtureUnknown,{retained:true});assert.equal(resulting.firstRunFixtureNewer,true);assert.equal(resulting.extension_settings.courtyardWorkspace.nativeUiLanguage,'ja-jp');
 const p=await a.data('bootstrap');assert.equal(p.onboarding,undefined);assert.equal(p.language,'ja-jp');assert.equal(p.username,'合成主人新');assert.equal(p.readonly,false);
 assert.equal((await a.post('role',{roleId:'actor-a.png'})).status,200);
 await service.stop();service=await startFixture(f);const b=await session(service),again=await b.data('bootstrap');assert.equal(again.username,'合成主人新');assert.equal(again.language,'ja-jp');assert.equal(again.onboarding,undefined);
 assert.deepEqual(fs.readFileSync(file),committed);const after=f.snapshot();for(const k of Object.keys(all).slice(1))assert.equal(after[k],all[k],k);
});
test('an original already-bound first-run identity never renames the persona or changes other fields, and readonly still does not write',async t=>{
 const f=createFixture({write:true});let service;t.after(async()=>{try{await service?.stop()}finally{f.cleanup()}});
 const file=path.join(f.web,'settings.json'),data=JSON.parse(fs.readFileSync(file,'utf8'));data.firstRun=true;data.username='';data.power_user.persona_descriptions['fixture.png'].unknownField={sample:19};
 fs.writeFileSync(file,JSON.stringify(data,null,2));service=await startFixture(f);const a=await session(service),first=(await a.data('bootstrap')).onboarding;
 assert.equal(first.locked,true);assert.equal(first.initialName,'合成主人');
 const fixed={avatarId:first.avatarId,revision:first.revision,name:'不改原称呼',language:'zh-cn'};
 assert.equal((await a.data('first-run-save',fixed)).personaName,'合成主人');
 const next=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(next.username,'合成主人');assert.deepEqual(next.power_user,data.power_user);assert.equal(next.firstRun,false);
 assert.equal((await a.data('bootstrap')).username,'合成主人');
});
