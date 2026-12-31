// Side-by-side B only. Never copy an unadmitted release into Programs, move storage, edit Windows policy, or execute a staged program.
import {verifyCloudRecoveries} from './cloud-recovery.mjs';import {verifySyntheticStorage} from './synthetic-storage.mjs';import {takeApproved,pinnedJson} from './reviewed-source.mjs';import {runSystemPS,systemShell} from './system-windows.mjs';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';import {randomUUID,randomBytes} from 'node:crypto';import {execFileSync} from 'node:child_process';
import {sha,need,ordinary,scan,digestFiles,knownEngines,validateExecution,hfile,hex,id,pathsEqual,within,safeRel,readJson,writeJson} from './files.mjs';
import {knownPrograms,requireProtected,inspectBoundaries,reader} from './boundary.mjs';
import {checkCatalog,inspectAdmission,desktopTopology,compatUI,nativeUI,marker,execution,installedBook,distributionBook,verifyDistribution,verifyDeferredDecision,verifyNativeReceipts} from './authority.mjs';
const here=path.dirname(fileURLToPath(import.meta.url));
export const implementation={nativeController:path.join(here,'native-controller.mjs'),cloudRecovery:path.join(here,'cloud-recovery.mjs'),largeImmutableCopy:path.join(here,'immutable-copy.ps1'),fixtureBuilder:path.join(here,'synthetic-storage.mjs'),cli:path.join(here,'cli.mjs'),reviewedSource:path.join(here,'reviewed-source.mjs'),windowsHost:systemShell,installerNode:process.execPath,systemForm:path.join(here,'system-windows.mjs'),installer:path.join(here,'installer.mjs'),files:path.join(here,'files.mjs'),authority:path.join(here,'authority.mjs'),boundary:path.join(here,'boundary.mjs'),windowsBoundary:reader};
const special=new Set([marker,execution,installedBook,distributionBook]);
const stateFile=root=>path.join(root,'managed-state-v2.json'),slot=(root,v)=>{need(id(v),'Invalid release ID');return path.join(root,'versions',v)};
const journal=root=>path.join(root,'operation-lock');
function synthetic(spec){
 if(!spec.fixture)return null;const top=fs.realpathSync.native(spec.fixture),scratch=fs.realpathSync.native(os.tmpdir());
 need(pathsEqual(path.dirname(top),scratch)&&/^frost-b-synthetic-[a-zA-Z0-9_-]+$/.test(path.basename(top))&&fs.readFileSync(path.join(top,'.fixture-only'),'utf8')==='NO EXECUTABLES - synthetic B contract','Fixture mode accepts only dedicated temporary synthetic records');
 const protectedArea=path.join(top,'protected'),programs=path.join(protectedArea,'Programs'),storage=path.join(top,'private-fixture');need(pathsEqual(spec.storage,storage),'Wrong synthetic storage root');
 function protect(paths){for(const p of paths){if(Object.values(implementation).some(f=>pathsEqual(f,p)))continue;need(within(protectedArea,p)&&fs.existsSync(p)&&pathsEqual(fs.realpathSync.native(p),p),'Synthetic boundary refuses this path');}return {ok:true};}
 const signed=()=>{};function guardedScan(p){need(within(protectedArea,p),'Synthetic source outside fixture');const d=scan(p);for(const [n,row] of Object.entries(d.files)){need(row.bytes<300&&fs.readFileSync(path.join(p,n),'utf8').startsWith('SYNTHETIC FROST B '),'Real code cannot enter a fixture');}return {keys:Object.keys(d.files),rows:d.files,dirs:d.dirs};}
 return {top,programs,protect,vendors:signed,scan:guardedScan};
}
function context(spec){
 need(['production','synthetic'].includes(spec.profile)&&path.isAbsolute(spec.storage),'Honor a specific profile and independent storage root');
 ordinary(spec.storage,true);const tag=path.join(spec.storage,'.frost-b-synthetic');if(spec.profile==='synthetic'){ordinary(tag);need(fs.readFileSync(tag).equals(Buffer.from('FROST_SYNTHETIC_B_V2','ascii')),'Dedicated synthetic S0 storage marker required');}else{need(!fs.existsSync(tag),'Synthetic data is not production storage');}const fixture=synthetic(spec),parent=fixture?fixture.programs:knownPrograms(),product=spec.profile==='production'?'Frost Courtyard':'Frost Courtyard QA';
 if(fixture)need(spec.profile==='synthetic','Fixtures can never represent production');
 const root=path.join(parent,product);need(!within(spec.storage,root)&&!within(root,spec.storage),'Data and program may not overlap');
 const protect=fixture?.protect||requireProtected;
 const local=path.dirname(parent),stateParent=path.join(local,product,'ManagedState');
 const managedState=(release)=>spec.profile==='synthetic'?path.join(stateParent,release):path.join(stateParent,'production');
 return {fixture,parent,root,protect,local,profile:spec.profile,stateParent,managedState};
}
function checkStateLocation(ctx,version){const final=ctx.managedState(version),targets=[ctx.local,path.dirname(ctx.stateParent),ctx.stateParent,final,path.join(final,'WebView2'),path.join(final,'Temp'),path.join(final,'compute-cache')];for(const p of targets){if(fs.existsSync(p)){ordinary(p,true);ctx.protect([p]);}}if(fs.existsSync(final)){const mark=path.join(final,'.frost-managed-state-v2.json');if(fs.existsSync(mark)){ordinary(mark);ctx.protect([mark]);const m=readJson(mark);need(m.schema===2&&m.purpose==='fresh-program-browser-state'&&m.profile===ctx.profile&&m.stateId===(ctx.profile==='production'?'production':version),'Unrecognized managed browser state marker');}else need(fs.readdirSync(final).length===0,'Unknown browser state exists; no unreviewed cache imported');}return {final,targets};}
function provisionState(ctx,version){const d=checkStateLocation(ctx,version);let base=ctx.local;for(const name of path.relative(ctx.local,d.final).split(path.sep)){base=path.join(base,name);createChecked(base,ctx);}const known=path.join(d.final,'.frost-managed-state-v2.json');if(fs.existsSync(known)){const x=readJson(known);need(x.schema===2&&x.purpose==='fresh-program-browser-state'&&x.profile===ctx.profile&&x.stateId===(ctx.profile==='production'?'production':version),'Unrecognized managed browser state marker');}
 else{need(fs.readdirSync(d.final).length===0,'Unknown browser state exists; no unreviewed cache imported');writeJson(known,{schema:2,purpose:'fresh-program-browser-state',profile:ctx.profile,stateId:ctx.profile==='production'?'production':version});}
 ctx.protect([known]);for(const n of ['WebView2','Temp','compute-cache'])createChecked(path.join(d.final,n),ctx);return d.final;}
export function preflightB({programSources=[],storage,profile='production'}){
 const cx=context({storage,profile}),{root,parent}=cx;try{const stateLocations=checkStateLocation(cx,'pending-synthetic-id');const checks=[...new Set([parent,...Object.values(implementation),...programSources].map(p=>path.resolve(p)))];
 const r=inspectBoundaries(checks),pick=p=>r.checks.find(v=>pathsEqual(v.path,p));const src=programSources.map((p,i)=>({source:i+1,zone:pick(p)?.zone??null,integrity:pick(p)?.integrity??null,locationOK:pick(p)?.ok??false}));
 return {profile,proposedPath:root,parentLocationOK:pick(parent)?.ok??false,locationsPass:r.ok,toolLocationOK:Object.values(implementation).every(p=>pick(p)?.ok),sources:src,canDeploy:false,reason:'Read-only location evidence only. A complete independent origin / approved capability closure is still required.',managedState:stateLocations.final,managedStateBoundaryChecked:true,programWritten:false,storageTouched:false,shortcutChanged:false};
 }catch(e){return {profile,proposedPath:root,parentLocationOK:null,locationsPass:false,readerCompleted:false,canDeploy:false,reason:'Native Windows policy or boundary checks denied the read; no interpreter fallback or policy change was attempted.',errorClass:e.code||String(e.message).split('\n')[0].slice(0,120),programWritten:false,storageTouched:false,shortcutChanged:false};}
}
function readState(root){const f=stateFile(root);if(!fs.existsSync(f))return {schema:2,current:null,previous:null,accepted:null,known:{},knownShortcuts:[]};
 const v=readJson(f);need(v.schema===2&&v.known&&typeof v.known==='object'&&Array.isArray(v.knownShortcuts)&&[v.current,v.previous].every(n=>n===null||(id(n)&&Object.hasOwn(v.known,n))),'Invalid managed installation state');return v;}
function save(root,s){const tmp=path.join(root,'.state-'+randomUUID()+'.json');writeJson(tmp,s);fs.renameSync(tmp,stateFile(root));}
function locked(ctx,op){ctx.protect([ctx.root]);const l=journal(ctx.root);fs.mkdirSync(l);try{writeJson(path.join(l,'owner.json'),{pid:process.pid,started:new Date().toISOString()});return op()}finally{fs.unlinkSync(path.join(l,'owner.json'));fs.rmdirSync(l);}}
function createChecked(p,ctx){if(!fs.existsSync(p))fs.mkdirSync(p);ordinary(p,true);ctx.protect([p]);}
// The physical Windows boundary rejects paths over its supported ordinary form.
// Reserve a shorter sibling than the final release ID without adopting an old directory.
function reservePendingVersion(versions,ctx){
 for(let attempt=0;attempt<8;attempt++){
  const pending=path.join(versions,'.i-'+randomBytes(8).toString('hex'));
  try{fs.mkdirSync(pending);}catch(e){if(e?.code==='EEXIST')continue;throw e;}
  ordinary(pending,true);ctx.protect([pending]);return pending;
 }
 throw Error('Unable to reserve a unique short program staging directory');
}
function newParentTree(dir,p){need(within(dir,p),'Program file escaped staging');let cur=dir;for(const s of path.relative(dir,p).split(path.sep).filter(Boolean)){cur=path.join(cur,s);if(!fs.existsSync(cur))fs.mkdirSync(cur);ordinary(cur,true);}}
function verifyRecorded(ctx,v,state){const m=state.known[v];need(m&&hex(m.bookSha256),'Unregistered managed version');const base=slot(ctx.root,v);ctx.protect([base]);const b=readJson(path.join(base,installedBook));need(hfile(path.join(base,installedBook))===m.bookSha256&&b.schema===2&&b.profile===ctx.profile&&b.releaseId===v&&b.contentDigest===m.contentDigest,'Book changed after independent approval');
 const meta=readJson(path.join(base,marker)),ex=readJson(path.join(base,execution));need(hfile(path.join(base,marker))===b.installSha256&&meta.schema===2&&meta.releaseId===v&&meta.profile===b.profile&&meta.desktopTopology===b.desktopTopology&&meta.mode==='managed'&&meta.distributionDigest===b.distributionDigest&&pathsEqual(meta.storageRoot,m.storageRoot)&&hfile(path.join(base,execution))===b.executionSha256,'Managed marker/execution policy changed');
 verifyDistribution(path.join(base,distributionBook),b);validateExecution(ex,b.files,b.components,v);desktopTopology({...b,execution:ex});const actual=scan(base,{skip:special});need(Object.keys(actual.files).length===Object.keys(b.files).length&&Object.entries(b.files).every(([k,r])=>actual.files[k]?.sha256===r.sha256&&actual.files[k]?.bytes===r.bytes)&&digestFiles(b.files)===b.contentDigest,'Managed content changed or unexpected file found');
 ctx.protect([...actual.dirs,...Object.keys(b.files).map(k=>path.join(base,k)),...[...special].map(k=>path.join(base,k))],{fullAncestors:false});
 return {base,book:b,meta,exe:path.join(base,'Frost Courtyard.exe')};
}
function noProcesses(ctx,storage){if(ctx.fixture)return;
 const cmd=`$ErrorActionPreference='Stop';$roots=@($env:FROST_B_ROOT, (Join-Path $env:FROST_B_STORAGE 'App'),(Join-Path $env:FROST_B_STORAGE 'Engines'),(Join-Path $env:FROST_B_STORAGE 'Runtime'))|ForEach-Object {$_.TrimEnd('\\')+'\\'};$n=0;foreach($p in Get-CimInstance Win32_Process -ErrorAction Stop){if($p.ProcessId -eq [int]$env:FROST_B_SELF -or !$p.ExecutablePath){continue};foreach($r in $roots){if($p.ExecutablePath.StartsWith($r,[StringComparison]::OrdinalIgnoreCase)){$n++;break}}};$n`;
 const n=runSystemPS(['-Command',cmd],{encoding:'utf8',windowsHide:true,env:{...process.env,FROST_B_ROOT:ctx.root,FROST_B_STORAGE:storage,FROST_B_SELF:String(process.pid)}}).trim();need(n==='0','A managed or legacy storage writer may be running. No process was stopped.');
}
export function planB(spec){
 const ctx=context(spec);ctx.protect([ctx.parent,...Object.values(implementation)]);if(fs.existsSync(ctx.root))ctx.protect([ctx.root]);
 if(spec.profile==='synthetic'&&!ctx.fixture)verifySyntheticStorage(spec.storage);const admit=inspectAdmission({...spec,programRoot:ctx.root,toolFiles:implementation,fixture:ctx.fixture});
 checkStateLocation(ctx,admit.p.releaseId);need(admit.p.profile===spec.profile,'Approved profile mismatch');const bytes=Object.values(admit.p.files).reduce((n,x)=>n+x.bytes,0),disk=fs.statfsSync(ctx.parent);
 need(disk.bavail*disk.bsize>=bytes+32*1024*1024,'Insufficient free space for a new untouched version');return {ctx,admit,bytes};
}
export function prepareB(spec){
 const {ctx,admit,bytes}=planB(spec),p=admit.p;
 // No destination directory is created until all origin, path and byte gates have already passed.
 createChecked(ctx.root,ctx);return locked(ctx,()=>{
 const state=readState(ctx.root),versions=path.join(ctx.root,'versions');createChecked(versions,ctx);const final=slot(ctx.root,p.releaseId);
 need(!fs.existsSync(final)&&!Object.hasOwn(state.known,p.releaseId),'Version already exists; never merge or overwrite');
 const pending=reservePendingVersion(versions,ctx);
 for(const [n,row] of Object.entries(p.files)){const f=path.join(admit.sources[0].payload,n),out=path.join(pending,n);ordinary(f);newParentTree(pending,path.dirname(out));
  if(row.bytes>16*1024*1024&&!ctx.fixture){runSystemPS(['-File',implementation.largeImmutableCopy,'-Source',f,'-Destination',out,'-Sha256',row.sha256,'-Length',String(row.bytes)]);}else if(p.localReviewedBuild===true){const b=takeApproved(f,row);fs.writeFileSync(out,b,{flag:'wx',flush:true});}else{fs.copyFileSync(f,out,fs.constants.COPYFILE_EXCL);}ordinary(out);need(hfile(out)===row.sha256,'Program input changed during copy: '+n);}
 const df=admit.sources[0].distribution,bookBytes=takeApproved(df,{bytes:fs.statSync(df).size,sha256:p.distributionLedgerFileSha256});fs.writeFileSync(path.join(pending,distributionBook),bookBytes,{flag:'wx',flush:true});verifyDistribution(path.join(pending,distributionBook),p);
 writeJson(path.join(pending,marker),{schema:2,mode:'managed',desktopTopology:desktopTopology(p),storageRoot:path.resolve(spec.storage),profile:spec.profile,releaseId:p.releaseId,distributionDigest:p.distributionDigest,...(p.localMediaQualification===undefined?{}:{localMediaQualification:p.localMediaQualification})});
 writeJson(path.join(pending,execution),p.execution);
 const b={schema:2,releaseId:p.releaseId,profile:p.profile,desktopTopology:desktopTopology(p),sourceDigest:p.sourceDigest,approvalSha256:admit.approvalSha256,contentDigest:p.contentDigest,distributionDigest:p.distributionDigest,distributionLedgerFileSha256:p.distributionLedgerFileSha256,executionSha256:hfile(path.join(pending,execution)),installSha256:hfile(path.join(pending,marker)),files:p.files,components:p.components};
 if(Object.hasOwn(p,'deferredFunctionalAcceptance'))b.deferredFunctionalAcceptance={...p.deferredFunctionalAcceptance,authority:path.resolve(spec.authority)};
 writeJson(path.join(pending,installedBook),b);const catalogDigest=hfile(path.join(pending,installedBook));
 const built=scan(pending);ctx.protect([...built.dirs,...Object.keys(built.files).map(n=>path.join(pending,n))],{fullAncestors:false});fs.renameSync(pending,final);
 const managedState=provisionState(ctx,p.releaseId);
 state.known[p.releaseId]={contentDigest:p.contentDigest,sourceDigest:p.sourceDigest,bookSha256:catalogDigest,storageRoot:path.resolve(spec.storage),scope:p.scope};verifyRecorded(ctx,p.releaseId,state);save(ctx.root,state);
 return {prepared:p.releaseId,programPath:final,managedState,contentDigest:p.contentDigest,programBytes:bytes,active:state.current,shortcutChanged:false,storageTouched:false};
 });
}
export function verifyB(spec,v){const ctx=context(spec);ctx.protect([ctx.root,...Object.values(implementation)]);return verifyRecorded(ctx,v,readState(ctx.root));}
// An unactivated production slot is deliberately not runnable. Its preactivation
// witness is its *physical installed* QA sibling using an initialized disposable
// profile, not a pretend run of the production EXE before its current-pointer switch.
export function checkRehearsalPair({target,qa,e,storageRoot}){
 need(target.book.profile==='production'&&qa.book.profile==='synthetic'&&[target,qa].every(r=>r.book.desktopTopology==='native-no-st')&&target.meta.releaseId===qa.meta.releaseId
 &&['contentDigest','sourceDigest','distributionDigest','executionSha256'].every(k=>hex(qa.book[k])&&qa.book[k]===target.book[k])
 &&['Frost Courtyard.exe',nativeUI].every(n=>hex(qa.book.files[n]?.sha256)&&qa.book.files[n].sha256===target.book.files[n]?.sha256)
 &&e.targetProfile==='production'&&typeof e.targetStorageRoot==='string'&&pathsEqual(e.targetStorageRoot,storageRoot)&&!pathsEqual(qa.meta.storageRoot,storageRoot)
 &&e.targetApprovalSha256===target.book.approvalSha256&&e.initializedSyntheticProfile===true&&e.sameReleaseRehearsal===true,'No matched initialized QA rehearsal for this exact production target, source and execution contract');
}
function normalShellWitness(ctx,target,e,storageRoot,purpose){
 if(ctx.profile!=='production'||target.book.desktopTopology!=='native-no-st'||purpose==='daily-production-acceptance')return{observed:target,profile:ctx.profile,storage:storageRoot};
 const qaRoot=path.join(ctx.parent,'Frost Courtyard QA'),qaContext={...ctx,root:qaRoot,profile:'synthetic'},qstateFile=stateFile(qaRoot);
 ctx.protect([qaRoot,qstateFile]);const qa=verifyRecorded(qaContext,target.meta.releaseId,readState(qaRoot));
 checkRehearsalPair({target,qa,e,storageRoot});
 // The checked receipt is located under an actual, isolated synthetic root only.
 const allowed=path.join(storageRoot,'Cache','S0-QA');
 need(pathsEqual(path.dirname(qa.meta.storageRoot),allowed)&&/^Frost-B-Fixture-[a-zA-Z0-9_-]{1,55}$/.test(path.basename(qa.meta.storageRoot)),'Do not inspect arbitrary or live private data as a QA profile');
 verifySyntheticStorage(qa.meta.storageRoot);return {observed:qa,profile:'synthetic',storage:qa.meta.storageRoot};
}
function independentEvidence(ctx,record,pin,{purpose,id:version,programHash,storageRoot,target}){
 need(hex(pin)&&!within(ctx.root,record)&&(!within(storageRoot,record)||within(path.join(storageRoot,'Cache'),record)),'Independent acceptance evidence must be an external digest and separate public proof, not private data');
 const native=target.book.desktopTopology==='native-no-st',ui=native?nativeUI:compatUI;const e=pinnedJson(record,pin),witness=normalShellWitness(ctx,target,e,storageRoot,purpose);need(typeof e.storageRoot==='string'&&typeof e.actualExe==='string'&&pathsEqual(e.storageRoot,witness.storage)&&e.profile===witness.profile&&pathsEqual(e.actualExe,witness.observed.exe)&&e.actualExeSha256===target.book.files['Frost Courtyard.exe'].sha256&&e.approvedUiPath===ui&&hex(e.actualUiSha256)&&e.actualUiSha256===target.book.files[ui]?.sha256,'Receipt does not prove this exact profile, data root, loaded executable and UI');need(e.schema===2&&e.purpose===purpose&&e.releaseId===version&&e.contentDigest===programHash&&e.reviewerIndependent===true&&e.normalShell===true&&e.sameExeAndUi===true&&e.noForeignCodeLoaded===true,'Independent normal-shell/actual UI evidence missing');
 if(native)need(e.desktopTopology==='native-no-st'&&e.stProcessStarts===0&&e.stWorkerStarts===0&&e.noUnexpectedWindowsWarning===true&&e.nativeServiceVerified===true&&e.reopenVerified===true,'Native desktop receipt must verify the service, zero ST starts, clean normal shell and reopen');
 if(purpose==='daily-production-acceptance')need(e.productionDailyShortcut===true&&e.noUnexpectedWindowsWarning===true&&e.storageWritesVerified===true&&e.featureClosureVerified===true,'Daily production proof incomplete');return e;
}
function matchingProduction(p,target,storage){
 need(target.book.profile==='production'&&target.meta.profile==='production'&&target.book.desktopTopology==='native-no-st'&&p.profile==='production'&&p.scope==='specified-full'
  &&['releaseId','desktopTopology','sourceDigest','contentDigest','distributionDigest','distributionLedgerFileSha256'].every(k=>p[k]===target.book[k])
  &&pathsEqual(target.meta.storageRoot,storage)&&pathsEqual(p.storageRoot,storage)&&JSON.stringify(p.execution)===JSON.stringify(readJson(path.join(target.base,execution))),'Production authority differs from the registered native release or owner data root');
}
function activateWithMode(spec,v,{evidence,evidencePin,rollback=false},deferred){
 const ctx=context(spec);ctx.protect([ctx.root,...Object.values(implementation)]);return locked(ctx,()=>{noProcesses(ctx,spec.storage);const s=readState(ctx.root);need(v!==s.current&&(!rollback||v===s.previous),'Unexpected activation/rollback target');const target=verifyRecorded(ctx,v,s);const stateLocation=checkStateLocation(ctx,v);need(fs.existsSync(path.join(stateLocation.final,'.frost-managed-state-v2.json'))&&['WebView2','Temp','compute-cache'].every(n=>fs.existsSync(path.join(stateLocation.final,n))),'Managed browser state must already be provisioned for the selected release');
  const d=target.book.deferredFunctionalAcceptance;
  if(deferred){
   need(spec.profile==='production'&&!ctx.fixture&&!rollback&&s.known[v]?.scope==='specified-full'&&d&&hex(evidencePin)&&evidencePin===d.decisionSha256&&typeof evidence==='string'&&pathsEqual(evidence,path.join(path.dirname(d.authority),d.decisionFile)),'Dedicated activation requires the separately pinned owner decision for this registered production version');
   const p=checkCatalog(pinnedJson(d.authority,target.book.approvalSha256));matchingProduction(p,target,spec.storage);
   need(p.deferredFunctionalAcceptance?.decisionSha256===evidencePin,'Installed decision differs from approved production authority');
   verifyDeferredDecision(p,{auth:d.authority,programRoot:ctx.root,storage:spec.storage,protect:ctx.protect});
  }else{
   need(!d||rollback,'Use the explicit deferred activation for an installed pending-functional-acceptance version');
   independentEvidence(ctx,evidence,evidencePin,{purpose:rollback?'rollback-review':'preactivation-review',id:v,programHash:target.book.contentDigest,storageRoot:spec.storage,target});
  }
  const old=s.current;s.current=v;s.previous=old;s.accepted=null;
  if(d)s.pendingFunctionalAcceptance={releaseId:v,status:'pending',assignee:d.assignee,accepted:false,decisionSha256:d.decisionSha256};else delete s.pendingFunctionalAcceptance;
  save(ctx.root,s);
  return {current:v,previous:old,...(d?{accepted:null,pendingFunctionalAcceptance:s.pendingFunctionalAcceptance,programLaunched:false}:{}),shortcut:{target:target.exe,workingDirectory:target.base,arguments:''},shortcutChanged:false,storageTouched:false};
 });
}
export const activateB=(spec,v,options)=>activateWithMode(spec,v,options,false);
export function activateDeferredB(spec,v,options){need(spec.profile==='production'&&!spec.fixture,'Only an ordinary production installation may defer functional acceptance');return activateWithMode(spec,v,options,true);}
function actualShortcut(file,slot){
 const p=path.resolve(file);need(/\.lnk$/i.test(p),'Expected a real daily Windows shortcut');ordinary(p);
 const raw=fs.readFileSync(p);need(raw.length>76&&raw.readUInt32LE(0)===76&&(raw.readUInt32LE(20)&0x2000)===0,'Unexpected shortcut format/elevation flag');
 const cmd=`$ErrorActionPreference='Stop';$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:FROST_B_LNK);@{target=$s.TargetPath;cwd=$s.WorkingDirectory;args=$s.Arguments}|ConvertTo-Json -Compress`;
 const x=JSON.parse(runSystemPS(['-Command',cmd],{encoding:'utf8',windowsHide:true,env:{...process.env,FROST_B_LNK:p}}));
 need(pathsEqual(x.target,slot.exe)&&pathsEqual(x.cwd,slot.base)&&x.args==='','Shortcut does not directly target the accepted version with exact cwd and no arguments');return {path:p,releaseId:slot.meta.releaseId,sha256:hfile(p)};
}
export function acceptB(spec,{evidence,evidencePin,qualificationAuthority,qualificationPin}){
 const ctx=context(spec);need(spec.profile==='production','Synthetic data is not production acceptance');ctx.protect([ctx.root,...Object.values(implementation)]);return locked(ctx,()=>{const s=readState(ctx.root);need(s.current&&s.known[s.current]?.scope==='specified-full','No complete active production slot');
 const r=verifyRecorded(ctx,s.current,s),d=r.book.deferredFunctionalAcceptance;
 // A real later acceptance needs the entire normal P01–P09/native/media proof
 // as well as the daily shortcut proof. A deployment-only owner decision cannot do it.
 if(d){need(typeof qualificationAuthority==='string'&&path.isAbsolute(qualificationAuthority)&&pathsEqual(qualificationAuthority,path.join(path.dirname(d.authority),'accepted-full-production-catalog.json'))&&hex(qualificationPin),'Pending release requires the independent regular full functional-acceptance catalog');
  ordinary(qualificationAuthority);ctx.protect([qualificationAuthority]);const q=checkCatalog(pinnedJson(qualificationAuthority,qualificationPin));
  need(!Object.hasOwn(q,'deferredFunctionalAcceptance')&&!Object.hasOwn(q,'localMediaQualification'),'A deferred or private QA record cannot close production acceptance');
  matchingProduction(q,r,spec.storage);verifyNativeReceipts(q,{auth:qualificationAuthority,roots:[],programRoot:ctx.root,storage:spec.storage,protect:ctx.protect});
 }else need(!qualificationAuthority&&!qualificationPin,'Unexpected extra qualification catalog for regular release');
 const att=independentEvidence(ctx,evidence,evidencePin,{purpose:'daily-production-acceptance',id:s.current,programHash:r.book.contentDigest,storageRoot:spec.storage,target:r});const lnk=actualShortcut(att.shortcut,r);s.knownShortcuts=[...s.knownShortcuts.filter(x=>!pathsEqual(x.path,lnk.path)),lnk];s.accepted={releaseId:s.current,evidencePin,...(d?{qualificationPin}:{}),acceptedAt:new Date().toISOString()};delete s.pendingFunctionalAcceptance;save(ctx.root,s);return s.accepted;});
}
export function cleanupPlanB(spec,{survey,surveyPin,cloudRecovery,cloudRecoveryPin}={}){
 need(Boolean(cloudRecovery)===Boolean(cloudRecoveryPin),'Cloud recovery requires both its external record and an independent pin');
 const ctx=context(spec);if(!fs.existsSync(ctx.root))return {schema:2,eligible:false,reason:'No managed installation',proposed:[],cloudRecoverablePrograms:[],rollbackStateChanged:false,bytesToDelete:0,bytesActuallyFreed:0};
 ctx.protect([ctx.root,...Object.values(implementation)]);const s=readState(ctx.root);let surveyed=[],referenceSurveyComplete=false;
 if(survey){ctx.protect([survey]);need(hex(surveyPin)&&!within(ctx.root,survey)&&!within(spec.storage,survey)&&hfile(survey)===surveyPin,'Missing independent protected shortcut/reference survey');const v=readJson(survey);need(v.schema===2&&v.kind==='managed-reference-survey'&&pathsEqual(v.productRoot,ctx.root)&&v.current===s.current&&v.previous===s.previous&&v.independent===true&&v.unresolvedCount===0&&Array.isArray(v.referencedReleaseIds)&&v.referencedReleaseIds.every(x=>id(x)&&s.known[x])&&v.checkedDailyShortcuts&&v.checkedStartMenu&&v.checkedManagedJobs&&v.checkedExtensions,'Reference survey incomplete');need(Number.isFinite(Date.parse(v.checkedAt))&&Math.abs(Date.now()-Date.parse(v.checkedAt))<24*3600*1000,'Reference survey is stale');
  for(const k of s.knownShortcuts){const t=verifyRecorded(ctx,k.releaseId,s);need(actualShortcut(k.path,t).sha256===k.sha256,'Registered shortcut changed since last acceptance; refresh survey');}
  surveyed=v.referencedReleaseIds;referenceSurveyComplete=true;
 }
 const protectedIds=new Set([s.current,s.previous,...s.knownShortcuts.map(x=>x.releaseId),...surveyed].filter(Boolean));
 const ok=spec.profile==='production'&&!s.pendingFunctionalAcceptance&&s.accepted?.releaseId===s.current&&!!s.current&&referenceSurveyComplete===true;
 const retained=[],proposed=[];let total=0;for(const name of fs.readdirSync(path.join(ctx.root,'versions'))){
  if(!id(name)||!s.known[name]){retained.push({version:name,reason:'untracked/pending; keep'});continue}if(protectedIds.has(name)||!ok){retained.push({version:name,reason:protectedIds.has(name)?'current, rollback or referenced':'no positive production/reference acceptance'});continue}
  const same=[...protectedIds].find(w=>s.known[w]?.contentDigest===s.known[name].contentDigest&&s.known[w].sourceDigest===s.known[name].sourceDigest);
  if(!same){retained.push({version:name,reason:'unique bytes or different origin; keep'});continue}
  const loser=verifyRecorded(ctx,name,s),winner=verifyRecorded(ctx,same,s);need(JSON.stringify(loser.book.components)===JSON.stringify(winner.book.components),'Different component origins: keep');
  const files=scan(loser.base).files,bytes=Object.values(files).reduce((a,f)=>a+f.bytes,0);proposed.push({version:name,retainedWinner:same,bookSha256:s.known[name].bookSha256,files:Object.keys(files).length,logicalBytes:bytes});total+=bytes;
 }
 const cloudRecoverablePrograms=ok&&cloudRecovery?verifyCloudRecoveries({record:cloudRecovery,pin:cloudRecoveryPin,programRoot:ctx.root,storage:spec.storage,state:s,protect:ctx.protect,references:new Set([s.current,...s.knownShortcuts.map(x=>x.releaseId),...surveyed]),registered:v=>verifyRecorded(ctx,v,s)}):[];
 // A former rollback slot may now have a verified cloud equivalent, but remains the
 // registered on-disk fallback until a separate coordinated operation is approved.
 return {schema:2,eligible:ok,current:s.current,rollback:s.previous,retained,proposed,cloudRecoverablePrograms,cloudProofChecked:!!(ok&&cloudRecovery),rollbackStateChanged:false,logicalBytesProposed:total,bytesActuallyFreed:0,storageTouched:false,automaticDeletion:false};
}
// Nothing in an ordinary prepare/activate/rollback or dry run deletes a prior version.
