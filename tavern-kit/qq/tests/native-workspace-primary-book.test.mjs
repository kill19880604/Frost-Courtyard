import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {createFixture,startFixture} from './native-workspace-fixture.mjs';import {importCard,exportCard,editCardPrimaryWorld,primaryWorldBindings} from '../../characters/card.mjs';
test('primary role worldbook: nested byte patch does not overwrite ext unknowns/large numbers',()=>{
 const raw='{"spec":"chara_card_v3","spec_version":"3.0","data":{"name":"role","extensions":{"deepUnknown":{"n":9007199254740993},"world":"old"}},"extensions":{"world":"old","outside":77}}';
 const base=importCard(Buffer.from(raw),{format:'json'}),changed=exportCard(editCardPrimaryWorld(base,'new')).toString('utf8');
 assert.equal(changed,raw.replaceAll('"world":"old"','"world":"new"'));assert.equal(primaryWorldBindings(importCard(changed,{format:'json'})).primary,'new');
});
test('managed Web primary choice, stale CAS, aux/other cards/world files intact, restart',async t=>{
 const f=createFixture({write:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 async function login(){const h={Origin:s.origin,'Content-Type':'application/json'},raw=(n,b={})=>fetch(s.origin+'/native-api/'+n,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b})});
 const first=await raw('session',{ticket:s.ticket});h.Cookie=first.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await first.json()).proof;
 const get=async(n,b)=>{const r=await raw(n,b),v=await r.json();assert.equal(r.status,200,JSON.stringify(v));return v.data;};await get('bootstrap');return {get,raw};}
 s=await startFixture(f);let{get,raw}=await login(),roleId='actor-a.png';const original=f.snapshot(),aux=await get('role-aux',{roleId});const a=await get('role-primary-read',{roleId});assert.equal(a.primary,'A 世界书');assert.ok(a.names.includes('Lore'));
 const saved=await get('role-primary-save',{roleId,revision:a.revision,name:'Lore'});assert.equal(saved.primary,'Lore');assert.equal((await get('role',{roleId})).worldbook,'Lore');
 assert.equal((await raw('role-primary-save',{roleId,revision:a.revision,name:''})).status,409);assert.equal((await raw('role-primary-save',{roleId,revision:saved.revision,name:'不存在'})).status,422);
 const detached=await get('role-primary-save',{roleId,revision:saved.revision,name:''});assert.equal(detached.primary,'');assert.equal((await get('role-aux',{roleId})).revision,aux.revision);
 assert.equal((await get('role',{roleId:'actor-b.png'})).worldbook,'');const now=f.snapshot();for(const i of ['2','3','4','5','6','7','8','9','10'])assert.equal(now[i],original[i]);
 await s.stop();s=await startFixture(f);({get,raw}=await login());assert.equal((await get('role-primary-read',{roleId})).primary,'');
});
test('managed Web creates an original new world book with old advanced entry rules, binds same-name role only, and reopens',async t=>{
 const f=createFixture({write:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 async function login(){const h={Origin:s.origin,'Content-Type':'application/json'},raw=(n,b={})=>fetch(s.origin+'/native-api/'+n,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b})});const first=await raw('session',{ticket:s.ticket});h.Cookie=first.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await first.json()).proof;const get=async(n,b)=>{const r=await raw(n,b),v=await r.json();assert.equal(r.status,200,JSON.stringify(v));return v.data;};await get('bootstrap');return {get,raw};}
 s=await startFixture(f);let {get,raw}=await login();const baseline=f.snapshot(),name='原位新独立书',roleId='actor-b.png';
 const fresh=await get('world-create',{name});assert.equal(fresh.name,name);assert.equal(fresh.nextId,0);assert.equal((await raw('world-create',{name})).status,409);assert.equal((await raw('world-create',{name:'../other'})).status,400);assert.deepEqual(f.snapshot(),baseline);
 const entry={content:'实际触发标记',comment:'新条目',key:['主'],keysecondary:['甲','乙'],selective:true,selectiveLogic:3,position:4,depth:2,role:1,probability:75,excludeRecursion:true,sticky:3};
 const saved=await get('world-save',{name,revision:fresh.revision,action:'create',id:0,patch:entry});assert.equal(saved.entries[0].advancedValues.selectiveLogic,3);assert.equal(saved.entries[0].advancedValues.position,4);assert.equal(saved.entries[0].advancedValues.depth,2);assert.equal((await raw('world-save',{name,revision:fresh.revision,action:'edit',id:0,patch:{constant:true}})).status,409);
 const originalBook=await get('role-primary-read',{roleId});await get('role-primary-save',{roleId,revision:originalBook.revision,name});assert.equal((await get('role',{roleId})).worldbook,name);assert.equal((await get('role',{roleId:'actor-a.png'})).worldbook,'A 世界书');
 const now=f.snapshot();for(const k of Object.keys(baseline))if(k!=='2')assert.equal(now[k],baseline[k],k);
 const worldFile=path.join(f.worlds,name+'.json'),stored=fs.readFileSync(worldFile);await s.stop();s=await startFixture(f);({get,raw}=await login());assert.equal((await get('world-read',{name})).revision,saved.revision);assert.equal((await get('role-primary-read',{roleId})).primary,name);assert.deepEqual(fs.readFileSync(worldFile),stored);assert.equal(s.providerRequests.length,0);
});

