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

