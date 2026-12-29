// Program-only slot promotion for layout v1. Never copy, merge or roll back Data.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {refsForSlot,componentMarker} from './slot-components.mjs';
const moduleDir=path.dirname(fileURLToPath(import.meta.url));
const resolveRoot=()=>[path.resolve(moduleDir,'../..'),path.resolve(moduleDir,'../../..')].find(f=>(fs.existsSync(path.join(f,'App','frost-layout-v1'))||fs.existsSync(path.join(f,'Runtime','Releases','switch.json'))));
const contract=JSON.parse(fs.readFileSync(path.join(moduleDir,'layout-v1.contract.json'),'utf8').replace(/^\uFEFF/,''));
const ensure=(ok,s)=>{if(!ok)throw Error(s)};
const inside=(root,rel)=>{const p=path.resolve(root,rel); ensure(p.startsWith(path.resolve(root)+path.sep),'Invalid relative path');return p};
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const same=(a,b)=>{const x=fs.statSync(a,{bigint:true}),y=fs.statSync(b,{bigint:true});return x.dev===y.dev&&x.ino!==0n&&x.ino===y.ino};
// The distributed module list is intentionally smaller than the full bundle
// (e.g. ST sources and licenses). Freeze/check all ordinary code, not just 195 entries.
const frozen='.frost-code-files.json';
function codeFiles(app,spec){
 const excluded=new Set([...Object.keys(spec.directories),...Object.keys(spec.files)].filter(k=>k.startsWith('App/')).map(k=>k.slice(4)));
 excluded.add('extensions/courtyard-workspace/runtime.json');excluded.add(frozen);
 const files={};
 function scan(base,rel=''){
  for(const e of fs.readdirSync(base,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))){
   const sub=rel?rel+'/'+e.name:e.name;if(excluded.has(sub))continue;
   const file=path.join(base,e.name);
   ensure(fs.realpathSync.native(file).toLowerCase()===path.resolve(file).toLowerCase(),'Unexpected mounted file: '+sub);
   if(e.isDirectory())scan(file,sub);else {ensure(e.isFile(),'Invalid slot entry: '+sub);files[sub]=sha(file)}
  }
 }
 scan(app);return files;
}
export function freezeCode(app,spec=contract){const rows=codeFiles(app,spec);fs.writeFileSync(path.join(app,frozen),JSON.stringify(rows,null,2)+'\n',{flag:'wx'});return Object.keys(rows).length}
export function inspect(root, app=path.join(root,'App'), {full=true,contractSpec=contract}={}){
 root=fs.realpathSync.native(root);ensure(fs.realpathSync.native(app)===path.resolve(app),'App slot cannot be an alias');
 ensure(fs.readFileSync(path.join(app,'frost-layout-v1'),'utf8').trim()==='1','Unsupported slot');
 const bindings=refsForSlot(root,app,contractSpec);contractSpec=bindings.spec;
 const counts={dirs:0,files:0,code:0};if(bindings.versioned)counts.versionedComponents=3;
 for(const [kind,mapping] of Object.entries({dirs:contractSpec.directories,files:contractSpec.files})){
   for(const [from,to] of Object.entries(mapping)){
    if(!full && !from.startsWith('App/'))continue;
    const a=from.startsWith('App/')?inside(app,from.slice(4)):inside(root,from), b=inside(root,to);
    ensure(fs.realpathSync.native(b).toLowerCase().startsWith(root.toLowerCase()+path.sep),'Target outside install');
    if(kind==='dirs')ensure(path.resolve(a).toLowerCase()!==fs.realpathSync.native(a).toLowerCase() && fs.realpathSync.native(a).toLowerCase()===fs.realpathSync.native(b).toLowerCase(),'Unexpected directory link: '+from);
    else ensure(!fs.lstatSync(a).isSymbolicLink() && same(a,b),'Detached data file: '+from);
    counts[kind]++;
   }
 }
 const m=JSON.parse(fs.readFileSync(path.join(app,'docs','RELEASE_MANIFEST.json'),'utf8').replace(/^\uFEFF/,''));
 ensure(!m.missingDependencies?.length && m.runtimeRequired?.length,'Invalid manifest');
 for(const row of [...m.runtimeRequired,m.desktop.executable]){
   const file=inside(app,row.path);
   ensure(fs.realpathSync.native(file).toLowerCase().startsWith(root.toLowerCase()+path.sep) && sha(file)===row.sha256,'Runtime file mismatch: '+row.path);counts.code++;
 }
 if(fs.existsSync(path.join(app,frozen))){
  const expected=JSON.parse(fs.readFileSync(path.join(app,frozen),'utf8')),live=codeFiles(app,contractSpec);
  ensure(Object.keys(live).length===Object.keys(expected).length && Object.keys(expected).every(k=>live[k]===expected[k]),'Full program snapshot changed');
  counts.packaged=Object.keys(live).length;
 }
 return counts;
}
export function inspectPublisher(root,candidate,{reference}={}){
 const exe=path.join(candidate,'Frost Courtyard.exe');
 const args=['-NoProfile','-NonInteractive','-File',path.join(moduleDir,'release-trust.ps1'),'-Candidate',exe,'-DestinationParent',root,'-ExecutionRoot',root,'-ProgramRoot',candidate];
 if(reference)args.push('-Reference',path.join(reference,'Frost Courtyard.exe'));
 if(process.env.FROST_PUBLISHER_THUMBPRINT)args.push('-ExpectedThumbprint',process.env.FROST_PUBLISHER_THUMBPRINT);
 const result=JSON.parse(execFileSync('pwsh',args,{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}));
 return result;
}
function verifyFixtureOverride(root,spec,slots){
 if(spec===contract)return;
 const temp=fs.realpathSync.native(os.tmpdir()),canonical=fs.realpathSync.native(root),rel=path.relative(temp,canonical);
 ensure(rel&&!rel.includes(path.sep)&&/^frost-演练 test-[a-zA-Z0-9_-]+$/.test(rel),'Custom contract is restricted to ordinary temporary fixtures');
 const marker=path.join(root,'.frost-synthetic-fixture');ensure(fs.existsSync(marker)&&fs.lstatSync(marker).isFile()&&fs.readFileSync(marker,'utf8')==='synthetic no executables','Missing isolated test fixture');
 for(const slot of slots)if(fs.existsSync(slot)){
  const p=path.join(slot,'Frost Courtyard.exe');
  ensure(fs.existsSync(p)&&fs.lstatSync(p).isFile()&&fs.statSync(p).size===2&&/^v[12]$/.test(fs.readFileSync(p,'utf8')),'Only synthetic two-byte fixture hosts are accepted with custom contracts');
 }
}
function requirePublisher(root,candidate,reference){
 const r=inspectPublisher(root,candidate,{reference});
 ensure(r.allowed===true,'RELEASE_TRUST_BLOCKED: '+r.reasons.join(', ')+'. The program slot, Windows policy and security attributes were not approved for promotion.');
}
// Slot names and the journal are fixed below the install. A previous directory is
// never overwritten. If Windows blocks a rename, the original App is restored.
export function promote(root,name,{contractSpec=contract,offline}={}){
 root=fs.realpathSync.native(root);ensure(offline===true,'Must verify app and managed writers are offline');
 ensure(/^[A-Za-z0-9_-]{1,80}$/.test(name),'Invalid slot');
 const slots=inside(root,'Runtime/Releases'), app=inside(root,'App'), next=inside(slots,name);
 ensure(fs.realpathSync.native(slots)===slots,'External release slots are not allowed');
 ensure(fs.existsSync(path.join(app,frozen)) && fs.existsSync(path.join(next,frozen)),'Both App slots must be frozen and verified');
 inspect(root,app,{full:false,contractSpec});inspect(root,next,{full:false,contractSpec});
 verifyFixtureOverride(root,contractSpec,[app,next]);
 const production=contractSpec===contract;
 if(production){requirePublisher(root,next,app);const b=refsForSlot(root,next,contract);ensure(b.versioned&&b.distributionDigest===process.env.FROST_DISTRIBUTION_SHA256,'APPROVED_COMPONENT_BINDINGS_REQUIRED');}
 const id='prev-'+Date.now()+'-'+randomUUID().slice(0,8),prev=inside(slots,id),jn=inside(slots,'switch.json'),lock=inside(slots,'switch.lock');
 ensure(!fs.existsSync(prev),'Busy; choose another instant');fs.mkdirSync(lock);
 fs.writeFileSync(path.join(lock,'owner.json'),JSON.stringify({pid:process.pid,time:Date.now()}));
 try{
   ensure(!fs.existsSync(jn),'Unfinished switch. Inspect switch.json before proceeding.');
   fs.writeFileSync(jn,JSON.stringify({previous:id,candidate:name},null,2),{flag:'wx',flush:true});
   try{fs.renameSync(app,prev);try{fs.renameSync(next,app)}catch(e){fs.renameSync(prev,app);throw e}}
   catch(e){if(fs.existsSync(app)&&!fs.existsSync(prev))fs.unlinkSync(jn);throw e}
   // Only the program directory changed. Slots reference the very same live data.
   try{inspect(root,app,{full:false,contractSpec});if(production)requirePublisher(root,app,prev)}
   catch(e){fs.renameSync(app,next);fs.renameSync(prev,app);fs.unlinkSync(jn);throw e}
   fs.unlinkSync(jn);return {previous:id,active:name,dataRestored:false};
 }finally{fs.unlinkSync(path.join(lock,'owner.json'));fs.rmdirSync(lock)}
}
export function recover(root,{offline,contractSpec=contract}={}){
 ensure(offline===true,'Must verify offline state');root=fs.realpathSync.native(root);
 const slots=inside(root,'Runtime/Releases'),app=inside(root,'App'),journal=inside(slots,'switch.json'),lock=inside(slots,'switch.lock');
 ensure(fs.realpathSync.native(slots)===slots,'External release slots are not allowed');
 const note=JSON.parse(fs.readFileSync(journal,'utf8'));
 ensure(/^prev-[A-Za-z0-9_-]+$/.test(note.previous)&&/^[A-Za-z0-9_-]{1,80}$/.test(note.candidate),'Invalid journal');
 const prev=inside(slots,note.previous),next=inside(slots,note.candidate), ready=p=>inspect(root,p,{full:false,contractSpec});
 verifyFixtureOverride(root,contractSpec,[app,prev,next]);
 // Never take over a live switch, nor guess who owns a malformed lock.
 if(fs.existsSync(lock)){
  const owner=JSON.parse(fs.readFileSync(path.join(lock,'owner.json'),'utf8'));
  ensure(Number.isSafeInteger(owner.pid)&&owner.pid>0,'Unidentified switch owner');
  let alive=true;try{process.kill(owner.pid,0)}catch(e){if(e.code==='ESRCH')alive=false;else throw e}ensure(!alive,'Switch process still active');
 }
 if(!fs.existsSync(app)&&fs.existsSync(prev)&&fs.existsSync(next)){ready(prev);fs.renameSync(prev,app)}
 else if(fs.existsSync(app)&&fs.existsSync(prev)&&!fs.existsSync(next)){
  try{ready(app);if(contractSpec===contract)requirePublisher(root,app,prev)}catch{ready(prev);fs.renameSync(app,next);fs.renameSync(prev,app)}
 }else if(fs.existsSync(app)&&!fs.existsSync(prev)&&fs.existsSync(next))ready(app);
 else throw Error('Unrecognized slot topology; keep all directories for review');
 ready(app);fs.unlinkSync(journal);if(fs.existsSync(lock)){fs.unlinkSync(path.join(lock,'owner.json'));fs.rmdirSync(lock)}
 return {recovered:true,dataRestored:false};
}
function assertOffline(root){
 const ps="Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.ProcessId -ne [int]$env:FROST_INSPECT_PID -and ($_.Name -like 'Frost Courtyard*' -or (($_.Name -match '^(node|python|pythonw|LuckyLillia).*') -and (($_.CommandLine -like ('*'+$env:FROST_INSPECT_ROOT+'*')) -or ($_.ExecutablePath -like ($env:FROST_INSPECT_ROOT+'*'))))) } | Measure-Object | Select-Object -ExpandProperty Count";
 const out=execFileSync('powershell.exe',['-NoProfile','-Command',ps],{windowsHide:true,encoding:'utf8',env:{...process.env,FROST_INSPECT_ROOT:root,FROST_INSPECT_PID:String(process.pid)}});ensure(out.trim()==='0','Close Frost and its managed services first; no process was stopped.');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const root=resolveRoot();ensure(root,'Run from installed Docs/Operations or Source/deployment/Operations');
  if(process.argv[2]==='offline-status'){assertOffline(root);console.log('No managed writers detected.')}
  else if(process.argv[2]==='trust'){const id=process.argv[3];if(id)ensure(/^[A-Za-z0-9_-]{1,80}$/.test(id),'Invalid slot');console.log(JSON.stringify(inspectPublisher(root,id?inside(root,'Runtime/Releases/'+id):inside(root,'App'),{reference:id?inside(root,'App'):null}),null,2))}
  else if(process.argv[2]==='promote' && process.argv[4]==='--offline-apply'){assertOffline(root);console.log(promote(root,process.argv[3],{offline:true}))}
  else if(process.argv[2]==='recover' && process.argv[3]==='--offline-apply'){assertOffline(root);console.log(recover(root,{offline:true}))}
  else if(!process.argv[2] || process.argv[2]==='verify'){const id=process.argv[3];if(id){ensure(/^[A-Za-z0-9_-]{1,80}$/.test(id),'Invalid slot');console.log(inspect(root,inside(root,'Runtime/Releases/'+id),{full:false}))}else console.log(inspect(root))}
  else throw Error('verify | promote <prepared-slot> --offline-apply');
 }catch(e){console.error(e.message);process.exitCode=1}
}
