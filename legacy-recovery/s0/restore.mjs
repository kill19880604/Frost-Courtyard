// Reconstruct the historical S0 program from reviewed source + the frozen official ST object.
// This is an offline rollback *input*, not a production installer, login or old-binary backup.
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';
const pack=fs.realpathSync.native(path.dirname(fileURLToPath(import.meta.url))),h=b=>createHash('sha256').update(b).digest('hex'),must=(x,m)=>{if(!x)throw Error(m);};
const comparable=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const safe=n=>typeof n==='string'&&n.length<400&&!n.includes('\\')&&!n.includes(':')&&n.split('/').every(x=>x&&x!=='.'&&x!=='..'&&x!=='.git'&&!/[<>*?"|\x00-\x1f]|[. ]$/.test(x)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x));
const ordinary=f=>{const s=fs.lstatSync(f);must(s.isFile()&&!s.isSymbolicLink()&&comparable(fs.realpathSync.native(f),path.resolve(f)),'Expected ordinary recovery file: '+path.basename(f));return fs.readFileSync(f);};
const lock=JSON.parse(ordinary(path.join(pack,'recovery.lock.json')));
const relative=(root,n)=>{must(safe(n),'Unsafe recovery path');const f=path.resolve(root,n);must(f.startsWith(root+path.sep),'Outside recovery directory');return f;};
const checkMap=(m,label)=>{must(m&&typeof m==='object'&&!Array.isArray(m)&&Object.entries(m).every(([n,x])=>safe(n)&&/^[a-f0-9]{64}$/.test(x)),'Invalid '+label+' input map');};
for(const [k,v] of Object.entries({firstParty:lock.firstParty,stOverlay:lock.stOverlay,stExpected:lock.stExpected,seeds:lock.seeds,legal:lock.legal}))checkMap(v,k);
must(lock.schema===1&&lock.upstream.repository==='https://github.com/SillyTavern/SillyTavern.git'&&lock.upstream.commit==='06bde939fb1e9c4c8d8641d810f0a916b5bce127','Unexpected upstream lock');
const excludes=['Remote-Link.cmd','Start.bat','UpdateAndStart.bat','UpdateForkAndStart.bat','backups/!README.md','data/.gitkeep','start.sh'];
must(JSON.stringify([...lock.excludedUpstream].sort())===JSON.stringify(excludes.sort()),'Unknown upstream removal list');
const wantedEol=new Set(lock.lineEndingOnly);must(wantedEol.size===lock.lineEndingOnly.length&&[...wantedEol].every(n=>Object.hasOwn(lock.stExpected,n)),'Bad line ending policy');
must(process.platform==='win32','Historical recovery is Windows-only');const git=path.resolve('C:/Program Files/Git/cmd/git.exe');must(h(ordinary(git))===lock.toolchain.gitWindowsExeSha256,'Use the independently verified pinned official Git for Windows executable.');
const dst=path.resolve(process.argv[2]||'');must(process.argv[2]&&!fs.existsSync(dst)&&!dst.startsWith(pack+path.sep)&&!comparable(pack,dst),'Provide a new ordinary isolated recovery directory outside input package');
const parent=path.dirname(dst);must(comparable(fs.realpathSync.native(parent),parent),'Recovery parent is not an ordinary directory');
must(process.argv.length===3,'Recovery accepts only a fresh destination; source is the one official HTTPS repository from the lock.');
for(const [n,x] of Object.entries(lock.firstParty)){must(n!=='tavern-kit/voice/profile.json'&&!/(?:^|\/)(?:Data|Models|node_modules|secrets|accounts|reference\.wav)(?:\/|$)/i.test(n)&&!n.endsWith('.exe'),'Private/executable input forbidden: '+n);must(h(ordinary(relative(path.join(pack,'first-party'),n)))===x,'Input changed: '+n);}
for(const [n,x] of Object.entries(lock.stOverlay)){must(Object.hasOwn(lock.stExpected,n)&&lock.stExpected[n]===x&&h(ordinary(relative(path.join(pack,'st-overlay'),n)))===x,'Unexpected overlay: '+n);}
for(const [n,x] of Object.entries(lock.seeds))must(h(ordinary(relative(path.join(pack,'seeds'),n)))===x,'Seed changed: '+n);
for(const [n,x] of Object.entries(lock.legal))must(h(ordinary(relative(path.join(pack,'licenses'),n)))===x,'Legal notice changed: '+n);must(lock.legal['SillyTavern-AGPL-3.0.txt']===lock.stExpected.LICENSE,'License is not frozen upstream text.');
fs.mkdirSync(dst);const gitControl=path.join(dst,'.recovery-git-control'),blank=path.join(gitControl,'empty.cfg'),hooks=path.join(gitControl,'hooks'),templates=path.join(gitControl,'templates'),home=path.join(gitControl,'home'),temp=path.join(gitControl,'temp');fs.mkdirSync(gitControl);for(const p of [hooks,templates,home,temp])fs.mkdirSync(p);fs.writeFileSync(blank,'',{flag:'wx'});
const sys=path.resolve(process.env.SystemRoot||'C:/Windows'),sys32=path.join(sys,'System32');must(comparable(fs.realpathSync.native(sys),sys)&&fs.statSync(sys32).isDirectory(),'Windows system root unavailable');
const env={SystemRoot:sys,windir:sys,SystemDrive:path.parse(sys).root.replace(/\$/,''),ComSpec:path.join(sys32,'cmd.exe'),Path:[path.dirname(git),sys32,sys].join(path.delimiter),PATHEXT:'.COM;.EXE;.BAT;.CMD',HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,TEMP:temp,TMP:temp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_SYSTEM:blank,GIT_CONFIG_GLOBAL:blank,GIT_TERMINAL_PROMPT:'0'};
const run=(args,cwd)=>execFileSync(git,['-c','core.autocrlf=false','-c','core.hooksPath='+hooks,'-c','init.templateDir='+templates,'-c','credential.helper=','-c','http.sslVerify=true','-c','http.sslBackend=schannel','-c','protocol.file.allow=never','-c','protocol.ext.allow=never',...args],{cwd,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true}).trim();
must(run(['--version'],dst)==='git version '+lock.toolchain.gitWindowsVersion,'Git version differs from reviewed recovery lock');
const write=(root,n,b,replace=false)=>{const f=relative(root,n);fs.mkdirSync(path.dirname(f),{recursive:true});must(comparable(fs.realpathSync.native(path.dirname(f)),path.dirname(f)),'Recovery directory reparse');if(fs.existsSync(f)){must(replace,'Unexpected pre-existing input');ordinary(f);}fs.writeFileSync(f,b,{flag:replace?'w':'wx'});};
for(const [n,x] of Object.entries(lock.firstParty))write(dst,n,ordinary(relative(path.join(pack,'first-party'),n)));
const st=path.join(dst,'SillyTavern');run(['init','--quiet',st],dst);
run(['fetch','--quiet','--no-tags','--depth=1',lock.upstream.repository,lock.upstream.commit],st);run(['checkout','--quiet','--detach','FETCH_HEAD'],st);
must(run(['rev-parse','HEAD'],st)===lock.upstream.commit,'Official object mismatch');
for(const n of excludes){const f=relative(st,n);if(fs.existsSync(f)){ordinary(f);fs.unlinkSync(f);}}
for(const [n,x] of Object.entries(lock.stOverlay))write(st,n,ordinary(relative(path.join(pack,'st-overlay'),n)),true);
let restored=0;
for(const [n,want] of Object.entries(lock.stExpected)){
 const f=relative(st,n),base=ordinary(f);if(h(base)===want)continue;
 must(wantedEol.has(n)&&!base.subarray(0,8192).includes(0),'Unexplained upstream/overlay difference: '+n);
 const lf=Buffer.from(base.toString('binary').replace(/\r\n/g,'\n'),'binary'),crlf=Buffer.from(lf.toString('binary').replace(/\n/g,'\r\n'),'binary');const actual=[lf,crlf].find(b=>h(b)===want);
 must(actual,'Old exact line ending policy cannot be reproduced: '+n);write(st,n,actual,true);restored++;
}
const all=[];function walk(root,p=''){for(const e of fs.readdirSync(path.join(root,p),{withFileTypes:true})){const n=p?p+'/'+e.name:e.name;if(n==='.git')continue;if(e.isDirectory()&&!e.isSymbolicLink())walk(root,n);else {must(e.isFile()&&!e.isSymbolicLink(),'Unexpected recovery link');all.push(n)}}}
walk(st);must(JSON.stringify(all.sort())===JSON.stringify(Object.keys(lock.stExpected).sort()),'Unexpected ST runtime files beyond exact old declared source');
for(const [n,want] of Object.entries(lock.stExpected))must(h(ordinary(relative(st,n)))===want,'Final ST mismatch: '+n);
for(const [n,want] of Object.entries(lock.firstParty))must(h(ordinary(relative(dst,n)))===want,'Final original code mismatch: '+n);
for(const [n,want] of Object.entries(lock.seeds)){const b=ordinary(relative(path.join(pack,'seeds'),n));must(h(b)===want,'Seed changed');write(dst,'recovery-public-seeds/'+n,b);}
for(const [n,want] of Object.entries(lock.legal)){const b=ordinary(relative(path.join(pack,'licenses'),n));must(h(b)===want,'Legal notice changed');write(dst,'recovery-public-licenses/'+n,b);}
// The new restore root was exclusive to this invocation; remove only its known empty control artifacts.
must(comparable(fs.realpathSync.native(gitControl),gitControl),'Git control directory redirected');fs.unlinkSync(blank);for(const p of [hooks,templates,home,temp]){must(comparable(fs.realpathSync.native(p),p),'Recovery control child redirected');fs.rmdirSync(p);}fs.rmdirSync(gitControl);
console.log(JSON.stringify({schema:1,legacyVersion:lock.legacyVersion,firstParty:Object.keys(lock.firstParty).length,stInputs:Object.keys(lock.stExpected).length,overlay:Object.keys(lock.stOverlay).length,originalLineEndingRestored:restored,explicitlyExcludedUpstream:excludes.length,lockedSourceSha256:h(ordinary(path.join(pack,'recovery.lock.json'))),seeds:Object.keys(lock.seeds).length,scope:'sanitized source reconstructed from official HTTPS with isolated Git policy; no binaries/credentials/user data; no build or startup inferred'},null,2));
