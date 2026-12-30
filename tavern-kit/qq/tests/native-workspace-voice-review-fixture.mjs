// Independent review fixture: actual native server, canonical voice profile and
// model overview backends, no real providers, microphone or GPU engine.
import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import readline from 'node:readline';
import {randomBytes,createHash} from 'node:crypto';
import {createFixture} from './native-workspace-fixture.mjs';
import {createModelsAndProvidersRoutes} from '../../workspace/models.mjs';
import {createNativeVoiceProfileBackplane,createNativeVoiceProfileLink} from '../../adapters/native-voice-profile-link.mjs';
import {createNativeMaintenanceBackplane,createNativeMaintenanceLink} from '../../adapters/native-maintenance-link.mjs';
import {createNativeWorkspaceServer} from '../../native-workspace/server.mjs';
import {createNativeReadonlyRepository} from '../../native-workspace/repository.mjs';
import {resolveTavernPaths} from '../../config/paths.mjs';
const f=createFixture({write:true});const sha=b=>createHash('sha256').update(b).digest('hex'),json=v=>Buffer.from(JSON.stringify(v));
const root=f.program,releaseId=path.basename(root),marker={...JSON.parse(fs.readFileSync(path.join(root,'frost-install-v2.json'))),desktopTopology:'native-no-st'};
const execution={schema:2,releaseId,engines:Object.fromEntries(['voice','comfyui','gpu-probe','qq-worker-server','qq-worker-browser'].map(k=>[k,{state:'disabled'}]))};
const book={schema:2,releaseId,profile:'synthetic',desktopTopology:'native-no-st',sourceDigest:'b'.repeat(64),contentDigest:'c'.repeat(64),distributionDigest:marker.distributionDigest,installSha256:sha(json(marker)),executionSha256:sha(json(execution))};
const state={schema:2,known:{[releaseId]:{bookSha256:sha(json(book)),sourceDigest:book.sourceDigest,contentDigest:book.contentDigest,storageRoot:f.storage}}};
for(const [p,v] of [[path.join(root,'frost-install-v2.json'),marker],[path.join(root,'frost-execution-v2.json'),execution],[path.join(root,'.frost-program-v2.json'),book],[path.join(path.dirname(path.dirname(root)),'managed-state-v2.json'),state]])fs.writeFileSync(p,json(v));
const a=path.join(f.chats,'actor-a','原历史.jsonl');
fs.appendFileSync(a,[{name:'角色',is_user:false,mes:'助手末条带思考的合成正文',extra:{reasoning:'only fixture'}},{name:'合成用户',is_user:true,mes:'末条用户不是回复'},{name:'系统',is_user:false,is_system:true,mes:'不可朗读的合成系统'}].map(v=>JSON.stringify(v)).join('\n')+'\n');
fs.writeFileSync(f.groupFile,[{chat_metadata:{integrity:'group-fixture'}},{name:'群角色',is_user:false,mes:'群较早合成回复',original_avatar:'actor-a.png'},{name:'合成用户',is_user:true,mes:'群用户输入'},{name:'群角色',is_user:false,mes:'群最新带思考合成回复',original_avatar:'actor-a.png',extra:{reasoning:'only fixture'}},{name:'系统',is_user:false,is_system:true,mes:'群系统不可朗读'},{name:'合成用户',is_user:true,mes:'群尾部输入'}].map(v=>JSON.stringify(v)).join('\n')+'\n');
const longTail=Array.from({length:70},(_,i)=>i%2?{name:'系统',is_user:false,is_system:true,mes:'合成系统尾 '+i}:{name:'合成用户',is_user:true,mes:'合成用户尾 '+i});
const longSolo=path.join(f.chats,'actor-a','跨页语音.jsonl'),longGroup=path.join(path.dirname(f.groupFile),'group-voice-long.jsonl');
function longHistory(file,identity,target,group=false){const rows=[{chat_metadata:{integrity:identity}},...Array.from({length:32},(_,i)=>({name:'合成用户',is_user:true,mes:'较早用户合成 '+i})),{name:'合成角色',is_user:false,mes:target,...(group?{original_avatar:'actor-a.png'}:{}),extra:{reasoning:'only fixture'}},...longTail,{name:'合成角色媒体',is_user:false,mes:'此媒体正文可逐条朗读但不是旧快捷的目标',extra:{media:[{type:'image',url:'/user/images/合成封面.png'}]}}];fs.writeFileSync(file,rows.map(v=>JSON.stringify(v)).join('\n')+'\n');}
longHistory(longSolo,'solo-voice-long','跨页单角合法合成回复');longHistory(longGroup,'group-voice-long','跨页群角色合法合成回复',true);
const groupIndex=path.join(f.storage,'Data','Conversations','Web','groups','group-fixture.json'),gi=JSON.parse(fs.readFileSync(groupIndex));gi.chats.push('group-voice-long');fs.writeFileSync(groupIndex,JSON.stringify(gi));f.files.push(longSolo,longGroup);
const baseline=f.snapshot();const fakeSecret='SYNTHETIC_PRIVATE_KEY_NOT_REAL_1234567890';
fs.writeFileSync(path.join(f.web,'secrets.json'),json({api_key_deepseek:fakeSecret}));
let engineCalls=0,modelCalls=0;const forbidden=http.createServer((q,r)=>{engineCalls++;r.writeHead(500).end();});
await bindFixtureLoopback(forbidden);const engine='http://127.0.0.1:'+forbidden.address().port;
const modelOptions={root:f.program,source:f.web,dataDir:path.join(f.storage,'Data','Settings','Bridge'),voiceUrl:engine,comfyUrl:engine,gatewayUrl:engine,json(){},readWebSettings:()=>JSON.parse(fs.readFileSync(path.join(f.web,'settings.json')))};
let models=createModelsAndProvidersRoutes(modelOptions);const grant={runId:'qa-independent-voice-'+randomBytes(6).toString('hex'),token:randomBytes(32).toString('hex')};
const voice=createNativeVoiceProfileBackplane({grant,synthetic:true,invoke:(op,b)=>models.nativeVoiceProfiles(op,b,{synthetic:true})});
let overviewCache;
const maintenance=createNativeMaintenanceBackplane({grant,synthetic:true,invoke:async(op,b)=>{
 if(op==='model-overview'){modelCalls++;overviewCache=await models.nativeModelOverview({synthetic:true});return overviewCache;}
 if(op==='model-download-status')return overviewCache?.download??{running:false,lines:[],status:'idle'};
 // Runtime tab is merely an empty synthetic setup, not a tested maintenance backend.
 if(op==='task-list')return {tasks:[],performance:{uptimeMs:0,rssMB:0,eventLoopP95Ms:0}};
 if(op==='runtime-info')return {};
 throw Object.assign(Error('Independent fixture forbids this unrelated operation'),{status:503});
}});
const server=http.createServer(async(req,res)=>{
 if(req.url==='/_native-backend/v1/health'){res.end(json({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));return;}
 if(await voice.handle(req,res)||await maintenance.handle(req,res))return;res.writeHead(404).end();
});
await bindFixtureLoopback(server);const port=server.address().port;
const voiceProfileLink=createNativeVoiceProfileLink({grant,port,synthetic:true}),maintenanceLink=createNativeMaintenanceLink({grant,port,synthetic:true});
const paths=resolveTavernPaths({root});
const repository=createNativeReadonlyRepository(paths,{writeEnabled:true,voiceProfileLink,maintenanceLink});
const ticket=randomBytes(32).toString('hex');const web=createNativeWorkspaceServer({repository,bootToken:ticket,probeToken:randomBytes(32).toString('hex'),shutdownToken:randomBytes(32).toString('hex'),runId:grant.runId});
await bindFixtureLoopback(web);
const origin='http://127.0.0.1:'+web.address().port;
try{
 console.log(JSON.stringify({origin,ticket}));
 for await(const cmd of readline.createInterface({input:process.stdin,terminal:false})){
  if(cmd==='snapshot'){const v=await models.nativeVoiceProfiles('list',{}, {synthetic:true});const raw=JSON.stringify(overviewCache??{});console.log(JSON.stringify({engineCalls,modelCalls,profiles:v.profiles.length,desiredId:v.desiredId||'',appliedId:v.appliedId||'',originalHistoryUnchanged:JSON.stringify(f.snapshot())===JSON.stringify(baseline),noAbsoluteFixturePath:![f.base,f.storage,f.program].some(p=>raw.includes(p)||raw.includes(JSON.stringify(p).slice(1,-1))),noFullSyntheticSecret:!raw.includes(fakeSecret),hostHardwareMetricsPresent:typeof overviewCache?.hardware?.ramTotalGB==='number'}));}
  else if(cmd==='wrong-id'){const errors=[];for(const op of ['audio','activate','delete']){try{await voiceProfileLink.request(op,{id:'voice-does-not-exist',...(op==='activate'?{allowOffline:true}:{})});errors.push(0);}catch(e){errors.push(e.statusCode||e.status);}}console.log(JSON.stringify({errors}));}
  else if(cmd==='stop')break;
 }
}finally{web.closeAllConnections();await new Promise(r=>web.close(r));server.closeAllConnections();await new Promise(r=>server.close(r));forbidden.closeAllConnections();await new Promise(r=>forbidden.close(r));f.cleanup();}
