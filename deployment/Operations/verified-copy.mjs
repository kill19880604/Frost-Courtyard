// COPY-ONLY, no source cleanup. Inventory is a private relative-name/size/SHA list.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';import {fileURLToPath} from 'node:url';
const sha=async p=>{const h=createHash('sha256');for await(const part of fs.createReadStream(p))h.update(part);return h.digest('hex')};
const contained=(base,p)=>p.startsWith(base+path.sep);
function under(base,name){
 if(typeof name!=='string'||path.isAbsolute(name)||name.includes(':')||name.split(/[\\/]/).some(v=>!v||['.','..'].includes(v)))throw Error('Invalid inventory path');
 const p=path.resolve(base,name);if(!contained(base,p))throw Error('Outside declared root');let node=base;
 for(const part of path.relative(base,p).split(path.sep)){
  node=path.join(node,part);try{const s=fs.lstatSync(node);if(s.isSymbolicLink() || fs.realpathSync.native(node).toLowerCase()!==node.toLowerCase())throw Error('Inventory crosses a link')}catch(e){if(e.code!=='ENOENT')throw e}
 }
 return p;
}
export async function copyVerified(source,target,rows,{available=(p)=>{const v=fs.statfsSync(p);return v.bsize*v.bavail},after=()=>{}}={}){
 source=fs.realpathSync.native(source);target=fs.realpathSync.native(target);if(source===target||contained(source,target)||contained(target,source))throw Error('Overlapping roots');
 const seen=new Set(),plan=[],stats={copied:0,identical:0,bytes:0};
 // Preflight all collisions before the first visible write.
 for(const row of rows){
  const a=under(source,row.name),b=under(target,row.name),k=b.toLowerCase(),size=row.size,hash=String(row.sha).toLowerCase();
  if(seen.has(k)||!Number.isSafeInteger(size)||size<0||!/^[0-9a-f]{64}$/.test(hash))throw Error('Invalid or duplicate inventory row');
  seen.add(k);if(!fs.statSync(a).isFile()||fs.statSync(a).size!==size)throw Error('Source changed; keep original');
  if(fs.existsSync(b)){if(await sha(a)!==hash)throw Error('Current source differs from frozen snapshot; keep both');if(!fs.statSync(b).isFile()||fs.statSync(b).size!==size||await sha(b)!==hash)throw Error('Destination conflict; no overwrite'); stats.identical++;continue}
  plan.push({a,b,hash,size});
 }
 if(plan.reduce((v,r)=>v+r.size,0)>available(target))throw Error('Insufficient free space');
 for(const r of plan){
  fs.mkdirSync(path.dirname(r.b),{recursive:true});
  under(target,path.relative(target,r.b));under(source,path.relative(source,r.a));
  const tmp=path.join(path.dirname(r.b),'.frost-copy-'+randomUUID()+'.partial');
  try{
   fs.copyFileSync(r.a,tmp,fs.constants.COPYFILE_EXCL);
   if(fs.statSync(tmp).size!==r.size||await sha(tmp)!==r.hash)throw Error('Copied content does not match snapshot');
   // The temporary is on the target volume: exclusive hardlink publication works
   // across source volumes, never replaces a newly-created destination.
   fs.linkSync(tmp,r.b);stats.copied++;stats.bytes+=r.size;
  }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
  after(stats.copied);
 }
 return stats;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const [src,dst,manifest]=process.argv.slice(2);if(!src||!dst||!manifest)throw Error('verified-copy.mjs <immutable source> <separate target> <private manifest>');
 console.log(await copyVerified(src,dst,JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,''))))}catch(e){console.error(e.message);process.exitCode=1}
}

