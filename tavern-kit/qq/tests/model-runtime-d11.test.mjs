import {bindFixtureLoopback,reserveFixturePort} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGateway } from '../../gateway/server.mjs';
import { createCodexQuotaGuard, writeCodexPolicy } from '../../gateway/quota.mjs';
import { createAgyQuotaGuard } from '../../agy/quota.mjs';
import { AgyAcpClient } from '../../agy/acp-client.mjs';
import { createConversationService } from '../../core/conversation.mjs';
import { createResourceManager } from '../../core/resource-manager.mjs';
import { TaskHub } from '../../tasks/hub.mjs';
import { readJsonRecord, writeJsonRecord } from '../../config/versioned-json.mjs';
import { createEngineResourceHandlers } from '../resource-probes.mjs';
import { createModelsAndProvidersRoutes } from '../../workspace/models.mjs';

const tmp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(),'fc-model-runtime-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); return dir; };
const tick = () => new Promise(r=>setImmediate(r));
const deferred = () => Promise.withResolvers();
const scope = { channel:'web', conversationId:'fixture' };

test('session terminal: EOF/cancel/error preserve partial as a draft only; done completes exactly once', async () => {
  let tail = null, saved = 0, sent = 0;
  const svc = createConversationService({ chatProviders:{current:()=>({async *generate(){yield {type:'delta',delta:'hello'}; if(tail) yield tail;}})},
    persistTurn:async()=>saved++, deliverTurn:async()=>sent++ });
  for (const e of [null,{type:'cancel'},{type:'error'}]) {
    tail=e; await assert.rejects(svc.executeTurn({requestId:'sample',scope}), err => e!=null || err.partialDraft==='hello');
    assert.deepEqual([saved,sent],[0,0]);
  }
  tail={type:'done',text:'hello'};
  const a=await svc.executeTurn({requestId:'sample',scope}), b=await svc.executeTurn({requestId:'sample',scope});
  assert.deepEqual(a,b); assert.deepEqual([saved,sent],[1,1]);
});
test('ACP cancellation during readiness sends zero prompts, after submission drops late result', async () => {
  const c = new AgyAcpClient({agyBin:'fixture-no-child'}); let submitted=0,cancelled=0;
  let ready=deferred(); c.ensureReady=()=>ready.promise;
  const reply=deferred(); c.request=async(m)=>{if(m==='session/prompt'){submitted++;return reply.promise;}};
  c.notify=(m)=>{if(m==='session/cancel')cancelled++;};
  const a=new AbortController(), first=c.prompt('s',[],{signal:a.signal});
  a.abort(); ready.resolve(); await assert.rejects(first); assert.equal(submitted,0);
  const b=new AbortController(), second=c.prompt('s',[],{signal:b.signal}); await tick();
  b.abort(); reply.resolve({stopReason:'end_turn'}); await assert.rejects(second);
  assert.equal(submitted,1);assert.equal(cancelled,1);
});
test('Codex independent quota observation clocks and hot effective revision', () => {
  const clock0=Date.parse('2026-10-02T00:00:00Z'); let clock=clock0;
  const g=createCodexQuotaGuard({now:()=>clock,runtimeCooldownMs:1000});
  g.observeHeaders({'x-codex-primary-used-percent':'95'}); assert.ok(g.evaluate().tripped);
  clock+=800;g.observeHeaders({'x-codex-secondary-used-percent':'10'});
  clock+=201;const v=g.evaluate();assert.equal(v.fiveHourPct,null);assert.equal(v.weeklyPct,90);
  assert.equal(v.fiveHourObservedAt,clock0);assert.equal(v.weeklyObservedAt,clock0+800);
});
test('Codex offline saved policy applies at next admission; invalid on-disk policy fails closed', t=>{
  const f=path.join(tmp(t),'policy.json'),g=createCodexQuotaGuard({configFile:f});
  const saved = writeCodexPolicy(f,{manualFuse:true});
  assert.throws(()=>g.assertAllowed(),/手动/); assert.equal(g.snapshot().appliedRevision,saved.policyRevision);
  assert.equal(g.snapshot().effective,true);
  fs.writeFileSync(f,'{'); assert.throws(()=>g.assertAllowed(),/暂停/);assert.equal(g.snapshot().effective,false);
  assert.throws(()=>g.updateConfig({manualFuse:false}),{code:'CONFIG_INVALID'});assert.equal(fs.readFileSync(f,'utf8'),'{');
});
test('AGY expired bucket is historical only; another account never receives prior CLI snapshot',async()=>{
  let clock=1000,account='A', fail=false;
  const g=createAgyQuotaGuard({account:()=>account,now:()=>clock,execUsage:async()=>{
    if(fail)throw Error('fixture offline');return {gemini:{fiveHourPct:1,fiveHourReset:new Date(1100).toISOString(),weeklyPct:80,weeklyReset:new Date(9000).toISOString()}};}});
  await g.refresh();assert.equal(g.evaluate('gemini').tripped,true);
  clock=1500;fail=true;await g.refresh({force:true});const v=g.evaluate('gemini');
  assert.equal(v.fiveHourPct,null);assert.equal(v.lastKnown.fiveHourPct,1);assert.equal(v.weeklyPct,80);assert.equal(v.tripped,false);
  account='B';assert.equal(g.evaluate('gemini').weeklyPct,null);
});
test('credential store keeps malformed original bytes and rejects stale writer without losing other keys',t=>{
  const f=path.join(tmp(t),'secrets.json');fs.writeFileSync(f,'{"other":"fixture"');
  assert.throws(()=>readJsonRecord(f),{code:'CONFIG_INVALID'});assert.equal(fs.readFileSync(f,'utf8'),'{"other":"fixture"');
  fs.writeFileSync(f,'{"x":1}');const a=readJsonRecord(f),b=readJsonRecord(f);
  writeJsonRecord(f,{...a.value,y:2},a.revision);assert.throws(()=>writeJsonRecord(f,{...b.value,z:3},b.revision),{code:'CONFIG_CONFLICT'});
  assert.deepEqual(readJsonRecord(f).value,{x:1,y:2});
});
test('GPU lease cannot overtake an in-flight idle/manual unload; stale callbacks cannot pin a new lease',async t=>{
  const h=new TaskHub(), start=deferred(),release=deferred();let began=false;
  const rm=createResourceManager({taskHub:h,idleMs:0,unloadComfy:async()=>{start.resolve();await release.promise;return true;}});
  t.after(()=>rm.close());
  const unloaded=rm.unloadAll('idle');await start.promise;const old={...h.owner};
  const second=rm.withGpuLease({engine:'comfyui',owner:'drawing'},async()=>{began=true;assert.equal(h.enterReconciling({id:old.id,leaseGeneration:old.leaseGeneration}),null);});
  await tick();assert.equal(began,false);release.resolve();assert.equal((await unloaded).ok,true);await second;assert.ok(began);assert.equal(h.reconciling,null);
});
test('lost external receipt needs matching job terminal, not just an empty queue',async()=>{
  let history={};
  const p=createEngineResourceHandlers({endpoints:{comfyUrl:'http://127.0.0.1'},fetcher:async url=>Response.json(url.endsWith('/queue')?{queue_running:[],queue_pending:[]}:history)});
  let meta={promptId:'jobA',submission:'awaiting_receipt'};assert.equal((await p.verifyComfyIdle(meta)).idle,false);
  history={jobB:{status:{completed:true}}};assert.equal((await p.verifyComfyIdle(meta)).idle,false);
  history={jobA:{status:{completed:true}}};assert.equal((await p.verifyComfyIdle(meta)).idle,true);
});
test('gateway keeps admission identity across streamed body; a later account does not run the request',async t=>{
  const A={client_id:'fixture-A'},B={client_id:'fixture-B',access_token:'fixture-credential'};
  const store={data:{active:'fixture-A',profiles:{'fixture-A':A,'fixture-B':B},localKey:'fixture-key'},active(){return this.data.profiles[this.data.active]},save:async()=>{},api:async()=>{throw Error('provider must not run');}};
  const admitted=deferred();let calls=0;
  const quota={assertAllowed(){admitted.resolve()},refresh:async()=>{},snapshot:()=>({}),recordRuntimeQuotaError(){}};
  store.api=async()=>{calls++;return new Response('')};
  const {server,adminToken}=await createGateway({store,quota,port:await reserveFixturePort()});t.after(()=>new Promise(r=>server.close(r)));
  const u='http://127.0.0.1:'+server.address().port;
  const result=deferred();const req=http.request(u+'/v1/chat/completions',{method:'POST',headers:{authorization:'Bearer fixture-key'}},res=>{res.resume();result.resolve(res.statusCode)});req.on('error',result.reject);
  req.write('{"model":"mock",');await admitted.promise;
  const sw=await fetch(u+'/admin/select',{method:'POST',headers:{'x-admin-token':adminToken},body:JSON.stringify({clientId:'fixture-B'})});assert.equal(sw.status,200);
  req.end('"messages":[{"role":"user","content":"fixture"}]}');assert.equal(await result.promise,409);assert.equal(calls,0);
});
test('empty isolated profile does not inherit an unrelated default profile; invalid remains an explicit read error',async t=>{
  const root=tmp(t),source=path.join(root,'profile'),legacy=path.join(root,'SillyTavern','data','default-user');
  fs.mkdirSync(source);fs.mkdirSync(legacy,{recursive:true});fs.writeFileSync(path.join(legacy,'secrets.json'),JSON.stringify({api_key_deepseek:'fixture-only'}));
  let result;const route=createModelsAndProvidersRoutes({source,root,dataDir:root,json:(_res,_status,out)=>{result=out;}});
  const status=()=>route.handle({method:'GET'},{},new URL('http://127.0.0.1/api/deepseek/status'),{});
  await status();assert.equal(result.configured,false);assert.equal(result.masked,'');
  fs.writeFileSync(path.join(source,'secrets.json'),'{');await assert.rejects(status(),{code:'CONFIG_INVALID'});
});
test('actual sync route cannot overwrite a damaged credential file, even with a healthy fake gateway',async t=>{
  const dest=tmp(t), source=path.join(dest,'profile');fs.mkdirSync(source);fs.writeFileSync(path.join(dest,'.gateway-admin.token'),'fixture');
  const file=path.join(source,'secrets.json'),bad='{"previous":';fs.writeFileSync(file,bad);
  const gw=http.createServer((_req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({localKey:'fixture-new',baseUrl:'http://127.0.0.1/v1',data:[]}));});
  await bindFixtureLoopback(gw);t.after(()=>new Promise(r=>gw.close(r)));
  const route=createModelsAndProvidersRoutes({source,dataDir:dest,root:dest,gatewayUrl:'http://127.0.0.1:'+gw.address().port,json(){}});
  const sync=()=>route.handle({method:'POST'},{},new URL('http://127.0.0.1/api/codex/sync-sillytavern'),{});
  await assert.rejects(sync(),{code:'CONFIG_INVALID'});assert.equal(fs.readFileSync(file,'utf8'),bad);
  fs.writeFileSync(file,'{"previous":"fixture-original"}');await sync();assert.equal(readJsonRecord(file).value.previous,'fixture-original');
});
