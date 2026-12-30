import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomInt} from 'node:crypto';
import {bindFixtureLoopback,reserveFixturePort,awaitFixtureLoopback,FIXTURE_PORT_MIN,FIXTURE_PORT_MAX} from './test-loopback-ports.mjs';

function fixture(text){return http.createServer((q,r)=>{r.setHeader('content-type','text/plain; charset=utf-8');r.end(text);});}
function close(s){return new Promise((r,j)=>{if(!s.listening)return r();s.closeAllConnections();s.close(e=>e?j(e):r());});}
function portOK(s,p){
 assert.ok(p>=FIXTURE_PORT_MIN&&p<=FIXTURE_PORT_MAX);
 assert.equal(s.address().address,'127.0.0.1');assert.equal(s.address().port,p);assert.ok(['IPv4',4].includes(s.address().family));
}
async function read(p){const r=await fetch('http://127.0.0.1:'+p+'/fixture');assert.equal(r.status,200);return r.text();}

test('safe fixture binds an actual high IPv4 loopback socket and Fetch succeeds',async t=>{
 const s=fixture('local only');t.after(()=>close(s));
 const p=await bindFixtureLoopback(s);portOK(s,p);assert.equal(await read(p),'local only');
 assert.equal(await awaitFixtureLoopback(s),p);
 await assert.rejects(bindFixtureLoopback(s),/already bound/);
});

test('actual owned collision retries a different high socket without affecting original',async t=>{
 const first=fixture('first'),second=fixture('second');t.after(async()=>{await close(second);await close(first);});
 const held=await bindFixtureLoopback(first);
 // The allocator must first attempt this actual occupied high port, receive
 // EADDRINUSE and retry; the existing listener must still be reachable.
 const p=await bindFixtureLoopback(second,{initialPort:held});
 assert.notEqual(p,held);portOK(first,held);portOK(second,p);
 assert.equal(await read(held),'first');assert.equal(await read(p),'second');
});

test('explicit cross-child handoff can bind returned high port; invalid candidate refuses',async t=>{
 const p=await reserveFixturePort();assert.ok(p>=FIXTURE_PORT_MIN&&p<=FIXTURE_PORT_MAX);
 const s=fixture('handoff');t.after(()=>close(s));const actual=await bindFixtureLoopback(s,{initialPort:p});portOK(s,actual);assert.equal(await read(actual),'handoff');
 const reject=fixture('never');t.after(()=>close(reject));await assert.rejects(bindFixtureLoopback(reject,{initialPort:1719}),/outside/);assert.equal(reject.address(),null);
});

test('already-started owned low loopback is rebound before any actual Fetch and keeps handlers',async t=>{
 const s=fixture('same handler');t.after(()=>close(s));
 let initial;
 // Real low port controlled by this fixture only; no HTTP client uses it.
 for(let n=0;n<32;n++){
  const p=randomInt(20000,30000);
  try{await new Promise((resolve,reject)=>{
   const onError=e=>{s.removeListener('listening',onListening);reject(e);};
   const onListening=()=>{s.removeListener('error',onError);resolve();};
   s.once('error',onError);s.once('listening',onListening);s.listen(p,'127.0.0.1');
  });initial=p;break;}catch(e){if(!['EADDRINUSE','EACCES'].includes(e.code))throw e;}
 }
 assert.ok(initial&&initial<FIXTURE_PORT_MIN);assert.equal(s.address().port,initial);
 const actual=await awaitFixtureLoopback(s);portOK(s,actual);assert.notEqual(actual,initial);assert.equal(await read(actual),'same handler');
});
