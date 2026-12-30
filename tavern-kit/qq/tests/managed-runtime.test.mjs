import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createManagedProgramPolicy,managedDataHeaders,isManagedInstall,assertManagedWebEntry} from '../../../SillyTavern/src/managed-runtime.js';
const sha=b=>createHash('sha256').update(b).digest('hex');
function fixture(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'frost-web-managed-')),program=path.join(base,'program'),storage=path.join(base,'storage'),st=path.join(program,'SillyTavern');
 fs.mkdirSync(st,{recursive:true});fs.mkdirSync(storage,{recursive:true});const files={};
 const put=(rel,bytes)=>{const f=path.join(program,rel);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,bytes);files[rel]=sha(Buffer.from(bytes));return f;};
 const manifest=put('extensions/courtyard-workspace/manifest.json','{"display_name":"fixture"}');
 const script='export const fixture = "approved program";\n';
 const extension=put('extensions/courtyard-workspace/index.js',script);
 put('SillyTavern/public/scripts/extensions/regex/manifest.json','{"display_name":"regex"}');
 put('SillyTavern/public/scripts/extensions/regex/index.js','export const frozen = true;');
 const digest=sha(Buffer.from(JSON.stringify(Object.entries(files).sort(([a],[b])=>a.localeCompare(b,'en')))));
 fs.writeFileSync(path.join(program,'.frost-distribution.json'),JSON.stringify({schema:1,channel:'QA',digest,files,components:{}}));
 const user=path.join(storage,'user');fs.mkdirSync(user);const env={FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:storage,FROST_DISTRIBUTION_SHA256:digest};
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 return {base,program,st,storage,user,env,digest,manifest,extension,script,files};
}
test('B Programs slot direct Web entry fails before legacy CLI/config import when host facts are missing; ordinary portable receipt alone stays legacy',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'frost-managed-cold-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const program=path.join(base,'Programs','Frost Courtyard QA','versions','fixture-cold'),st=path.join(program,'SillyTavern');
 fs.mkdirSync(path.join(st,'src'),{recursive:true});fs.mkdirSync(path.join(program,'tavern-kit','config'),{recursive:true});
 const copy=(src,dst)=>fs.copyFileSync(fileURLToPath(new URL(src,import.meta.url)),dst);
 copy('../../../SillyTavern/server.js',path.join(st,'server.js'));copy('../../../SillyTavern/src/server-directory.js',path.join(st,'src','server-directory.js'));
 copy('../../../SillyTavern/src/managed-runtime.js',path.join(st,'src','managed-runtime.js'));copy('../../config/managed-layout.mjs',path.join(program,'tavern-kit','config','managed-layout.mjs'));copy('../../config/local-media-qualification.mjs',path.join(program,'tavern-kit','config','local-media-qualification.mjs'));
 // There is deliberately no CLI module and no config in this protected fixture.
 const child=spawnSync(process.execPath,[path.join(st,'server.js'),'--configPath',path.join(base,'not-created.yaml')],{cwd:st,env:{...process.env,FROST_MANAGED_INSTALL:'0',FROST_MANAGED_STORAGE:'',FROST_DISTRIBUTION_SHA256:''},encoding:'utf8',timeout:5000});
 assert.notEqual(child.status,0);assert.match(child.stderr,/托管 Web 必须由正式宿主/);assert(!child.stderr.includes('command-line.js'));assert(!fs.existsSync(path.join(base,'not-created.yaml')));
 const portable=path.join(base,'portable','SillyTavern');fs.mkdirSync(portable,{recursive:true});fs.writeFileSync(path.join(base,'portable','.frost-distribution.json'),'{}');
 assert.equal(isManagedInstall({FROST_MANAGED_INSTALL:'0'},portable),false);assert.equal(assertManagedWebEntry(portable,{FROST_MANAGED_INSTALL:'0'}),null);
 for(const marker of ['frost-install-v2.json','.frost-program-v2.json','frost-execution-v2.json']){
  const f=path.join(base,'portable',marker);fs.writeFileSync(f,'{}');assert.throws(()=>assertManagedWebEntry(portable,{FROST_MANAGED_INSTALL:'0'}),/托管 Web 必须由正式宿主/);fs.unlinkSync(f);
 }
});
test('valid synthetic B marker, installed book, execution and exact program receipt admit only matching host context',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'frost-managed-entry-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const program=path.join(base,'Programs','Frost Courtyard QA','versions','fixture-ok'),st=path.join(program,'SillyTavern'),storage=path.join(base,'Storage');
 fs.mkdirSync(storage,{recursive:true});fs.writeFileSync(path.join(storage,'.frost-b-synthetic'),'FROST_SYNTHETIC_B_V2');
 const files={},installed={};
 const put=(rel,bytes)=>{const f=path.join(program,rel);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,bytes);const b=Buffer.from(bytes);files[rel]=sha(b);installed[rel]={sha256:sha(b),bytes:b.length,component:'fixture'};};
 for(const file of ['SillyTavern/server.js','SillyTavern/src/server-directory.js','SillyTavern/src/managed-runtime.js','SillyTavern/src/command-line.js','SillyTavern/src/util.js','SillyTavern/src/config-init.js','SillyTavern/src/frost-managed-settings.js','tavern-kit/config/managed-layout.mjs'])put(file,'synthetic program bytes '+file);
 put('extensions/courtyard-workspace/manifest.json','{"display_name":"fixture"}');put('extensions/courtyard-workspace/index.js','export const fixture=true;');
 const digest=sha(Buffer.from(JSON.stringify(Object.entries(files).sort(([a],[b])=>a.localeCompare(b,'en')))));
 const marker={schema:2,mode:'managed',storageRoot:storage,profile:'synthetic',releaseId:'fixture-ok',distributionDigest:digest},ex={schema:2,releaseId:'fixture-ok',engines:{},plugins:{}};
 const receipt={schema:1,channel:'QA',digest,files,components:{}};
 const write=(n,v)=>{const b=Buffer.from(JSON.stringify(v));fs.writeFileSync(path.join(program,n),b);return sha(b);};
 const installSha256=write('frost-install-v2.json',marker),executionSha256=write('frost-execution-v2.json',ex),distributionLedgerFileSha256=write('.frost-distribution.json',receipt);
 write('.frost-program-v2.json',{schema:2,releaseId:marker.releaseId,profile:marker.profile,distributionDigest:digest,installSha256,executionSha256,distributionLedgerFileSha256,files:installed});
 const host={FROST_MANAGED_INSTALL:'1',FROST_MANAGED_STORAGE:storage,FROST_DISTRIBUTION_SHA256:digest,FROST_MANAGED_PROFILE:'synthetic'};
 const policy=assertManagedWebEntry(st,host);assert.equal(policy.readExtension('third-party/courtyard-workspace/index.js').bytes.toString(),'export const fixture=true;');
 assert.throws(()=>assertManagedWebEntry(st,{...host,FROST_DISTRIBUTION_SHA256:'0'.repeat(64)}));
 fs.writeFileSync(path.join(st,'src','command-line.js'),'different fixture bytes');assert.throws(()=>assertManagedWebEntry(st,host),/核准入口/);
});
test('managed identity requires host approved digest, physical program/storage separation and actual receipt',t=>{
 const x=fixture(t);const p=createManagedProgramPolicy({stRoot:x.st,env:x.env});
 assert.equal(p.readExtension('third-party/courtyard-workspace/index.js').bytes.toString(),x.script);
 assert.throws(()=>createManagedProgramPolicy({stRoot:x.st,env:{...x.env,FROST_DISTRIBUTION_SHA256:''}}),/摘要/);
 assert.throws(()=>createManagedProgramPolicy({stRoot:x.st,env:{...x.env,FROST_DISTRIBUTION_SHA256:'0'.repeat(64)}}),/摘要/);
 assert.throws(()=>createManagedProgramPolicy({stRoot:x.st,env:{...x.env,FROST_MANAGED_STORAGE:x.program}}),/物理隔离/);
 assert.equal(createManagedProgramPolicy({stRoot:x.st,env:{FROST_MANAGED_INSTALL:'0'}}),null);
});
test('managed discover and service use exact frozen third-party and built-in program entries; writable unknowns and noninventory program files stay pending',t=>{
 const x=fixture(t),p=createManagedProgramPolicy({stRoot:x.st,env:x.env});
 const unknown=path.join(x.user,'extensions','pending-fixture');fs.mkdirSync(unknown,{recursive:true});fs.writeFileSync(path.join(unknown,'manifest.json'),'{"display_name":"pending"}');fs.writeFileSync(path.join(unknown,'index.js'),'export const fixture="pending";');
 const out=p.discover();assert.deepEqual(out,[{type:'system',name:'regex'},{type:'system',name:'third-party/courtyard-workspace',managedCore:true}]);
 assert.equal(p.readExtension('regex/index.js').bytes.toString(),'export const frozen = true;');
 assert.throws(()=>p.readExtension('third-party/pending-fixture/index.js'),{statusCode:403});
 fs.writeFileSync(path.join(path.dirname(x.extension),'noninventory.js'),'export const unreviewed=1;');assert.throws(()=>p.readExtension('third-party/courtyard-workspace/noninventory.js'),{statusCode:403});
 assert.equal(fs.readFileSync(path.join(unknown,'index.js'),'utf8'),'export const fixture="pending";');
 fs.writeFileSync(x.extension,'export const fixture="changed";');assert.throws(()=>p.readExtension('third-party/courtyard-workspace/index.js'),{statusCode:403});
 assert.throws(()=>createManagedProgramPolicy({stRoot:x.st,env:x.env}),{statusCode:403});
});
function createS0Junctions(pairs){
 if(process.platform!=='win32'){for(const [target,link] of pairs)fs.symlinkSync(target,link,'dir');return;}
 // Match the S0 migration's ordinary NT drive-target junctions. Some Windows Node
 // processes create a GLOBAL device target even for an ordinary path; that is not
 // the junction representation the original profile created.
 const ps='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
 const command="$ErrorActionPreference='Stop';$items=ConvertFrom-Json -InputObject $env:FROST_FIXTURE_LINKS;foreach($it in $items){$v=New-Item -ItemType Junction -Path $it.link -Target $it.target;if($v.LinkType -ne 'Junction'){throw 'Expected an actual Windows directory junction'}}";
 const result=spawnSync(ps,['-NoProfile','-NoLogo','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true,timeout:30_000,env:{SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',FROST_FIXTURE_LINKS:JSON.stringify(pairs.map(([target,link])=>({target,link})))}});
 assert.equal(result.status,0,result.error?.message||result.stderr);
}
test('S0 exact media junctions keep logical client URLs and reject wrong in-storage or executable-root links',t=>{
 const x=fixture(t),provided=process.env.FROST_TEST_S0_JUNCTION_BASE||'';let base=null;
 if(provided){
  base=path.resolve(provided);
  assert.equal(fs.realpathSync.native(base).toLowerCase(),base.toLowerCase());
  assert.equal(path.dirname(base).toLowerCase(),fs.realpathSync.native(os.tmpdir()).toLowerCase());
  assert.match(path.basename(base),/^frost-s0-drive-[a-f0-9]{32}$/);
  assert.equal(fs.readFileSync(path.join(base,'.frost-s0-junction-fixture'),'utf8'),'FROST_S0_JUNCTION_QA_V1');
 }
 const storage=base?path.join(base,'storage'):x.storage,p=createManagedProgramPolicy({stRoot:x.st,env:{...x.env,FROST_MANAGED_STORAGE:storage}}),links=[],positives=[],rejected=[];
 for(const channel of ['Web','QQ']){
  const profile=path.join(storage,channel==='Web'?'Data/Settings/Web/default-user':'Data/QQ/Runtime/default-user');
  for(const [from,to] of [['characters','Data/Characters/'+channel+'/characters'],['User Avatars','Data/Characters/'+channel+'/User Avatars'],['user/images','Library/Images/'+channel],['user/files','Library/Audio/'+channel]]){
   const logical=path.join(profile,from),physical=path.join(storage,to);
   if(!base){fs.mkdirSync(path.dirname(logical),{recursive:true});fs.mkdirSync(physical,{recursive:true});fs.writeFileSync(path.join(physical,'fixture.png'),'known asset');}
   links.push([physical,logical]);positives.push([physical,logical]);
  }
  const wrong=path.join(profile,'user','wrong');links.push([path.join(storage,'Library/Images/'+channel),wrong]);rejected.push(wrong);
  const extensions=path.join(profile,'extensions');if(!base)fs.mkdirSync(extensions);
  const foreign=path.join(extensions,'courtyard-workspace');links.push([path.dirname(x.extension),foreign]);rejected.push(foreign);
 }
 if(!base)createS0Junctions(links);
 for(const [physical,logical] of positives){
  assert.equal(fs.lstatSync(logical).isSymbolicLink(),true,'Positive must match the actual S0 drive-target junction, not an ordinary directory');
  assert.equal(fs.realpathSync.native(logical),fs.realpathSync.native(physical));
  assert.equal(p.resolveDataDirectory(logical),logical);
  assert.equal(p.resolveDataFile(logical,'fixture.png'),path.join(logical,'fixture.png'));
  assert.equal(p.resolveDataFile(logical,'new/sub.png',{allowMissing:true}),path.join(logical,'new/sub.png'));
 }
 for(const logical of rejected)assert.throws(()=>p.resolveDataDirectory(logical),{statusCode:403});
 // A known logical label cannot redirect the read to some other directory.
 const y=fixture(t),other=createManagedProgramPolicy({stRoot:y.st,env:y.env});
 const profile=path.join(y.storage,'Data/Settings/Web/default-user'),physical=path.join(y.storage,'Library/Images/Web');
 fs.mkdirSync(path.join(profile,'user'),{recursive:true});fs.mkdirSync(physical,{recursive:true});fs.writeFileSync(path.join(physical,'only-in-target.png'),'fixture');
 const ordinary=path.join(profile,'user/images');fs.mkdirSync(ordinary);
 assert.equal(fs.lstatSync(ordinary).isSymbolicLink(),false);
 assert.throws(()=>other.resolveDataFile(ordinary,'only-in-target.png'),{code:'ENOENT'});
 assert.throws(()=>other.resolveDataDirectory(y.program),{statusCode:403});
 const wrongTarget=path.join(profile,'characters');createS0Junctions([[physical,wrongTarget]]);
 assert.throws(()=>other.resolveDataDirectory(wrongTarget),{statusCode:403});
 // On Windows this deliberately creates a GLOBAL-drive junction to a synthetic
 // target. The Node-visible nonstandard representation must not silently count as S0.
 if(process.platform==='win32'){
  const expected=path.join(y.storage,'Data/Characters/Web/User Avatars'),logical=path.join(profile,'User Avatars');
  fs.mkdirSync(expected,{recursive:true});fs.symlinkSync('\\\\?\\GLOBAL\\'+expected,logical,'junction');
  // Older Node/Windows combinations can refuse the special target itself or
  // realpath; neither is grounds to accept a noncanonical data redirect.
  assert.equal(fs.lstatSync(logical).isSymbolicLink(),false,'GLOBAL target must not become our canonical positive');
  assert.throws(()=>other.resolveDataDirectory(logical));
 }
});
test('data fixture assets resolve only ordinary files under the same storage account, with safe inline or attachment headers',t=>{
 const x=fixture(t),p=createManagedProgramPolicy({stRoot:x.st,env:x.env});
 const images=path.join(x.user,'images');fs.mkdirSync(images);
 fs.writeFileSync(path.join(images,'normal.png'),'synthetic image');
 fs.writeFileSync(path.join(images,'notes.html'),'synthetic note');
 assert.equal(p.resolveDataFile(images,'normal.png'),path.join(images,'normal.png'));
 const outside=path.join(x.base,'unrelated-fixture');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'note.png'),'outside fixture');
 const link=path.join(images,'shortcut');fs.symlinkSync(outside,link,process.platform==='win32'?'junction':'dir');assert.throws(()=>p.resolveDataFile(images,'shortcut/note.png'),{statusCode:403});
 assert.equal(p.resolveDataFile(images,'new-folder/new.png',{allowMissing:true}),path.join(images,'new-folder','new.png'));
 const header=new Map(),res={setHeader:(k,v)=>header.set(k,v)};
 managedDataHeaders(res,'normal.png','image');assert.equal(header.get('Content-Type'),'image/png');assert.equal(header.get('X-Content-Type-Options'),'nosniff');
 header.clear();managedDataHeaders(res,'notes.html','file');assert.equal(header.get('Content-Type'),'application/octet-stream');assert.equal(header.get('Content-Disposition'),'attachment');
 header.clear();managedDataHeaders(res,'model.json','asset');assert.equal(header.get('Content-Type'),'application/json');
 assert.throws(()=>managedDataHeaders(res,'notes.html','image'),{statusCode:403});
});
