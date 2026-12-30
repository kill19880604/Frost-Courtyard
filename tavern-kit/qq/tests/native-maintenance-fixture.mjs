// Ordinary isolated native Web using actual TaskHub, diagnostic and cleanup services.
import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import readline from 'node:readline';
import {once} from 'node:events';import {randomBytes} from 'node:crypto';
import {createFixture} from './native-workspace-fixture.mjs';
import {resolveTavernPaths} from '../../config/paths.mjs';
import {createNativeReadonlyRepository} from '../../native-workspace/repository.mjs';
import {createNativeWorkspaceServer} from '../../native-workspace/server.mjs';
import {createNativeMaintenanceBackplane,createNativeMaintenanceLink,maintenanceTaskVisible,safeMaintenanceTask} from '../../adapters/native-maintenance-link.mjs';
import {createGlobalCleanup} from '../../workspace/cleanup.mjs';
import {TaskHub} from '../../tasks/hub.mjs';
import {runReadOnlyDiagnostics} from '../../agent/read-only-diagnostics.mjs';
const f=createFixture({write:true}),env={FROST_MANAGED_INSTALL:'1',FROST_MANAGED_PROFILE:'synthetic',FROST_MANAGED_STORAGE:f.storage};
const paths=resolveTavernPaths({root:f.program,env}),root=path.join(f.storage,'Cache','ComfyUI','Managed','temp');
const old=new Date(Date.now()-12*86400000);fs.mkdirSync(root,{recursive:true});fs.mkdirSync(paths.qqStoreDir,{recursive:true});
const unused=path.join(root,'合成可清理.png'),used=path.join(root,'合成引用.png');
for(const x of [unused,used]){fs.writeFileSync(x,'fixture');fs.utimesSync(x,old,old);}
fs.appendFileSync(path.join(f.chats,'actor-a','原历史.jsonl'),'\n'+JSON.stringify({mes:'合成引用.png'})+'\n');
const cleanup=createGlobalCleanup({root:f.program,source:f.web,resolvedPaths:{...paths,desktopTopology:'native-no-st'},getProtected:()=>({})});
const hub=new TaskHub(),web=hub.create({kind:'text',label:'合成网页任务',scope:'fixture',cancellable:true,origin:{chatId:'原历史',avatar:'actor-a.png',name:'合成角色'}});
hub.onCancel(web.id,()=>hub.update(web.id,{status:'cancelled'}));
const current=hub.create({kind:'text',channel:'qq',label:'当前QQ任务',origin:{chatId:'QQ-fixture',account:'fixture-a',bindingId:'a'}});
const foreign=hub.create({kind:'text',channel:'qq',label:'非当前QQ任务',origin:{chatId:'QQ-fixture-b',account:'fixture-b',bindingId:'b'}});
const calls=[];
const grant={token:randomBytes(32).toString('hex'),runId:'maintenance-browser-'+randomBytes(8).toString('hex')};
const back=createNativeMaintenanceBackplane({grant,synthetic:true,async invoke(op,b){calls.push(op);
 if(op==='task-list')return {tasks:[...hub.tasks.values()].filter(t=>maintenanceTaskVisible(t,'fixture-a')).map(safeMaintenanceTask),performance:{uptimeMs:1250,rssMB:28,eventLoopP95Ms:2}};
 if(op==='task-cancel'){if(b.id!==web.id||b.confirmed!==true)throw Object.assign(Error('其他任务'),{statusCode:403});hub.cancel(web.id);return {ok:true};}
 if(op==='runtime-info')return {qq:'未连接',drawingOnline:false,voiceOnline:false};
 if(op==='diagnose')return runReadOnlyDiagnostics({symptom:b.symptom||'all',context:b,probes:{getGpuSnapshot:()=>null,probeVoice:async()=>({online:false,envExists:false,weightsReady:false,referenceReady:false}),probeDrawing:async()=>({online:false,readyGroups:0,totalGroups:0}),probeQQ:async()=>({online:false,job:null}),probeChat:async()=>({agyTripped:false,codexTripped:false})}});
 if(op==='space-list')return cleanup.scan();
 if(op==='space-remove'&&b.confirmed===true)return cleanup.remove(b.ids);
 throw Object.assign(Error('隔离维护不启动其他服务'),{statusCode:403});
}});
const bridge=http.createServer(async(q,r)=>{if(q.url==='/_native-backend/v1/health'){if(q.headers['x-frost-native-backend']!==grant.token||q.headers['x-frost-native-run']!==grant.runId){r.writeHead(403);return r.end();}r.writeHead(200,{'content-type':'application/json'});return r.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));}if(!await back.handle(q,r)){r.writeHead(404);r.end();}});
await bindFixtureLoopback(bridge);
const maintenanceLink=createNativeMaintenanceLink({grant,port:bridge.address().port,synthetic:true});
const repository=createNativeReadonlyRepository(paths,{writeEnabled:true,maintenanceLink});
const ticket=randomBytes(32).toString('hex'),server=createNativeWorkspaceServer({repository,bootToken:ticket,probeToken:randomBytes(32).toString('hex'),shutdownToken:randomBytes(32).toString('hex'),runId:grant.runId});
await bindFixtureLoopback(server);
try{console.log(JSON.stringify({origin:'http://127.0.0.1:'+server.address().port,ticket,synthetic:true}));
 for await(const command of readline.createInterface({input:process.stdin,terminal:false})){if(command==='stop')break;if(command==='snapshot')console.log(JSON.stringify({web:hub.tasks.get(web.id).status,current:hub.tasks.get(current.id).status,foreign:hub.tasks.get(foreign.id).status,unused:fs.existsSync(unused),used:fs.existsSync(used),calls}));}
}finally{for(const s of [server,bridge]){s.closeAllConnections();await new Promise(y=>s.close(y));}f.cleanup();}
