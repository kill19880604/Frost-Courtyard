import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createModelsAndProvidersRoutes } from '../../workspace/models.mjs';

test('R15 persisting another desired voice is not an engine receipt; active deletion keeps both samples on offline, wrong/ambiguous receipt or busy, survives restart', async t => {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'frost-voice-R15-')); t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  let mode='ok', applied='', calls=0, payload;
  const svc=http.createServer(async (req,res)=>{
    if(req.url!='/reference')return res.writeHead(404).end();
    const chunks=[];for await(const c of req) chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks)); calls++;
    if(mode==='busy')return res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({detail:'合成忙'}));
    if(mode==='offline')return res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({detail:'offline'}));
    if(mode==='lost') {applied=body.profile_id;return res.destroy();}
    applied=body.profile_id;res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({ok:true,applied_profile_id:mode==='wrong'?'other':applied}));
  });
  await bindFixtureLoopback(svc);t.after(()=>svc.close());
  const factory=()=>createModelsAndProvidersRoutes({root:tmp,source:tmp,dataDir:tmp,voiceUrl:'http://127.0.0.1:'+svc.address().port,json(_r,_s,v){payload=v;}});
  let routes=factory();
  const req=async (method,path,body={})=>{await routes.handle({method},{},new URL('http://127.0.0.1/api/voice/profiles'+path),body);return payload};
  const wav=Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(2048,4)]).toString('base64');
  const add=async (name,activate)=>(await req('POST','/add',{name,text:'测试',audio:wav,activate})).profiles.find(p=>p.name===name);
  const a=await add('甲',true), b=await add('乙',false), c=await add('丙',false);
  const sample=v=>path.join(tmp,'voice/samples',v.file);
  assert.equal(applied,a.id);
  const n=calls;await req('POST','/delete',{id:c.id});assert.equal(calls,n);assert.equal(fs.existsSync(sample(c)),false);
  for (const m of ['busy','offline','wrong','lost']) {
    mode=m;const pending=await req('POST','/activate',{id:b.id,allowOffline:true});
    assert.equal(pending.appliedId,a.id);assert.equal(pending.desiredId,b.id);assert.equal(pending.synced,false);
    await assert.rejects(req('POST','/delete',{id:a.id}));
    assert.equal(fs.existsSync(sample(a)),true);assert.equal(fs.existsSync(sample(b)),true);
    routes=factory();
    const store=await req('GET','');assert.equal(store.profiles.length,2);assert.equal(store.appliedId,a.id);assert.equal(store.desiredId,b.id);
  }
  mode='ok';
  const other=await req('POST','/delete',{id:a.id});
  assert.equal(applied,b.id);assert.equal(other.appliedId,b.id);assert.equal(fs.existsSync(sample(a)),false);
  await assert.rejects(req('POST','/delete',{id:b.id}),/最后一个/);assert.equal(fs.existsSync(sample(b)),true);
});


test('secondary account bootstrap never imports installed reference files; explicit profile can supply its own sample', async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'frost-voice-isolation-')),dataDir=path.join(dir,'sandbox','data');
  const old=process.env.TAVERN_DATA_DIR;process.env.TAVERN_DATA_DIR=path.dirname(dataDir);
  t.after(()=>{ if(old===undefined)delete process.env.TAVERN_DATA_DIR;else process.env.TAVERN_DATA_DIR=old;fs.rmSync(dir,{recursive:true,force:true}); });
  const installed=path.join(dir,'tavern-kit','voice'),local=path.join(dataDir,'voice');
  fs.mkdirSync(installed,{recursive:true});fs.writeFileSync(path.join(installed,'reference.json'),JSON.stringify({name:'wrong-fixture',text:'not for this account'}));fs.writeFileSync(path.join(installed,'reference.wav'),'other sample');
  let payload;const routes=createModelsAndProvidersRoutes({root:dir,source:dir,dataDir,json:(_r,_s,v)=>payload=v});
  const read=async()=>{await routes.handle({method:'GET'},{},new URL('http://127.0.0.1/api/voice/profiles'),{});return payload};
  assert.deepEqual((await read()).profiles,[]);
  fs.writeFileSync(path.join(local,'reference.json'),JSON.stringify({name:'current-fixture',text:'local'}));fs.writeFileSync(path.join(local,'reference.wav'),'my fixture');
  assert.equal((await read()).profiles[0].name,'current-fixture');
  assert.equal(fs.readFileSync(path.join(local,'samples/default-voice.wav'),'utf8'),'my fixture');
});
