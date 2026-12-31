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
 need(q?.schema===1&&hex(requirements)&&q.requirementsSha256===requirements&&Array.isArray(runs)&&(runs.length===1||runs.length===2),'At least one independently accepted complete isolated desktop receipt required for native production');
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
const own=(o,k)=>Object.hasOwn(o,k);
const exactKeys=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>own(o,k));
const decisionName='owner-deferred-functional-acceptance.json', pendingAssignee='6.3 Astra';
const decisionIdentity=['releaseId','profile','desktopTopology','scope','sourceDigest','contentDigest','distributionDigest','distributionLedgerFileSha256'];
// This is an operator decision about WHEN functional acceptance occurs, never
// a functional receipt or a source/Windows trust exception. Normal production
// without this explicit mode still requires the complete desktop and media proof.
export function checkDeferredFunctionalAcceptance(p){
 const q=p.deferredFunctionalAcceptance,engines=p.execution?.engines??{},enabled=Object.keys(engines).filter(k=>engines[k].state==='enabled');
 need(p.profile==='production'&&p.desktopTopology==='native-no-st'&&p.scope==='specified-full'&&p.localReviewedBuild===true
  &&p.localBuildAudit?.independentlyReviewed===true&&p.localBuildAudit.doubleBuildCompared===true&&p.localBuildAudit.approvedUnsignedFirstParty===true
  &&['featureMatrix','nativeQualification','localMediaQualification','independentQaScope'].every(k=>!own(p,k))
  &&enabled.length>0&&Array.isArray(p.requiredCapabilities)&&p.requiredCapabilities.length===enabled.length
  &&enabled.every(k=>p.requiredCapabilities.includes(k)),'Deferral requires a full independently built native production scope, all enabled capabilities and no QA or feature signoff');
 need(exactKeys(q,['schema','kind','status','assignee','accepted','decisionFile','decisionSha256'])
  &&q.schema===1&&q.kind==='owner-deferred-functional-acceptance'&&q.status==='pending'&&q.assignee===pendingAssignee&&q.accepted===false
  &&q.decisionFile===decisionName&&hex(q.decisionSha256),'Invalid independently pinned pending-functional-acceptance descriptor');
 return q;
}
export function verifyDeferredDecision(p,{auth,roots=[],programRoot,storage,protect}){
 const q=p.deferredFunctionalAcceptance;
 const authorityRoot=path.join(path.dirname(path.dirname(programRoot)),'Frost Courtyard BuildInputs','authorities');
 const f=path.join(path.dirname(auth),decisionName);
 need(path.isAbsolute(auth)&&within(authorityRoot,auth)&&!pathsEqual(f,auth)&&!within(programRoot,f)&&!within(storage,f)&&!roots.some(r=>within(r,f))
  &&pathsEqual(p.storageRoot,storage)&&q?.decisionFile===decisionName&&hex(q.decisionSha256),'Owner decision must be in ordinary independent authority outside program, data and suppliers');
 ordinary(auth);ordinary(f);protect([auth,f]);const e=pinnedJson(f,q.decisionSha256);
 need(exactKeys(e,['schema','kind','purpose','ownerExplicit','independent','accepted','assignee',...decisionIdentity,'storageRoot','ownerInstructionSha256','automaticCleanupApproved','programLaunchApproved'])
  &&e.schema===1&&e.kind==='owner-directed-deployment-pending-functional-acceptance'&&e.purpose==='deploy-now-defer-functional-acceptance'
  &&e.ownerExplicit===true&&e.independent===true&&e.accepted===false&&e.assignee===pendingAssignee&&hex(e.ownerInstructionSha256)
  &&e.automaticCleanupApproved===false&&e.programLaunchApproved===false&&typeof e.storageRoot==='string'&&path.isAbsolute(e.storageRoot)&&pathsEqual(e.storageRoot,storage)
  &&p.profile==='production'&&p.desktopTopology==='native-no-st'&&p.scope==='specified-full'&&decisionIdentity.every(k=>e[k]===p[k]),'Owner decision disagrees with exact release, source, content, distribution, storage or deferred scope');
 return {path:f,sha256:q.decisionSha256};
}
export function verifyNativeReceipts(p,{auth,roots,programRoot,storage,protect}){
 if(p.profile!=='production'||desktopTopology(p)!=='native-no-st')return;
 if(own(p,'deferredFunctionalAcceptance')){checkDeferredFunctionalAcceptance(p);return verifyDeferredDecision(p,{auth,roots,programRoot,storage,protect});}
 nativeQualification(p);
 for(const run of p.nativeQualification.runs){
   const f=path.join(path.dirname(auth),'desktop-receipts',run.receiptFile);
   need(!within(programRoot,f)&&!roots.some(r=>within(r,f))&&!within(storage,f),'Native normal-shell reviews must come from outside storage, installation and supplier directories');
   ordinary(f);protect([f]);const evidence=pinnedJson(f,run.evidenceSha256);
   need(evidence.schema===1&&evidence.purpose==='native-full-desktop-qualification'&&typeof evidence.reviewer==='string'&&evidence.reviewer.trim().length>0&&qualificationFields.every(key=>evidence[key]===run[key]),'External native desktop test receipt disagrees with the approval');
   need(evidence.featureEvidence&&Array.from({length:9},(_,i)=>'P0'+(i+1)).every(k=>hex(evidence.featureEvidence[k])),'No complete evidence for all nine desktop feature paths');
   if(run.releaseId===p.releaseId){
     need(Object.entries(p.featureMatrix.features).every(([k,x])=>evidence.featureEvidence[k]===x.evidenceSha256),'Native feature evidence does not match the signed-off matrix');
     if(['comfyui','voice'].every(n=>p.execution.engines[n]?.state==='enabled')){const d5=evidence.localMediaEvidence;need(d5?.schema===1&&d5.independent===true&&d5.imageInference===true&&d5.voiceInference===true&&d5.imageOperations===1&&d5.voiceOperations===1&&d5.originalAssetsUnchanged===true&&d5.externalProviderCalls===0&&d5.qqSends===0&&hex(d5.imageReceiptSha256)&&hex(d5.voiceReceiptSha256)&&hex(d5.imageOutputSha256)&&hex(d5.voiceOutputSha256),'Current full desktop receipt is missing independently observed actual local image and voice evidence');}
   }
 }
}

// A fixed, separately reviewed official distribution is not an Authenticode
// identity. No observed hash, arbitrary URL, or candidate self-attestation
// can create this origin. The exact current versions intentionally have a
// fixed profile (updating an upstream release requires a new reviewed lock).
const upstreamReleaseKind='independently-verified-upstream-release';
const upstreamProfiles=Object.freeze({
 'astral-cpython312-win64-20260929':Object.freeze({
   component:'voice-interpreter',root:'engines/voice/python',publisher:'astral-sh/python-build-standalone',
   release:'20260929',listing:'https://github.com/astral-sh/python-build-standalone/releases/tag/20260929',
   artifact:'cpython-3.12.14+20260929-x86_64-pc-windows-msvc-install_only.tar.gz',
   artifactUrl:'https://github.com/astral-sh/python-build-standalone/releases/download/20260929/cpython-3.12.14%2B20260929-x86_64-pc-windows-msvc-install_only.tar.gz',
   sha256:'28728baf30b65e263f0b25c5a85be8226e7ab0d212fbadd6a8f0f796139fa804',bytes:46425719,
   evidenceMode:'immutable-published-sha256',identity:'b498734a5791d0e6786695a226fd398a41c6f7f6',
   memberCount:767,memberDigest:'d398a55b1e1d87f62732c8caf1d8f073d7f05e17452320bac3f2850b9d500a2d',
   evidence:Object.freeze({'SHA256SUMS':Object.freeze({sha256:'11e0ef5015f1dbf898d4ac38f6e2304882569453e0764f9bcbd463d516238158',bytes:128236})}),
   map:n=>n.startsWith('python/')?'engines/voice/python/'+n.slice(7):null
 }),
 'gyan-ffmpeg91-win64-essentials':Object.freeze({
   component:'ffmpeg-gyan',root:'engines/media',publisher:'GyanD/codexffmpeg',
   release:'9.1',listing:'https://ffmpeg.org/download.html',
   artifact:'ffmpeg-9.1-essentials_build.zip',
   artifactUrl:'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip',
   sha256:'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',bytes:119467219,
   evidenceMode:'official-listed-publisher-sha256',identity:'74e4393595cf2b5857f0da925c4e0dd74ea306e5',
   memberCount:4,memberDigest:'fbeab7e78310238f0ee133e6e243a7e560949d90079e51b20bed58e1c2b18a54',
   evidence:Object.freeze({
     'ffmpeg-gyan-9.1.sha256':Object.freeze({sha256:'25ea0f1c89f54d74988e8f68ca82f834fa645c0d2a534861acffbc18d8bdca62',bytes:64}),
     'ffmpeg-gyan-github.txt':Object.freeze({sha256:'6698c10b6ee7075b475d0060a92a9b55a59d18dde4a0f5b1a1342d4218dbf5ff',bytes:11834})
   }),
   map:n=>({'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe':'engines/media/ffmpeg.exe',
     'ffmpeg-9.1-essentials_build/bin/ffprobe.exe':'engines/media/ffprobe.exe',
     'ffmpeg-9.1-essentials_build/LICENSE':'engines/media/LICENSE',
     'ffmpeg-9.1-essentials_build/README.txt':'engines/media/README.txt'})[n]||null
 })
});
function profileFor(p,k){
 const c=p.components[k],s=c?.upstreamRelease,profile=Object.hasOwn(upstreamProfiles,s?.profile)?upstreamProfiles[s.profile]:null;
 need(c?.kind===upstreamReleaseKind&&profile&&profile.component===k&&p.scope==='specified-full'&&p.desktopTopology==='native-no-st'&&c.productCore!==true&&
   Array.isArray(c.roots)&&c.roots.length===1&&c.roots[0]===profile.root&&hex(s.approvalSha256),'Invalid fixed upstream release component or independent receipt pin: '+k);
 need(Object.keys(s).length===2,'Unexpected upstream release grant fields: '+k);return profile;
}
const ord=([a],[b])=>a<b?-1:a>b?1:0;
export function verifyUpstreamReleaseReview(p,k,r){
 const c=p.components[k],profile=profileFor(p,k);
 // This is an explicit owner/reviewer acceptance of an unsigned fixed
 // publisher hash, not a claim that the PE has a verified signer or a
 // cryptographic release attestation. Real functional sign-off is separate.
 need(r?.schema===1&&r.kind==='independently-reviewed-upstream-release-origin'&&
   r.component===k&&r.profile===c.upstreamRelease.profile&&r.sourceDigest===c.sourceSha256&&
   r.purpose==='runtime-origin-review'&&r.ownerAcceptedPublishedDigestNotOSCodeSigner===true&&
   r.review?.independent===true&&typeof r.review.auditor==='string'&&r.review.auditor.trim().length>=3&&
   r.review.verifiedOfficialListing===true&&r.review.verifiedPublisherChecksum===true&&
   r.review.independentlyComparedArchiveMembers===true&&r.review.reviewedDynamicLoads===true&&
   r.review.noPrivatePayload===true&&r.review.noRedistributionImplied===true&&r.review.authenticodeClaimed===false&&r.review.cryptographicAttestationClaimed===false,
   'Missing separate official release origin review: '+k);
 for(const field of ['publisher','release','listing','artifact','artifactUrl','sha256','bytes','evidenceMode','identity'])
   need(r.origin?.[field]===profile[field],'Fixed upstream publication differs: '+k+'/'+field);
 need(r.members&&typeof r.members==='object'&&!Array.isArray(r.members),'Missing independent archived member closure');
 const rows=Object.entries(r.members),owned=Object.entries(p.files).filter(([,f])=>f.component===k),seen=new Set();
 need(rows.length===profile.memberCount&&owned.length===rows.length,'Incomplete or extra upstream executable closure: '+k);
 for(const [n,v] of rows){
   safeRel(n);need(v&&Object.keys(v).length===3,'Invalid upstream member row');safeRel(v.archiveMember);
   need(profile.map(v.archiveMember)===n&&!seen.has(v.archiveMember.toLowerCase())&&p.files[n]?.component===k&&
     v.sha256===p.files[n].sha256&&v.bytes===p.files[n].bytes&&hex(v.sha256)&&Number.isSafeInteger(v.bytes),
     'Published archive member does not bind actual component file: '+n);seen.add(v.archiveMember.toLowerCase());
 }
 const digest=sha(Buffer.from(JSON.stringify(rows.sort(ord).map(([n,v])=>[n,v.archiveMember,v.sha256,v.bytes]))));
 need(digest===profile.memberDigest&&r.memberDigest===digest,'Fixed independently measured archived member closure changed: '+k);
 return profile;
}
export function verifyUpstreamReleaseInputs(p,k,review,inputFiles){
 const profile=verifyUpstreamReleaseReview(p,k,review);
 const expected={[profile.artifact]:{sha256:profile.sha256,bytes:profile.bytes},...profile.evidence};
 const actual=Object.keys(inputFiles);
 need(actual.length===Object.keys(expected).length&&actual.every(n=>Object.hasOwn(expected,n)&&inputFiles[n].sha256===expected[n].sha256&&inputFiles[n].bytes===expected[n].bytes),
   'Official release raw input differs from the exact archived publication: '+k);
 const measured=sha(Buffer.from(JSON.stringify(Object.entries(inputFiles).map(([n,f])=>[n,f.sha256,f.bytes]).sort(([a],[b])=>a.localeCompare(b,'en')))));
 need(measured===p.components[k].sourceSha256,'Upstream raw input inventory is not bound to the independent approved origin: '+k);
 return profile.memberCount;
}


// A locked publisher package set is a separate origin, not \"signed vendor\"
// or \"first-party source\". Each approved profile binds the complete exact
// original protected raw closure, its particular official package subset,
// and ALL selected archive members. A future dependency update brings a new
// independent lock/receipt instead of accepting arbitrary URLs or wheel files.
const lockedPackageKind='independently-verified-locked-package-set';
const rawPackageInventoryDigest='02d6322d0c5b7f28ae73c36fe4e378487ccb4bedf59c1620523735c88da2c1b7';
const lockedPackageProfiles=Object.freeze({
 'comfy-deps-cp313-win64-original':Object.freeze({
   component:'comfy-deps',root:'engines/comfyui/python/site-packages',packageCount:85,sourceFileSetCount:0,memberCount:32783,
   lockSha256:'3b73c013e512ff7c3dd3e37649bc9a44ac1e60f2a0546b74b92531155eb93c66',
   artifactDigest:'932529980c1c861ac8c9aa96902d5c26f51eeef0b7adb06a1e1a060edf27d847',
   memberDigest:'bd0222fc24eef722f095b2a3c45f1ddf3ffb958a032a663d6d80f023154221b7'}),
 'comfy-torch-cp313-cu130-original':Object.freeze({
   component:'comfy-torch',root:'engines/comfyui/python/site-packages',packageCount:1,sourceFileSetCount:0,memberCount:12247,
   lockSha256:'3b73c013e512ff7c3dd3e37649bc9a44ac1e60f2a0546b74b92531155eb93c66',
   artifactDigest:'74387ecbbb7c4f207b000602548436ec584de16fbb27e5042eb629d96b06655d',
   memberDigest:'0e6eb0c6d48c3028ece005666f3b0bc64f9681d60ed17cdf51703b272258ee28'}),
 'voice-deps-cp312-cu128-original':Object.freeze({
   component:'voice-deps',root:'engines/voice/python/site-packages',packageCount:120,sourceFileSetCount:2,memberCount:26766,
   lockSha256:'72c9eae7362611ef49ec2a692ed06938104bf5b8da9caa616f40cc00a297d369',
   artifactDigest:'b9f7f823074cf9e7caadc8f5a83d2c54e9f6c320dcb0ebd54de5f6c3f1edd321',
   memberDigest:'e1820c541c6c66f67eb43a3ac0c03976d22f4cfb8ccc7e0508f9dea30a41e277'})
});
function lockedProfileFor(p,k){
 const c=p.components[k],s=c?.lockedPackageSet,profile=Object.hasOwn(lockedPackageProfiles,s?.profile)?lockedPackageProfiles[s.profile]:null;
 need(c?.kind===lockedPackageKind&&profile&&profile.component===k&&p.scope==='specified-full'&&p.desktopTopology==='native-no-st'&&c.productCore!==true&&
   Array.isArray(c.roots)&&c.roots.length===1&&c.roots[0]===profile.root&&c.sourceSha256===rawPackageInventoryDigest&&hex(s.approvalSha256)&&Object.keys(s).length===2,
   'Invalid exact locked publisher package-set profile or input inventory: '+k);
 return profile;
}
function publisherPackageUrl(value){
 try{const u=new URL(value);return u.protocol==='https:'&&['files.pythonhosted.org','download-r2.pytorch.org'].includes(u.hostname)&&
   !u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&u.pathname.startsWith('/');}catch{return false;}
}
function packageMemberPath(profile,artifact,src){
 safeRel(src);const parts=src.split('/');
 if(artifact.kind==='wheel'){
   if(parts[0].endsWith('.data')){need(parts.length>=3&&['platlib','purelib'].includes(parts[1]),'Non-package wheel install scheme');parts.splice(0,2);}
   need(!parts.includes('__pycache__')&&!/\.(?:pyc|pyo)$/i.test(parts.at(-1))&&!(parts.length===1&&(/\.pth$/i.test(parts[0])||/^(?:sitecustomize|usercustomize)\.py$/i.test(parts[0]))),'Package startup hooks are not admitted');
   return profile.root+'/'+parts.join('/');
 }
 need(profile.component==='voice-deps'&&['distance','jieba'].includes(artifact.name.toLowerCase())&&parts.length>=2,'Only the two exact reviewed pure source file sets are admitted');
 const rel=parts.slice(1).join('/'),metadata=['PKG-INFO','LICENSE','LICENSE.txt','COPYING','COPYING.txt'].includes(rel);
 if(metadata){
   const name=artifact.name.replace(/-/g,'_')+'-'+artifact.version+'.dist-info/'+(rel==='PKG-INFO'?'METADATA':'licenses/'+rel);
   return profile.root+'/'+name;
 }
 need(rel.startsWith(artifact.name.toLowerCase()+'/'),'Unlisted source distribution install path');return profile.root+'/'+rel;
}
export function verifyLockedPackageSetReview(p,k,r){
 const c=p.components[k],profile=lockedProfileFor(p,k);
 need(r?.schema===1&&r.kind==='independently-reviewed-locked-package-set-origin'&&r.component===k&&r.profile===c.lockedPackageSet.profile&&
   r.purpose==='runtime-origin-review'&&r.sourceDigest===rawPackageInventoryDigest&&r.ownerAcceptedPublisherPackageHashesNotOSCodeSigner===true&&
   r.review?.independent===true&&typeof r.review.auditor==='string'&&r.review.auditor.trim().length>=3&&r.review.verifiedOfficialPublisherMetadata===true&&
   r.review.independentlyComparedArchiveMembers===true&&r.review.reviewedDynamicLoads===true&&r.review.noPackageInstallHooks===true&&
   r.review.noPrivatePayload===true&&r.review.localOnlyNotRedistribution===true&&r.review.authenticodeClaimed===false&&r.review.cryptographicAttestationClaimed===false,
   'Missing separately approved locked publisher package runtime-origin review: '+k);
 need(r.origin?.lockSha256===profile.lockSha256&&r.origin.rawInventoryDigest===rawPackageInventoryDigest&&
  r.origin.artifactDigest===profile.artifactDigest&&r.origin.memberDigest===profile.memberDigest&&
  r.origin.priorProtectedIntakeReceiptSha256==='e00326315e207899287889044b837abb90ebab2f7785611278ab27f3ea6b93dd'&&
  r.origin.priorProtectedIntakeSealSha256==='df97c22909797520ad66a7017ac56c5e0be68f2e2062466c3c61e7f77ac89c5a','Package lock, original independent raw intake and artifact/member identity mismatch');
 need(Array.isArray(r.artifacts)&&r.artifacts.length===profile.packageCount,'Incomplete locked package subset');
 const artifacts=new Map(),names=new Set();let sdists=0;
 for(const a of r.artifacts){
  need(a&&hex(a.sha256)&&Number.isSafeInteger(a.bytes)&&a.bytes>0&&typeof a.name==='string'&&a.name.length>0&&typeof a.version==='string'&&a.version.length>0&&
    !artifacts.has(a.sha256)&&!names.has(a.name.toLowerCase())&&['wheel','reviewed-source-file-set'].includes(a.kind)&&publisherPackageUrl(a.url),'Invalid or duplicate publisher package artifact');
  if(a.kind==='reviewed-source-file-set'){need(profile.component==='voice-deps'&&['distance','jieba'].includes(a.name.toLowerCase()),'Unexpected source distribution');sdists++;}
  artifacts.set(a.sha256,a);names.add(a.name.toLowerCase());
 }
 need(sdists===profile.sourceFileSetCount,'Source distribution and wheel identities differ');
 const archiveDigest=sha(Buffer.from(JSON.stringify([...artifacts.entries()].sort(ord).map(([,a])=>[a.sha256,a.bytes,a.name,a.version,a.url,a.kind]))));
 need(archiveDigest===profile.artifactDigest,'Exact publisher package set changed: '+k);
 need(r.members&&typeof r.members==='object'&&!Array.isArray(r.members),'Missing exact locked package member map');
 const rows=Object.entries(r.members),owned=Object.entries(p.files).filter(([,f])=>f.component===k),seen=new Set(),usedArchives=new Set();
 need(rows.length===profile.memberCount&&owned.length===rows.length,'Incomplete or extra locked package executable closure: '+k);
 for(const [n,v]of rows){
   safeRel(n);need(v&&typeof v.archiveMember==='string'&&hex(v.archiveSha256)&&artifacts.has(v.archiveSha256),'Unlisted package origin member: '+n);
   const a=artifacts.get(v.archiveSha256),key=v.archiveSha256+'/'+v.archiveMember.toLowerCase();
   need(v.package===a.name&&packageMemberPath(profile,a,v.archiveMember)===n&&!seen.has(key)&&p.files[n]?.component===k&&
     hex(v.sha256)&&v.sha256===p.files[n].sha256&&Number.isSafeInteger(v.bytes)&&v.bytes===p.files[n].bytes,'Publisher package member does not bind actual component file: '+n);
   seen.add(key);usedArchives.add(v.archiveSha256);
 }
 need(usedArchives.size===artifacts.size,'Unmapped publisher package artifact');
 const memberDigest=sha(Buffer.from(JSON.stringify(rows.sort(ord).map(([n,v])=>[n,v.archiveSha256,v.archiveMember,v.sha256,v.bytes]))));
 need(memberDigest===profile.memberDigest,'Fixed independently measured package member closure changed: '+k);
 return profile;
}
export function verifyLockedPackageSetInputs(p,k,review,inputFiles){
 const profile=verifyLockedPackageSetReview(p,k,review),actual=Object.entries(inputFiles);
 need(actual.length===188&&actual.every(([n,v])=>hex(n)&&v.sha256===n&&Number.isSafeInteger(v.bytes)&&v.bytes>0),'Exact shared protected raw package inventory changed');
 const measured=sha(Buffer.from(JSON.stringify(actual.map(([n,v])=>[n,v.sha256,v.bytes]).sort(([a],[b])=>a.localeCompare(b,'en')))));
 need(measured===rawPackageInventoryDigest&&measured===p.components[k].sourceSha256,'Shared protected raw input inventory differs from the exact independently approved origin');
 for(const a of review.artifacts)need(inputFiles[a.sha256]?.sha256===a.sha256&&inputFiles[a.sha256]?.bytes===a.bytes,'Missing or changed actual official package artifact: '+a.name);
 return profile.memberCount;
}

function checkLocalMediaQualification(p){
 const q=p.localMediaQualification;if(q===undefined)return;
 // A private local synthetic installation marker, never an execution-table edit or production permission.
 need(p.profile==='synthetic'&&p.desktopTopology==='native-no-st'&&p.scope==='specified-full'&&q?.schema===1&&q.kind==='local-media-qualification-v1'&&q.releaseId===p.releaseId&&hex(q.reviewSha256)&&typeof q.ownerStorageRoot==='string'&&path.isAbsolute(q.ownerStorageRoot)&&!q.ownerStorageRoot.startsWith('\\\\'),'Invalid private local media qualification');
 const keys=(v,x)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===x.length&&x.every(k=>Object.hasOwn(v,k));
 const leaf=v=>typeof v==='string'&&v.length>0&&v.length<=180&&!/[\\/:*?"<>|\x00-\x1f]/.test(v)&&!/^[. ]|[. ]$/.test(v);
 const image=q.image,voice=q.voice,ref=voice?.reference;
 need(keys(q,['schema','kind','releaseId','reviewSha256','ownerStorageRoot','image','voice'])&&keys(image,['engine','recipeSha256','assets'])&&typeof image.engine==='string'&&id(image.engine)&&hex(image.recipeSha256)&&Array.isArray(image.assets)&&image.assets.length===3,'Incomplete exact one-image scope');
 const categories=new Set();for(const a of image.assets){need(keys(a,['kind','name','bytes','sha256'])&&['model','encoder','vae'].includes(a.kind)&&leaf(a.name)&&/\.safetensors$/i.test(a.name)&&Number.isSafeInteger(a.bytes)&&a.bytes>0&&hex(a.sha256)&&!categories.has(a.kind),'Invalid image asset member');categories.add(a.kind);}
 need(keys(voice,['text','mode','speed','reference'])&&typeof voice.text==='string'&&voice.text.length>=1&&voice.text.length<=300&&!/[\x00-\x1f]/.test(voice.text)&&['preview','quality'].includes(voice.mode)&&typeof voice.speed==='number'&&voice.speed>=.5&&voice.speed<=2&&keys(ref,['id','file','bytes','sha256','text'])&&id(ref.id)&&leaf(ref.file)&&/\.wav$/i.test(ref.file)&&Number.isSafeInteger(ref.bytes)&&ref.bytes>=44&&ref.bytes<=10*1024*1024&&hex(ref.sha256)&&typeof ref.text==='string'&&ref.text.length>0&&ref.text.length<=500,'Incomplete one-voice/reference scope');
 need(![path.join(q.ownerStorageRoot,'Models'),path.join(q.ownerStorageRoot,'Library','References','Voice')].some(root=>within(root,p.storageRoot)||within(p.storageRoot,root)),'Original model and reference roots must not overlap synthetic data');
 need(['comfyui','voice'].every(n=>p.execution.engines[n]?.state==='enabled'),'Both actual local media closures must already be independently enabled');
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
  need(id(k)&&used.has(k)&&['independently-reviewed-source','vendor-authenticated',upstreamReleaseKind,lockedPackageKind].includes(v.kind)&&hex(v.sourceSha256)&&typeof v.reference==='string'&&v.reference.length>=8,'Missing independent origin for component: '+k);
  need(Array.isArray(v.roots)&&v.roots.length>0&&Array.isArray(v.dependencies)&&v.dependencies.every(d=>d!==k&&Object.hasOwn(p.components,d)),'Incomplete component code roots/dependencies: '+k);
  for(const r of v.roots){if(r==='.')need(v.kind==='independently-reviewed-source'&&v.productCore===true,'A dynamic/vendor component must not claim the entire slot');else safeRel(r);}
  for(const [n,f] of Object.entries(p.files))if(f.component===k)need(v.roots.some(r=>r==='.'||n===r||n.startsWith(r+'/')),'Component file is outside its approved roots: '+n);
  if(v.kind==='vendor-authenticated')need(v.pinnedExecutables&&Object.keys(v.pinnedExecutables).length>0&&Object.entries(v.pinnedExecutables).every(([n,pin])=>p.files[n]?.component===k&&/^[0-9a-f]{40}$/i.test(pin)),'No verified vendor code signer for '+k);
  if(v.kind===upstreamReleaseKind){profileFor(p,k);need(v.pinnedExecutables===undefined,'Fixed-release origin is not vendor-authenticated: '+k);}
  if(v.kind===lockedPackageKind){lockedProfileFor(p,k);need(v.pinnedExecutables===undefined,'Locked package-set origin is not vendor-authenticated: '+k);}
 }
 const boundOrigins=sha(Buffer.from(JSON.stringify(Object.entries(p.components).map(([k,v])=>[k,v.kind,v.sourceSha256]).sort(([a],[b])=>a.localeCompare(b,'en')))));
 need(p.sourceDigest===boundOrigins,'Declared source identity does not bind all independently approved component origins');
 const visiting=new Set(),done=new Set();function checkCycle(k){if(done.has(k))return;need(!visiting.has(k),'Cyclic execution component closure');visiting.add(k);for(const d of p.components[k].dependencies)checkCycle(d);visiting.delete(k);done.add(k);}for(const k of Object.keys(p.components))checkCycle(k);
 need(p.runtimeGuards?.length>0&&p.runtimeGuards.every(row=>p.files[row.path]?.sha256===row.sha256)&&p.noUntrustedExecutableData===true,'An independently reviewed fail-closed runtime guard is required');
 validateExecution(p.execution,p.files,p.components,p.releaseId);checkLocalMediaQualification(p);
 // Older installed catalogs predate the native gateway. They remain readable
 // with that capability unavailable; a new native supervisor catalog must
 // explicitly declare it even when no independent approval is available.
 const requiredEngines=knownEngines.filter(k=>k!=='gateway'||Object.hasOwn(p.files,'tavern-kit/config/managed-engine-launch.mjs'));
 need(requiredEngines.every(k=>Object.hasOwn(p.execution.engines,k)),'Declare each optional engine enabled or disabled explicitly, not implicitly complete');
 need(['core-isolated','specified-full'].includes(p.scope)&&Array.isArray(p.requiredCapabilities)&&p.requiredCapabilities.every(k=>p.execution.engines[k]?.state==='enabled'),'Required approved feature disabled or scope unknown');
 const mode=desktopTopology(p);
 if(own(p,'deferredFunctionalAcceptance'))checkDeferredFunctionalAcceptance(p);
 else if(p.profile==='production'){need(p.scope==='specified-full'&&p.requiredCapabilities.length>0&&(mode==='native-no-st'||p.requiredCapabilities.includes('qq-worker-server')),'A core-only smoke is not a full production release');if(mode==='native-no-st')nativeQualification(p);const required=Array.from({length:9},(_,i)=>'P0'+(i+1));need(p.featureMatrix&&hex(p.featureMatrix.requirementsSha256)&&required.every(k=>{const x=p.featureMatrix.features?.[k];return x&&x.accepted===true&&hex(x.evidenceSha256)&&Array.isArray(x.needs)&&x.needs.every(n=>p.execution.engines[n]?.state==='enabled');}),'A complete independently accepted P01–P09 feature/engine closure is required for production');}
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
const carriesFixedUpstream=p=>Object.values(p.components).some(c=>[upstreamReleaseKind,lockedPackageKind].includes(c.kind));
// Legacy private st-compat local builds historically used their own fixture
// guard. A fixed official upstream executable must never use that exception:
// inspect the complete actual normal payload paths for EACH supplier lane.
export function protectAdmissionPayload(p,{local,nativeLocal,payload,observed,protect}){
 if(!local||nativeLocal||carriesFixedUpstream(p))
   protect([...observed.dirs,...Object.keys(p.files).map(n=>path.join(payload,n))],{fullAncestors:false});
}
export function inspectAdmission({authority,pin,first,second,programRoot,storage,toolFiles,fixture=null}){
 need(hex(pin)&&fs.existsSync(authority),'Independent approval file and out-of-band SHA-256 required');const auth=path.resolve(authority),roots=[first,second].map(x=>fs.realpathSync.native(x));
 need(!within(roots[0],roots[1])&&!within(roots[1],roots[0])&&[...roots,auth].every(x=>!within(programRoot,x))&&!roots.some(x=>within(x,auth)),'Source, independent authority and program must stay separate');
 const protect=fixture?.protect||requireProtected,verifyVendors=fixture?.vendors||vendorSignatures;
 protect(Object.values(toolFiles));
 need(hfile(auth)===pin,'Approval differs from the independent pin');const p=checkCatalog(pinnedJson(auth,pin));verifyNativeReceipts(p,{auth,roots,programRoot,storage,protect});const local=p.localReviewedBuild===true;
 const nativeLocal=local&&p.desktopTopology==='native-no-st'&&!fixture;const fixedUpstream=carriesFixedUpstream(p);
 const nativeDomain=nativeLocal?verifyNativeLocalRoots(programRoot,roots):null;if(nativeDomain)protect(nativeDomain);if(fixedUpstream)protect([auth,...roots]);
 const localProof=new Map();if(local){need(p.localBuildAudit?.independentlyReviewed===true&&p.localBuildAudit.doubleBuildCompared===true&&p.localBuildAudit.approvedUnsignedFirstParty===true&&p.sourcesReviewed&&Object.keys(p.sourcesReviewed).length>0,'An independently approved private build is not a candidate self-attestation');
 for(const [k,review] of Object.entries(p.sourcesReviewed)){need(p.components[k]?.kind==='independently-reviewed-source'&&hex(review.approvalSha256)&&typeof review.record==='string'&&path.isAbsolute(review.record)&&!roots.some(x=>within(x,review.record)),'Invalid local source review binding');const rr=pinnedJson(review.record,review.approvalSha256);need(rr.kind==='independently-reviewed-local-source'&&rr.sourceDigest===p.components[k].sourceSha256,'Unapproved local source origin');localProof.set(k,review);}
 }else{need([...roots,auth].every(x=>!within(storage,x)),'Ordinary providers must not come from storage');protect([auth,...roots]);}
 const upstreamProof=new Map();for(const [k,c] of Object.entries(p.components))if([upstreamReleaseKind,lockedPackageKind].includes(c.kind)){
   const fixedRelease=c.kind===upstreamReleaseKind;
   const f=path.join(path.dirname(auth),fixedRelease?'upstream-release-receipts':'locked-package-set-receipts',k+'.json');
   need(!within(programRoot,f)&&!roots.some(r=>within(r,f))&&!within(storage,f),'Official release review must come from outside storage, installation and supplier directories');
   ordinary(f);protect([f]);const review=pinnedJson(f,fixedRelease?c.upstreamRelease.approvalSha256:c.lockedPackageSet.approvalSha256);
   if(fixedRelease)verifyUpstreamReleaseReview(p,k,review);else verifyLockedPackageSetReview(p,k,review);
   upstreamProof.set(k,{review,path:f,fixedRelease});
 }
 need(pathsEqual(p.storageRoot,storage),'Storage root differs from authenticated owner choice');
 for(const [k,f] of Object.entries(toolFiles))need(p.toolFiles[k]===hfile(f),'Installer implementation does not match approved bytes: '+k);
 need(Object.keys(p.toolFiles).length===Object.keys(toolFiles).length,'Incomplete independently reviewed installer closure');
 const collected=[];for(let i=0;i<2;i++){const root=roots[i],origin=path.join(root,incomingOrigin);if(!local||nativeLocal||fixedUpstream)protect([origin]);const distribution=path.join(root,distributionBook);if(!local||nativeLocal||fixedUpstream)protect([distribution]);verifyDistribution(distribution,p);const v=pinnedJson(origin,p.providers[i].attestationSha256);need(hfile(origin)===p.providers[i].attestationSha256&&v.schema===2&&v.sourceDigest===p.sourceDigest&&v.id===p.providers[i].id&&v.noForeignCodeLoaded===true&&Array.isArray(v.protectedInputRoots)&&v.protectedInputRoots.length>0,'Origin attestation does not match separately approved acquisition');
  need([...upstreamProof.values()].every(proof=>v.protectedInputRoots.every(d=>!within(d,proof.path))),'Upstream independent release review cannot be inside supplier inputs');
  for(const d of v.protectedInputRoots){need(path.isAbsolute(d)&&(local||!within(storage,d))&&!within(programRoot,d),'Untrusted upstream/source root');ordinary(d,true);}if(!local||fixedUpstream)protect(v.protectedInputRoots);
  need(Array.isArray(v.inputInventories)&&v.inputInventories.length===Object.keys(p.components).length&&new Set(v.inputInventories.map(x=>x.component)).size===v.inputInventories.length,'Actual input inventories are required for every component; an asserted hash is not origin');
  for(const entry of v.inputInventories){
   const approved=p.components[entry.component];need(approved&&v.protectedInputRoots.some(x=>pathsEqual(x,entry.root))&&hex(entry.digest)&&entry.digest===approved.sourceSha256,'Missing separately reviewed origin binding');
   const review=localProof.get(entry.component);if(review){verifyBuildSource({record:review.record,pin:review.approvalSha256,input:entry.root,component:entry.component,expected:approved.sourceSha256,fixture,protect,scope:p.scope});continue;}protect([entry.root]);
   const input=scan(entry.root),keys=Object.keys(input.files);need(keys.length>0,'Empty acquisition cannot authorize code');
   const measured=sha(Buffer.from(JSON.stringify(Object.entries(input.files).map(([n,f])=>[n,f.sha256,f.bytes]).sort(([a],[b])=>a.localeCompare(b,'en')))));need(measured===entry.digest,'Independently approved source/acquisition inventory changed');
   protect([...input.dirs,...keys.map(n=>path.join(entry.root,n))],{fullAncestors:false});
   if(upstreamProof.has(entry.component)){const proof=upstreamProof.get(entry.component);
     if(proof.fixedRelease)verifyUpstreamReleaseInputs(p,entry.component,proof.review,input.files);
     else verifyLockedPackageSetInputs(p,entry.component,proof.review,input.files);
   }
  }
  const payload=path.join(root,'payload');ordinary(payload,true);const observed=fixture?fixture.scan(payload):fixtureScan(payload);
  // Reject extra files, not only hash misses. Unlisted code cannot ride inside a reviewed folder.
  const names=Object.keys(p.files);if(p.desktopTopology==='native-no-st'&&!fixture)reconcileNativeSources(payload,p.files,{separateCapabilities:p.scope==='specified-full'?additionalCapabilityFiles(p):new Set()});need(observed.keys.length===names.length&&names.every(n=>observed.rows[n]?.sha256===p.files[n].sha256&&observed.rows[n]?.bytes===p.files[n].bytes),'Approved program closure differs from supplied payload');
  protectAdmissionPayload(p,{local,nativeLocal,payload,observed,protect});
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
