// P-08 / D2 only: copy the approved Frost service closure and lockfile packages into
// a brand-new disposable program. Run the real startQQServer under filesystem
// a runtime path/module/transport guard; never alter the existing app or user Data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {analyzeProjectDependencies} from '../tavern-kit/release-manifest.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const frosted=/^(?:tavern-kit|extensions\/courtyard-workspace)\//;
const privatePath=/(?:^|\/)(?:data|logs|store|qq-runtime|browser-profile|node_modules|target|data-old|\.git|references)(?:\/|$)|(?:^|\/)(?:credentials|secrets|runtime|settings|backend|reference)\.(?:json|wav)$|(?:^|\/)(?:\.env(?:\..*)?|.*\.(?:token|p12|pfx|ckpt|key|pem|safetensors))$/i;
const directExpected=['@modelcontextprotocol/node','@modelcontextprotocol/server','cheerio','image-size','pngjs','tiktoken','ws','zod'];
const relHash=buffer=>createHash('sha256').update(buffer).digest('hex');
const samePath=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
function under(base,n){
 const r=path.relative(base,n);
 return r!=='' && !path.isAbsolute(r) && r!=='..' && !r.startsWith('..'+path.sep);
}
function safeRelative(s){return typeof s==='string' && !s.includes('\\') && s.split('/').every(part=>part && !['.','..'].includes(part)) && !path.isAbsolute(s);}
function normalFile(p,base){
 if(!under(base,p) || !fs.lstatSync(p).isFile() || !samePath(p,fs.realpathSync.native(p)))throw Error('not an ordinary approved input: '+path.basename(p));
}
function copyRuntime(program,{omit}={}){
 const closure=analyzeProjectDependencies(root,{includeWorkflowHashes:false});
 if(!Array.isArray(closure.runtimeEntries))throw Error('No approved Frost closure');
 // Paths referencing ST code are deliberately not populated; import resolution must prove decoupling.
 const files=closure.runtimeEntries.map(x=>x.path).filter(n=>frosted.test(n));
 const ledger={};
 for(const n of [...files].sort()){
  if(!safeRelative(n) || privatePath.test(n))throw Error('runtime closure includes a nonpublic path: '+n);
  if(n===omit)continue;
  const from=path.resolve(root,n),to=path.resolve(program,n);normalFile(from,root);
  const bytes=fs.readFileSync(from);fs.mkdirSync(path.dirname(to),{recursive:true});fs.writeFileSync(to,bytes,{flag:'wx'});ledger[n]=relHash(bytes);
 }
 if(!Object.hasOwn(ledger,'tavern-kit/qq/server.mjs'))throw Error('Production coordinator not present in approved closure');
 return {ledger,missingDeclared:closure.missingDependencies.map(x=>({from:x.from,resolved:x.resolved})).filter(x=>frosted.test(x.from))};
}
function copyPackages(program){
 const lock=JSON.parse(fs.readFileSync(path.join(program,'tavern-kit/package-lock.json'),'utf8'));
 const manifest=JSON.parse(fs.readFileSync(path.join(program,'tavern-kit/package.json'),'utf8'));
 if(lock.lockfileVersion!==3 || JSON.stringify(Object.keys(manifest.dependencies).sort())!==JSON.stringify(directExpected) ||
    JSON.stringify(lock.packages[''].dependencies)!==JSON.stringify(manifest.dependencies))throw Error('Unexpected bridge package contract');
 // Follow exactly the known development-dependencies junction, not arbitrary installed user modules.
 const devBridge=fs.realpathSync.native(path.join(root,'tavern-kit','node_modules'));
 const expectedCache=path.resolve(root,'..','Cache','DevelopmentDependencies','Bridge','node_modules');
 if(!samePath(devBridge,expectedCache) && !samePath(devBridge,path.join(root,'tavern-kit','node_modules')))throw Error('Unapproved bridge dependency root');
 const target=path.join(program,'tavern-kit','node_modules');
 const entries=Object.entries(lock.packages).filter(([n])=>n).sort(([a],[b])=>a.localeCompare(b));
 const packages=[];let packageFileCount=0;
 function walk(from,to){
  if(!under(devBridge,from) || !samePath(from,fs.realpathSync.native(from)))throw Error('Linked package child refused: '+path.basename(from));
  const st=fs.lstatSync(from);if(st.isSymbolicLink())throw Error('Package links are not part of the frozen closure');
  if(st.isDirectory()){
   fs.mkdirSync(to,{recursive:true});
   for(const n of fs.readdirSync(from)){if(n==='node_modules')continue;walk(path.join(from,n),path.join(to,n));} // nested package identities have their own lock entries
  }else if(st.isFile()){fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);packageFileCount++;}
  else throw Error('Unsupported package entry');
 }
 for(const [name,item] of entries){
  if(!/^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+)(?:\/node_modules\/(?:@[\w.-]+\/)?[\w.-]+)*$/.test(name) || !item.version || !item.integrity || item.link || item.dev)throw Error('Unexpected non-runtime/linked dependency: '+name);
  const from=path.join(devBridge,name.slice('node_modules/'.length)),packageName=name.split('node_modules/').at(-1);
  if(!samePath(from,fs.realpathSync.native(from)))throw Error('Linked package refused');
  const pkg=JSON.parse(fs.readFileSync(path.join(from,'package.json'),'utf8'));
  if(pkg.version!==item.version || pkg.name!==packageName)throw Error('Dependency differs from lock: '+name);
  walk(from,path.join(target,name.slice('node_modules/'.length)));packages.push({name:pkg.name,path:name,version:pkg.version,direct:name==='node_modules/'+packageName&&directExpected.includes(packageName),integrityDeclared:true});
 }
 return {packages,packageFileCount,lockDigest:relHash(fs.readFileSync(path.join(program,'tavern-kit/package-lock.json'))),
  verification:'Locked installed package identities/versions matched; package files copied locally, not a fresh npm registry integrity re-download.'};
}
const runner=String.raw`
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import childProcess from 'node:child_process';
import dns from 'node:dns';
import workers from 'node:worker_threads';
import {registerHooks,syncBuiltinESMExports,isBuiltin} from 'node:module';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
const root=path.dirname(fileURLToPath(import.meta.url));
let attempts=0,fileOutsideAttempts=0,spawnAttempts=0,moduleOutsideAttempts=0,transportAttempts=0,unexpectedWorker=0,stopCalled=0,adapterNoops=0;
const inside=p=>p===root||path.resolve(p).startsWith(root+path.sep);
function checkedFile(value){
 if(typeof value==='number'||value==null)return; // descriptors are allocated by guarded open paths
 if(value instanceof URL)value=fileURLToPath(value);
 if(Buffer.isBuffer(value))value=value.toString();
 if(typeof value!=='string'||!inside(path.resolve(value))){fileOutsideAttempts++;throw Error('Smoke refused a filesystem path outside synthetic program');}
}
function wrapPaths(target,method,positions){
 const old=target[method];if(typeof old!=='function')return;
 const wrapped=function(...args){for(const i of positions)checkedFile(args[i]);return old.apply(this,args);};
 if(old.native)wrapped.native=function(...args){checkedFile(args[0]);return old.native(...args);};
 target[method]=wrapped;
}
const single=['access','appendFile','chmod','chown','chflags','exists','lchmod','lchown','lstat','lutimes','mkdir','mkdtemp','open','opendir','readFile','writeFile','readdir','readlink','realpath','rm','rmdir','stat','statfs','truncate','unlink','utimes','watch','watchFile','unwatchFile','createReadStream','createWriteStream'];
for(const method of single){wrapPaths(fs,method,[0]);wrapPaths(fs,method+'Sync',[0]);wrapPaths(fs.promises,method,[0]);}
for(const method of ['copyFile','cp','rename','link']){wrapPaths(fs,method,[0,1]);wrapPaths(fs,method+'Sync',[0,1]);wrapPaths(fs.promises,method,[0,1]);}
function noSpawn(){spawnAttempts++;throw Error('Smoke cannot execute a child process or worker');}
for(const method of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])childProcess[method]=noSpawn;
workers.Worker=noSpawn;
process.kill=noSpawn;
fs.symlink=fs.symlinkSync=fs.promises.symlink=noSpawn;
const oldChdir=process.chdir;process.chdir=p=>{checkedFile(p);return oldChdir(p);};
registerHooks({resolve(specifier,ctx,next){
 if(isBuiltin(specifier))return next(specifier,ctx);
 if(specifier.startsWith('file:')){if(!inside(fileURLToPath(specifier))){moduleOutsideAttempts++;throw Error('External file module denied');}}
 if(path.isAbsolute(specifier)&&!inside(specifier)){moduleOutsideAttempts++;throw Error('External absolute module denied');}
 const resolved=next(specifier,ctx);
 if(!resolved.url.startsWith('file:')||!inside(fileURLToPath(resolved.url))){moduleOutsideAttempts++;throw Error('External module denied');}
 return resolved;
},load(url,ctx,next){if(url.startsWith('file:')&&!inside(fileURLToPath(url))){moduleOutsideAttempts++;throw Error('External module load denied');}return next(url,ctx);}});
const guard=()=>{attempts++;throw Error('Unexpected external transport');};
globalThis.fetch=guard;
globalThis.WebSocket=guard;
net.Socket.prototype.connect=guard;
tls.connect=guard;
dgram.createSocket=guard;
for(const method of ['resolve','resolve4','resolve6','resolveAny','resolveCaa','resolveCname','resolveMx','resolveNaptr','resolveNs','resolvePtr','resolveSoa','resolveSrv','resolveTxt','reverse']){dns[method]=guard; if(dns.promises[method])dns.promises[method]=guard;}
const lookup=dns.lookup;dns.lookup=function(host,...args){if(host!=='127.0.0.1' && host!=='localhost')return guard();return lookup.call(this,host,...args);};
const lookupPromise=dns.promises.lookup;dns.promises.lookup=function(host,...args){if(host!=='127.0.0.1' && host!=='localhost')return guard();return lookupPromise.call(this,host,...args);};
const listen=net.Server.prototype.listen;net.Server.prototype.listen=function(port,address,...args){if(port!==0 || address!=='127.0.0.1')return guard();return listen.call(this,port,address,...args);};
syncBuiltinESMExports();
function print(type,data={}) {process.stdout.write('FROST_SMOKE:'+JSON.stringify({type,...data})+'\n');}
try {
 if(process.permission)throw Error('Native Node permission mode disables required fsync; use the test harness guard instead');
 if(process.env.NODE_PATH || process.env.NODE_OPTIONS)throw Error('Node module-search environment contaminated');
 if(fs.existsSync(path.join(root,'SillyTavern')))throw Error('SillyTavern unexpectedly present');
 const {startQQServer}=await import('./tavern-kit/qq/server.mjs');
 const live=await import('./tavern-kit/qq/runtime.mjs');
 const actualRuntime={...live,
  prepareAdapter:()=>{adapterNoops++;}, prepareWorker:()=>{unexpectedWorker++;throw Error('Legacy worker unexpectedly requested');},
  stopAll:async()=>{stopCalled++;await live.stopAll();},
 };
 for(const p of [live.root,live.base,live.source,live.data,process.env.TAVERN_DATA_DIR])if(!inside(p))throw Error('Unexpected runtime storage source');
 if(live.root!==root)throw Error('Live runtime imported from the wrong tree');
 class Disconnected extends EventTarget {
  close(){this.dispatchEvent(new Event('close'));}
  send(){return guard();}
 }
 const backend={mode:'external',provider:'fixture-only',transport:'forward',onebotUrl:'ws://127.0.0.1:1/',launcher:{autoStart:false,webuiUrl:''},mediaDir:path.join(root,'fixture','media'),node:path.join(root,'fixture','not-an-executable'),controlUrl:'http://127.0.0.1:1'};
 const app=startQQServer({runtime:actualRuntime,port:0,webPort:1,backend,bridgeToken:'synthetic-local-fixture',
  monitorMs:50,oneBotOptions:{socketFactory:()=>{transportAttempts++;return new Disconnected();}},
  agyOptions:{agyBin:''},ensureEngine:async()=>guard()});
 if(!app.server.listening)await once(app.server,'listening');
 const address=app.server.address();
 print('ready',{port:address.port,bind:address.address,nodePathEmpty:!process.env.NODE_PATH,noST:!fs.existsSync(path.join(root,'SillyTavern')),pathModuleSpawnGuard:true,nativeFsSync:true});
 process.stdin.resume();await once(process.stdin,'data');process.stdin.pause();
 await app.close();
 const recorded=JSON.parse(fs.readFileSync(path.join(live.base,'store','state.json'),'utf8'));
 if(attempts || fileOutsideAttempts || moduleOutsideAttempts || spawnAttempts || unexpectedWorker || transportAttempts!==1 || adapterNoops!==1 || stopCalled!==1 || app.server.listening || recorded.runGuard?.clean!==true || recorded.jobs?.length!==0)
  throw Error('Coordinator teardown or fixture boundary violated: '+JSON.stringify({attempts,fileOutsideAttempts,moduleOutsideAttempts,spawnAttempts,unexpectedWorker,transportAttempts,adapterNoops,stopCalled,listening:app.server.listening,clean:recorded.runGuard?.clean,jobs:recorded.jobs?.length}));
 print('closed',{outboundAttempts:attempts,externalFilesystemAttempts:fileOutsideAttempts,externalModuleAttempts:moduleOutsideAttempts,subprocessAttempts:spawnAttempts,legacyWorkerAttempts:unexpectedWorker,disconnectedSocketInstances:transportAttempts,adapterNoops,coordinatorStopCalls:stopCalled,listening:app.server.listening,runGuardClean:recorded.runGuard.clean,jobs:recorded.jobs.length});
}catch(error){
 print('failure',{code:error?.code || 'FIXTURE_ERROR',error:String(error?.message || error).replaceAll(root,'<program>')});process.exitCode=1;
 process.stdin.pause();
}
`;
function isolateEnvironment(program){
 const env={};
 for(const key of ['SystemRoot','WINDIR','OS','SystemDrive'])if(process.env[key])env[key]=process.env[key];
 const synthetic=path.join(program,'fixture');
 for(const name of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','TMPDIR','TAVERN_STORAGE_ROOT','TAVERN_DATA_DIR'])env[name]=synthetic;
 env.TAVERN_WEB_DATA_DIR=path.join(synthetic,'web');
 env.TAVERN_QQ_STORE_DIR=path.join(synthetic,'qq-store');
 for(const name of ['WEB','WORKER','GATEWAY','BRIDGE','CONTROL','COMFY','VOICE'])env['TAVERN_'+name+'_URL']='http://127.0.0.1:1';
 return env;
}
async function health(port){
 return await new Promise((resolve,reject)=>{
  const req=http.get({host:'127.0.0.1',port,path:'/health',timeout:5000,agent:false},res=>{
   let data='';res.on('data',v=>data+=v);res.on('end',()=>{try{resolve({status:res.statusCode,body:JSON.parse(data)});}catch(e){reject(e);}});
  });req.on('timeout',()=>req.destroy(Error('Health timeout')));req.on('error',reject);
 });
}
async function refuses(port){
 return new Promise(resolve=>{
  const c=net.createConnection({host:'127.0.0.1',port});let done=false;
  const finish=v=>{if(done)return;done=true;c.destroy();resolve(v);};
  c.once('error',e=>finish(e.code==='ECONNREFUSED'));c.once('connect',()=>finish(false));c.setTimeout(1000,()=>finish(false));
 });
}
export async function verifyBridgeWithoutST({omit}={}){
 const container=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'frost-bridge-no-st-')));
 const program=path.join(container,'program');fs.mkdirSync(program);
 const result={schema:1,scope:'D2 / P-08 coordinator startup and teardown only; not desktop, generation or release approval',status:'failed',runtimeFiles:0,packageFiles:0,noST:true,noSTNodeModules:true,syntheticFilesystemModuleAndTransportGuard:true,osPermissionSandbox:false};
 let child;
 const sanitize=v=>String(v).replaceAll(program,'<program>').replaceAll(container,'<fixture>').replaceAll(root,'<source>');
 try{
  const {ledger,missingDeclared}=copyRuntime(program,{omit});
  result.runtimeFiles=Object.keys(ledger).length;result.runtimeDigest=relHash(JSON.stringify(ledger));result.missingDeclared=missingDeclared;
  const packages=copyPackages(program);result.packageFiles=packages.packageFileCount;result.packages=packages.packages;result.lockDigest=packages.lockDigest;result.packageVerification=packages.verification;
  for(const p of ['fixture','fixture/web/default-user/characters','fixture/qq-runtime/default-user','fixture/data'])fs.mkdirSync(path.join(program,p),{recursive:true});
  const runnerFile=path.join(program,'isolated-runner.mjs');fs.writeFileSync(runnerFile,runner,{flag:'wx'});
  child=spawn(process.execPath,['--no-global-search-paths',runnerFile],{cwd:program,env:isolateEnvironment(program),stdio:['pipe','pipe','pipe'],windowsHide:true});
  const done=once(child,'close');const seen=[];let lines='',stderr='';
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  let readyResolve;const ready=new Promise(r=>{readyResolve=r;});
  child.stdout.on('data',chunk=>{
   lines+=chunk;
   let i;while((i=lines.indexOf('\n'))>=0){const ln=lines.slice(0,i).trim();lines=lines.slice(i+1);if(!ln.startsWith('FROST_SMOKE:'))continue;try{const e=JSON.parse(ln.slice('FROST_SMOKE:'.length));seen.push(e);if(e.type==='ready')readyResolve(e);}catch{/* logging not copied */}}
  });
  child.stderr.on('data',x=>{if(stderr.length<2400)stderr+=x;});
  const timer=setTimeout(()=>{if(child.exitCode===null)child.kill();},15000);
  try{
   const opened=await Promise.race([ready,done.then(()=>null)]);
   if(!opened){const failure=seen.find(x=>x.type==='failure');result.failure=failure?{code:failure.code,error:sanitize(failure.error)}:{code:'NO_READY',error:sanitize(stderr).slice(0,650)};return result;}
   result.ready={...opened,type:undefined,port:undefined};
   const res=await health(opened.port);result.health={httpStatus:res.status,status:res.body.status,buildId:res.body.buildId,diskBuildId:res.body.diskBuildId,staleDisk:res.body.staleDisk};
   if(res.status!==200 || res.body.status!=='ok' || opened.bind!=='127.0.0.1')throw Error('Real coordinator health not OK');
   child.stdin.end('close\n');
   const [exitCode,signal]=await done;
   result.exitCode=exitCode;result.exitSignal=signal;result.closed=seen.find(x=>x.type==='closed');
   if(exitCode!==0 || !result.closed)throw Error('Coordinator did not stop naturally: '+sanitize(seen.find(x=>x.type==='failure')?.error || stderr));
   result.portClosed=await refuses(opened.port);
   if(!result.portClosed)throw Error('Coordinator listener still open');
   if(fs.existsSync(path.join(program,'SillyTavern')))throw Error('ST appeared in isolated target');
   result.status='passed';return result;
  }finally{clearTimeout(timer);}
 }catch(error){result.failure={code:error?.code || 'SMOKE_ERROR',error:sanitize(error?.message || error).slice(0,1200)};return result;}
 finally{if(child?.exitCode===null)child.kill();result.fixtureCleanup='isolated disposable tree retained only for failed runs';
   // A randomized known temp root created by this call; never stat/copy/delete a caller-supplied target.
   if((result.status==='passed' || (omit && result.failure?.code==='ERR_MODULE_NOT_FOUND' && result.failure?.error.includes('card.mjs'))) && under(os.tmpdir(),container) && path.basename(container).startsWith('frost-bridge-no-st-') && samePath(container,fs.realpathSync.native(container))){
     fs.rmSync(container,{recursive:true,force:true});result.fixtureCleanup='removed';
   }
 }
}
if(import.meta.main){
 const negative=process.argv.includes('--negative');
 const report=await verifyBridgeWithoutST({...(negative?{omit:'tavern-kit/characters/card.mjs'}:{})});
 console.log(JSON.stringify(report,null,2));
 if(negative?!(report.status==='failed' && report.failure?.code==='ERR_MODULE_NOT_FOUND' && report.failure?.error.includes('card.mjs')):report.status!=='passed')process.exitCode=1;
}
