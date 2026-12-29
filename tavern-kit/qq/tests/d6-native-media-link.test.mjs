import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import http from 'node:http';import {randomUUID,createHash,randomBytes} from 'node:crypto';import {setTimeout as wait} from 'node:timers/promises';
import {createNativeMediaBackplane,createNativeMediaLink} from '../../adapters/native-media-link.mjs';
import {createNativeTools,fixtureTile,silentFixture} from '../../native-workspace/tools.mjs';
import {TaskHub} from '../../tasks/hub.mjs';import {digestFiles} from '../../../deployment/Programs-B/files.mjs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const sha=b=>createHash('sha256').update(b).digest('hex'),j=x=>JSON.stringify(x);
function fixture(t,synthetic){
 const temp=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'frost-medialink-')),storage=path.join(temp,'storage'),root=path.join(temp,'Programs',synthetic?'Frost Courtyard QA':'Frost Courtyard','versions','r1'),source=path.join(storage,'Data','Settings','Web','default-user');
 fs.mkdirSync(root,{recursive:true});fs.mkdirSync(source,{recursive:true});fs.writeFileSync(path.join(source,'settings.json'),'{"username":"QA"}');if(synthetic)fs.writeFileSync(path.join(storage,'.frost-b-synthetic'),'FROST_SYNTHETIC_B_V2');
 t.after(()=>{const p=fs.realpathSync.native(temp);if(p===temp&&path.basename(p).startsWith('frost-medialink-'))fs.rmSync(p,{recursive:true});});
 const profile=synthetic?'synthetic':'production',env={FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:storage};
 const files={},components={},engines={},add=(n,content,id)=>{const f=path.join(root,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,content);files[n]={bytes:Buffer.byteLength(content),sha256:sha(content),component:id};};
 for(const e of ['comfyui','voice']){
   const base='engines/'+e;components[e]={kind:'vendor-authenticated',roots:[base],dependencies:[],sourceSha256:sha(e)};add(base+'/python.exe','inert mock program',e);
   add(base+'/entry.py','inert test file',e);if(e==='comfyui')fs.mkdirSync(path.join(root,base,'custom_nodes'));
   engines[e]={state:'enabled',component:e,executable:base+'/python.exe',sha256:files[base+'/python.exe'].sha256,cwd:base,fixedArgs:[],entryFiles:[base+'/entry.py'],...(e==='comfyui'?{pluginRoot:base+'/custom_nodes',pluginIds:[]}: {dataLoaderVerified:true})}; // inert test approval only; no runtime code or model is loaded
 }
 function enroll(){
  const rows=Object.entries(files).map(([n,x])=>[n,x.sha256]).sort(([a],[b])=>a.localeCompare(b,'en'));const distributionDigest=sha(j(rows)),execution={schema:2,releaseId:'r1',engines,plugins:{}};
  const distribution=j({schema:1,digest:distributionDigest,files:Object.fromEntries(rows)}),marker=j({schema:2,releaseId:'r1',mode:'managed',profile,storageRoot:storage,distributionDigest});
  const exec=j(execution),book={schema:2,releaseId:'r1',profile,approvalSha256:sha('inert-fake-approved'),sourceDigest:sha(j(Object.entries(components).map(([k,v])=>[k,v.kind,v.sourceSha256]).sort(([a],[b])=>a.localeCompare(b,'en')))),contentDigest:digestFiles(files),distributionDigest,files,components,installSha256:sha(marker),executionSha256:sha(exec),distributionLedgerFileSha256:sha(distribution)};
  for(const [f,c] of [['frost-install-v2.json',marker],['frost-execution-v2.json',exec],['.frost-program-v2.json',j(book)],['.frost-distribution.json',distribution]])fs.writeFileSync(path.join(root,f),c);
 }
 enroll();const paths={managed:true,managedProfile:profile,desktopTopology:'native-no-st',storageRoot:storage,webDataDir:source};
 return {paths,root,source,env,engines,enroll};
}
async function paired(t,f,synthetic,{drawing,agent}={}){
 const grant={token:randomBytes(32).toString('hex'),runId:randomUUID()},hub=new TaskHub();
 const backend=createNativeMediaBackplane({grant,synthetic,root:f.root,env:f.env,source:f.source,taskHub:hub,getDrawing:()=>drawing,getAgent:()=>agent,getResourceManager:()=>({snapshot:()=>({})})});
 const host=http.createServer((req,res)=>{if(req.url==='/_native-backend/v1/health'){
  res.end(j({appIdentity:'frost-native-bridge',runId:grant.runId,protocol:1,synthetic}));return;
 }void backend.handle(req,res).then(handled=>{if(!handled){res.statusCode=404;res.end();}});});
 await new Promise(r=>host.listen(0,'127.0.0.1',r));t.after(()=>{host.close();host.closeAllConnections();});
 const port=host.address().port,link=createNativeMediaLink({grant,port,synthetic});
 const run=createNativeTools({paths:f.paths,settingsFile:()=>path.join(f.source,'settings.json'),mediaLink:link});
 return {run,link,grant,port,hub};
}
const ready=(run,requestId,status='done')=>{return (async()=>{for(let i=0;i<80;i++){const row=(await run('tools-state',{})).recent.find(x=>x.id===requestId);if(row?.status===status)return row;await wait(40);}throw Error('task did not reach '+status);})();};
test('same nonce-bound canonical HTTP media route for isolated native work: state, generation, cancellation and output SHA; no real peers',async t=>{
 const f=fixture(t,true),p=await paired(t,f,true,{drawing:{start(){assert.fail('no real drawing');}},agent:{executeSingleStep(){assert.fail('no real voice');}}});
 const {run,link,port,grant}=p;
 assert.equal((await (await fetch('http://127.0.0.1:'+port+'/_native-backend/v1/media/state',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status),403);
 assert.equal((await fetch('http://127.0.0.1:'+port+'/_native-backend/v1/media/state',{method:'POST',headers:{'Content-Type':'application/json','X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId,'Origin':'http://127.0.0.1'},body:'{}'})).status,403);
 const state=await run('tools-state',{});assert.equal(state.resources.backendOwned,true);assert.equal(state.resources.live,false);
 for(const kind of ['image','voice']){
  const r=kind==='image'?{...state.drafts.image.recipe,prompt:'Synthetic',seed:23}:{...state.drafts.voice.recipe,text:'合成夹具'};
  const requestId=randomUUID();await run('tools-run',{kind,recipe:r,mode:'fixture',requestId});await ready(run,requestId);
  const res=await run('tools-result',{requestId}),b=Buffer.from(res.result.media.base64,'base64');
  assert.equal(res.result.inference,false);assert.equal(sha(b),res.result.media.sha256);
  assert.deepEqual(b,kind==='image'?fixtureTile(23):silentFixture());
 }
 const requestId=randomUUID(),recipe={...state.drafts.image.recipe,prompt:'Cancel fixture'};
 await run('tools-run',{kind:'image',mode:'fixture',recipe,requestId});await run('tools-cancel',{requestId});await ready(run,requestId,'cancelled');
 await assert.rejects(run('tools-result',{requestId}),{status:409});await assert.rejects(link.start({kind:'image',mode:'generate',recipe,requestId:randomUUID()}),{status:403});
});
test('production-shaped independently ledgered inert components open the same route to original drawing/voice contracts, not a permanent 503',async t=>{
 const f=fixture(t,false),calls=[],jobs=new Map(),bytes=fixtureTile(17);
 const drawing={start(r){calls.push(['drawing.start',r]);const id=randomUUID();jobs.set(id,{id,status:'done',phase:'fake engine result',result:{saved:false}});return jobs.get(id);},
  status:id=>jobs.get(id),draft:()=>bytes,async save(id){calls.push(['drawing.save',id]);const url='/user/images/drawing-'+id+'.png',p=path.join(f.source,url.slice(1));fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,bytes);jobs.get(id).result={saved:true,mediaUrl:url};return jobs.get(id);},cancel(){assert.fail('not active')}};
 const agent={async executeSingleStep(o){calls.push(['agent.executeSingleStep',o.args,o.task.kind]);const url='/user/files/agent-'+randomUUID()+'.wav',p=path.join(f.source,url.slice(1));fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,silentFixture());return {artifact:{type:'audio',url},duration:.125};}};
 const {run,link}=await paired(t,f,false,{drawing,agent}),state=await run('tools-state',{});
 assert.deepEqual(state.resources.capabilities,{image:true,voice:true});
 let requestId=randomUUID(),recipe={...state.drafts.image.recipe,prompt:'Mock frozen image recipe',seed:17};await run('tools-run',{kind:'image',mode:'generate',recipe,requestId});
 const image=await run('tools-result',{requestId});assert.equal(image.task.canConfirm,true);assert.equal(image.result.inference,true);assert.equal(image.result.media.sha256,sha(bytes));
 assert.equal((await run('tools-confirm',{requestId})).saved,true);assert.equal((await run('tools-result',{requestId})).result.media.sha256,sha(bytes));
 requestId=randomUUID();const vr={mode:'quality',speed:.85,text:'Mock voice request'};await run('tools-run',{kind:'voice',mode:'generate',recipe:vr,requestId});await ready(run,requestId);
 assert.equal((await run('tools-result',{requestId})).result.media.sha256,sha(silentFixture()));
 assert.equal(calls[0][0],'drawing.start');assert.equal(calls[0][1].seed,17);assert.equal(calls[1][0],'drawing.save');assert.deepEqual(calls[2],['agent.executeSingleStep',vr,'audio']);
 f.engines.voice={state:'disabled',reason:'fixture disables reviewed voice'};f.enroll();const disabled=await run('tools-state',{});assert.equal(disabled.resources.capabilities.voice,false);
 await assert.rejects(run('tools-run',{kind:'voice',mode:'generate',recipe:vr,requestId:randomUUID()}),{status:503});assert.equal(calls.length,3);
});
test('F7 executable-host admission emits only the frozen slot-relative media contract and denies changes, never runs engines',t=>{
 const f=fixture(t,false),dir=path.join(f.root,'tavern-kit/config');fs.mkdirSync(dir,{recursive:true});
 for(const leaf of ['managed-engine-launch.mjs','managed-execution.mjs','managed-layout.mjs','model-system-tool.mjs'])fs.copyFileSync(fileURLToPath(new URL('../../config/'+leaf,import.meta.url)),path.join(dir,leaf));
 const cli=path.join(dir,'managed-engine-launch.mjs'),env={...f.env,FROST_MANAGED_PROFILE:'production',SystemRoot:process.env.SystemRoot};
 const invoke=id=>spawnSync(process.execPath,[cli,id],{cwd:f.root,env,windowsHide:true,encoding:'utf8'});
 for(const id of ['comfyui','voice']){const r=invoke(id);assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),{schema:1,releaseId:'r1',id,executable:'engines/'+id+'/python.exe',cwd:'engines/'+id,fixedArgs:[]});}
 assert.notEqual(invoke('qq').status,0);
 fs.appendFileSync(path.join(f.root,'engines/voice/entry.py'),'changed');const changed=invoke('voice');assert.notEqual(changed.status,0);assert.equal(changed.stdout,'');
});

