
import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';
import {sha,digestFiles,knownEngines} from '../deployment/Programs-B/files.mjs';
import {checkCatalog,nativeProgramEntries,protectAdmissionPayload,verifyLockedPackageSetReview,verifyLockedPackageSetInputs} from '../deployment/Programs-B/authority.mjs';
const rawDigest='02d6322d0c5b7f28ae73c36fe4e378487ccb4bedf59c1620523735c88da2c1b7',hex=sha('synthetic');
const defs=[
 {component:'comfy-deps',profile:'comfy-deps-cp313-win64-original',root:'engines/comfyui/python/site-packages',lock:'3b73c013e512ff7c3dd3e37649bc9a44ac1e60f2a0546b74b92531155eb93c66',artifact:'932529980c1c861ac8c9aa96902d5c26f51eeef0b7adb06a1e1a060edf27d847',member:'bd0222fc24eef722f095b2a3c45f1ddf3ffb958a032a663d6d80f023154221b7'},
 {component:'comfy-torch',profile:'comfy-torch-cp313-cu130-original',root:'engines/comfyui/python/site-packages',lock:'3b73c013e512ff7c3dd3e37649bc9a44ac1e60f2a0546b74b92531155eb93c66',artifact:'74387ecbbb7c4f207b000602548436ec584de16fbb27e5042eb629d96b06655d',member:'0e6eb0c6d48c3028ece005666f3b0bc64f9681d60ed17cdf51703b272258ee28'},
 {component:'voice-deps',profile:'voice-deps-cp312-cu128-original',root:'engines/voice/python/site-packages',lock:'72c9eae7362611ef49ec2a692ed06938104bf5b8da9caa616f40cc00a297d369',artifact:'b9f7f823074cf9e7caadc8f5a83d2c54e9f6c320dcb0ebd54de5f6c3f1edd321',member:'e1820c541c6c66f67eb43a3ac0c03976d22f4cfb8ccc7e0508f9dea30a41e277'}
];
function mock(f,rows,artifacts){
 const mk=(component,n)=>({component,sha256:sha(n),bytes:n.length});
 const files={'Frost Courtyard.exe':mk('core','host'),'node/node.exe':mk('node','node'),'tavern-kit/guard.mjs':mk('core','guard'),...Object.fromEntries(nativeProgramEntries.map(n=>[n,mk('core',n)]))};
 for(const [n,v] of Object.entries(rows))files[n]={component:f.component,sha256:v.sha256,bytes:v.bytes};
 const components={core:{kind:'independently-reviewed-source',reference:'synthetic-first-party-review',productCore:true,roots:['.'],dependencies:[],sourceSha256:hex},node:{kind:'vendor-authenticated',reference:'synthetic-Node',roots:['node'],dependencies:[],sourceSha256:hex,pinnedExecutables:{'node/node.exe':'1'.repeat(40)}},[f.component]:{kind:'independently-verified-locked-package-set',reference:'synthetic-review-not-an-approval',roots:[f.root],dependencies:[],sourceSha256:rawDigest,lockedPackageSet:{profile:f.profile,approvalSha256:hex}}};
 const sourceDigest=sha(Buffer.from(JSON.stringify(Object.entries(components).map(([k,v])=>[k,v.kind,v.sourceSha256]).sort(([a],[b])=>a.localeCompare(b,'en')))));
 const p={schema:2,kind:'independently-approved-managed-release',releaseId:'synthetic-only',profile:'synthetic',scope:'specified-full',desktopTopology:'native-no-st',requiredCapabilities:[],storageRoot:path.resolve('never-a-real-profile'),sourceDigest,contentDigest:digestFiles(files),distributionDigest:hex,distributionLedgerFileSha256:hex,approver:{reference:'synthetic-only-not-an-approval',separateFromBuild:true},providers:[{id:'test-a',attestationSha256:hex},{id:'test-b',attestationSha256:hex}],components,files,toolFiles:{fake:hex},runtimeGuards:[{path:'tavern-kit/guard.mjs',sha256:files['tavern-kit/guard.mjs'].sha256}],noUntrustedExecutableData:true,execution:{schema:2,releaseId:'synthetic-only',engines:Object.fromEntries(knownEngines.map(k=>[k,{state:'disabled',reason:'Synthetic test prohibits execution'}])),plugins:{}}};
 const review={schema:1,kind:'independently-reviewed-locked-package-set-origin',component:f.component,profile:f.profile,purpose:'runtime-origin-review',sourceDigest:rawDigest,ownerAcceptedPublisherPackageHashesNotOSCodeSigner:true,review:{auditor:'synthetic-only-not-a-real-reviewer',independent:true,verifiedOfficialPublisherMetadata:true,independentlyComparedArchiveMembers:true,reviewedDynamicLoads:true,noPackageInstallHooks:true,noPrivatePayload:true,localOnlyNotRedistribution:true,authenticodeClaimed:false,cryptographicAttestationClaimed:false},origin:{lockSha256:f.lock,rawInventoryDigest:rawDigest,artifactDigest:f.artifact,memberDigest:f.member,priorProtectedIntakeReceiptSha256:'e00326315e207899287889044b837abb90ebab2f7785611278ab27f3ea6b93dd',priorProtectedIntakeSealSha256:'df97c22909797520ad66a7017ac56c5e0be68f2e2062466c3c61e7f77ac89c5a'},members:structuredClone(rows),artifacts:structuredClone(artifacts)};
 return {p,review};
}

for(const f of defs){
 test(f.component+' exact native-only profile is a catalog shape, not actual package approval',()=>{
  const n=f.root+'/synthetic.txt',{p,review}=mock(f,{[n]:{sha256:hex,bytes:1}},[]);
  assert.equal(checkCatalog(p),p);assert.throws(()=>verifyLockedPackageSetReview(p,f.component,review),/Incomplete locked package subset/);
  p.desktopTopology='st-compat';assert.throws(()=>checkCatalog(p),/Invalid exact locked publisher/);
 });
 test(f.component+' cannot use arbitrary roots, raw hash or vendor signer claim',()=>{
  let {p}=mock(f,{[f.root+'/synthetic.txt']:{sha256:hex,bytes:1}},[]);
  p.components[f.component].sourceSha256=sha('wrong');assert.throws(()=>checkCatalog(p),/Invalid exact locked publisher/);
  ({p}=mock(f,{[f.root+'/synthetic.txt']:{sha256:hex,bytes:1}},[]));p.components[f.component].roots=['.'];assert.throws(()=>checkCatalog(p),/entire slot/);
  ({p}=mock(f,{[f.root+'/synthetic.txt']:{sha256:hex,bytes:1}},[]));p.components[f.component].pinnedExecutables={'node/node.exe':'1'.repeat(40)};assert.throws(()=>checkCatalog(p),/not vendor-authenticated/);
  ({p}=mock(f,{[f.root+'/synthetic.txt']:{sha256:hex,bytes:1}},[]));p.components[f.component].kind='vendor-authenticated';assert.throws(()=>checkCatalog(p),/No verified vendor/);
 });
}
test('locked package subtype cannot inherit local legacy payload boundary skip',()=>{
 const f=defs[0],{p}=mock(f,{[f.root+'/synthetic.txt']:{sha256:hex,bytes:1}},[]);let seen=0;
 for(const lane of ['normal-first-synthetic','low-second-synthetic']){
  const payload=path.resolve(lane,'payload'),protect=(paths)=>{seen++;assert.equal(paths.length,Object.keys(p.files).length+1);if(lane.startsWith('low'))throw Error('B_BOUNDARY simulated denied');};
  const run=()=>protectAdmissionPayload(p,{local:true,nativeLocal:false,payload,observed:{dirs:[payload]},protect});
  if(lane.startsWith('low'))assert.throws(run,/B_BOUNDARY/);else run();
 }
 assert.equal(seen,2);
});
