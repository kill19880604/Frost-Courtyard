// Optional D1.2 content-addressed runtime bindings. Never import user data or mutate another slot's components.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
const sha=b=>createHash('sha256').update(b).digest('hex');
export const componentMarker='.frost-slot-components.json';
export const componentPaths=Object.freeze({node:'node',bridgeDeps:'tavern-kit/node_modules',webDeps:'SillyTavern/node_modules'});
const digest=o=>sha(Buffer.from(JSON.stringify(Object.entries(o).sort(([a],[b])=>a.localeCompare(b,'en')))));
const assert=(v,s)=>{if(!v)throw Error(s)};
const hex=/^[0-9a-f]{64}$/;
function plain(p,kind){const s=fs.lstatSync(p);assert((kind==='dir'?s.isDirectory():s.isFile())&&fs.realpathSync.native(p).toLowerCase()===path.resolve(p).toLowerCase(),'Ordinary component '+kind+' expected: '+path.basename(p));}
function entries(p,prefix=''){plain(p,'dir');const rows={};const walk=(d,sub)=>{for(const n of fs.readdirSync(d,{withFileTypes:true})){
  const f=path.join(d,n.name),key=sub?sub+'/'+n.name:n.name;
  assert(!n.isSymbolicLink()&&!n.name.includes(':')&&n.name!=='.git','Unsupported file in component: '+key);
  if(n.isDirectory()){plain(f,'dir');walk(f,key)}else {plain(f,'file');rows[prefix+key]=sha(fs.readFileSync(f))}
 }};walk(p,'');return rows;}
const dirFor=(root,k,id)=>path.join(root,'Runtime','Components',k,id);
function safeExistingParents(root,p){
 root=path.resolve(root);plain(root,'dir');const rel=path.relative(root,p);assert(rel!==''&&!rel.startsWith('..')&&!path.isAbsolute(rel),'Component storage escaped install');
 let d=root;for(const n of rel.split(path.sep)){d=path.join(d,n);if(fs.existsSync(d))plain(d,'dir');}
}
export function inspectComponent(root,k,info){
 assert(Object.hasOwn(componentPaths,k)&&info&&hex.test(info.digest)&&Number.isSafeInteger(info.files)&&info.files>0,'Invalid runtime component reference');
 const dir=dirFor(root,k,info.digest);safeExistingParents(root,dir);
 const m=path.join(dir,'metadata.json');plain(m,'file');const spec=JSON.parse(fs.readFileSync(m,'utf8'));
 assert(spec.schema===1&&spec.kind===k&&spec.digest===info.digest&&spec.files===info.files,'Component receipt mismatch: '+k);
 const p=path.join(dir,'payload'),rows=entries(p,componentPaths[k]+'/');assert(info.digest===digest(rows)&&Object.keys(rows).length===info.files,'Shared code component changed: '+k);
 return path.relative(root,p).replaceAll(path.sep,'/');
}
export function refsForSlot(root,app,contract){
 const f=path.join(app,componentMarker);if(!fs.existsSync(f))return {spec:contract,versioned:false};
 plain(f,'file');const meta=JSON.parse(fs.readFileSync(f,'utf8'));assert(meta.schema===1&&hex.test(meta.distributionDigest)&&meta.components&&Object.keys(meta.components).length===3,'Unrecognized slot component binding');
 const dirs={...contract.directories};for(const [k,rel] of Object.entries(componentPaths)){assert(Object.hasOwn(dirs,'App/'+rel),'Unknown layout for '+rel);dirs['App/'+rel]=inspectComponent(root,k,meta.components[k]);}
 return {spec:{...contract,directories:dirs},versioned:true,distributionDigest:meta.distributionDigest};
}
// Call only after caller verified release channel, independent distribution pin plus host signature.
export function installComponents(root,distribution,receipt){
 const components={};for(const [k,rel] of Object.entries(componentPaths)){
  const src=path.join(distribution,rel),hashes=entries(src,rel+'/'),id=digest(hashes),files=Object.keys(hashes).length;
  assert(files>0&&receipt.components?.[k]?.digest===id&&receipt.components[k].files===files,'Signed distribution component differs: '+k);
  const info=components[k]={digest:id,files},final=dirFor(root,k,id);safeExistingParents(root,final);
  if(fs.existsSync(final)){inspectComponent(root,k,info);continue}
  const parent=path.dirname(final);fs.mkdirSync(parent,{recursive:true});safeExistingParents(root,parent);
  const pending=path.join(parent,'.pending-'+randomUUID());fs.mkdirSync(pending);const payload=path.join(pending,'payload');fs.mkdirSync(payload);
  // Copy only files already hashed, never traverse a wildcard or move a shared target.
  for(const [name,expected] of Object.entries(hashes)){const r=name.slice(rel.length+1),from=path.join(src,r),to=path.join(payload,r);plain(from,'file');fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);assert(sha(fs.readFileSync(to))===expected,'File changed during component import: '+k)}
  fs.writeFileSync(path.join(pending,'metadata.json'),JSON.stringify({schema:1,kind:k,...info})+'\n',{flag:'wx'});
  fs.renameSync(pending,final);inspectComponent(root,k,info);
 }
 return {schema:1,distributionDigest:receipt.digest,components};
}
export function writeBinding(app,binding){fs.writeFileSync(path.join(app,componentMarker),JSON.stringify(binding,null,2)+'\n',{flag:'wx'});}
