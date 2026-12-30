import {reserveFixturePort} from './test-loopback-ports.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createGateway} from '../../gateway/server.mjs';
test('synthetic B gateway does not open, seed, mutate or forward credentials; health works, provider and auth routes remain offline',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'frost-gateway-fixture-'));t.after(()=>{assert.equal(path.dirname(dir),os.tmpdir());fs.rmSync(dir,{recursive:true,force:true});});
 const cf=path.join(dir,'credentials.json'),invalid='NOT A CREDENTIAL FILE';fs.writeFileSync(cf,invalid);
 const original=globalThis.fetch;let remote=0,storeReads=0;const urlOf=x=>new URL(typeof x==='string'?x:x.url);t.mock.method(globalThis,'fetch',(...args)=>{if(urlOf(args[0]).hostname==='127.0.0.1')return original(...args);remote++;throw Error('no remote');});
 const trip=new Proxy({}, {get(){storeReads++;throw Error('injected live-capable objects must not be used in synthetic mode');}});
 for(const chosen of [undefined,trip]){const g=await createGateway({directory:dir,paths:{managed:true,managedProfile:'synthetic',accountDir:dir},store:chosen,quota:trip,port:await reserveFixturePort()});try{
  const base='http://127.0.0.1:'+g.server.address().port;const health=await(await fetch(base+'/health')).json();assert.equal(health.authenticated,false);assert.equal(health.quota.localReferenceAvailable,false);const hdr={'x-admin-token':g.adminToken};
  const state=await(await fetch(base+'/admin/state',{headers:hdr})).json();assert.equal(state.authenticated,false);assert.deepEqual(state.profiles,[]);assert.equal((await fetch(base+'/admin/quota?refresh=1',{headers:hdr})).status,200);
  for(const [p,m] of [['/admin/login','POST'],['/admin/select','POST'],['/admin/logout','POST'],['/admin/test','POST'],['/admin/models','POST'],['/auth/callback','GET'],['/v1/models','GET'],['/v1/chat/completions','POST']]){const r=await fetch(base+p,{method:m,headers:hdr});assert.equal(r.status,503,p);assert.equal((await r.json()).error.code,'synthetic_provider_offline');}
 }finally{g.server.closeAllConnections();await new Promise(r=>g.server.close(r));}}
 assert.equal(fs.readFileSync(cf,'utf8'),invalid);assert.equal(storeReads,0);assert.equal(remote,0);
});
