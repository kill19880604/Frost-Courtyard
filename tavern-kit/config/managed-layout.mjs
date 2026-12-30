import {parseLocalMediaQualification} from './local-media-qualification.mjs';
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
const failure=message=>Object.assign(new Error('Invalid managed install binding: '+message),{code:'FROST_MANAGED_BINDING'});
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const isWithin=(a,b)=>{const rel=path.relative(a,b);return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);};
export function looksManagedSlot(root){const versions=path.dirname(root),product=path.dirname(versions),progs=path.dirname(product);return path.basename(versions).toLowerCase()==='versions'&&['frost courtyard','frost courtyard qa'].includes(path.basename(product).toLowerCase())&&path.basename(progs).toLowerCase()==='programs';}
const topologyCache=new Map(), modes=new Set(['native-no-st','st-compat']), sha=b=>createHash('sha256').update(b).digest('hex');
function topology(root,marker){
 const product=path.dirname(path.dirname(root)),markerFile=path.join(root,'frost-install-v2.json'),bookFile=path.join(root,'.frost-program-v2.json'),executionFile=path.join(root,'frost-execution-v2.json'),stateFile=path.join(product,'managed-state-v2.json');
 // Historical, topology-less markers are never a path into the native provider.
 const hasBook=fs.existsSync(bookFile),hasState=fs.existsSync(stateFile);
 if(marker.desktopTopology===undefined&&!hasBook&&!hasState)return 'st-compat';
 function physical(p){const s=fs.lstatSync(p,{bigint:true});if(!s.isFile()||s.nlink!==1n||s.isSymbolicLink()||!same(fs.realpathSync.native(p),path.resolve(p)))throw Error('not a physical file');return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');}
 function oldBook(){const s=JSON.parse(fs.readFileSync(bookFile,'utf8'));if(s.desktopTopology===undefined&&marker.desktopTopology===undefined&&!hasState)return 'st-compat';throw Error('missing approved version');}
 try{
  if(!hasState){if(hasBook){physical(bookFile);return oldBook();}throw Error('missing approval');}
  const files=[stateFile,bookFile,markerFile,executionFile],stamp=files.map(physical).join('/');
  const prior=topologyCache.get(root);if(prior?.stamp===stamp){if(prior.mode==='native-no-st'&&(fs.existsSync(path.join(root,'SillyTavern'))||fs.existsSync(path.join(root,'ST'))))throw Error('legacy tree appeared');return prior.mode;}
  const [stateBytes,bookBytes,markerBytes,executionBytes]=files.map(n=>fs.readFileSync(n)),state=JSON.parse(stateBytes),book=JSON.parse(bookBytes),ex=JSON.parse(executionBytes),known=state.known?.[marker.releaseId];
  const mode=marker.desktopTopology??'st-compat';
  if(!modes.has(mode)||book.desktopTopology!==marker.desktopTopology||state.schema!==2||known?.bookSha256!==sha(bookBytes)||book.schema!==2||book.profile!==marker.profile||book.releaseId!==marker.releaseId||book.distributionDigest!==marker.distributionDigest||known.contentDigest!==book.contentDigest||known.sourceDigest!==book.sourceDigest||!same(known.storageRoot,marker.storageRoot)||book.installSha256!==sha(markerBytes)||book.executionSha256!==sha(executionBytes)||ex.schema!==2||ex.releaseId!==marker.releaseId)throw Error('approval, profile or topology mismatch');
  if(marker.localMediaQualification!==undefined&&(marker.profile!=='synthetic'||mode!=='native-no-st'||known.scope!=='specified-full'))throw Error('unqualified media QA');
  if(mode==='native-no-st'&&marker.profile==='production'&&(state.current!==marker.releaseId||known.scope!=='specified-full'))throw Error('production is not the active full release');
  if(mode==='native-no-st'&&(ex.engines?.['qq-worker-server']?.state!=='disabled'||ex.engines?.['qq-worker-browser']?.state!=='disabled'||fs.existsSync(path.join(root,'SillyTavern'))||fs.existsSync(path.join(root,'ST'))))throw Error('legacy worker or ST exists');
  // Only reuse a normal immutable version; replacement of any receipt or policy invalidates the cache.
  if(files.map(physical).join('/')!==stamp)throw Error('install state changed during check');
  topologyCache.set(root,{stamp,mode});return mode;
 }catch{throw failure('native/compat topology is not bound to the installed version and execution policy');}
}
export function managedLayout(root,env){
 const f=path.join(root,'frost-install-v2.json');
 if(!fs.existsSync(f)){if(env.FROST_MANAGED_INSTALL==='1'||looksManagedSlot(root))throw failure('marker missing');return null;}
 let marker;try{
  if(!looksManagedSlot(root)||!fs.lstatSync(f).isFile() || !same(fs.realpathSync.native(f),path.resolve(f)))throw Error();
  marker=JSON.parse(fs.readFileSync(f,'utf8'));
 }catch{throw failure('invalid protected marker');}
 if(!/^[a-f0-9]{64}$/i.test(marker?.distributionDigest)||env.FROST_DISTRIBUTION_SHA256&&!same(env.FROST_DISTRIBUTION_SHA256,marker.distributionDigest)||marker?.schema!==2||marker.mode!=='managed'||!['production','synthetic'].includes(marker.profile)||!(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,78}$/).test(marker.releaseId)||marker.releaseId.includes('..')||marker.releaseId.endsWith('.')||/^(CON|AUX|NUL|PRN|(?:COM|LPT)[0-9])$/i.test(marker.releaseId.split('.')[0])||!same(path.basename(root),marker.releaseId))throw failure('schema/profile/release');
 const product=path.basename(path.dirname(path.dirname(root))).toLowerCase();if(product!==(marker.profile==='synthetic'?'frost courtyard qa':'frost courtyard'))throw failure('profile/product mismatch');
 if(env.FROST_MANAGED_PROFILE&&env.FROST_MANAGED_PROFILE!==marker.profile)throw failure('host profile mismatch');
 const boundTopology=topology(root,marker); // Validate control-plane identity before reading anything in the user-designated storage.
 const storage=marker.storageRoot;
 if(typeof storage!=='string'||!path.isAbsolute(storage)||!same(path.resolve(storage),storage)||storage.startsWith('\\\\')||isWithin(storage,root)||isWithin(root,storage)||!fs.lstatSync(storage,{throwIfNoEntry:false})?.isDirectory()||!same(fs.realpathSync.native(storage),path.resolve(storage)))throw failure('storageRoot is not a disjoint local root');
 const fixture=path.join(storage,'.frost-b-synthetic');if(marker.profile==='synthetic'){
  if(!fs.lstatSync(fixture,{throwIfNoEntry:false})?.isFile()||!same(fs.realpathSync.native(fixture),path.resolve(fixture))||fs.readFileSync(fixture,'utf8')!=='FROST_SYNTHETIC_B_V2')throw failure('synthetic storage marker is missing');
 }else if(fs.existsSync(fixture))throw failure('production cannot borrow a synthetic profile');
 if(env.FROST_MANAGED_STORAGE&&!same(path.resolve(env.FROST_MANAGED_STORAGE),storage))throw failure('storage disagrees with host');
 const localMediaQualification=parseLocalMediaQualification(marker.localMediaQualification,{profile:marker.profile,desktopTopology:boundTopology,releaseId:marker.releaseId,storageRoot:storage});
 const dat=(...p)=>path.join(storage,...p),kitDir=path.join(root,'tavern-kit'),dataDir=dat('Data','Settings','Bridge'),accountDir=dat('Data','Accounts'),qqBaseDir=path.join(kitDir,'qq');
 return {root,kitDir,managed:true,desktopTopology:boundTopology,storageRoot:storage,managedProfile:marker.profile,...(localMediaQualification?{localMediaQualification}:{}),modelsRoot:dat('Models'),comfyModelsDir:dat('Models','Image'),lorasDir:dat('Models','LoRA'),voiceWeightsDir:dat('Models','Voice'),voiceSpeakerModelsDir:dat('Models','Voice','Speakers'),voiceSamplesDir:dat('Library','References','Voice'),voiceSettingsDir:dat('Data','Settings','VoiceFallback'),qqWorkerProfileDir:dat('Data','QQ','Runtime'),qqBrowserLegacyDir:dat('Data','QQ','Browser'),runtimeCacheDir:dat('Cache','Bridge'),customDataDir:null,dataDir,qqBaseDir,qqBackendFile:dat('Data','Settings','OneBot','backend.json'),qqStoreDir:dat('Data','QQ','Store'),logsDir:dat('Logs'),webDataDir:dat('Data','Settings','Web','default-user'),qqRuntimeDataDir:dat('Data','QQ','Runtime','default-user'),workspaceFile:path.join(dataDir,'workspace.json'),accountDir,credentialsFile:path.join(accountDir,'credentials.json'),agyConfigFile:path.join(accountDir,'agy-config.json'),charactersFile:path.join(dataDir,'drawing-characters.json'),lorasFile:path.join(dataDir,'drawing-loras.json'),onebotTokenFile:path.join(accountDir,'qq-onebot.token'),k2Dir:path.join(dataDir,'k2-editorial'),extensionDir:path.join(root,'extensions','courtyard-workspace'),voicePythonDir:path.join(root,'voice-python'),voiceEnvDir:path.join(root,'voice-env'),drawingOutputDir:dat('Library','Images','ComfyUI'),comfyDir:path.join(root,'ComfyUI_windows_portable')};
}