// Bind both managed Native Bridge stores before reading any cached JSON. A
// directory junction or replaced file cannot be repaired by changing a string
// path after the wrong account bytes have already entered memory.
import fs from 'node:fs';import path from 'node:path';
const known=new WeakSet();const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const fail=()=>{throw Object.assign(Error('记忆和本地资料不在本次已核验的原位 Bridge 目录；未读取或写入其他资料。'),{status:403,statusCode:403,code:'native-memory-docs'});};
function folder(p){const s=fs.lstatSync(p,{throwIfNoEntry:false,bigint:true});if(!s?.isDirectory()||s.isSymbolicLink()||!same(fs.realpathSync.native(p),path.resolve(p)))fail();return {path:p,dev:s.dev,ino:s.ino};}
const physical=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
export function createNativeBridgeStorageBinding({paths,profileRoot,createMissingBridge=false}={}){
 if(paths?.managed!==true||!['synthetic','production'].includes(paths.managedProfile)||typeof paths.storageRoot!=='string'||typeof profileRoot!=='string'||!same(path.resolve(profileRoot),path.resolve(paths.storageRoot,'Data','Settings','Web','default-user')))fail();
 const root=path.resolve(paths.storageRoot),parents=[root,path.join(root,'Data'),path.join(root,'Data','Settings'),path.join(root,'Data','Settings','Bridge')],bridge=parents.at(-1),workspace=path.join(bridge,'workspace.json'),docs=path.join(bridge,'local-docs.json');const profile=folder(profileRoot);
 if(paths.workspaceFile!==undefined&&(!same(path.resolve(paths.workspaceFile),workspace))||paths.dataDir!==undefined&&!same(path.resolve(paths.dataDir),bridge))fail();
 const identified=parents.slice(0,-1).map(folder);
 if(!fs.lstatSync(bridge,{throwIfNoEntry:false})&&createMissingBridge===true){try{fs.mkdirSync(bridge);}catch(e){if(e.code!=='EEXIST')throw e;}}
 identified.push(folder(bridge));
 function check(){for(const x of [...identified,profile]){const y=folder(x.path);if(y.dev!==x.dev||y.ino!==x.ino)fail();}}
 function observe(kind,file){check();const expected=kind==='workspace'?workspace:kind==='docs'?docs:null;if(!expected||typeof file!=='string'||!same(path.resolve(file),expected))fail();
  const s=fs.lstatSync(expected,{throwIfNoEntry:false,bigint:true});if(!s)return 'missing';
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||!same(fs.realpathSync.native(expected),expected)||s.size>BigInt(kind==='workspace'?64*1024*1024:128*1024*1024))fail();return physical(s);
 }
 function read(kind,file,pinned){const expected=observe(kind,file);if(expected==='missing'||expected!==pinned)fail();const fd=fs.openSync(file,'r');try{const before=fs.fstatSync(fd,{bigint:true});if(!before.isFile()||before.nlink!==1n||physical(before)!==expected)fail();const raw=fs.readFileSync(fd,'utf8');if(physical(fs.fstatSync(fd,{bigint:true}))!==expected||observe(kind,file)!==expected)fail();return raw;}finally{fs.closeSync(fd);}}
 const binding=Object.freeze({check,observe,read});known.add(binding);observe('workspace',workspace);observe('docs',docs);return binding;
}
export function isNativeBridgeStorageBinding(binding){return !!binding&&known.has(binding);}
