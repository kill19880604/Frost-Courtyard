import {reserveFixturePort} from './test-loopback-ports.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {createModelsAndProvidersRoutes} from '../../workspace/models.mjs';
import {quotaReferenceSource,createGateway} from '../../gateway/server.mjs';
import {readCodexSessionRateLimits} from '../../gateway/quota.mjs';
test('managed bridge offline explicitly disables the system reference control; even an attempted override preserves old account config bytes',async t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'frost-quota-domain-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 const storage=path.join(d,'storage'),root=path.join(d,'Programs','Frost Courtyard QA','versions','test1'),accounts=path.join(storage,'Data','Accounts');fs.mkdirSync(root,{recursive:true});fs.mkdirSync(accounts,{recursive:true});
 fs.writeFileSync(path.join(storage,'.frost-b-synthetic'),'FROST_SYNTHETIC_B_V2');fs.writeFileSync(path.join(root,'frost-install-v2.json'),JSON.stringify({schema:2,mode:'managed',profile:'synthetic',releaseId:'test1',distributionDigest:'1'.repeat(64),storageRoot:storage}));
 const cfg=path.join(accounts,'codex-config.json'),before='{"readLocalCodexCache":true,"preserved":197}';fs.writeFileSync(cfg,before);
 let returned;const r=createModelsAndProvidersRoutes({source:storage,root,dataDir:storage,accountDir:accounts,json:(_,code,body)=>{assert.equal(code,200);returned=body;}});
 await r.handle({method:'GET'},{},new URL('http://127.0.0.1/api/codex/quota'),{});assert.equal(returned.stale,true);assert.equal(returned.localReferenceAvailable,false);assert.equal(returned.config.readLocalCodexCache,false);
 await assert.rejects(r.handle({method:'POST'},{},new URL('http://127.0.0.1/api/codex/fuse'),{readLocalCodexCache:true}),{statusCode:400});assert.equal(fs.readFileSync(cfg,'utf8'),before);
});
test('synthetic, protected real installation, explicit custom profile and unspecified scope never evaluate OS home',()=>{
 let n=0;const home=()=>{n++;return path.resolve('synthetic-home-sentinel');};
 for(const p of [null,{managed:true,managedProfile:'synthetic'},{managed:true,managedProfile:'production'},{customDataDir:'fixture'},{managedProfile:'synthetic'}])assert.equal(quotaReferenceSource(p,home),null);
 assert.equal(n,0);assert.equal(quotaReferenceSource({managed:false,customDataDir:null},home),path.join(path.resolve('synthetic-home-sentinel'),'.codex','sessions'));assert.equal(n,1);
});
test('managed synthetic /health + forced quota refresh with fake logged-in upstream and saved legacy=true do not enumerate ANY session directory',async t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'frost-synthetic-quota-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));fs.writeFileSync(path.join(d,'codex-config.json'),JSON.stringify({readLocalCodexCache:true}));
 let scans=0;t.mock.method(fs.promises,'readdir',async()=>{scans++;return [];});
 assert.equal(await readCodexSessionRateLimits(),null);assert.equal(await readCodexSessionRateLimits({sessionsDir:'relative-not-authorized'}),null);
 let fail=false;const store={active:()=>({access_token:'not-a-real-token',subject:'synthetic-account'}),data:{active:'fake'},api:async()=>{if(fail)throw Error('synthetic upstream offline');return new Response('{}');}};
 const g=await createGateway({directory:d,store,port:await reserveFixturePort(),paths:{managed:true,managedProfile:'synthetic'}});try{
  await g.quota.refresh({force:true});fail=true;await g.quota.refresh({force:true});
  const h=await (await fetch('http://127.0.0.1:'+g.server.address().port+'/health')).json();assert.equal(h.quota.localReferenceAvailable,false);assert.equal(h.quota.config.readLocalCodexCache,false);assert.throws(()=>g.quota.updateConfig({readLocalCodexCache:true}),{statusCode:400});assert.equal(scans,0);
 }finally{await new Promise(resolve=>g.server.close(resolve));}
});
