import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {createNativeConnections} from '../../adapters/native-connections.mjs';
test('native account can manage actual API settings and explicitly choose keys, no credential ever returned or external call on save',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const settingsFile=path.join(f.web,'settings.json'),secretsFile=path.join(f.web,'secrets.json'),initial=JSON.parse(fs.readFileSync(settingsFile));
 fs.writeFileSync(secretsFile,JSON.stringify({api_key_custom:'fixture-original-local-secret',unrelated:{preserve:'other-account-fixture'}}));
 async function login(){
  const h={Origin:s.origin,'Content-Type':'application/json'};const raw=(name,p={})=>fetch(s.origin+'/native-api/'+name,{method:'POST',headers:h,body:JSON.stringify({account:'default-user',version:1,...p})});
  assert.equal((await raw('connection-admin-read',{source:'custom'})).status,401);
  const a=await raw('session',{ticket:s.ticket});h.Cookie=a.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await a.json()).proof;
  const get=async(name,p)=>{const r=await raw(name,p),j=await r.json();assert.equal(r.status,200,JSON.stringify(j));assert.doesNotMatch(JSON.stringify(j),/fixture-(?:original|new|second)-local-secret/);return j.data;};
  await get('bootstrap');return{raw,get};
 }
 s=await startFixture(f);let {raw,get}=await login();const source='custom';let state=await get('connection-admin-read',{source});const initialRevision=state.revision;
 assert.equal(state.configured,true);assert.equal(state.keys.length,1);
 const invalid=await raw('connection-admin-update',{source,revision:state.revision,action:'set-url',url:'https://user:password@example.invalid/v1'});
 assert.equal(invalid.status,400);
 state=await get('connection-admin-update',{source,revision:state.revision,action:'set-url',url:'https://fixture.invalid/v1'});
 const key=state.keys[0].id;assert.notEqual(key,'fixture-original-local-secret');
 assert.equal((await raw('connection-admin-update',{source,revision:initialRevision,action:'add-key',value:'stale',label:'bad'})).status,409);
 state=await get('connection-admin-update',{source,revision:state.revision,action:'add-key',label:'fixture-new-local-secret',value:'fixture-new-local-secret'});
 assert.equal(state.keys.length,2);assert.equal(state.keys.at(-1).selected,true);assert.notEqual(state.keys.at(-1).label,'fixture-new-local-secret');
 const old=state.keys.find(x=>x.label==='原有连接密钥'),added=state.keys.find(x=>x.selected);
 state=await get('connection-admin-update',{source,revision:state.revision,action:'select-key',id:old.id});
 assert.equal(state.keys.find(x=>x.id===old.id).selected,true);
 assert.equal((await raw('connection-admin-update',{source,revision:state.revision,action:'remove-key',id:added.id,confirm:false})).status,400);
 state=await get('connection-admin-update',{source,revision:state.revision,action:'remove-key',id:added.id,confirm:true});assert.equal(state.keys.length,1);
 const actual=JSON.parse(fs.readFileSync(secretsFile));assert.equal(actual.api_key_custom[0].value,'fixture-original-local-secret');assert.equal(actual.api_key_custom[0].active,true);assert.deepEqual(actual.unrelated,{preserve:'other-account-fixture'});
 const current=JSON.parse(fs.readFileSync(settingsFile));assert.equal(current.oai_settings.custom_url,'https://fixture.invalid/v1');assert.equal(current.username,initial.username);assert.deepEqual(current.power_user,initial.power_user);
 // Existing native provider binding consumes the same account configuration without
 // reading another profile. No network is attempted in this metadata-only phase.
 const c=createNativeConnections({dataRoot:f.web,fetcher:()=>{throw Error('Unexpected provider call');}});
 const lease=c.allocate({scope:{channel:'web',accountId:'default-user',conversationId:'fixture',roleId:'actor-a.png',actorId:'actor-a.png'},source:'custom',modelId:'gpt-6.2-sol'});
 assert.equal(lease.providerId,'custom-native');lease.release();
 await s.stop();s=await startFixture(f);({raw,get}=await login());assert.deepEqual(await get('connection-admin-read',{source}),state);assert.equal(s.providerRequests.length,0);
});
