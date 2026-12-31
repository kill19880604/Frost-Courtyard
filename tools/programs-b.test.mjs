import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import fs from 'node:fs';import os from 'node:os';import {removeFixture} from './cleanup-fixture.mjs';import {sha,hfile,scan,digestFiles,writeJson,readJson,knownEngines} from '../deployment/Programs-B/files.mjs';import {implementation,prepareB,planB,verifyB,activateB,acceptB,cleanupPlanB,checkRehearsalPair} from '../deployment/Programs-B/installer.mjs';
import {checkCatalog,nativeFirstPartyBook,nativeProgramEntries,nativeUI,compatUI,verifyNativeReceipts} from '../deployment/Programs-B/authority.mjs';
import {verifyNativeOuter} from '../deployment/Programs-B/project.mjs';
import {resolveTavernPaths} from '../tavern-kit/config/paths.mjs';
import {nativeController,checkNativePlan} from '../deployment/Programs-B/native-controller.mjs';
import {verifyNativeLocalRoots,checkDeferredFunctionalAcceptance,verifyDeferredDecision} from '../deployment/Programs-B/authority.mjs';
import {activateDeferredB} from '../deployment/Programs-B/installer.mjs';
import {createNativeSyntheticStorage,seedNativeUISamples,verifySyntheticStorage} from '../deployment/Programs-B/synthetic-storage.mjs';
const put=(d,r,v)=>{const p=path.join(d,r);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,v);return p};
function pendingOwnerFixture(t){
 const f=fixture(t),dir=path.join(f.pr,'Frost Courtyard BuildInputs','authorities','release-one'),auth=put(dir,'catalog.json','{}'),programRoot=path.join(f.pr,'Programs','Frost Courtyard');
 const identity={releaseId:'one',profile:'production',desktopTopology:'native-no-st',scope:'specified-full',sourceDigest:sha('source'),contentDigest:sha('content'),distributionDigest:sha('distribution'),distributionLedgerFileSha256:sha('ledger')};
 const owner={schema:1,kind:'owner-directed-deployment-pending-functional-acceptance',purpose:'deploy-now-defer-functional-acceptance',ownerExplicit:true,independent:true,accepted:false,assignee:'6.3 Astra',...identity,storageRoot:f.storage,ownerInstructionSha256:sha('synthetic owner decision'),automaticCleanupApproved:false,programLaunchApproved:false};
 const file=put(dir,'owner-deferred-functional-acceptance.json',JSON.stringify(owner));const q={schema:1,kind:'owner-deferred-functional-acceptance',status:'pending',assignee:'6.3 Astra',accepted:false,decisionFile:path.basename(file),decisionSha256:hfile(file)};
 const p={...identity,storageRoot:f.storage,localReviewedBuild:true,localBuildAudit:{independentlyReviewed:true,doubleBuildCompared:true,approvedUnsignedFirstParty:true},execution:{engines:{voice:{state:'enabled'},comfyui:{state:'enabled'},'qq-worker-server':{state:'disabled'}}},requiredCapabilities:['comfyui','voice'],deferredFunctionalAcceptance:q};
 return {p,q,owner,file,ctx:{auth,programRoot,storage:f.storage,roots:[],protect:xs=>assert.deepEqual(xs,[auth,file])}};
}
test('deferred release has no functional/media signoff and accepts only independently built full native production scope',t=>{
 const {p,q}=pendingOwnerFixture(t);assert.equal(checkDeferredFunctionalAcceptance(p),q);
 for(const patch of [{profile:'synthetic'},{scope:'core-isolated'},{desktopTopology:'st-compat'},{localReviewedBuild:false},{requiredCapabilities:['voice']},{requiredCapabilities:[]},{localMediaQualification:null},{independentQaScope:{}},{nativeQualification:{}},{featureMatrix:{}}])assert.throws(()=>checkDeferredFunctionalAcceptance({...p,...patch}));
 for(const patch of [{accepted:true},{status:'passed'},{decisionFile:'../file.json'},{assignee:'builder'},{extra:true}])assert.throws(()=>checkDeferredFunctionalAcceptance({...p,deferredFunctionalAcceptance:{...q,...patch}}));
 assert.throws(()=>activateDeferredB({profile:'synthetic'},'one',{}),/Only an ordinary production/);
});
test('owner deployment record must be independently pinned, physically separate, match same four digests and leave launch, cleanup, and acceptance false',t=>{
 const {p,q,owner,file,ctx}=pendingOwnerFixture(t);assert.deepEqual(verifyDeferredDecision(p,ctx),{path:file,sha256:q.decisionSha256});
 assert.throws(()=>verifyDeferredDecision(p,{...ctx,roots:[path.dirname(file)]}),/outside/);
 assert.throws(()=>verifyDeferredDecision({...p,deferredFunctionalAcceptance:{...q,decisionSha256:sha('other')}},ctx),/independently supplied/);
 for(const x of [{sourceDigest:sha('else')},{contentDigest:sha('else')},{distributionDigest:sha('else')},{distributionLedgerFileSha256:sha('else')},{releaseId:'other'},{storageRoot:path.dirname(p.storageRoot)},{assignee:'builder'},{ownerExplicit:false},{independent:false},{accepted:true},{programLaunchApproved:true},{automaticCleanupApproved:true},{unsolicitedFlag:true}]){
  fs.writeFileSync(file,JSON.stringify({...owner,...x}));assert.throws(()=>verifyDeferredDecision({...p,deferredFunctionalAcceptance:{...q,decisionSha256:hfile(file)}},ctx),/disagrees/);
 }
});
function fixture(t){
 const top=fs.mkdtempSync(path.join(os.tmpdir(),'frost-b-synthetic-'));t.after(()=>removeFixture(top));put(top,'.fixture-only','NO EXECUTABLES - synthetic B contract');const pr=path.join(top,'protected'),programs=path.join(pr,'Programs');fs.mkdirSync(programs,{recursive:true});const storage=path.join(top,'private-fixture');put(storage,'.frost-b-synthetic','FROST_SYNTHETIC_B_V2');put(storage,'user-data.txt','private unchanged');
 return {top,pr,programs,storage,root:path.join(programs,'Frost Courtyard QA')};
}
function make(f,name,v='v1',native=false){
 const parents=[1,2].map(i=>path.join(f.pr,name+'-builder-'+i)),defs={core:{kind:'independently-reviewed-source',reference:'synthetic-author-review-id',productCore:true,roots:['.'],dependencies:[]},node:{kind:'vendor-authenticated',reference:'synthetic-vendor-record',roots:['node'],dependencies:[],pinnedExecutables:{'node/node.exe':'1'.repeat(40)}}};
 const payloads={'Frost Courtyard.exe':'core','node/node.exe':'node','tavern-kit/guard.mjs':'core',...Object.fromEntries((native?nativeProgramEntries:[compatUI]).map(n=>[n,'core']))};const rows={};let providers=[];
 for(let i=0;i<parents.length;i++){const parent=parents[i];const inputs=[];for(const [k,c] of Object.entries(defs)){
   const root=path.join(parent,'inputs-'+k);put(root,'source.txt','SYNTHETIC FROST B reviewed source '+k+' '+v);const d=scan(root).files;
   c.sourceSha256=sha(Buffer.from(JSON.stringify(Object.entries(d).map(([n,x])=>[n,x.sha256,x.bytes]))));inputs.push({root,component:k,digest:c.sourceSha256});
  }
  for(const [n,c] of Object.entries(payloads)){const p=put(path.join(parent,'payload'),n,'SYNTHETIC FROST B program '+n+' '+v);rows[n]={sha256:hfile(p),bytes:fs.statSync(p).size,component:c};}
  const sourceDigest=sha(Buffer.from(JSON.stringify(Object.entries(defs).map(([k,c])=>[k,c.kind,c.sourceSha256]).sort(([a],[b])=>a.localeCompare(b,'en')))));
  const rec=path.join(parent,'.frost-b-origin.json');writeJson(rec,{schema:2,id:'independent-provider-'+i,sourceDigest,noForeignCodeLoaded:true,protectedInputRoots:inputs.map(x=>x.root),inputInventories:inputs});providers.push({id:'independent-provider-'+i,attestationSha256:hfile(rec)});
 }
 const sourceDigest=readJson(path.join(parents[0],'.frost-b-origin.json')).sourceDigest;
 const distFiles=Object.fromEntries(Object.entries(rows).map(([k,v])=>[k,v.sha256])),distributionDigest=sha(Buffer.from(JSON.stringify(Object.entries(distFiles).sort(([a],[b])=>a.localeCompare(b,'en')))));
 for(const p of parents)writeJson(path.join(p,'.frost-distribution.json'),{schema:1,channel:'QA',files:distFiles,digest:distributionDigest});
 const distributionLedgerFileSha256=hfile(path.join(parents[0],'.frost-distribution.json'));
 const cat={...(native?{desktopTopology:'native-no-st'}:{}),distributionDigest,distributionLedgerFileSha256,schema:2,kind:'independently-approved-managed-release',releaseId:name,profile:'synthetic',scope:'core-isolated',requiredCapabilities:[],storageRoot:f.storage,sourceDigest,contentDigest:digestFiles(rows),approver:{reference:'separate-synthetic-independent-acceptance',separateFromBuild:true},providers,components:defs,files:rows,runtimeGuards:[{path:'tavern-kit/guard.mjs',sha256:rows['tavern-kit/guard.mjs'].sha256}],noUntrustedExecutableData:true,
 toolFiles:Object.fromEntries(Object.entries(implementation).map(([k,p])=>[k,hfile(p)])),execution:{schema:2,releaseId:name,engines:Object.fromEntries(knownEngines.map(k=>[k,{state:'disabled',reason:'No synthetic execution grant'}])),plugins:{}}};
 const auth=path.join(f.pr,name+'-authority.json');writeJson(auth,cat);return {spec:{fixture:f.top,profile:'synthetic',storage:f.storage,authority:auth,pin:hfile(auth),first:parents[0],second:parents[1]},cat};
}
function proof(f,id,contentDigest,purpose){const p=path.join(f.pr,'review-'+id+'-'+purpose+'.json');writeJson(p,{schema:2,purpose,releaseId:id,contentDigest,reviewerIndependent:true,normalShell:true,sameExeAndUi:true,noForeignCodeLoaded:true,profile:'synthetic',storageRoot:f.storage,actualExe:path.join(f.root,'versions',id,'Frost Courtyard.exe'),actualExeSha256:hfile(path.join(f.root,'versions',id,'Frost Courtyard.exe')),approvedUiPath:'extensions/courtyard-workspace/index.js',actualUiSha256:hfile(path.join(f.root,'versions',id,'extensions/courtyard-workspace/index.js'))});return {evidence:p,evidencePin:hfile(p)};}
test('B origin, contents and ability manifests verified before prepare; no cutover, data copy or real executable',t=>{const f=fixture(t),{spec,cat}=make(f,'one');const plan=planB(spec);assert.ok(plan.bytes>0);assert.ok(!fs.existsSync(f.root));const v=prepareB(spec);assert.equal(v.active,null);assert.equal(v.shortcutChanged,false);const got=verifyB(spec,'one');assert.equal(got.book.contentDigest,cat.contentDigest);assert.deepEqual(got.meta,{schema:2,mode:'managed',desktopTopology:'st-compat',storageRoot:f.storage,profile:'synthetic',releaseId:'one',distributionDigest:cat.distributionDigest});assert.equal(fs.readFileSync(path.join(f.storage,'user-data.txt'),'utf8'),'private unchanged');assert.ok(fs.existsSync(path.join(v.managedState,'WebView2')));assert.ok(!fs.existsSync(path.join(v.programPath,'user-data.txt')));});
test('B refuses candidate-provided digest as authority, different origins and any unlisted code; no write precedes failure',t=>{const f=fixture(t),{spec}=make(f,'bad');assert.throws(()=>planB({...spec,pin:'0'.repeat(64)}),/Approval differs/);assert.throws(()=>planB({...spec,second:spec.first}),/separate/);put(path.join(spec.second,'payload'),'new.js','SYNTHETIC FROST B unexpected');assert.throws(()=>prepareB(spec),/closure differs/);assert.ok(!fs.existsSync(f.root));});
test('B independently approved protected source bytes, not a build claim; generated data cannot supply dynamic entrypoints',t=>{const f=fixture(t),{spec}=make(f,'origin');put(path.join(spec.first,'inputs-core'),'source.txt','SYNTHETIC FROST B changed acquisition');assert.throws(()=>prepareB(spec),/inventory changed/);assert.ok(!fs.existsSync(f.root));});
test('B blocks junctions and hardlinks, including harmless-looking same-byte links',t=>{const f=fixture(t),{spec}=make(f,'linked');const src=path.join(spec.first,'payload','Frost Courtyard.exe');fs.linkSync(src,path.join(f.pr,'same'));assert.throws(()=>prepareB(spec),/Linked files/);assert.ok(!fs.existsSync(f.root));});
test('B checks reviewed tool digests and immutable ability path; no default-enable, authoring root, or broad interpreter grant',t=>{const f=fixture(t),{spec,cat}=make(f,'tool');cat.toolFiles.files='0'.repeat(64);put(f.pr,'tool-authority.json',JSON.stringify(cat));assert.throws(()=>prepareB({...spec,pin:hfile(spec.authority)}),/installer implementation/i);cat.toolFiles.files=hfile(implementation.files);cat.execution.engines['agy-acp']={state:'enabled',component:'core',executable:'../private.exe',cwd:'.',sha256:'0'.repeat(64),entryFiles:[],fixedArgs:['acp','--stdio']};put(f.pr,'tool-authority.json',JSON.stringify(cat));assert.throws(()=>prepareB({...spec,pin:hfile(spec.authority)}),/Unsafe/);assert.ok(!fs.existsSync(f.root));});
test('B activation/rollback selects versioned native paths only and never rolls back user records, browser profiles or any shortcuts automatically',t=>{const f=fixture(t),a=make(f,'one'),b=make(f,'two','v2');prepareB(a.spec);prepareB(b.spec);const x=activateB(a.spec,'one',proof(f,'one',a.cat.contentDigest,'preactivation-review'));assert.ok(x.shortcut.target.endsWith(path.join('versions','one','Frost Courtyard.exe')));assert.equal(x.shortcut.arguments,'');const y=activateB(b.spec,'two',proof(f,'two',b.cat.contentDigest,'preactivation-review'));assert.equal(y.previous,'one');put(f.storage,'user-data.txt','new record after switch');const z=activateB(a.spec,'one',{...proof(f,'one',a.cat.contentDigest,'rollback-review'),rollback:true});assert.equal(z.previous,'two');assert.equal(z.shortcutChanged,false);assert.equal(fs.readFileSync(path.join(f.storage,'user-data.txt'),'utf8'),'new record after switch');const gc=cleanupPlanB(a.spec);assert.equal(gc.eligible,false);assert.equal(gc.bytesActuallyFreed,0);assert.deepEqual(gc.proposed,[]);assert.throws(()=>acceptB(a.spec,{}),/Synthetic/);});
test('B normal state verification refuses changed code or unordered user-supplied files before any activation',t=>{const f=fixture(t),{spec}=make(f,'tamper');const v=prepareB(spec);put(v.programPath,'extra.js','SYNTHETIC FROST B extra');assert.throws(()=>verifyB(spec,'tamper'),/content changed/);assert.equal(readJson(path.join(f.root,'managed-state-v2.json')).current,null);});

import {reviewLocalSource,sourceDigest} from '../deployment/Programs-B/reviewed-source.mjs';import {validateExecution,id} from '../deployment/Programs-B/files.mjs';
function privateBuild(f){
 const x=make(f,'local-review'),{spec,cat}=x,shared=path.join(f.pr,'BuildInputs','snapshots','stable-reviewed-source'),source=fs.readFileSync(path.join(spec.first,'inputs-core','source.txt'));
 put(shared,'source.txt',source);const files=scan(shared).files,check=path.join(f.pr,'local-review-record.json');
 const rr={schema:2,kind:'independently-reviewed-local-source',snapshotId:'stable-reviewed-source',component:'core',purpose:'runtime-source-approval',runtimeScope:'core-isolated',runtimeApproved:true,ownerAuthorizedExistingWork:true,review:{auditor:'independent synthetic reviewer',independent:true,baselines:[{reference:'retained synthetic history',sha256:sha('synthetic base')}],reviewedDelta:true,reviewedDynamicLoads:true,noPrivatePayload:true},files,sourceDigest:sourceDigest(files)};
 writeJson(check,rr);cat.localReviewedBuild=true;cat.localBuildAudit={independentlyReviewed:true,doubleBuildCompared:true,approvedUnsignedFirstParty:true};cat.sourcesReviewed={core:{record:check,approvalSha256:hfile(check)}};
 for(const [i,b] of [spec.first,spec.second].entries()){const p=path.join(b,'.frost-b-origin.json'),o=readJson(p);o.protectedInputRoots[0]=shared;o.inputInventories.find(v=>v.component==='core').root=shared;o.isolatedBuild=true;o.runId='synthetic-isolated-'+i;
  const log=put(b,'actual-run.txt','SYNTHETIC FROST B command finished '+i),trace=path.join(b,'actual-result.json');writeJson(trace,{kind:'completed-isolated-build',runId:o.runId,provider:cat.providers[i].id,sourceDigest:cat.sourceDigest,contentDigest:cat.contentDigest,executedRecipeSha256:sha('synthetic recipe'),completedLog:log,completedLogSha256:hfile(log),sourceReviews:{core:hfile(check)}});o.buildReceipt=trace;cat.providers[i].buildReceiptSha256=hfile(trace);fs.writeFileSync(p,JSON.stringify(o));cat.providers[i].attestationSha256=hfile(p);
 }fs.writeFileSync(spec.authority,JSON.stringify(cat));spec.pin=hfile(spec.authority);return {...x,shared,check,rr};
}
test('B one independently reviewed private source is sufficient for two distinct real-output roots; no GitHub/duplicate origin requirement',t=>{const f=fixture(t),x=privateBuild(f);assert.equal(planB(x.spec).admit.sources.length,2);assert.equal(prepareB(x.spec).active,null);assert.equal(verifyB(x.spec,'local-review').meta.profile,'synthetic');});
test('B allows no extra build input, alias, foreign source, change or substitute sealed build outcome',t=>{const f=fixture(t),x=privateBuild(f);put(x.shared,'unexpected.mjs','SYNTHETIC FROST B extra');assert.throws(()=>planB(x.spec),/Unreviewed file in actual build input/);fs.unlinkSync(path.join(x.shared,'unexpected.mjs'));put(x.spec.second,'actual-run.txt','SYNTHETIC FROST B substituted run');assert.throws(()=>planB(x.spec),/Build evidence/);assert.ok(!fs.existsSync(f.root));});
test('B regular author workspace is read only as data: unselected files not read, while a change to selected source or approval blocks',t=>{const f=fixture(t),x=privateBuild(f);const authored=path.join(f.top,'author-tree');put(authored,'source.txt',fs.readFileSync(path.join(x.shared,'source.txt')));put(authored,'discarded.js','not selected');const spec={record:x.check,pin:hfile(x.check),input:authored};assert.equal(reviewLocalSource(spec).files,1);put(authored,'source.txt','changed');assert.throws(()=>reviewLocalSource(spec),/changed|match/);assert.throws(()=>reviewLocalSource({...spec,pin:'0'.repeat(64)}),/SHA-256/);});
test('B rejects a file-list substitution even if its program bytes match the approved release',t=>{const f=fixture(t),{spec}=make(f,'ledger');const d=path.join(spec.first,'.frost-distribution.json');fs.appendFileSync(d,' ');assert.throws(()=>prepareB(spec),/independently supplied|ledger/);assert.ok(!fs.existsSync(f.root));});
test('B synthetic marker and cache are exact, profile-specific; dots and Windows reserved names align with host',t=>{const f=fixture(t),x=make(f,'v1.2');assert.ok(id('v1.2')&&!id('con.qa')&&!id('COM1.log')&&!id('ok.')&&!id('v..2'));const z=prepareB(x.spec),m=readJson(path.join(z.managedState,'.frost-managed-state-v2.json'));assert.deepEqual(m,{schema:2,purpose:'fresh-program-browser-state',profile:'synthetic',stateId:'v1.2'});assert.ok(z.managedState.endsWith(path.join('Frost Courtyard QA','ManagedState','v1.2'))&&fs.existsSync(path.join(z.managedState,'compute-cache')));put(f.storage,'.frost-b-synthetic','FROST_SYNTHETIC_B_V2\n');assert.throws(()=>planB(x.spec),/marker/);});
test('B unknown existing browser profile is never adopted',t=>{const f=fixture(t),x=make(f,'prior');const target=path.join(f.pr,'Frost Courtyard QA','ManagedState','prior');put(target,'preexisting.js','SYNTHETIC FROST B do not import');assert.throws(()=>prepareB(x.spec),/Unknown browser state/);assert.ok(!fs.existsSync(path.join(f.root,'managed-state-v2.json')));});
test('B executable/transitive source dependencies are explicit; hidden paths and general code arguments fail',t=>{const f=fixture(t),{cat}=make(f,'transitive');cat.components.core.dependencies=['node'];const engine={state:'enabled',component:'core',executable:'node/node.exe',sha256:cat.files['node/node.exe'].sha256,cwd:'.',entryFiles:['tavern-kit/guard.mjs'],fixedArgs:['tavern-kit/guard.mjs']};cat.execution.engines['qq-worker-server']=engine;assert.doesNotThrow(()=>validateExecution(cat.execution,cat.files,cat.components,cat.releaseId));engine.fixedArgs=['--setting=C:\\private'];assert.throws(()=>validateExecution(cat.execution,cat.files,cat.components,cat.releaseId),/Unsafe/);engine.fixedArgs=['--eval','1+1'];assert.throws(()=>validateExecution(cat.execution,cat.files,cat.components,cat.releaseId),/Unsafe/);engine.fixedArgs=[];cat.components.core.dependencies=[];assert.throws(()=>validateExecution(cat.execution,cat.files,cat.components,cat.releaseId),/mismatch/);});

test('B source transfer and build receipts can check source but never approve execution even in a synthetic program slot',t=>{const f=fixture(t),x=privateBuild(f),r={...x.rr,purpose:'source-transfer-only',runtimeApproved:false,review:{...x.rr.review,reviewedDynamicLoads:false}};fs.writeFileSync(x.check,JSON.stringify(r));let pin=hfile(x.check);assert.equal(reviewLocalSource({record:x.check,pin,input:x.shared}).r.runtimeApproved,false);x.cat.sourcesReviewed.core.approvalSha256=pin;fs.writeFileSync(x.spec.authority,JSON.stringify(x.cat));assert.throws(()=>planB({...x.spec,pin:hfile(x.spec.authority)}),/Limited source\/build/);r.purpose='isolated-build-input';fs.writeFileSync(x.check,JSON.stringify(r));assert.throws(()=>reviewLocalSource({record:x.check,pin:hfile(x.check),input:x.shared}),/recipe/);});

test('native positive-root projection checks the whole sealed outer input, including absent ST and all UI dependencies',t=>{
 const f=fixture(t),{spec,cat}=make(f,'native-filter','1',true),from=path.join(spec.first,'payload'),d={desktopTopology:'native-no-st',files:Object.fromEntries(Object.entries(cat.files).map(([n,r])=>[n,r.sha256]))};
 const originals=Object.entries(d.files).filter(([n])=>n!==nativeFirstPartyBook&&!['Frost Courtyard.exe','node/node.exe'].includes(n)&&!n.startsWith('tavern-kit/node_modules/')).sort(([a],[b])=>a<b?-1:a>b?1:0);const srcRows=Object.fromEntries(originals),summary={schema:1,desktopTopology:'native-no-st',files:srcRows,sourceDigest:sha(Buffer.from(JSON.stringify(srcRows)))};const inventory=put(from,nativeFirstPartyBook,JSON.stringify(summary));d.files[nativeFirstPartyBook]=hfile(inventory);
 assert.doesNotThrow(()=>verifyNativeOuter(from,d));
 const extra=put(from,'tavern-kit/spare.mjs','synthetic not used by this graph');assert.throws(()=>verifyNativeOuter(from,{...d,files:{...d.files,'tavern-kit/spare.mjs':hfile(extra)}}),/not in the positive/);fs.unlinkSync(extra);
 fs.mkdirSync(path.join(from,'SillyTavern'));assert.throws(()=>verifyNativeOuter(from,d),/contains ST/);fs.rmdirSync(path.join(from,'SillyTavern'));
 const bad={...d,files:{...d.files}};delete bad.files[nativeUI];assert.throws(()=>verifyNativeOuter(from,bad),/extra/);
 assert.throws(()=>verifyNativeOuter(from,{...d,desktopTopology:'st-compat'}),/positive-root/);
});
test('native managed staging binds installed ledgers/actual UI, reads the original synthetic data root, grants no legacy worker',t=>{
 const f=fixture(t),{spec,cat}=make(f,'native-desktop','1',true);
 const before=fs.readFileSync(path.join(f.storage,'user-data.txt'));const stage=prepareB(spec),slot=stage.programPath;
 const layout=()=>resolveTavernPaths({root:slot,env:{FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:f.storage}});
 assert.equal(verifyB(spec,cat.releaseId).book.desktopTopology,'native-no-st');assert.equal(layout().desktopTopology,'native-no-st');assert.equal(layout().qqStoreDir,path.join(f.storage,'Data','QQ','Store'));
 const root=path.join(f.pr,'native-UI-evidence.json');
 const good={schema:2,purpose:'preactivation-review',releaseId:cat.releaseId,contentDigest:cat.contentDigest,reviewerIndependent:true,normalShell:true,sameExeAndUi:true,noForeignCodeLoaded:true,profile:'synthetic',storageRoot:f.storage,actualExe:path.join(slot,'Frost Courtyard.exe'),actualExeSha256:cat.files['Frost Courtyard.exe'].sha256,approvedUiPath:nativeUI,actualUiSha256:cat.files[nativeUI].sha256,desktopTopology:cat.desktopTopology,stProcessStarts:0,stWorkerStarts:0,noUnexpectedWindowsWarning:true,nativeServiceVerified:true,reopenVerified:true};
 const act=x=>{put(f.pr,'native-UI-evidence.json',JSON.stringify(x));return activateB(spec,cat.releaseId,{evidence:root,evidencePin:hfile(root)});};
 assert.throws(()=>act({...good,approvedUiPath:compatUI}),/loaded executable and UI/);assert.throws(()=>act({...good,stWorkerStarts:1}),/zero ST starts/);
 assert.equal(act(good).current,cat.releaseId);assert.deepEqual(fs.readFileSync(path.join(f.storage,'user-data.txt')),before);
 const mark=readJson(path.join(slot,'frost-install-v2.json'));mark.desktopTopology='st-compat';put(slot,'frost-install-v2.json',JSON.stringify(mark));assert.throws(layout,/topology/);
});
test('native production accepts neither a duplicate stage label nor a candidate-authored unpinned QA receipt (schema fixture only)',t=>{
 const f=fixture(t),{spec,cat}=make(f,'native-second','two',true);
 const requirements=sha('synthetic requirements'),features=Object.fromEntries(Array.from({length:9},(_,i)=>['P0'+(i+1),{accepted:true,evidenceSha256:sha('fixture feature '+i),needs:[]}]));
 cat.profile='production';cat.scope='specified-full';cat.featureMatrix={requirementsSha256:requirements,features};cat.requiredCapabilities=['agy-usage'];
 cat.execution.engines['agy-usage']={state:'enabled',component:'node',executable:'node/node.exe',cwd:'.',entryFiles:[],fixedArgs:['usage','--json'],sha256:cat.files['node/node.exe'].sha256};
 const base={independent:true,initializedSyntheticProfile:true,normalWindowsShell:true,reopenVerified:true,noUnexpectedWindowsWarning:true,loadedUiPath:nativeUI,stProcessStarts:0,stWorkerStarts:0,noSTInstalled:true,noRuntimeFromUserData:true,qqNativeVerified:true,requirementsSha256:requirements};
 const runs=[];for(const [i,releaseId] of ['native-first','native-second'].entries()){
   const data={...base,releaseId,contentDigest:i?cat.contentDigest:sha('first version'),hostSha256:i?cat.files['Frost Courtyard.exe'].sha256:sha('first host'),loadedUiSha256:i?cat.files[nativeUI].sha256:sha('first ui'),...(i?{previousReleaseId:runs[0].releaseId,previousEvidenceSha256:runs[0].evidenceSha256}:{})};
   const receiptFile=releaseId+'.json',file=put(f.pr,path.join('desktop-receipts',receiptFile),JSON.stringify({...data,schema:1,purpose:'native-full-desktop-qualification',reviewer:'NONEXECUTABLE SYNTHETIC TEST',featureEvidence:Object.fromEntries(Object.entries(features).map(([k,v])=>[k,v.evidenceSha256]))}));runs.push({...data,receiptFile,evidenceSha256:hfile(file)});
 }
 const options={auth:spec.authority,roots:[spec.first,spec.second],programRoot:f.root,storage:f.storage,protect:()=>{}};
 cat.nativeQualification={schema:1,requirementsSha256:requirements,runs};assert.doesNotThrow(()=>checkCatalog(cat));assert.doesNotThrow(()=>verifyNativeReceipts(cat,options));
 cat.nativeQualification.runs=[runs[1]];assert.doesNotThrow(()=>checkCatalog(cat));assert.doesNotThrow(()=>verifyNativeReceipts(cat,options));cat.nativeQualification.runs=runs;
 cat.localMediaQualification={schema:1,kind:'local-media-qualification-v1'};assert.throws(()=>checkCatalog(cat),/private local media qualification/);delete cat.localMediaQualification;
 const first={...runs[0]};runs[0]=runs[1];assert.throws(()=>checkCatalog(cat),/non-consecutive/);runs[0]=first;
 assert.throws(()=>verifyNativeReceipts(cat,{...options,roots:[f.pr]}),/outside/);fs.appendFileSync(path.join(f.pr,'desktop-receipts',runs[1].receiptFile),' ');assert.throws(()=>verifyNativeReceipts(cat,options),/independently supplied|SHA-256/);
 assert.ok(!fs.existsSync(f.root),'schema-only test must not create a program slot');
});

test('native initialized storage is fresh, in place and repeatable without ST, a model or an existing private profile',t=>{
 const f=fixture(t),parent=path.join(f.top,'Cache','S0-QA'),root=path.join(parent,'Frost-B-Fixture-Native');fs.mkdirSync(parent,{recursive:true});
 const a=createNativeSyntheticStorage(root);assert.equal(a.initializedWithoutST,true);assert.equal(a.noUserDataRead,true);assert.equal(a.desktopTopology,'native-no-st');
 for(const [channel,dir] of [['Web','Data/Settings/Web'],['QQ','Data/QQ/Runtime']]){
 const profile=path.join(root,dir,'default-user'),settings=readJson(path.join(profile,'settings.json'));assert.equal(settings.firstRun,false);assert.equal(settings.username,'Frost QA '+channel);
 assert.equal(fs.realpathSync.native(path.join(profile,'worlds')),path.join(root,'Data','Memories',channel,'worlds'));
 assert.equal(readJson(path.join(root,'Data','Memories',channel,'worlds','Fixture Lighthouse.json')).entries['0'].key[0],'fixture lighthouse');}
 const seeds=seedNativeUISamples(root);assert.equal(Object.keys(seeds.files).length,10);assert.equal(fs.readFileSync(path.join(root,'Library','Images','Web','lighthouse.png')).length,70);assert.equal(fs.readFileSync(path.join(root,'Library','Audio','Web','silence.wav')).length,1644);assert.throws(()=>seedNativeUISamples(root),/overwritten/);
 assert.equal(fs.existsSync(path.join(root,'SillyTavern')),false);assert.equal(fs.existsSync(path.join(root,'Data','Accounts','credentials.json')),false);assert.equal(verifySyntheticStorage(root).initialSeedSha256,a.initialSeedSha256);
 assert.throws(()=>createNativeSyntheticStorage(root),/new dedicated/);
});
test('separate preactivation proof must bind byte-identical installed QA and production payloads without launching a pending production EXE',t=>{
 const f=fixture(t),a=make(f,'releaseX','1',true),x=prepareB(a.spec),qa=verifyB(a.spec,'releaseX'),live=path.join(f.top,'unused-production'),target={...qa,book:{...qa.book,profile:'production',approvalSha256:sha('synthetic target authority')},meta:{...qa.meta,storageRoot:live}};
 const e={targetProfile:'production',targetStorageRoot:live,targetApprovalSha256:target.book.approvalSha256,initializedSyntheticProfile:true,sameReleaseRehearsal:true};
 const args={target,qa,e,storageRoot:live};assert.doesNotThrow(()=>checkRehearsalPair(args));assert.throws(()=>checkRehearsalPair({...args,qa:{...qa,book:{...qa.book,executionSha256:sha('other execution settings')}}}),/matched initialized QA/);assert.throws(()=>checkRehearsalPair({...args,e:{...e,initializedSyntheticProfile:false}}),/matched initialized QA/);
 assert.ok(fs.existsSync(x.programPath)&&!fs.existsSync(live));
});

test('native controller is bound to an exact independent content digest and admits only synthetic QA, never cutover',t=>{
 const f=fixture(t),x=make(f,'native-controlled','v1',true),plan=planB(x.spec),p=checkNativePlan(plan,{release:'native-controlled',content:x.cat.contentDigest});
 assert.equal(p.desktopTopology,'native-no-st');assert.throws(()=>checkNativePlan(plan,{release:'other',content:x.cat.contentDigest}),/exact native/);assert.throws(()=>checkNativePlan(plan,{release:'native-controlled',content:sha('wrong')}),/exact native/);
 assert.throws(()=>nativeController(['activate']),/never production/);assert.throws(()=>nativeController(['stage-qa','--storage',f.storage]),/External approval|external approval|exact external approval/i);assert.ok(!fs.existsSync(f.root));
});
test('new native local supplier locations require two individual normal BuildWork lanes',t=>{
 const f=fixture(t),local=path.join(f.top,'normal-local'),slot=path.join(local,'Programs','Frost Courtyard QA'),work=path.join(local,'Frost Courtyard BuildWork');
 const first=path.join(work,'A','candidate'),second=path.join(work,'B','candidate');assert.deepEqual(verifyNativeLocalRoots(slot,[first,second]),[work,path.join(work,'A'),path.join(work,'B'),first,second]);
 assert.throws(()=>verifyNativeLocalRoots(slot,[first,path.join(work,'A','other')]),/independently isolated/);assert.throws(()=>verifyNativeLocalRoots(slot,[first,path.join(f.top,'Cache','candidate')]),/dedicated normal Windows BuildWork/);
});

test('F7 native gateway and media catalog cannot omit the exact host-owned fixed entry',async()=>{
 const {validateExecution}=await import('../deployment/Programs-B/files.mjs');
 const hash='1'.repeat(64),gateway='tavern-kit/gateway/server.mjs',node='node/node.exe',launch='tavern-kit/config/managed-engine-launch.mjs',py='engines/comfyui/python/python.exe',main='engines/comfyui/source/main.py',bootstrap='tavern-kit/drawing/managed_comfy_entry.py',pluginRoot='engines/comfyui/source/custom_nodes',plugin=pluginRoot+'/comfyui-anima-3-8B',pluginEntry=plugin+'/__init__.py';
 const files=Object.fromEntries([node,gateway,launch,py,main,bootstrap,pluginEntry].map(n=>[n,{sha256:hash,component:n===pluginEntry?'anima':[py,main].includes(n)?'comfy':'core'}]));
 const components={core:{dependencies:[]},comfy:{dependencies:['core','anima']},anima:{dependencies:[]}},row={state:'enabled',component:'core',executable:node,sha256:hash,cwd:'.',entryFiles:[gateway],fixedArgs:[gateway]};
 const comfy={state:'enabled',component:'comfy',executable:py,sha256:hash,cwd:'.',entryFiles:[bootstrap,main],fixedArgs:['-I','-B','-S',bootstrap,'--listen','127.0.0.1','--port','@FROST_SERVICE_PORT@','--disable-auto-launch','--disable-partner-nodes','--offline'],pluginRoot,pluginIds:['anima']};
 const config=(g=row,c=comfy)=>({schema:2,releaseId:'f7-test',engines:{gateway:g,comfyui:c},plugins:{anima:{state:'enabled',component:'anima',root:plugin,entryFiles:[pluginEntry]}}});
 assert.doesNotThrow(()=>validateExecution(config(),files,components,'f7-test'));
 for(const bad of [{...row,fixedArgs:[launch]},{...row,entryFiles:[launch]},{...row,cwd:'tavern-kit/gateway'}])assert.throws(()=>validateExecution(config(bad),files,components,'f7-test'),/gateway|directory/);
 assert.throws(()=>validateExecution(config(row,{...comfy,fixedArgs:comfy.fixedArgs.map(x=>x==='@FROST_SERVICE_PORT@'?'8188':x)}),files,components,'f7-test'),/host-assigned/);
 assert.throws(()=>validateExecution(config(row,{...comfy,fixedArgs:comfy.fixedArgs.map(x=>x==='127.0.0.1'?'0.0.0.0':x)}),files,components,'f7-test'),/loopback/);
});

test('B uses a short exclusive transient Windows program directory and leaves an occupied candidate untouched',t=>{
 const f=fixture(t),{spec}=make(f,'short-stage-qualification');const originalMkdir=fs.mkdirSync,pendingPaths=[];
 const hook=t.mock.method(fs,'mkdirSync',function(...args){const candidate=args[0];
  if(typeof candidate==='string'&&/^\.i-[0-9a-f]{16}$/.test(path.basename(candidate))){
   pendingPaths.push(candidate);
   if(pendingPaths.length===1){originalMkdir.call(fs,candidate);fs.writeFileSync(path.join(candidate,'untouched.txt'),'existing');}
  }
  return originalMkdir.apply(fs,args);
 });
 try{const result=prepareB(spec);assert.equal(result.prepared,'short-stage-qualification');assert.equal(pendingPaths.length,2);assert.notEqual(pendingPaths[0],pendingPaths[1]);assert.equal(path.basename(pendingPaths[1]).length,19);assert.equal(path.dirname(pendingPaths[1]),path.dirname(result.programPath));assert.equal(fs.readFileSync(path.join(pendingPaths[0],'untouched.txt'),'utf8'),'existing');assert.equal(fs.existsSync(pendingPaths[1]),false);assert.equal(verifyB(spec,'short-stage-qualification').base,result.programPath);}
 finally{hook.mock.restore();}
});
test('fixed main-model and GPU tools require distinct exact Node entry and per-system receipts',()=>{
 const common=['tavern-kit/drawing/checked-os-curl.mjs','tavern-kit/config/model-system-tool.mjs','engines/model-transfer/inbox-curl-review.json'];
 const models=['tavern-kit/workspace/models.mjs','tavern-kit/drawing/fixed-model-assets.mjs','tavern-kit/drawing/fixed-model-download.mjs',...common];
 const gpu=['tavern-kit/config/gpu-system-tool.mjs','tavern-kit/workspace/models.mjs','tavern-kit/qq/resource-probes.mjs','engines/gpu-probe/os-nvidia-smi-review.json'];
 const hash='1'.repeat(64),gpuHash='2'.repeat(64),curlHash='3'.repeat(64),files=Object.fromEntries([...new Set(['node/node.exe',...models,...gpu])].map(n=>[n,{sha256:n===models.at(-1)?curlHash:n===gpu.at(-1)?gpuHash:hash,component:'core'}]));
 const components={core:{dependencies:[]}},tool=(kind,name,reviewSha256)=>({state:'enabled',kind,knownFolder:'System',name,version:'1.2.3',bytes:123,sha256:hash,signerThumbprint:'a'.repeat(40),reviewSha256});
 const engine=(entryFiles,systemTool)=>({state:'enabled',component:'core',executable:'node/node.exe',sha256:hash,cwd:'.',entryFiles,fixedArgs:[],systemTool});
 const cfg={schema:2,releaseId:'gpu-fixed-model',engines:{'model-download':engine(models,'modelscope-curl'),'gpu-probe':engine(gpu,'nvidia-smi')},systemTools:{'modelscope-curl':tool('windows-inbox-curl-v1','curl.exe',curlHash),'nvidia-smi':tool('windows-nvidia-smi-v1','nvidia-smi.exe',gpuHash)},plugins:{}};
 const run=c=>validateExecution(c,files,components,'gpu-fixed-model');assert.doesNotThrow(()=>run(cfg));
 for(const [which,change]of [['model-download',{fixedArgs:['unsafe']}],['model-download',{entryFiles:models.slice(1)}],['gpu-probe',{systemTool:'modelscope-curl'}],['gpu-probe',{entryFiles:gpu.slice(1)}]]){const bad=structuredClone(cfg);Object.assign(bad.engines[which],change);assert.throws(()=>run(bad));}
 const wrong=structuredClone(cfg);wrong.systemTools['nvidia-smi'].reviewSha256=curlHash;assert.throws(()=>run(wrong));
});
