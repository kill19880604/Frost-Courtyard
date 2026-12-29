// Do not publish a byte-reproducible executable that reproducibly discloses its local builder.
import fs from 'node:fs';import path from 'node:path';import{createHash}from'node:crypto';import{fileURLToPath}from'node:url';
const ok=(v,m)=>{if(!v)throw Error(m);};export function privacyFlags({home,source,target,cargo,rust,vendor}){
 const rows=[[home,'/builder-home'],[cargo,'/frost-cargo'],[cargo&&path.win32.join(cargo,'registry'),'/frost-registry'],[rust,'/frost-toolchain'],[source,'/frost'],[target,'/frost-target'],[vendor,'/frost-vendor']].filter(([p])=>p);
 const ordered=new Map();for(const [p,to] of rows){ok(path.win32.isAbsolute(p)&&!String(p).includes('\x1f')&&!String(p).includes('='),'Invalid compiler path input');const abs=path.win32.resolve(p);for(const origin of new Set([abs,abs.replaceAll('\\','/'),path.win32.toNamespacedPath(abs)]))ordered.set(origin,to);}
 return [...[...ordered].sort(([a],[b])=>a.length-b.length).map(([a,b])=>'--remap-path-prefix='+a+'='+b),'-C','link-arg=/Brepro'].join('\x1f');
}
export function inspectPathPrivacy(bytes,home){ok(path.win32.isAbsolute(home)&&path.win32.parse(home).root!==path.win32.resolve(home),'Need the actual Windows user root (not a drive)');const canonical=path.win32.resolve(home).toLowerCase().replaceAll('\\','/');const shape=s=>s.toLowerCase().replaceAll('\\\\','/').replaceAll('\\','/').replaceAll('//','/');
 const occurrences=s=>{let all=0,pos=0;for(;;){const k=s.indexOf(canonical,pos);if(k<0)return all;all++;pos=k+canonical.length;}};
 const ascii=occurrences(shape(bytes.toString('latin1'))),utf16=occurrences(shape(bytes.toString('utf16le')))+occurrences(shape(bytes.subarray(1).toString('utf16le')));
 return {schema:1,policy:'native-path-policy-v2',sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length,accountRootInAscii:ascii,accountRootInUtf16:utf16,pass:ascii===0&&utf16===0};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{const [cmd,...a]=process.argv.slice(2);if(cmd==='flags'){process.stdout.write(privacyFlags({home:a[0],source:a[1],target:a[2],cargo:a[3],rust:a[4],vendor:a[5]}));}else if(cmd==='scan'){const r=inspectPathPrivacy(fs.readFileSync(a[0]),a[1]);console.log(JSON.stringify(r));if(!r.pass)process.exitCode=1;}else throw Error('Expected flags or scan');}catch(e){console.error(e.message);process.exitCode=1;}}
