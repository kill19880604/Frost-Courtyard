// Local auditor: verifies data supplied by an operator. Never downloads, extracts, loads, registers, installs or starts anything.
import fs from 'node:fs';import crypto from 'node:crypto';import path from 'node:path';import {fileURLToPath,pathToFileURL} from 'node:url';
const lockFile=fileURLToPath(new URL('../deployment/release-inputs/external-runtime-sources.lock.json',import.meta.url));
const permitted=new Set(['codeload.github.com','github.com','storage.googleapis.com']);
export function loadExternalLock(file=lockFile){
 const m=JSON.parse(fs.readFileSync(file,'utf8'));if(m.schema!==1||m.status!=='source-provenance-only'||!Array.isArray(m.components))throw Error('invalid upstream source lock');
 const ids=new Set();for(const row of m.components){
   const u=new URL(row.acquire);if(u.protocol!=='https:'||u.username||u.password||u.hash||u.search||!permitted.has(u.hostname)||!(/^[a-z0-9][a-z0-9.-]{0,70}$/i).test(row.id)||row.id.includes('..')||ids.has(row.id))throw Error('invalid pinned external component');ids.add(row.id);
   for(const r of [row,...(row.members??[])])if(!Number.isSafeInteger(r.bytes)||r.bytes<=0||!/^[a-f0-9]{64}$/.test(r.sha256)||r.sha512&&!/^[a-f0-9]{128}$/.test(r.sha512))throw Error('missing exact upstream bytes');
   if(row.kind==='upstream-source-archive'&&(!/^[a-f0-9]{40}$/.test(row.commit)||!u.pathname.endsWith('/'+row.commit)||!/^[a-f0-9]{40}$/.test(row.gitTree)||!(row.matchedGitBlobs>0)))throw Error('unpinned source');
   if(new Set((row.members??[]).map(x=>x.name)).size!==(row.members??[]).length||(row.members??[]).some(x=>!x.name||path.basename(x.name)!==x.name||/[\\/:]/.test(x.name)))throw Error('unexpected archive member');
 }
 return m;
}
export async function verifyLocalExternal(m,id,file,member){
 const component=m.components.find(x=>x.id===id),r=member?component?.members?.find(x=>x.name===member):component;
 if(!r)throw Error('unlisted component or member');
 const resolved=path.resolve(file);if(!fs.lstatSync(resolved).isFile()||fs.realpathSync.native(resolved).toLowerCase()!==resolved.toLowerCase())throw Error('only a physical regular file may be audited');
 const h=await fs.promises.open(resolved,'r');try{
  const before=await h.stat({bigint:true});if(before.size!==BigInt(r.bytes))throw Error('length mismatch');const sha=crypto.createHash('sha256'),second=r.sha512?crypto.createHash('sha512'):null;
  let n=0;for await(const b of h.createReadStream({autoClose:false})){n+=b.length;if(n>r.bytes)throw Error('changed while reading');sha.update(b);second?.update(b);}
  const after=await h.stat({bigint:true});if(n!==r.bytes||before.ino!==after.ino||before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs||sha.digest('hex')!==r.sha256||second&&second.digest('hex')!==r.sha512)throw Error('digest mismatch');
  return {id,member:member||null,bytes:n,sha256:r.sha256,sourceVerified:true,executed:false,enabled:false};
 }finally{await h.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const [id,f,m]=process.argv.slice(2);if(!id||!f)throw Error('expected a locked ID and physical input file, optional exact member name');console.log(JSON.stringify(await verifyLocalExternal(loadExternalLock(),id,f,m)));}
