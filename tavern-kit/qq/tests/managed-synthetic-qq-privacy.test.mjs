import {reserveFixturePort} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {loadBackend,AccountControl} from '../backend.mjs';
import {OneBot} from '../onebot.mjs';
import {startQQServer} from '../server.mjs';
import {resolveTavernPaths} from '../../config/paths.mjs';

function fixture(t,profile='synthetic'){
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'frost-qq-privacy-'));
 const root=path.join(temp,'Programs',profile==='synthetic'?'Frost Courtyard QA':'Frost Courtyard','versions','fixture-1'),storage=path.join(temp,'storage');
 fs.mkdirSync(root,{recursive:true});fs.mkdirSync(storage);
 if(profile==='synthetic')fs.writeFileSync(path.join(storage,'.frost-b-synthetic'),'FROST_SYNTHETIC_B_V2');
 fs.writeFileSync(path.join(root,'frost-install-v2.json'),JSON.stringify({schema:2,mode:'managed',releaseId:'fixture-1',distributionDigest:'1'.repeat(64),storageRoot:storage,profile}));
 const env={FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:storage,FROST_MANAGED_PROFILE:profile};
 const paths=resolveTavernPaths({root,env});
 for(const d of [paths.qqBaseDir,path.dirname(paths.qqBackendFile),paths.accountDir,paths.webDataDir,paths.qqRuntimeDataDir,paths.dataDir])fs.mkdirSync(d,{recursive:true});
 const config=x=>fs.writeFileSync(paths.qqBackendFile,JSON.stringify(x));
 t.after(()=>{if(path.dirname(temp)===path.resolve(os.tmpdir())&&path.basename(temp).startsWith('frost-qq-privacy-'))fs.rmSync(temp,{recursive:true,force:true});});
 return {temp,root,storage,env,paths,config,base:paths.qqBaseDir};
}
test('synthetic profile never reads canonical or inherited OneBot credential; prior endpoint is not a connection target',t=>{
 const x=fixture(t),token=x.paths.onebotTokenFile;fs.writeFileSync(token,'synthetic marker only');
 x.config({mode:'external',provider:'llbot',transport:'forward',onebotUrl:'wss://example.invalid/onebot',tokenFile:'../data/qq-onebot.token',controlUrl:'http://127.0.0.1:53821'});
 const old=fs.readFileSync, oldOpen=fs.openSync;let reads=0,opens=0;fs.readFileSync=function(p,...args){if(typeof p==='string'&&path.resolve(p)===path.resolve(token))reads++;return old.call(this,p,...args);};fs.openSync=function(p,...args){if(typeof p==='string'&&path.resolve(p)===path.resolve(token))opens++;return oldOpen.call(this,p,...args);};
 let b;
 try{b=loadBackend(x.base,{...x.env,TAVERN_QQ_ONEBOT_TOKEN:'fixture-inherited',TAVERN_QQ_ONEBOT_URL:'wss://example.invalid/inherited'});}finally{fs.readFileSync=old;fs.openSync=oldOpen;}
 assert.equal(opens,0);
 assert.equal(reads,0);assert.equal(b.transportEnabled,false);assert.equal(b.token,undefined);assert.equal(b.tokenFile,'');assert.equal(b.onebotUrl,'ws://127.0.0.1:1/frost-synthetic-disabled');assert.equal(b.controlUrl,'');assert.equal(b.launcher.autoStart,false);
});
test('synthetic configured tokenFile and link outside profile reject prior to file access',t=>{
 const x=fixture(t),outside=path.join(x.temp,'ordinary-other-fixture.txt');fs.writeFileSync(outside,'fixture outside');
 x.config({mode:'external',tokenFile:outside});
 const old=fs.readFileSync;let outsideReads=0;fs.readFileSync=function(p,...args){if(typeof p==='string'&&path.resolve(p)===path.resolve(outside))outsideReads++;return old.call(this,p,...args);};
 try{assert.throws(()=>loadBackend(x.base,{...x.env,TAVERN_QQ_ONEBOT_TOKEN:'fixture-do-not-bypass'}),/Data\/Accounts/);}finally{fs.readFileSync=old;}
 assert.equal(outsideReads,0);
 // Junction points to a synthetic temp folder only. No actual credential path or read.
 const other=path.join(x.temp,'other');fs.mkdirSync(other);fs.writeFileSync(path.join(other,'qq-onebot.token'),'fixture');
 fs.rmdirSync(x.paths.accountDir);fs.symlinkSync(other,x.paths.accountDir,process.platform==='win32'?'junction':'dir');
 x.config({mode:'external',tokenFile:'../data/qq-onebot.token'});
 assert.throws(()=>loadBackend(x.base,x.env),/普通目录/);
});
test('production-shaped fixture retains explicitly configured approved external protocol and canonical token path without network',t=>{
 const x=fixture(t,'production');fs.writeFileSync(x.paths.onebotTokenFile,'fixture-production-token');
 x.config({mode:'external',provider:'llbot',transport:'forward',onebotUrl:'wss://example.invalid/onebot',tokenFile:'../data/qq-onebot.token'});
 const b=loadBackend(x.base,x.env);
 assert.equal(b.onebotUrl,'wss://example.invalid/onebot');assert.equal(b.token,'fixture-production-token');assert.equal(b.tokenFile,x.paths.onebotTokenFile);assert.equal(b.synthetic,undefined);assert.equal(b.launcher.autoStart,false);
});
test('disabled OneBot and account control never instantiate transport or HTTP control',async t=>{
 const x=fixture(t);const b=loadBackend(x.base,x.env);let sockets=0,listens=0,fetches=0;
 for(const transport of ['reverse','forward']){
  const o=new OneBot('',()=>{}, {url:b.onebotUrl,transport,disabledReason:b.disabledReason,socketFactory:()=>{sockets++;throw Error('no socket');},serverFactory:()=>{listens++;throw Error('no listen');}});
  o.connect();o.listenReverse();await assert.rejects(()=>o.call('get_login_info'),/隔离测试/);assert.equal(o.online,false);o.stop();
 }
 const control=new AccountControl(b,'fixture',{},()=>true,()=>{fetches++;throw Error('no control');});assert.equal((await control.request('/api/status')).state,'disabled');await assert.rejects(()=>control.request('/api/login'),/隔离测试/);assert.deepEqual([sockets,listens,fetches],[0,0,0]);
});
test('actual managed synthetic bridge HTTP cannot start injected adapter/worker, reverse or forward socket, or login',async t=>{
 const x=fixture(t),calls={adapter:0,worker:0,reload:0,socket:0,listen:0};
 for(const name of ['tavern-search','tavern-image','tavern-speech']){const d=path.join(x.root,'tavern-kit','agent','skills',name);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'SKILL.md'),'Synthetic unused fixture skill.');}
 const runtime={root:x.root,base:x.base,data:x.paths.qqRuntimeDataDir,source:x.paths.webDataDir,characters:()=>[],provisionBinding(){throw Error('not needed');},prepareAdapter(){calls.adapter++;throw Error('fixture adapter blocked');},prepareWorker(){calls.worker++;throw Error('fixture worker blocked');},reloadWorker(){calls.reload++;throw Error('fixture reload blocked');},alive:()=>false,stopAll:async()=>{}};
 const bridge=startQQServer({runtime,port:await reserveFixturePort(),backend:{mode:'external',provider:'llbot',transport:'reverse',onebotUrl:'wss://example.invalid/fixture',token:'injected-fixture'},workspaceFile:path.join(x.paths.dataDir,'workspace.json'),charactersFile:path.join(x.paths.dataDir,'drawing-characters.json'),k2Dir:path.join(x.paths.dataDir,'k2'),oneBotOptions:{socketFactory(){calls.socket++;throw Error('fixture socket blocked');},serverFactory(){calls.listen++;throw Error('fixture listen blocked');}},monitorMs:10});
 await once(bridge.server,'listening');const url='http://127.0.0.1:'+bridge.server.address().port;
 try{
  const req=(route,body)=>fetch(url+route,{method:body?'POST':'GET',headers:{Origin:'http://127.0.0.1:8000','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  let s=await(await req('/api/connection')).json();assert.equal(s.state,'disabled');assert.equal(s.connected,false);assert.equal(s.tokenConfigured,false);
  assert.equal((await req('/api/prepare',{})).status,503);assert.equal((await req('/api/reload-worker',{})).status,503);
  assert.notEqual((await req('/api/login',{method:'qr'})).status,200);
  await wait(80);s=await(await req('/api/state')).json();assert.equal(s.online,false);assert.equal(s.backend.transportEnabled,false);assert.equal(s.backend.onebotUrl,'ws://127.0.0.1:1/frost-synthetic-disabled');assert.deepEqual(calls,{adapter:0,worker:0,reload:0,socket:0,listen:0});
 }finally{await bridge.close();}
});
