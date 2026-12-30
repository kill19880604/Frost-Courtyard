// Install-independent inventories: compare file bytes, not paths or mtimes. Do not scan production.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {fileURLToPath} from 'node:url';
const sha=b=>createHash('sha256').update(b).digest('hex');
const key='.frost-distribution.json';
const scan=(dir,fn,p='')=>{for(const e of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))){const rel=p?p+'/'+e.name:e.name,f=path.join(dir,e.name);if(e.isSymbolicLink()||fs.realpathSync.native(f).toLowerCase()!==path.resolve(f).toLowerCase())throw Error('Packaging may only read ordinary staged files: '+rel);if(e.isDirectory())scan(f,fn,rel);else if(e.isFile())fn(rel,f);else throw Error('Unexpected file '+rel);}};
export function inventory(dir){const out={};if(fs.existsSync(path.join(dir,'frost-layout-v1'))||!fs.existsSync(path.join(dir,'Frost Courtyard.exe')))throw Error('Expected a fresh distribution, not the installed App or Data');
 scan(dir,(n,f)=>{if(n===key)return;
 // Folders in npm's own code are not application data. Source profiles, credentials and actual user media are never allowed.
 const dep=/(^|\/)node_modules\//.test(n);
 if(n.split('/').includes('.git')||(!dep&&(/^(?:Data|Models|Logs|Cache|Runtime)\/|^tavern-kit\/(?:data\/|logs\/|qq\/(?:store|runtime|browser-profile|media-tools|llbot-local-fork)\/|qq\/backend\.json|voice\/(?:reference(?:s|\.|\/)|models\/))|\/(?:runtime\.json|secrets\.json)$|^SillyTavern\/data\/(?!default-user\/user\/workflows\/(?:anima-preview|anima-quality)\.json$)/i.test(n))))throw Error('Personal/unsupported file in release: '+n);
 out[n]=sha(fs.readFileSync(f));});return out;
}
const digest=o=>sha(Buffer.from(JSON.stringify(Object.entries(o).sort(([a],[b])=>a.localeCompare(b,'en')))));
export function compare(a,b){const changed=[...new Set([...Object.keys(a),...Object.keys(b)])].filter(n=>a[n]!==b[n]);return {same:changed.length===0,changed};}
function components(rows){const prefix={node:['node/'],bridgeDeps:['tavern-kit/node_modules/'],webDeps:['SillyTavern/node_modules/'],web:['SillyTavern/'],app:[]};const grouped=Object.fromEntries(Object.keys(prefix).map(k=>[k,{}]));for(const [n,s] of Object.entries(rows)){const k=Object.keys(prefix).find(k=>prefix[k].some(p=>n.startsWith(p)))||'app';grouped[k][n]=s;}return Object.fromEntries(Object.entries(grouped).map(([k,r])=>[k,{files:Object.keys(r).length,digest:digest(r)}]));}
if(import.meta.main){const [action,dir,arg]=process.argv.slice(2),base=path.resolve(dir);
 if(action==='write'||action==='write-native'){
  if(!['QA','SignedRelease'].includes(arg))throw Error('Unknown release channel');const rows=inventory(base);
  const native=action==='write-native';
  if(native&&(arg!=='QA'||Object.keys(rows).some(n=>/^SillyTavern\//i.test(n))||!Object.hasOwn(rows,'tavern-kit/native-workspace/source-inventory.json')||!Object.hasOwn(rows,'tavern-kit/node_modules/tiktoken/tiktoken_bg.wasm')))throw Error('Native QA needs a physically ST-free first-party/native + locked tokenizer package');
  const doc={schema:1,channel:arg,...(native?{desktopTopology:'native-no-st'}:{}),digest:digest(rows),components:components(rows),files:rows};
  fs.writeFileSync(path.join(base,key),JSON.stringify(doc,null,2)+'\n',{flag:'wx'});console.log('Frozen distribution',Object.keys(rows).length,doc.components);
 }else if(action==='check'){const doc=JSON.parse(fs.readFileSync(path.join(base,key))),actual=inventory(base),diff=compare(doc.files,actual);if(!diff.same||digest(actual)!==doc.digest)throw Error('Changed distribution: '+diff.changed.slice(0,6).join(', '));console.log('Verified',Object.keys(actual).length,doc.digest)}
 else if(action==='compare'){const a=JSON.parse(fs.readFileSync(path.join(base,key))),b=JSON.parse(fs.readFileSync(path.join(path.resolve(arg),key)));const delta=compare(a.files,b.files);console.log(JSON.stringify({different:delta.changed,componentA:a.components,componentB:b.components},null,2));if(!delta.same)process.exitCode=1}
 else throw Error('write <staged-package> <QA|SignedRelease> | check <staged-package> | compare <first> <second>');}
