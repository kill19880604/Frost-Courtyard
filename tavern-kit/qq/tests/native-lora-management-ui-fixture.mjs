// Dedicated fresh, local synthetic management workflow; no real transfer or engine.
import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import {once} from 'node:events';import {randomBytes,createHash} from 'node:crypto';import readline from 'node:readline';
import {createFixture} from './native-workspace-fixture.mjs';import {resolveTavernPaths} from '../../config/paths.mjs';import {createLoraCatalog} from '../../drawing/loras.mjs';
import {createNativeMediaBackplane,createNativeMediaLink} from '../../adapters/native-media-link.mjs';import {createNativeLoraManagementBackplane} from '../../adapters/native-lora-management-link.mjs';import {TaskHub} from '../../tasks/hub.mjs';
import {createNativeWorkspaceServer} from '../../native-workspace/server.mjs';import {createNativeReadonlyRepository} from '../../native-workspace/repository.mjs';import {createOwnedNativeTurns} from '../../native-workspace/owned-turns.mjs';
const f=createFixture({write:true,owned:true}),env={FROST_MANAGED_PROFILE:'synthetic',FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:f.storage},paths=resolveTavernPaths({root:f.program,env}),root=paths.lorasDir;
function weight(name,meta){const dest=path.join(root,...name.split('/'));fs.mkdirSync(path.dirname(dest),{recursive:true});const h=Buffer.from(JSON.stringify({__metadata__:meta,'net.blocks.0.cross_attn.fixture':{dtype:'U8',shape:[2],data_offsets:[0,2]}})),prefix=Buffer.alloc(8);prefix.writeBigUInt64LE(BigInt(h.length));fs.writeFileSync(dest,Buffer.concat([prefix,h,Buffer.from([1,2])]));return dest;}
const a=weight('anima/paper.safetensors',{'modelspec.architecture':'Anima 2B','modelspec.trigger_phrase':'paper moon'}),b=weight('anima/paper38.safetensors',{'modelspec.architecture':'Anima 3.8B','modelspec.trigger_phrase':'silver book'});fs.copyFileSync(path.join(f.roles,'actor-a.png'),path.join(root,'anima','paper.png'));
fs.mkdirSync(paths.dataDir,{recursive:true});fs.writeFileSync(paths.lorasFile,JSON.stringify({version:1,overrides:{},chatBindings:{},unknown:{preserve:true}}));
let engineCalls=0,modelCalls=0,bridge,web,catalog;
const model=http.createServer((_req,res)=>{modelCalls++;res.writeHead(503);res.end();});await bindFixtureLoopback(model);
const snapshot=()=>({engineCalls,modelCalls,weights:[a,b].map(x=>createHash('sha256').update(fs.readFileSync(x)).digest('hex')),store:JSON.parse(fs.readFileSync(paths.lorasFile)),bindings:['actor-a.png','actor-b.png'].map(x=>catalog.getChatBinding(x))});
async function close(server){if(!server)return;server.closeAllConnections();await new Promise(r=>server.close(r));}
async function start(){
 const grant={token:randomBytes(32).toString('hex'),runId:'qa-native-lora-management-'+randomBytes(6).toString('hex')};catalog=createLoraCatalog({root:f.program});
 const management=createNativeLoraManagementBackplane({grant,synthetic:true,invoke:(op,b,s)=>catalog.nativeManagement(op,b,{synthetic:true,signal:s})});
 const media=createNativeMediaBackplane({grant,synthetic:true,root:f.program,env,source:f.web,taskHub:new TaskHub(),getDrawing:()=>({start(){engineCalls++;throw Error('no GPU');}}),getAgent:()=>({executeSingleStep(){engineCalls++;throw Error('no voice');}}),getResourceManager:()=>({snapshot:()=>({})})});
 bridge=http.createServer(async(q,r)=>{if(q.url==='/_native-backend/v1/health'){r.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));return;}if(await management.handle(q,r)||await media.handle(q,r))return;r.writeHead(404);r.end();});
 await bindFixtureLoopback(bridge);const mediaLink=createNativeMediaLink({grant,port:bridge.address().port,synthetic:true});let turns;
 const repository=createNativeReadonlyRepository(paths,{writeEnabled:true,mediaLink,drawingWriter:()=>turns?.drawingWriter});
 turns=createOwnedNativeTurns(repository,{synthetic:true,loopbackPort:model.address().port});const ticket=randomBytes(32).toString('hex');
 web=createNativeWorkspaceServer({repository,bootToken:ticket,probeToken:randomBytes(32).toString('hex'),shutdownToken:randomBytes(32).toString('hex'),runId:grant.runId,ownedTurns:turns});await bindFixtureLoopback(web);return {origin:'http://127.0.0.1:'+web.address().port,ticket,withoutST:!fs.existsSync(path.join(f.program,'SillyTavern'))};
}
try{console.log(JSON.stringify(await start()));for await(const cmd of readline.createInterface({input:process.stdin,terminal:false})){if(cmd==='snapshot')console.log(JSON.stringify(snapshot()));else if(cmd==='restart'){await close(web);await close(bridge);console.log(JSON.stringify(await start()));}else if(cmd==='stop')break;}}
finally{await close(web);await close(bridge);await close(model);f.cleanup();}
