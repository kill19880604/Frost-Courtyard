// Actual native HTTP/Web + actual canonical trash Bridge handler; no real models, QQ or user data.
import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import readline from 'node:readline';
import {createHash,randomBytes} from 'node:crypto';
import {createFixture} from './native-workspace-fixture.mjs';
process.env.FROST_MANAGED_INSTALL='1'; // absolutely no legacy voice profile lookup
const {resolveTavernPaths}=await import('../../config/paths.mjs');
const {WorkspaceStore}=await import('../../workspace/store.mjs');
const {createNativeMediaTrashBackplane,createNativeMediaTrashLink}=await import('../../adapters/native-media-trash-link.mjs');
const {createNativeMediaBackplane,createNativeMediaLink}=await import('../../adapters/native-media-link.mjs');
const {TaskHub}=await import('../../tasks/hub.mjs');
const {createQQStateStore}=await import('../state-store.mjs');
const {historyJournal}=await import('../history-journal.mjs');
const {createHistoryCache}=await import('../history.mjs');
const {bindingId}=await import('../core.mjs');
const {trimJobs}=await import('../queue.mjs');
const {createNativeQQMediaOwner}=await import('../native-media-owner.mjs');
const {createNativeQQBackplane,createNativeQQLink}=await import('../../adapters/native-qq-link.mjs');
const {createNativeReadonlyRepository}=await import('../../native-workspace/repository.mjs');
const {createNativeWorkspaceServer}=await import('../../native-workspace/server.mjs');
const f=createFixture({write:true});
const env={FROST_MANAGED_PROFILE:'synthetic',FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:f.storage};
const paths=resolveTavernPaths({root:f.program,env}),mediaRoot=path.join(f.storage,'Library','Images','Web'),audioRoot=path.join(f.storage,'Library','Audio','Web');
const image=path.join(mediaRoot,'合成封面.png'),audio=path.join(audioRoot,'静音样本.wav'),referenced=path.join(mediaRoot,'引用封面.png');
const badHistory=path.join(f.storage,'Data','Conversations','Web','chats','actor-a','坏资料.jsonl');
fs.copyFileSync(image,referenced);
fs.appendFileSync(f.groupFile,'\n'+JSON.stringify({name:'合成群',mes:'参考',extra:{image:'/user/images/引用封面.png'}})+'\n');
const book=JSON.parse(fs.readFileSync(paths.workspaceFile,'utf8'));
book.media[0]={...book.media[0],origin:{name:'雪',chatId:'原历史',avatar:'actor-a.png'},recipe:{engine:'anima-aesthetic',prompt:'明确合成原配方',width:512,height:512,seed:130,steps:26,cfg:4},tags:['雪','封面']};
const qqRoot=path.join(f.storage,'Library','Images','QQ'),qqAudio=path.join(f.storage,'Library','Audio','QQ'),qqUser=path.join(paths.qqRuntimeDataDir,'user');
fs.mkdirSync(qqUser,{recursive:true});for(const [dir,name] of [[qqRoot,'images'],[qqAudio,'files']]){fs.mkdirSync(dir,{recursive:true});fs.symlinkSync(dir,path.join(qqUser,name),process.platform==='win32'?'junction':'dir');}
for(const name of ['QQ本机图.png','QQ外号图.png','QQ待同步.png','QQ引用图.png'])fs.copyFileSync(image,path.join(qqRoot,name));
const qa='1000001',qb='2000002',qaBinding=bindingId('private','1000010',qa),qbBinding=bindingId('private','2000020',qb);
const qqOrigin={name:'合成QQ角色',account:qa,bindingId:qaBinding,chatId:'QQ-'+qa+'-'+qaBinding},foreignOrigin={name:'不应显示',account:qb,bindingId:qbBinding,chatId:'QQ-'+qb+'-'+qbBinding};
const qqRecipe={workflow:'anima-preview.json',mode:'preview',prompt:'明确合成QQ原配方',resolvedPrompt:'明确合成QQ原配方',width:512,height:512,steps:10,scale:1,seed:13};
const qrow=(name,origin,recipe)=>({id:'qq:/user/images/'+name+'.png',type:'image',channel:'qq',url:'/user/images/'+name+'.png',title:name,created:5,origin,recipe,tags:[origin.account===qa?'本机QQ':'绝不可见']});
book.media.push(qrow('QQ本机图',qqOrigin,qqRecipe),qrow('QQ外号图',foreignOrigin,qqRecipe),qrow('QQ引用图',qqOrigin,qqRecipe));
fs.mkdirSync(paths.qqStoreDir,{recursive:true});const stateFile=path.join(paths.qqStoreDir,'state.json'),qqHistory=(id,account)=>path.join(paths.qqStoreDir,account+'-'+id+'.json');
fs.writeFileSync(stateFile,JSON.stringify({enabled:false,bindings:[{id:qaBinding,scopedId:qaBinding,account:qa,kind:'private',target:'1000010',character:'actor-a.png',label:qqOrigin.name,bindingVersion:1,imageMode:'preview',voiceMode:'preview'},{id:qbBinding,scopedId:qbBinding,account:qb,kind:'private',target:'2000020',character:'actor-b.png',label:foreignOrigin.name,bindingVersion:1,imageMode:'preview',voiceMode:'preview'}],jobs:[],seen:[]}));
fs.writeFileSync(qqHistory(qaBinding,qa),JSON.stringify([{role:'assistant',text:'合成QQ原位历史',time:'2025-01-01T00:00:00Z',output:[{type:'image',url:'/user/images/QQ待同步.png',title:'QQ待同步'},{type:'image',url:'/user/images/QQ引用图.png',title:'QQ引用图'}]}]));
const syncFile=path.join(mediaRoot,'待同步封面.png');fs.copyFileSync(image,syncFile);const historyFile=path.join(f.chats,'actor-a','原历史.jsonl');fs.appendFileSync(historyFile,'\n'+JSON.stringify({name:'雪',mes:'合成历史新增图',extra:{image:'/user/images/待同步封面.png'}})+'\n');
fs.mkdirSync(paths.drawingOutputDir,{recursive:true});
book.media.push({type:'image',channel:'web',url:'/user/images/引用封面.png',title:'引用封面',created:3});book.removedMedia??={};
fs.writeFileSync(paths.workspaceFile,JSON.stringify(book));
const shaBytes=b=>createHash('sha256').update(b).digest('hex'),shaFile=p=>fs.existsSync(p)?shaBytes(fs.readFileSync(p)):null;
const initial={image:shaFile(image),audio:shaFile(audio),referenced:shaFile(referenced)};
let bridge,web,store,link,qqState,qqJournal,owner;let activeQQ=qa,queueLaunches=0;
async function close(server){if(!server)return;server.closeAllConnections();await new Promise(r=>server.close(r));}
async function start(){
 const grant={token:randomBytes(32).toString('hex'),runId:'qa-native-trash-'+randomBytes(8).toString('hex')};
 store=new WorkspaceStore(paths.workspaceFile);
 qqState=createQQStateStore({file:stateFile});qqJournal=historyJournal(paths.qqStoreDir,createHistoryCache(),()=>{});
 owner=createNativeQQMediaOwner({paths,workspaceStore:store,getActiveAccount:()=>activeQQ,getBindings:()=>qqState.state.bindings,getPendingJobs:()=>qqState.state.jobs,getHistoryFile:qqHistory,peekPending:file=>qqJournal.peekPending(file),getDefaults:()=>({prefix:'fixture prefix',negative:'合成当前负词',loras:[],voiceName:'fixture'}),selectLoras:()=>{throw Error('no test lora');},commitMediaRegeneration:qqState.commitMediaRegeneration,trimJobs,capacityUsed:()=>qqState.state.jobs.length,maxBacklog:100,admitEngine:()=>{},launchQueue:()=>{queueLaunches++;}});
 const back=createNativeMediaTrashBackplane({grant,synthetic:true,paths,store,getQQScopes:owner.getQQScopes,getQQHistoryRows:owner.getQQHistoryRows,checkQQRetention:owner.checkQQRetention,previewRegeneration:owner.previewRegeneration,regenerateQQ:owner.regenerateQQ});
 const qq=createNativeQQBackplane({grant,synthetic:true,invoke:async(op,b)=>{
  if(op==='state')return {account:activeQQ,preferenceAccount:activeQQ,revision:1,online:true,enabled:false,desiredEnabled:false,bindings:qqState.state.bindings.filter(x=>x.account===activeQQ),jobs:qqState.state.jobs.filter(x=>x.account===activeQQ),characters:[{file:'actor-a.png',name:'合成角色'}],queue:{limit:100,used:qqState.state.jobs.length}};
  if(op==='connection')return {connected:true,provider:'fixture',transport:'isolated',tokenConfigured:false};
  if(op==='login-state')return {account:activeQQ,revision:1,canOpenControl:false,canQr:false,canRestore:false};
  if(op==='history'){if(b.account!==activeQQ)throw Object.assign(Error('scope'),{statusCode:403});const got=await owner.getQQHistoryRows([{account:b.account,bindingId:b.id}]);const messages=got[0].messages;return {account:b.account,id:b.id,historyRevision:shaBytes(JSON.stringify(messages)),start:0,end:messages.length,total:messages.length,hasOlder:false,associated:false,rows:messages.map((x,i)=>({index:i,role:x.role,time:x.time,text:x.text||'合成QQ原位历史',imageCount:0,attachments:[]}))};}
  throw Object.assign(Error('no external QQ action'),{statusCode:403});
 }});
 const hub=new TaskHub(),media=createNativeMediaBackplane({grant,synthetic:true,root:f.program,env,source:paths.webDataDir,getAgent:()=>{throw Error('no real engine');},getDrawing:()=>{throw Error('no real engine');},getComparison:()=>{throw Error('no real engine');},taskHub:hub,addMedia:x=>store.addMedia(x)});
 bridge=http.createServer((q,r)=>{
  if(q.url==='/_native-backend/v1/health'){
   if(q.method!=='GET'||q.headers['x-frost-native-backend']!==grant.token||q.headers['x-frost-native-run']!==grant.runId){r.writeHead(403);r.end();return;}
   r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));return;
  }
  void (async()=>{if(await back.handle(q,r)||await media.handle(q,r)||await qq.handle(q,r))return;r.writeHead(404);r.end();})();
 });
 await bindFixtureLoopback(bridge);
 link=createNativeMediaTrashLink({grant,port:bridge.address().port,synthetic:true});
 const mediaLink=createNativeMediaLink({grant,port:bridge.address().port,synthetic:true});const qqLink=createNativeQQLink({grant,port:bridge.address().port,synthetic:true});const repository=createNativeReadonlyRepository(paths,{writeEnabled:true,mediaTrashLink:link,mediaLink,qqLink});
 const ticket=randomBytes(32).toString('hex');
 web=createNativeWorkspaceServer({repository,bootToken:ticket,probeToken:randomBytes(32).toString('hex'),shutdownToken:randomBytes(32).toString('hex'),runId:grant.runId});
 await bindFixtureLoopback(web);
 return {origin:'http://127.0.0.1:'+web.address().port,ticket,initial,synthetic:true,managedProfile:paths.managedProfile,noRealEngine:true};
}
function snapshot(){
 const j=JSON.parse(fs.readFileSync(paths.workspaceFile,'utf8')),rows=Object.values(j.nativeMediaTrash||{});
 return {source:{image:shaFile(image),audio:shaFile(audio),referenced:shaFile(referenced)},
  listed:j.media.map(r=>r.title).sort(),tags:Object.fromEntries(j.media.map(r=>[r.title,r.tags||[]])),qqRegenerations:qqState.state.jobs.filter(r=>r.operation==='regenerate').map(r=>({id:r.id,account:r.account,sourceId:r.mediaSourceId})),qqSource:shaFile(path.join(qqRoot,'QQ本机图.png')),qqReference:shaFile(path.join(qqRoot,'QQ引用图.png')),queueLaunches,comparisonSaved:j.media.filter(r=>r.channel==='web'&&/^\/user\/images\/drawing-[a-f0-9-]+\.png$/.test(r.url||'')).map(r=>({title:r.title,sha:shaFile(path.join(mediaRoot,r.url.split('/').at(-1)))})),indexSha:shaFile(paths.workspaceFile),
  trash:rows.map(r=>({title:r.row.title,kind:r.kind,state:r.state,sha256:r.file.sha256,
   payload:shaFile(path.join(f.storage,'Library','Trash',...(r.channel==='qq'?['QQ',r.account,r.bindingId]:['Web','default-user']),r.kind,r.trashId,'payload'+path.extname(r.row.url))),
   cleanupPending:r.cleanupPending===true})),initial};
}
try{
 console.log(JSON.stringify(await start()));
 for await(const cmd of readline.createInterface({input:process.stdin,terminal:false})){
  if(cmd==='snapshot')console.log(JSON.stringify(snapshot()));
  else if(cmd==='restart'){await close(web);await close(bridge);await qqJournal.flush();await qqState.closeClean();console.log(JSON.stringify(await start()));}
  else if(cmd==='finish-local-queue'){for(const j of qqState.state.jobs)if(j.operation==='regenerate'&&j.status==='queued')j.status='done';await qqState.saveNow();console.log(JSON.stringify({finished:true}));}
  else if(cmd==='switch-to-B'){activeQQ=qb;console.log(JSON.stringify({active:true}));}
  else if(cmd==='switch-to-A'){activeQQ=qa;console.log(JSON.stringify({active:true}));}
  else if(cmd==='change-binding'){qqState.state.bindings[0].character='another-role.png';qqState.state.bindings[0].bindingVersion++;console.log(JSON.stringify({changed:true}));}
  else if(cmd==='restore-binding'){qqState.state.bindings[0].character='actor-a.png';qqState.state.bindings[0].bindingVersion--;console.log(JSON.stringify({changed:true}));}
  else if(cmd==='corrupt-history'){fs.writeFileSync(badHistory,'SYNTHETIC BAD JSONL');console.log(JSON.stringify({created:true}));}
  else if(cmd==='stop')break;
 }
}finally{await close(web);await close(bridge);if(qqJournal)await qqJournal.flush();if(qqState)await qqState.closeClean();f.cleanup();}


process.exit(0); // After owned servers and synthetic fixture are closed.
