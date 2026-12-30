// Actual Native server + same-grant private reference adapter + local fake model
// and synthetic files only; no desktop, browser session or external service.
import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import readline from 'node:readline';
import {randomBytes,randomUUID,createHash} from 'node:crypto';import {once} from 'node:events';import {setTimeout as delay} from 'node:timers/promises';
import {createFixture} from './native-workspace-fixture.mjs';
import {resolveTavernPaths} from '../../config/paths.mjs';
import {createNativeWorkspaceServer} from '../../native-workspace/server.mjs';
import {createNativeReadonlyRepository} from '../../native-workspace/repository.mjs';
import {createOwnedNativeTurns} from '../../native-workspace/owned-turns.mjs';
import {createNativeDrawingReferenceBackplane} from '../../adapters/native-drawing-reference-backplane.mjs';
import {createNativeDrawingReferenceLink} from '../../adapters/native-drawing-reference-link.mjs';
const f=createFixture({write:true,owned:true}),env={FROST_MANAGED_PROFILE:'synthetic',FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:f.storage,FROST_DISTRIBUTION_SHA256:'a'.repeat(64)},paths=resolveTavernPaths({root:f.program,env});
const sha=b=>createHash('sha256').update(b).digest('hex'),calls=[],counters={find:0,preview:0,select:0,cancelledFind:0};let bridge,web;
const frame=(delta={},finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
const model=http.createServer(async(q,r)=>{if(q.method!=='POST'||q.url!=='/v1/chat/completions'){r.writeHead(404);return r.end();}
 const chunks=[];for await(const b of q)chunks.push(b);const body=JSON.parse(Buffer.concat(chunks)),c=body.messages.at(-1)?.content;
 const pics=Array.isArray(c)?c.filter(x=>x.type==='image_url').map(x=>{const data=String(x.image_url?.url||'');return sha(Buffer.from(data.split(',').at(-1),'base64'));}):[];
 calls.push({model:body.model,imageHashes:pics});r.setHeader('content-type','text/event-stream');r.end(frame({content:'[REFERENCES] {"sources":[],"characters":[]}\nA quiet synthetic blue room with a paper lantern.'})+frame({},'stop')+'data: [DONE]\n\n');
});
await bindFixtureLoopback(model);
async function close(s){if(!s)return;s.closeAllConnections();await new Promise(r=>s.close(r));}
async function start(){
 const grant={token:randomBytes(32).toString('hex'),runId:'reference-ui-'+randomUUID()},backplane=createNativeDrawingReferenceBackplane({grant,synthetic:true,root:f.program,paths});
 bridge=http.createServer(async(q,r)=>{if(q.url==='/_native-backend/v1/health'){if(q.headers['x-frost-native-backend']!==grant.token||q.headers['x-frost-native-run']!==grant.runId){r.writeHead(403);return r.end();}return r.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));}
  const op=String(q.url).split('/').at(-1);if(Object.hasOwn(counters,op))counters[op]++;
  if(op==='find'){await delay(750);if(r.destroyed){counters.cancelledFind++;return;}}
  if(await backplane.handle(q,r))return;r.writeHead(404);r.end();
 });
 await bindFixtureLoopback(bridge);const drawingReferenceLink=createNativeDrawingReferenceLink({grant,port:bridge.address().port,synthetic:true});
 let turns;const repository=createNativeReadonlyRepository(paths,{writeEnabled:true,drawingReferenceLink,drawingWriter:()=>turns?.drawingWriter});
 turns=createOwnedNativeTurns(repository,{synthetic:true,loopbackPort:model.address().port});
 const ticket=randomBytes(32).toString('hex');web=createNativeWorkspaceServer({repository,bootToken:ticket,probeToken:randomBytes(32).toString('hex'),shutdownToken:randomBytes(32).toString('hex'),runId:grant.runId,ownedTurns:turns});await bindFixtureLoopback(web);return {origin:'http://127.0.0.1:'+web.address().port,ticket,withoutST:!fs.existsSync(path.join(f.program,'SillyTavern'))};
}
const originals=f.snapshot();function snapshot(){const dir=path.join(paths.dataDir,'drawing-references');return {calls,counters,hashes:f.snapshot(),originals,files:fs.existsSync(dir)?fs.readdirSync(dir).map(n=>({file:n,sha256:sha(fs.readFileSync(path.join(dir,n)))})):[]};}
try{console.log(JSON.stringify(await start()));for await(const cmd of readline.createInterface({input:process.stdin,terminal:false})){if(cmd==='snapshot')console.log(JSON.stringify(snapshot()));else if(cmd==='stop')break;}}
finally{await close(web);await close(bridge);await close(model);f.cleanup();}
