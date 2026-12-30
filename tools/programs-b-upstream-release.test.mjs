import test from'node:test';import assert from'node:assert/strict';import path from'node:path';
import {sha,digestFiles,knownEngines} from'../deployment/Programs-B/files.mjs';
import {checkCatalog,compatUI,nativeProgramEntries,protectAdmissionPayload,verifyUpstreamReleaseReview,verifyUpstreamReleaseInputs} from'../deployment/Programs-B/authority.mjs';

// Public test: only known upstream checksum metadata and synthetic catalog
// objects. No actual upstream package, network, executable or user file.
const fixtures=[{name:'gyan',key:'ffmpeg-gyan',root:'engines/media',profile:'gyan-ffmpeg91-win64-essentials',
memberDigest:'fbeab7e78310238f0ee133e6e243a7e560949d90079e51b20bed58e1c2b18a54',
origin:{publisher:'GyanD/codexffmpeg',release:'9.1',listing:'https://ffmpeg.org/download.html',
artifact:'ffmpeg-9.1-essentials_build.zip',artifactUrl:'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip',
sha256:'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',bytes:119467219,
evidenceMode:'official-listed-publisher-sha256',identity:'74e4393595cf2b5857f0da925c4e0dd74ea306e5'},
members:{
'engines/media/ffmpeg.exe':{archiveMember:'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe',sha256:'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07',bytes:110590976},
'engines/media/ffprobe.exe':{archiveMember:'ffmpeg-9.1-essentials_build/bin/ffprobe.exe',sha256:'df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08',bytes:110374912},
'engines/media/LICENSE':{archiveMember:'ffmpeg-9.1-essentials_build/LICENSE',sha256:'8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903',bytes:35147},
'engines/media/README.txt':{archiveMember:'ffmpeg-9.1-essentials_build/README.txt',sha256:'693a04eb542211fceb84169b073578311c0fed751d716ff90806e0818c71e780',bytes:43002}
}}];
const inputs={gyan:{
'ffmpeg-9.1-essentials_build.zip':{sha256:fixtures[0].origin.sha256,bytes:fixtures[0].origin.bytes},
'ffmpeg-gyan-9.1.sha256':{sha256:'25ea0f1c89f54d74988e8f68ca82f834fa645c0d2a534861acffbc18d8bdca62',bytes:64},
'ffmpeg-gyan-github.txt':{sha256:'6698c10b6ee7075b475d0060a92a9b55a59d18dde4a0f5b1a1342d4218dbf5ff',bytes:11834}}};
const srcDigest=rows=>sha(Buffer.from(JSON.stringify(Object.entries(rows).map(([n,v])=>[n,v.sha256,v.bytes]).sort(([a],[b])=>a.localeCompare(b,'en')))));
function mock(f){
 const hex=sha('synthetic');
 const mk=(component,n)=>({component,sha256:sha(n),bytes:n.length});
 const files={'Frost Courtyard.exe':mk('core','host'),'node/node.exe':mk('node','node'),'tavern-kit/guard.mjs':mk('core','guard'),...Object.fromEntries(nativeProgramEntries.map(n=>[n,mk('core',n)]))};
 for(const [n,v]of Object.entries(f.members))files[n]={component:f.key,sha256:v.sha256,bytes:v.bytes};
 const components={core:{kind:'independently-reviewed-source',reference:'synthetic-first-party-review',productCore:true,roots:['.'],dependencies:[],sourceSha256:hex},
   node:{kind:'vendor-authenticated',reference:'synthetic-signed-Node',roots:['node'],dependencies:[],sourceSha256:hex,pinnedExecutables:{'node/node.exe':'1'.repeat(40)}},
   [f.key]:{kind:'independently-verified-upstream-release',reference:'synthetic-review-test-not-an-approval',roots:[f.root],dependencies:[],sourceSha256:srcDigest(inputs[f.name]),upstreamRelease:{profile:f.profile,approvalSha256:hex}}};
 const sourceDigest=sha(Buffer.from(JSON.stringify(Object.entries(components).map(([k,v])=>[k,v.kind,v.sourceSha256]).sort(([a],[b])=>a.localeCompare(b,'en')))));
 const p={schema:2,kind:'independently-approved-managed-release',releaseId:'synthetic-only',profile:'synthetic',scope:'specified-full',desktopTopology:'native-no-st',requiredCapabilities:[],
 storageRoot:path.resolve('not-a-real-user-profile'),sourceDigest,contentDigest:digestFiles(files),distributionDigest:hex,distributionLedgerFileSha256:hex,
 approver:{reference:'synthetic-only-not-approved',separateFromBuild:true},providers:[{id:'test-a',attestationSha256:hex},{id:'test-b',attestationSha256:hex}],components,files,toolFiles:{fake:hex},
 runtimeGuards:[{path:'tavern-kit/guard.mjs',sha256:files['tavern-kit/guard.mjs'].sha256}],noUntrustedExecutableData:true,execution:{schema:2,releaseId:'synthetic-only',engines:Object.fromEntries(knownEngines.map(k=>[k,{state:'disabled',reason:'Synthetic test prohibits execution'}])),plugins:{}}};
 const review={schema:1,kind:'independently-reviewed-upstream-release-origin',component:f.key,profile:f.profile,purpose:'runtime-origin-review',sourceDigest:components[f.key].sourceSha256,
 ownerAcceptedPublishedDigestNotOSCodeSigner:true,review:{auditor:'synthetic-not-a-real-approval',independent:true,verifiedOfficialListing:true,verifiedPublisherChecksum:true,independentlyComparedArchiveMembers:true,reviewedDynamicLoads:true,noPrivatePayload:true,noRedistributionImplied:true,authenticodeClaimed:false,cryptographicAttestationClaimed:false},origin:structuredClone(f.origin),members:structuredClone(f.members),memberDigest:f.memberDigest};
 return {p,review};
}
for(const f of fixtures){
 test(f.name+' published hash metadata and fixed member closure validated by synthetic schema; no execution',()=>{
  const {p,review}=mock(f);assert.equal(checkCatalog(p),p);assert.equal(verifyUpstreamReleaseInputs(p,f.key,review,inputs[f.name]),Object.keys(f.members).length);
 });
 test(f.name+' rejects substituted source bytes, unknown extra, missing member, duplicate/wrong path, and forged digest',()=>{
  let {p,review}=mock(f);const bad=structuredClone(inputs[f.name]);bad[f.origin.artifact].sha256=sha('bad');assert.throws(()=>verifyUpstreamReleaseInputs(p,f.key,review,bad),/raw input differs/);
  assert.throws(()=>verifyUpstreamReleaseInputs(p,f.key,review,{...inputs[f.name],other:{sha256:sha('extra'),bytes:5}}),/raw input differs/);
  const n=Object.keys(review.members)[0];delete review.members[n];assert.throws(()=>verifyUpstreamReleaseReview(p,f.key,review),/Incomplete/);
  ({p,review}=mock(f));review.members[n].archiveMember='../elsewhere';assert.throws(()=>verifyUpstreamReleaseReview(p,f.key,review),/Unsafe relative/);
  ({p,review}=mock(f));review.members[n].sha256=p.files[n].sha256=sha('substitution');assert.throws(()=>verifyUpstreamReleaseReview(p,f.key,review),/member closure changed/);
 });
 test(f.name+' refuses missing independent origin or broader vendor grants',()=>{
  let {p,review}=mock(f);delete review.review.independent;assert.throws(()=>verifyUpstreamReleaseReview(p,f.key,review),/Missing separate/);
  ({p,review}=mock(f));review.review.authenticodeClaimed=true;assert.throws(()=>verifyUpstreamReleaseReview(p,f.key,review),/Missing separate/);
  ({p,review}=mock(f));review.origin.artifactUrl='https://untrusted.example/download';assert.throws(()=>verifyUpstreamReleaseReview(p,f.key,review),/Fixed upstream publication/);
  ({p,review}=mock(f));p.components[f.key].roots=['.'];assert.throws(()=>checkCatalog(p),/entire slot/);
  ({p,review}=mock(f));p.components[f.key].upstreamRelease.profile='unreviewed-new-version';assert.throws(()=>checkCatalog(p),/Invalid fixed upstream/);
  ({p,review}=mock(f));p.components[f.key].pinnedExecutables={'node/node.exe':'f'.repeat(40)};assert.throws(()=>checkCatalog(p),/not vendor-authenticated/);
  ({p,review}=mock(f));p.components[f.key].kind='vendor-authenticated';assert.throws(()=>checkCatalog(p),/No verified vendor code signer/);
 });
}

test('fixed release raw inventory must be independently pinned as a whole',()=>{
 const f=fixtures[0],{p,review}=mock(f);
 p.components[f.key].sourceSha256=review.sourceDigest=sha('unrelated upstream inventory');
 assert.throws(()=>verifyUpstreamReleaseInputs(p,f.key,review,inputs[f.name]),/not bound to the independent approved origin/);
});

test('fixed official runtime origin cannot use st-compat or the local legacy boundary exception',()=>{
 const f=fixtures[0];let {p}=mock(f);
 p.desktopTopology='st-compat';
 assert.throws(()=>checkCatalog(p),/Invalid fixed upstream release/);
 ({p}=mock(f));p.localReviewedBuild=true;
 const laneA=path.resolve('synthetic-normal-lane-A','payload'),laneB=path.resolve('synthetic-normal-lane-B','payload');
 let checks=[];
 const protect=(files,opts)=>{checks.push({files,opts});assert.ok(files.includes(path.join(laneA,...Object.keys(f.members)[0].split('/')))||files.includes(path.join(laneB,...Object.keys(f.members)[0].split('/'))));if(files.some(x=>x.startsWith(laneB)))throw Error('B_BOUNDARY: simulated Low untrusted supplier file');};
 protectAdmissionPayload(p,{local:true,nativeLocal:false,payload:laneA,observed:{dirs:[laneA]},protect});
 assert.throws(()=>protectAdmissionPayload(p,{local:true,nativeLocal:false,payload:laneB,observed:{dirs:[laneB]},protect}),/B_BOUNDARY/);
 assert.equal(checks.length,2);
 assert.equal(checks[0].files.length,Object.keys(p.files).length+1);assert.equal(checks[0].opts.fullAncestors,false);
 const legacy={components:{core:{kind:'independently-reviewed-source'}}};
 protectAdmissionPayload(legacy,{local:true,nativeLocal:false,payload:laneA,observed:{dirs:[laneA]},protect:()=>{throw Error('legacy local exception unexpected behavior change')}});
});
