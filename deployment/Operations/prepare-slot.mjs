// Build a fresh, unselected App slot from Source. No writes to user data or live App.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {inspect,freezeCode} from './release-slots.mjs';
import {prepareSignedDistribution} from './verified-distribution.mjs';
const dir=path.dirname(fileURLToPath(import.meta.url));
const f=[path.resolve(dir,'../..'),path.resolve(dir,'../../..')].find(v=>fs.existsSync(path.join(v,'App/frost-layout-v1')));
const contract=JSON.parse(fs.readFileSync(path.join(dir,'layout-v1.contract.json'),'utf8').replace(/^\uFEFF/,''));
const id=process.argv[2];
if(!f||!id||!/^[A-Za-z0-9_-]{1,80}$/.test(id))throw Error('Provide a new slot name: prepare-slot.mjs release-name');
const slots=path.join(f,'Runtime/Releases');fs.mkdirSync(slots,{recursive:true});
if(fs.realpathSync.native(slots)!==slots)throw Error('External release slot parent');
const next=path.join(slots,id),src=path.join(f,'Source'),keep=path.join(f,'Cache','ReleaseSeeds',id);
if(fs.existsSync(next)||fs.existsSync(keep))throw Error('Slot name is occupied');
const run=(script,args=[])=>execFileSync(process.execPath,[script,...args],{stdio:'inherit',windowsHide:true,cwd:src});
const opt=process.argv[3],signed=opt?.startsWith('--package=');
if(opt && ((!opt.startsWith('--host=')&&!signed)||process.argv.length!==4))throw Error('Expected --host=<QA executable> or --package=<verified signed distribution>');
const spec=signed?prepareSignedDistribution(f,next,path.resolve(opt.slice(10)),contract):contract;
if(!signed)run(path.join(src,'tavern-kit/stage-release.mjs'),opt?[next,opt]:[next]);
const sum=fl=>createHash('sha256').update(fs.readFileSync(fl)).digest('hex');
function verifySeed(seed,target){
 for(const entry of fs.readdirSync(seed,{withFileTypes:true})){
  const a=path.join(seed,entry.name),b=path.join(target,entry.name);
  if(entry.isSymbolicLink() || fs.realpathSync.native(a).toLowerCase()!==path.resolve(a).toLowerCase())throw Error('Unrecognized linked package seed');
  if(entry.isDirectory()){verifySeed(a,b);continue}
  if(!entry.isFile())throw Error('Unsupported staged seed');
  // Do not replace an independently installed search extension or a user's
  // workflow with a packaged default. Preserve seeds separately for review.
  if(fs.existsSync(b) && sum(a)!==sum(b))console.log('Existing independent seed retained; review the slot seed cache');
 }
}
for(const [kind,rows] of Object.entries({directory:spec.directories,file:spec.files})){
 for(const [from,to] of Object.entries(rows)){
  if(!from.startsWith('App/'))continue;
  const rel=from.slice(4),a=path.join(next,rel),b=path.join(f,to);
  if(!fs.realpathSync.native(b).toLowerCase().startsWith(f.toLowerCase()+path.sep))throw Error('External contract target');
  if(fs.existsSync(a)){
   if(!['SillyTavern/data','SillyTavern/backups','tavern-kit/search/chrome-extension'].includes(rel))throw Error('Unexpected occupied slot path: '+rel);
   verifySeed(a,b);
   const saved=path.join(keep,rel);fs.mkdirSync(path.dirname(saved),{recursive:true});fs.renameSync(a,saved);
  }
  fs.mkdirSync(path.dirname(a),{recursive:true});
  if(kind==='directory') {
   const cmd="New-Item -ItemType Junction -Path $env:FROST_NEW_LINK -Target $env:FROST_LINK_TARGET -ErrorAction Stop | Out-Null";
   execFileSync('pwsh',['-NoProfile','-Command',cmd],{windowsHide:true,env:{...process.env,FROST_NEW_LINK:a,FROST_LINK_TARGET:b}});
  } else fs.linkSync(b,a);
 }
}
fs.writeFileSync(path.join(next,'frost-layout-v1'),'1\n',{flag:'wx'});
if(!signed)run(path.join(next,'tavern-kit/build-st-assets.mjs'));
// Published copies point to the live maintenance handbooks after this slot becomes App.
if(!signed)for(const rel of ['README.md','AGENTS.md','docs/USER_GUIDE.md','docs/ARCHITECTURE.md']){
 const file=path.join(next,rel),text=fs.readFileSync(file,'utf8');
 const value=rel.includes('/')?text.replaceAll('](acceptance-storage-s0/','](../../Docs/Development/acceptance-storage-s0/'):
 text.replaceAll('](docs/CURRENT.md)','](../Docs/Development/CURRENT.md)').replaceAll('](docs/acceptance-storage-s0/','](../Docs/Development/acceptance-storage-s0/');
 fs.writeFileSync(file,value,'utf8');
}
run(path.join(src,'tools/programs-b-cold-import.mjs'),[next]);freezeCode(next,spec);
console.log('Candidate ready; active App unchanged.',inspect(f,next,{full:false}));
