// Export Frost's reviewed changes as a portable Git patch. Only a temporary index
// and temporary object database are writable; never stage or checkout the user's work.
import {coldST} from './programs-b-cold-import.mjs';import fs from 'node:fs';
import {capture as captureText,restore as restoreText} from './d12-st-text.mjs';
import {writeDefaultConfig} from './d12-default-config.mjs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const src = fileURLToPath(new URL('../', import.meta.url));
const cfg = path.join(src, 'deployment', 'release-inputs');
const st = path.join(src,'SillyTavern');
const git = process.platform === 'win32' && fs.existsSync('C:/Program Files/Git/cmd/git.exe') ? 'C:/Program Files/Git/cmd/git.exe' : 'git';
const upstream = '06bde939fb1e9c4c8d8641d810f0a916b5bce127';
const repo='https://github.com/SillyTavern/SillyTavern.git';
const packageLocks=['desktop-app/package-lock.json','desktop-app/src-tauri/Cargo.lock','tavern-kit/package-lock.json'];
const extra=JSON.parse(fs.readFileSync(path.join(cfg,'st-new-files.json'),'utf8'));
const removedLaunchers=['Start.bat','Remote-Link.cmd','UpdateAndStart.bat','UpdateForkAndStart.bat','start.sh'];
export const hash=b=>createHash('sha256').update(b).digest('hex');
function run(cwd,args,env={},input){return execFileSync(git,['-c','core.autocrlf=false','-c','core.safecrlf=false','-c','core.quotepath=false',...args],{cwd,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',...env},stdio:['pipe','pipe','pipe'],input,maxBuffer:80*1024*1024,windowsHide:true});}
const cleanRel=p=>typeof p==='string'&& !/[\\:\u0000-\u001f]/.test(p)&&p.split('/').every(s=>s&&s!=='.'&&s!=='..');
function allowSt(p) {return cleanRel(p)&&(/^(src|public|default\/content)\//.test(p)||removedLaunchers.includes(p)||['server.js','package.json','package-lock.json','LICENSE','README.md'].includes(p));}
function body(root,rel){if(!cleanRel(rel))throw Error('Invalid input path '+rel);const p=path.join(root,rel);if(!fs.lstatSync(p).isFile()||fs.realpathSync.native(p).toLowerCase()!==path.resolve(p).toLowerCase())throw Error('Refuse non-ordinary file '+rel);return fs.readFileSync(p);}
function textCanonical(b){return b.subarray(0,8000).includes(0)?b:Buffer.from(b.toString('binary').replace(/\r\n/g,'\n'),'binary');}
function pinnedBlobs(d,tree,env={}){
 const map=new Map();
 for(const row of run(d,['ls-tree','-r','-z',tree,'--','src','public','package.json','package-lock.json','webpack.config.js','server.js','LICENSE'],env).toString('utf8').split('\0').filter(Boolean)){
  const m=/^100(?:644|755) blob ([a-f0-9]{40})\t([\s\S]+)$/.exec(row);if(m)map.set(m[2],m[1]);
 }return map;
}
export function collect(){
  if(!fs.lstatSync(path.join(st,'.git')).isDirectory())throw Error('Expected real nested source repository');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'frost-release-index-'));
  try{
    const objects=path.join(tmp,'objects');fs.mkdirSync(objects);
    const es={GIT_INDEX_FILE:path.join(tmp,'index'),GIT_OBJECT_DIRECTORY:objects,GIT_ALTERNATE_OBJECT_DIRECTORIES:fs.realpathSync(path.join(st,'.git','objects'))};
    run(st,['read-tree',upstream],es);
    const stats=run(st,['diff','--no-renames','--no-ext-diff','--ignore-cr-at-eol','--numstat','-z',upstream,'--']).toString('utf8').split('\0').filter(Boolean);
    const names=new Set(extra);
    for(const s of stats){const m=/^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(s);if(!m)throw Error('Invalid git status');if(m[1]!=='0'||m[2]!=='0')names.add(m[3]);}
    const untracked=run(st,['ls-files','-z','--others','--exclude-standard','--','src','public']).toString('utf8').split('\0').filter(Boolean);
    for(const n of untracked)if(!names.has(n))throw Error('Review and whitelist new ST source: '+n);
    const rows=[];
    for(const n of [...names].sort()){
      if(!allowSt(n))throw Error('Refused unexpected ST patch path: '+n);
      const mode=run(st,['ls-tree',upstream,'--',n]).toString('utf8').split(' ')[0]||'100644';
      const p=path.join(st,n);
      if(!fs.existsSync(p)){rows.push('0 '+ '0'.repeat(40)+'\t'+n+'\0');continue;}
      if(!/^100(644|755)$/.test(mode))throw Error('Refused ST file type: '+n);
      const id=run(st,['hash-object','-w','--stdin'],es,textCanonical(body(st,n))).toString().trim();
      rows.push(mode+' '+id+'\t'+n+'\0');
    }
    run(st,['update-index','-z','--index-info'],es,Buffer.from(rows.join('')));
    const tree=run(st,['write-tree'],es).toString().trim();
    const patch=run(st,['diff','--cached','--binary','--full-index','--no-renames','--no-ext-diff',upstream,'--'],es);
    const candidates=run(st,['ls-files','-z','--','public','src','package.json','package-lock.json','webpack.config.js','server.js','LICENSE']).toString('utf8').split('\0').filter(Boolean).filter(n=>fs.existsSync(path.join(st,n)));
    const policy=captureText(st,[...candidates,...extra],pinnedBlobs(st,tree,es)),policyBytes=Buffer.from(JSON.stringify(policy,null,2)+'\n');
    const lock={schema:1,textPolicySha256:hash(policyBytes),gitSource:'record checkout SHA plus the full source inventory for each build; do not advertise a dirty tree as a clean tag',node:'24.20.0',nodeWindowsX64Sha256:'5c976096e04e5c2c1f091938926234cc9fbebfe9787ddd149351b3b0ecc707b5',npm:'11.19.0',rust:'1.100.1',target:'x86_64-pc-windows-msvc',st:{repository:repo,upstream,tree,patchSha256:hash(patch),licenseSha256:hash(textCanonical(body(st,'LICENSE'))),packageLockSha256:hash(textCanonical(body(st,'package-lock.json')))},locks:Object.fromEntries(packageLocks.map(n=>[n,hash(textCanonical(body(src,n)))])),seeds:Object.fromEntries(['anima-preview.json','anima-quality.json'].map(n=>[n,hash(body(cfg,'seeds/'+n))]))};
    return {patch,lock,policyBytes};
   }finally {const resolved=fs.realpathSync.native(tmp),normal=fs.realpathSync.native(os.tmpdir());if(path.dirname(resolved).toLowerCase()!==normal.toLowerCase()||!path.basename(resolved).startsWith('frost-release-index-')||fs.lstatSync(tmp).isSymbolicLink())throw Error('Unexpected temporary Git index path: retained');fs.rmSync(resolved,{recursive:true,force:false});}
}
export function verifyLock(root=src){
  const dir=path.join(root,'deployment/release-inputs'), lock=JSON.parse(body(dir,'build-inputs.lock.json'));
  if(lock.schema!==1||lock.st.upstream!==upstream||lock.st.repository!==repo||! /^[a-f\d]{40}$/.test(lock.st.tree))throw Error('Unknown ST lock contract');
  for(const n of packageLocks)if(hash(textCanonical(body(root,n)))!==lock.locks[n])throw Error('Lockfile changed: '+n);
  if(hash(body(dir,'st-text-bytes.json'))!==lock.textPolicySha256)throw Error('ST browser asset byte policy differs');
  if(hash(body(dir,'sillytavern.patch'))!==lock.st.patchSha256)throw Error('ST patch digest mismatch');
  for(const [n,sha] of Object.entries(lock.seeds))if(hash(body(dir,'seeds/'+n))!==sha)throw Error('Seed changed: '+n);
  return lock;
}
export function prepare(root=src){
  const lock=verifyLock(root),d=path.resolve(root,'SillyTavern'),canon=path.resolve(root,'extensions/courtyard-workspace');
  if(run(d,['rev-parse','HEAD']).toString().trim()!==lock.st.upstream||run(d,['status','--porcelain','-uall']).length)throw Error('Prepare requires a fresh clean, pinned ST checkout; not for installed App or working Source.');
  if(fs.existsSync(path.join(d,'data/default-user')))throw Error('Cannot initialize over user data');
  run(d,['apply','--check','--index','--whitespace=nowarn',path.join(root,'deployment/release-inputs/sillytavern.patch')]);
  run(d,['apply','--index','--whitespace=nowarn',path.join(root,'deployment/release-inputs/sillytavern.patch')]);
  if(run(d,['write-tree']).toString().trim()!==lock.st.tree)throw Error('ST patched tree mismatch');
  if(hash(textCanonical(body(d,'LICENSE')))!==lock.st.licenseSha256||hash(textCanonical(body(d,'package-lock.json')))!==lock.st.packageLockSha256)throw Error('ST license/package lock mismatch');
  const textReceipt=restoreText(d,JSON.parse(body(path.join(root,'deployment/release-inputs'),'st-text-bytes.json')),pinnedBlobs(d,lock.st.tree));
  coldST(root,false);writeDefaultConfig(d);
  const user=path.join(d,'data/default-user'), workflows=path.join(user,'user/workflows');fs.mkdirSync(workflows,{recursive:true});
  for(const n of Object.keys(lock.seeds))fs.copyFileSync(path.join(root,'deployment/release-inputs/seeds',n),path.join(workflows,n),fs.constants.COPYFILE_EXCL);
  const extension=path.join(user,'extensions/courtyard-workspace');fs.mkdirSync(path.dirname(extension),{recursive:true});fs.symlinkSync(canon,extension,process.platform==='win32'?'junction':'dir');
  if(fs.realpathSync.native(extension).toLowerCase()!==fs.realpathSync.native(canon).toLowerCase())throw Error('Wrong extension mapping');
  return {upstream:lock.st.upstream,patchedTree:lock.st.tree,textReceipt,seeds:Object.keys(lock.seeds).length};
}
if(import.meta.main){
  const action=process.argv[2];
  if(action==='freeze'||action==='check-working'){
    const {patch,lock,policyBytes}=collect();
    if(action==='freeze'){
      fs.writeFileSync(path.join(cfg,'st-text-bytes.json'),policyBytes);fs.writeFileSync(path.join(cfg,'sillytavern.patch'),patch);fs.writeFileSync(path.join(cfg,'build-inputs.lock.json'),JSON.stringify(lock,null,2)+'\n');
    }else if(JSON.stringify(lock)!==JSON.stringify(verifyLock())||!patch.equals(body(cfg,'sillytavern.patch'))||!policyBytes.equals(body(cfg,'st-text-bytes.json')))throw Error('Committed release inputs differ from working ST or locks; inspect then freeze again.');
    console.log('Locked ST inputs:',lock.st.tree,'patch bytes:',patch.length);
  }else if(action==='prepare')console.log(prepare());
  else if(action==='check')console.log(verifyLock().st);
  else throw Error('check | prepare (fresh checkout only) | check-working | freeze (explicit authoring)');
}
