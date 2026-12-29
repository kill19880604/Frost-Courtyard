// An observed hash is not an approval. This module reads an independently approved catalog and build records; it cannot create them.
import {pinnedJson,verifyBuildSource} from './reviewed-source.mjs';import fs from 'node:fs';import path from 'node:path';import {readJson,writeJson,sha,hfile,need,hex,id,pathsEqual,within,ordinary,safeRel,safeProgram,digestFiles,validateExecution,knownEngines} from './files.mjs';
import {requireProtected,vendorSignatures} from './boundary.mjs';
export const installedBook='.frost-program-v2.json',marker='frost-install-v2.json',execution='frost-execution-v2.json';
export const distributionBook='.frost-distribution.json';
export const incomingOrigin='.frost-b-origin.json';
export const emptyReasons=Object.fromEntries(knownEngines.map(k=>[k,{state:'disabled',reason:'No independent executable origin approved'}]));
export const compatUI='extensions/courtyard-workspace/index.js';
export const nativeUI='extensions/courtyard-workspace/native-workspace/main.js';
export const nativeFirstPartyBook='tavern-kit/native-workspace/source-inventory.json';
const releasedSeedPath=n=>['anima-preview','anima-quality'].map(k=>'deployment/release-inputs/seeds/'+k+'.json').includes(n)?'tavern-kit/drawing/seeds/'+n.slice(n.lastIndexOf('/')+1):n;
// The outer digest pins the inventory bytes. The inventory's complete source map
// must in turn account for every first-party file in this core. Only Node/host and
// the separately authenticated locked npm subtree have a distinct supply record.
export function reconcileNativeSources(from,files,{separateCapabilities=new Set()}={}){
 const get=n=>typeof files[n]==='string'?files[n]:files[n]?.sha256;
 need(hex(get(nativeFirstPartyBook)),'Native core lacks the positive-source inventory');
 const record=pinnedJson(path.join(from,nativeFirstPartyBook),get(nativeFirstPartyBook));
 need(record.schema===1&&record.desktopTopology==='native-no-st'&&record.files&&typeof record.files==='object'&&!Array.isArray(record.files),'Native positive-source inventory format mismatch');
 const rows=Object.entries(record.files).sort(([a],[b])=>a<b?-1:a>b?1:0),seen=new Set();
 need(rows.length>0&&sha(Buffer.from(JSON.stringify(Object.fromEntries(rows))))===record.sourceDigest,'Native positive-source digest disagrees with its file map');
 for(const [source,h] of rows){
   safeRel(source);const m=releasedSeedPath(source);
   need((m.startsWith('tavern-kit/')&&!m.startsWith('tavern-kit/node_modules/')||m.startsWith('extensions/courtyard-workspace/'))&&safeProgram(m)&&m!==nativeFirstPartyBook&&!seen.has(m.toLowerCase())&&hex(h)&&get(m)===h,'Native source is missing, out of scope, or changed: '+source);seen.add(m.toLowerCase());
 }
 for(const n of Object.keys(files)){
   if(seen.has(n.toLowerCase())||separateCapabilities.has(n)||n===nativeFirstPartyBook||n==='Frost Courtyard.exe'||n==='tavern-neko.ico'||n==='node/node.exe'||n==='node/LICENSE'||n.startsWith('tavern-kit/node_modules/'))continue;
   throw Error('Native core file is not in the positive first-party, host, Node or locked dependency inventory: '+n);
 }
 return {firstParty:rows.length,sourceDigest:record.sourceDigest};
}
// Optional, independently authorized engines/plugins are additional components of a
// full deployment, never unnamed files hidden inside the first-party native program.
function additionalCapabilityFiles(p){
 const ids=new Set(),walk=k=>{if(ids.has(k))return;ids.add(k);for(const dep of p.components[k]?.dependencies||[])walk(dep);};
 for(const row of [...Object.values(p.execution.engines),...Object.values(p.execution.plugins)])if(row.state==='enabled')walk(row.component);
 const broad=new Set(['.','node','tavern-kit','extensions','extensions/courtyard-workspace','tavern-kit/native-workspace','tavern-kit/qq','tavern-kit/adapters']);
 return new Set(Object.entries(p.files).filter(([n,row])=>{const c=p.components[row.component];return ids.has(row.component)&&c&&!c.productCore&&c.roots.every(r=>!broad.has(r))&&c.roots.some(r=>n===r||n.startsWith(r+'/'));}).map(([n])=>n));
}
export const nativeProgramEntries=Object.freeze([nativeFirstPartyBook,
 'tavern-kit/native-workspace/server.mjs','tavern-kit/native-workspace/media-library.mjs','tavern-kit/native-workspace/library-actions.mjs',
 'tavern-kit/qq/server.mjs','tavern-kit/qq/native-history.mjs','tavern-kit/adapters/frozen-openai-budget.mjs',
 'tavern-kit/node_modules/tiktoken/tiktoken_bg.wasm','tavern-kit/node_modules/tiktoken/package.json',
 nativeUI,...['index.html','style.css','library-panel.js','media-panel.js'].map(n=>'extensions/courtyard-workspace/native-workspace/'+n),
 ...['icons.js','desktop-shell.js','provider-theme.css','neko-emblem.png'].map(n=>'extensions/courtyard-workspace/'+n)
]);
// A package that happens to carry the old ST tree or still executes an ST QQ
// worker is compatible, not a native release, even if it has a native landing page.
export function desktopTopology(p){
 const mode=p.desktopTopology??'st-compat';
 need(['st-compat','native-no-st'].includes(mode),'Unknown managed desktop topology');
 if(mode==='native-no-st'){
   need(!Object.keys(p.files).some(k=>/^(?:SillyTavern|ST)(?:\/|$)/i.test(k)),'A native-no-st package may not include the ST server, UI or libraries');
   need(!Object.hasOwn(p.files,compatUI),'A native-no-st package may not carry the old ST extension entrypoint');
   need(nativeProgramEntries.every(k=>p.files[k]&&hex(p.files[k].sha256)),'Native UI/bridge/server absent from the managed catalog');
   for(const k of ['qq-worker-server','qq-worker-browser'])need(p.execution?.engines?.[k]?.state==='disabled','Native QQ cannot enable a compatibility worker');
 }return mode;
}
function nativeQualification(p){
 const q=p.nativeQualification,runs=q?.runs,requirements=p.featureMatrix?.requirementsSha256;
 need(q?.schema===1&&hex(requirements)&&q.requirementsSha256===requirements&&Array.isArray(runs)&&runs.length===2,'Two consecutive isolated full desktop receipts required for native production');
 let previous=null;
 for(const run of runs){
   need(typeof run.receiptFile==='string'&&run.receiptFile===run.releaseId+'.json','Native evidence requires a separate named receipt');
   need(id(run.releaseId)&&hex(run.contentDigest)&&hex(run.evidenceSha256)&&hex(run.hostSha256)&&hex(run.loadedUiSha256)
     &&run.independent===true&&run.initializedSyntheticProfile===true&&run.normalWindowsShell===true&&run.reopenVerified===true
     &&run.noUnexpectedWindowsWarning===true&&run.loadedUiPath===nativeUI&&run.stProcessStarts===0&&run.stWorkerStarts===0
     &&run.noSTInstalled===true&&run.noRuntimeFromUserData===true&&run.qqNativeVerified===true&&run.requirementsSha256===requirements,'Incomplete independent native desktop evidence');
   if(previous)need(run.previousReleaseId===previous.releaseId&&run.previousEvidenceSha256===previous.evidenceSha256&&run.releaseId!==previous.releaseId&&run.contentDigest!==previous.contentDigest&&run.evidenceSha256!==previous.evidenceSha256,'Reused/non-consecutive native desktop evidence');
   previous=run;
 }
 need(previous.releaseId===p.releaseId&&previous.contentDigest===p.contentDigest&&previous.hostSha256===p.files['Frost Courtyard.exe'].sha256&&previous.loadedUiSha256===p.files[nativeUI].sha256,'Native candidate differs from the last independently tested desktop');
}
// Receipts are reviewed by a separate operator and pinned by the independent release authority.
// Code in a candidate cannot bootstrap approval by embedding its own test results.
const qualificationFields=['releaseId','contentDigest','hostSha256','loadedUiSha256','loadedUiPath','requirementsSha256','independent','initializedSyntheticProfile','normalWindowsShell','reopenVerified','noUnexpectedWindowsWarning','stProcessStarts','stWorkerStarts','noSTInstalled','noRuntimeFromUserData','qqNativeVerified','previousReleaseId','previousEvidenceSha256'];
export function verifyNativeReceipts(p,{auth,roots,programRoot,storage,protect}){
 if(p.profile!=='production'||desktopTopology(p)!=='native-no-st')return;
 nativeQualification(p);
 for(const run of p.nativeQualification.runs){
   const f=path.join(path.dirname(auth),'desktop-receipts',run.receiptFile);
   need(!within(programRoot,f)&&!roots.some(r=>within(r,f))&&!within(storage,f),'Native normal-shell reviews must come from outside storage, installation and supplier directories');
   ordinary(f);protect([f]);const evidence=pinnedJson(f,run.evidenceSha256);
   need(evidence.schema===1&&evidence.purpose==='native-full-desktop-qualification'&&typeof evidence.reviewer==='string'&&evidence.reviewer.trim().length>0&&qualificationFields.every(key=>evidence[key]===run[key]),'External native desktop test receipt disagrees with the approval');
   need(evidence.featureEvidence&&Array.from({length:9},(_,i)=>'P0'+(i+1)).every(k=>hex(evidence.featureEvidence[k])),'No complete evidence for all nine desktop feature paths');
   if(run.releaseId===p.releaseId)need(Object.entries(p.featureMatrix.features).every(([k,x])=>evidence.featureEvidence[k]===x.evidenceSha256),'Native feature evidence does not match the signed-off matrix');
 }
}
export function checkCatalog(p){
 need(p?.schema===2&&p.kind==='independently-approved-managed-release'&&id(p.releaseId)&&['production','synthetic'].includes(p.profile)&&path.isAbsolute(p.storageRoot)&&!p.storageRoot.startsWith('\\\\')&&hex(p.sourceDigest)&&hex(p.contentDigest)&&hex(p.distributionDigest)&&hex(p.distributionLedgerFileSha256),'Invalid independent release approver contract');
 need(p.approver&&typeof p.approver.reference==='string'&&p.approver.reference.length>=8&&p.approver.separateFromBuild===true,'Missing independent owner/reviewer decision');
 need(p.providers?.length===2&&new Set(p.providers.map(x=>x.id)).size===2&&p.providers.every(x=>id(x.id)&&hex(x.attestationSha256)),'Two independent origin records required');
 need(p.components&&p.files&&Object.keys(p.files).length>0&&p.execution&&p.toolFiles&&Object.keys(p.toolFiles).length>0,'Incomplete source or tool closure');
 const seen=new Set(),used=new Set();for(const [n,v] of Object.entries(p.files)){
  need(safeProgram(n)&&!seen.has(n.toLowerCase())&&hex(v.sha256)&&Number.isSafeInteger(v.bytes)&&v.bytes>=0&&id(v.component)&&Object.hasOwn(p.components,v.component),'Unapproved, duplicate, private or invalid program file: '+n);seen.add(n.toLowerCase());used.add(v.component);
 }
 need(Object.hasOwn(p.files,'Frost Courtyard.exe')&&Object.hasOwn(p.files,'node/node.exe')&&digestFiles(p.files)===p.contentDigest,'Missing host, Node, or independently pinned full population');
 for(const [k,v] of Object.entries(p.components)){
  need(id(k)&&used.has(k)&&['independently-reviewed-source','vendor-authenticated'].includes(v.kind)&&hex(v.sourceSha256)&&typeof v.reference==='string'&&v.reference.length>=8,'Missing independent origin for component: '+k);
  need(Array.isArray(v.roots)&&v.roots.length>0&&Array.isArray(v.dependencies)&&v.dependencies.every(d=>d!==k&&Object.hasOwn(p.components,d)),'Incomplete component code roots/dependencies: '+k);
  for(const r of v.roots){if(r==='.')need(v.kind==='independently-reviewed-source'&&v.productCore===true,'A dynamic/vendor component must not claim the entire slot');else safeRel(r);}
  for(const [n,f] of Object.entries(p.files))if(f.component===k)need(v.roots.some(r=>r==='.'||n===r||n.startsWith(r+'/')),'Component file is outside its approved roots: '+n);
  if(v.kind==='vendor-authenticated')need(v.pinnedExecutables&&Object.keys(v.pinnedExecutables).length>0&&Object.entries(v.pinnedExecutables).every(([n,pin])=>p.files[n]?.component===k&&/^[0-9a-f]{40}$/i.test(pin)),'No verified vendor code signer for '+k);
 }
 const boundOrigins=sha(Buffer.from(JSON.stringify(Object.entries(p.components).map(([k,v])=>[k,v.kind,v.sourceSha256]).sort(([a],[b])=>a.localeCompare(b,'en')))));
 need(p.sourceDigest===boundOrigins,'Declared source identity does not bind all independently approved component origins');
 const visiting=new Set(),done=new Set();function checkCycle(k){if(done.has(k))return;need(!visiting.has(k),'Cyclic execution component closure');visiting.add(k);for(const d of p.components[k].dependencies)checkCycle(d);visiting.delete(k);done.add(k);}for(const k of Object.keys(p.components))checkCycle(k);
 need(p.runtimeGuards?.length>0&&p.runtimeGuards.every(row=>p.files[row.path]?.sha256===row.sha256)&&p.noUntrustedExecutableData===true,'An independently reviewed fail-closed runtime guard is required');
 validateExecution(p.execution,p.files,p.components,p.releaseId);
 // Older installed catalogs predate the native gateway. They remain readable
 // with that capability unavailable; a new native supervisor catalog must
 // explicitly declare it even when no independent approval is available.
 const requiredEngines=knownEngines.filter(k=>k!=='gateway'||Object.hasOwn(p.files,'tavern-kit/config/managed-engine-launch.mjs'));
 need(requiredEngines.every(k=>Object.hasOwn(p.execution.engines,k)),'Declare each optional engine enabled or disabled explicitly, not implicitly complete');
 need(['core-isolated','specified-full'].includes(p.scope)&&Array.isArray(p.requiredCapabilities)&&p.requiredCapabilities.every(k=>p.execution.engines[k]?.state==='enabled'),'Required approved feature disabled or scope unknown');
 const mode=desktopTopology(p);
 if(p.profile==='production'){need(p.scope==='specified-full'&&p.requiredCapabilities.length>0&&(mode==='native-no-st'||p.requiredCapabilities.includes('qq-worker-server')),'A core-only smoke is not a full production release');if(mode==='native-no-st')nativeQualification(p);const required=Array.from({length:9},(_,i)=>'P0'+(i+1));need(p.featureMatrix&&hex(p.featureMatrix.requirementsSha256)&&required.every(k=>{const x=p.featureMatrix.features?.[k];return x&&x.accepted===true&&hex(x.evidenceSha256)&&Array.isArray(x.needs)&&x.needs.every(n=>p.execution.engines[n]?.state==='enabled');}),'A complete independently accepted P01–P09 feature/engine closure is required for production');}
 return p;
}
export function verifyDistribution(f,p){
 const d=pinnedJson(f,p.distributionLedgerFileSha256);need(d.schema===1&&d.files&&typeof d.files==='object'&&hfile(f)===p.distributionLedgerFileSha256,'Distribution ledger bytes do not match independent approval');
 const pairs=Object.entries(d.files).sort(([a],[b])=>a.localeCompare(b,'en'));need(pairs.length===Object.keys(p.files).length&&pairs.every(([n,h])=>p.files[n]?.sha256===h),'Global distribution and approved managed content disagree');
 const measured=sha(Buffer.from(JSON.stringify(pairs)));need(measured===p.distributionDigest&&d.digest===measured,'Distribution digest was not separately approved');
 return d;
}
// Local native runtime lanes are real normal Windows build directories. A
// development Cache tree, two subdirectories of one lane, or old installed App
// is not a substitute even when its byte inventory matches.
export function verifyNativeLocalRoots(programRoot,roots){
 const work=path.join(path.dirname(path.dirname(programRoot)),'Frost Courtyard BuildWork');
 need(roots.length===2&&roots.every(r=>within(work,r)&&!pathsEqual(work,r)),'Native local candidates must come from the dedicated normal Windows BuildWork domain');
 const lanes=roots.map(r=>path.join(work,path.relative(work,r).split(path.sep)[0]));
 need(!pathsEqual(lanes[0],lanes[1]),'Native candidates must come from two independently isolated ordinary BuildWork lanes, not one lane');
 return [work,...lanes,...roots];
}
export function inspectAdmission({authority,pin,first,second,programRoot,storage,toolFiles,fixture=null}){
 need(hex(pin)&&fs.existsSync(authority),'Independent approval file and out-of-band SHA-256 required');const auth=path.resolve(authority),roots=[first,second].map(x=>fs.realpathSync.native(x));
 need(!within(roots[0],roots[1])&&!within(roots[1],roots[0])&&[...roots,auth].every(x=>!within(programRoot,x))&&!roots.some(x=>within(x,auth)),'Source, independent authority and program must stay separate');
 const protect=fixture?.protect||requireProtected,verifyVendors=fixture?.vendors||vendorSignatures;
 protect(Object.values(toolFiles));
 need(hfile(auth)===pin,'Approval differs from the independent pin');const p=checkCatalog(pinnedJson(auth,pin));verifyNativeReceipts(p,{auth,roots,programRoot,storage,protect});const local=p.localReviewedBuild===true;
 const nativeLocal=local&&p.desktopTopology==='native-no-st'&&!fixture;
 const nativeDomain=nativeLocal?verifyNativeLocalRoots(programRoot,roots):null;if(nativeDomain)protect(nativeDomain);
 const localProof=new Map();if(local){need(p.localBuildAudit?.independentlyReviewed===true&&p.localBuildAudit.doubleBuildCompared===true&&p.localBuildAudit.approvedUnsignedFirstParty===true&&p.sourcesReviewed&&Object.keys(p.sourcesReviewed).length>0,'An independently approved private build is not a candidate self-attestation');
 for(const [k,review] of Object.entries(p.sourcesReviewed)){need(p.components[k]?.kind==='independently-reviewed-source'&&hex(review.approvalSha256)&&typeof review.record==='string'&&path.isAbsolute(review.record)&&!roots.some(x=>within(x,review.record)),'Invalid local source review binding');const rr=pinnedJson(review.record,review.approvalSha256);need(rr.kind==='independently-reviewed-local-source'&&rr.sourceDigest===p.components[k].sourceSha256,'Unapproved local source origin');localProof.set(k,review);}
 }else{need([...roots,auth].every(x=>!within(storage,x)),'Ordinary providers must not come from storage');protect([auth,...roots]);}
 need(pathsEqual(p.storageRoot,storage),'Storage root differs from authenticated owner choice');
 for(const [k,f] of Object.entries(toolFiles))need(p.toolFiles[k]===hfile(f),'Installer implementation does not match approved bytes: '+k);
 need(Object.keys(p.toolFiles).length===Object.keys(toolFiles).length,'Incomplete independently reviewed installer closure');
 const collected=[];for(let i=0;i<2;i++){const root=roots[i],origin=path.join(root,incomingOrigin);if(!local||nativeLocal)protect([origin]);const distribution=path.join(root,distributionBook);if(!local||nativeLocal)protect([distribution]);verifyDistribution(distribution,p);const v=pinnedJson(origin,p.providers[i].attestationSha256);need(hfile(origin)===p.providers[i].attestationSha256&&v.schema===2&&v.sourceDigest===p.sourceDigest&&v.id===p.providers[i].id&&v.noForeignCodeLoaded===true&&Array.isArray(v.protectedInputRoots)&&v.protectedInputRoots.length>0,'Origin attestation does not match separately approved acquisition');
  for(const d of v.protectedInputRoots){need(path.isAbsolute(d)&&(local||!within(storage,d))&&!within(programRoot,d),'Untrusted upstream/source root');ordinary(d,true);}if(!local)protect(v.protectedInputRoots);
  need(Array.isArray(v.inputInventories)&&v.inputInventories.length===Object.keys(p.components).length&&new Set(v.inputInventories.map(x=>x.component)).size===v.inputInventories.length,'Actual input inventories are required for every component; an asserted hash is not origin');
  for(const entry of v.inputInventories){
   const approved=p.components[entry.component];need(approved&&v.protectedInputRoots.some(x=>pathsEqual(x,entry.root))&&hex(entry.digest)&&entry.digest===approved.sourceSha256,'Missing separately reviewed origin binding');
   const review=localProof.get(entry.component);if(review){verifyBuildSource({record:review.record,pin:review.approvalSha256,input:entry.root,component:entry.component,expected:approved.sourceSha256,fixture,protect,scope:p.scope});continue;}protect([entry.root]);
   const input=scan(entry.root),keys=Object.keys(input.files);need(keys.length>0,'Empty acquisition cannot authorize code');
   const measured=sha(Buffer.from(JSON.stringify(Object.entries(input.files).map(([n,f])=>[n,f.sha256,f.bytes]).sort(([a],[b])=>a.localeCompare(b,'en')))));need(measured===entry.digest,'Independently approved source/acquisition inventory changed');
   protect([...input.dirs,...keys.map(n=>path.join(entry.root,n))],{fullAncestors:false});
  }
  const payload=path.join(root,'payload');ordinary(payload,true);const observed=fixture?fixture.scan(payload):fixtureScan(payload);
  // Reject extra files, not only hash misses. Unlisted code cannot ride inside a reviewed folder.
  const names=Object.keys(p.files);if(p.desktopTopology==='native-no-st'&&!fixture)reconcileNativeSources(payload,p.files,{separateCapabilities:p.scope==='specified-full'?additionalCapabilityFiles(p):new Set()});need(observed.keys.length===names.length&&names.every(n=>observed.rows[n]?.sha256===p.files[n].sha256&&observed.rows[n]?.bytes===p.files[n].bytes),'Approved program closure differs from supplied payload');
  if(!local||nativeLocal)protect([...observed.dirs,...names.map(n=>path.join(payload,n))],{fullAncestors:false});
  const signatures=[];for(const c of Object.values(p.components))for(const [n,thumbprint] of Object.entries(c.pinnedExecutables||{}))signatures.push({path:path.join(payload,n),thumbprint});verifyVendors(signatures);
  collected.push({root,payload,distribution,originId:v.id,attestationSha256:p.providers[i].attestationSha256,record:v});
 }
 if(local){for(let i=0;i<2;i++){const provider=p.providers[i],r=collected[i],v=r.record;need(hex(provider.buildReceiptSha256)&&typeof v.buildReceipt==='string'&&path.isAbsolute(v.buildReceipt),'Separate actual build receipt must be independently pinned');if(nativeLocal){need(within(nativeDomain[1+i],v.buildReceipt),'Native build completion cannot be an authoring-tree assertion');protect([v.buildReceipt]);}
   const t=pinnedJson(v.buildReceipt,provider.buildReceiptSha256);
   need(t.kind==='completed-isolated-build'&&t.runId===v.runId&&t.provider===provider.id&&t.sourceDigest===p.sourceDigest&&t.contentDigest===p.contentDigest&&hex(t.executedRecipeSha256)&&hex(t.completedLogSha256)&&typeof t.completedLog==='string'&&path.isAbsolute(t.completedLog)&&hfile(t.completedLog)===t.completedLogSha256&&t.sourceReviews&&[...localProof].every(([k,q])=>t.sourceReviews[k]===q.approvalSha256),'Build evidence does not bind isolated run, external source review, actual completed log and approved output');if(nativeLocal){need(within(nativeDomain[1+i],t.completedLog),'Native completed build log must be an independently measured normal build artifact');protect([t.completedLog]);}}
  for(const n of Object.keys(p.files)){const a=fs.statSync(path.join(collected[0].payload,n),{bigint:true}),b=fs.statSync(path.join(collected[1].payload,n),{bigint:true});need(a.nlink===1n&&b.nlink===1n&&(a.dev!==b.dev||a.ino!==b.ino),'The two independent outputs alias the same physical file');}
 }const sharedInput=collected.map(x=>x.record.protectedInputRoots.map(y=>fs.realpathSync.native(y).toLowerCase()));
 if(!local)need(!sharedInput[0].some(x=>sharedInput[1].includes(x)),'Independent providers reused the same mutable source directory');else{const a=collected[0].record,b=collected[1].record;need(a.isolatedBuild===true&&b.isolatedBuild===true&&a.runId&&b.runId&&a.runId!==b.runId,'Independently reviewed code can share one immutable input; two physically separate build outputs and run identities are still required');}
 return {p,approvalSha256:pin,sources:collected,approved:true};
}
import {scan} from './files.mjs';
function fixtureScan(root){const d=scan(root);return {keys:Object.keys(d.files),rows:d.files,dirs:d.dirs};}
