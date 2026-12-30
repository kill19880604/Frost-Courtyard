import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';import assert from 'node:assert/strict';
import http from 'node:http';import {once} from 'node:events';import {spawn} from 'node:child_process';import readline from 'node:readline';import {fileURLToPath} from 'node:url';import {randomBytes} from 'node:crypto';
import {nativeQQLogin} from '../native-qq-login.mjs';import {createNativeQQBackplane,createNativeQQLink} from '../../adapters/native-qq-link.mjs';

const LL={mode:'external',provider:'llbot',launcher:{webuiUrl:'http://127.0.0.1:3080'},token:'never expose'};
const owner={account:'10001',revision:8},action={...owner,action:'open-control',confirmed:true};
test('legacy external QQ owns QR/restore; retired local not contacted; only exact known control locations returned',()=>{
 const read=(backend,request=owner,extra={})=>nativeQQLogin({backend,bot:{online:false},preference:owner,request,...extra});
 assert.deepEqual(read(LL),{...owner,provider:'llbot',mode:'external-control',connected:false,controlUrl:'',canOpenControl:true,canQr:false,canRestore:false});
 assert.equal(read(LL,action,{open:true}).controlUrl,'http://127.0.0.1:3080/');
 assert.equal(read({mode:'napcat',provider:'napcat',launcher:{webuiUrl:'http://localhost:6099/webui'}},action,{open:true}).controlUrl,'http://127.0.0.1:6099/webui');
 for(const url of ['https://127.0.0.1:3080','http://127.0.0.1:3081','http://127.0.0.1:3080/login','http://localhost:3080?token=secret','http://127.0.0.1:3080/#secret','http://127.0.0.1:3080@other.invalid','http://example.invalid','http://127.0.0.1:3080\\evil','http://127.0.0.1:3080/%2e%2e']){
  const b={...LL,launcher:{webuiUrl:url}};assert.equal(read(b).canOpenControl,false);assert.throws(()=>read(b,action,{open:true}),{statusCode:503});
 }
 assert.equal(read({mode:'local',provider:'local',controlUrl:'http://malicious.invalid'}).mode,'unavailable');
 assert.equal(read({...LL,provider:'custom'}).canOpenControl,false);assert.equal(read(LL,owner,{synthetic:true}).mode,'synthetic-disabled');assert.throws(()=>read(LL,action,{synthetic:true,open:true}),{statusCode:503});
 assert.throws(()=>read(LL,{...owner,revision:9}),{statusCode:409});assert.throws(()=>read(LL,{...owner,account:''}),{statusCode:409});assert.throws(()=>read(LL,owner,{bot:{online:true,account:'10002'}}),{statusCode:409});
 assert.equal(nativeQQLogin({backend:LL,bot:{online:false},preference:{account:'',revision:0},request:{account:'',revision:0}}).canOpenControl,true);
 assert.throws(()=>read(LL,{...action,confirmed:false},{open:true}),{statusCode:400});
});

test('protected bridge link sends only the explicit scoped open-control action; no endpoint network call or token leak',async t=>{
 const grant={token:randomBytes(32).toString('hex'),runId:'qa-qq-login'};
 let calls=0,active=owner;
 const qq=createNativeQQBackplane({grant,synthetic:false,invoke(op,b){calls++;return nativeQQLogin({backend:LL,bot:{online:false},preference:active,request:b,open:op==='login-action'});}});
 const server=http.createServer(async(req,res)=>{if(req.url==='/_native-backend/v1/health'){
  if(req.headers['x-frost-native-backend']!==grant.token||req.headers['x-frost-native-run']!==grant.runId){res.writeHead(403);res.end();return;}
  res.setHeader('content-type','application/json');res.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:false}));return;}
  if(!await qq.handle(req,res)){res.writeHead(404);res.end();}
 });await bindFixtureLoopback(server);
 t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
 const port=server.address().port,link=createNativeQQLink({grant,port,synthetic:false});
 const state=await link.loginState(owner);assert.equal(state.canOpenControl,true);assert.equal(state.controlUrl,'');assert.equal(calls,1);
 const out=await link.loginAction(action);assert.equal(out.controlUrl,'http://127.0.0.1:3080/');assert.doesNotMatch(JSON.stringify(out),/never expose|backendToken/);
 await assert.rejects(link.loginAction({...action,url:'http://attacker.invalid'}),{statusCode:400});await assert.rejects(link.loginAction({...action,action:'qr'}),{statusCode:400});assert.equal(calls,2);
 active={...owner,revision:9};await assert.rejects(link.loginAction(action),{statusCode:409});const deny=await fetch('http://127.0.0.1:'+port+'/_native-backend/v1/qq/login-action',{method:'POST',headers:{'Content-Type':'application/json','x-frost-native-backend':grant.token,'x-frost-native-run':grant.runId,Origin:'http://127.0.0.1'},body:JSON.stringify({...action,revision:9})});assert.equal(deny.status,403);assert.equal(calls,3);
});

const fixture=fileURLToPath(new URL('./native-workspace-qq-fixture.mjs',import.meta.url));
test('actual separate canonical Bridge fake OneBot remains cold; known old QQ scope can read login state but cannot launch or provide fake QR',async t=>{
 const p=spawn(process.execPath,[fixture,'--history'],{stdio:['pipe','pipe','pipe'],windowsHide:true});let stderr='';p.stderr.on('data',x=>stderr+=x);
 const lines=readline.createInterface({input:p.stdout})[Symbol.asyncIterator]();
 t.after(async()=>{if(p.exitCode===null){p.stdin.write('stop\n');await Promise.race([new Promise(r=>p.once('exit',r)),new Promise(r=>setTimeout(r,2500))]);if(p.exitCode===null&&p.signalCode===null)p.kill();}});
 async function next(){for(;;){let x=await lines.next();assert.ok(!x.done,stderr);try{return JSON.parse(x.value);}catch{}}}
 const start=await next();assert.ok(start.origin);const ask=async s=>{p.stdin.write(s+'\n');return next();};
 const initial=await ask('binding-state'),b={account:initial.preferenceAccount,revision:initial.revision};
 const probe=(op,body)=>ask('login-probe '+JSON.stringify({op,body}));
 assert.equal(b.account,'10001');const state=await probe('login-state',b);assert.equal(state.status,200);assert.equal(state.value.mode,'synthetic-disabled');assert.equal(state.value.connected,false);
 assert.equal(state.value.canQr,false);assert.equal(state.value.canRestore,false);assert.equal(state.value.canOpenControl,false);assert.equal(state.value.controlUrl,'');
 assert.equal((await probe('login-action',{...b,action:'open-control',confirmed:true})).status,503);
 assert.equal((await probe('login-state',{...b,account:'10002'})).status,409);assert.equal((await probe('login-state',{...b,revision:b.revision+1})).status,409);
 const snap=await ask('snapshot');assert.equal(snap.transportStarts,0);assert.equal(snap.workerStarts,0);assert.equal(snap.sends,0);
});
