// Project a separately identified D1.2 distribution into a **review candidate in Cache**.
// This is not approval, import, signing, promotion or runtime invocation. Applied twice to separate frozen builds.
import {nativeProgramEntries,reconcileNativeSources} from './authority.mjs';import {coldST} from '../../tools/programs-b-cold-import.mjs';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath,pathToFileURL} from 'node:url';import {need,sha,hfile,hex,within,ordinary,safeProgram,readJson,writeJson} from './files.mjs';import {takeApproved} from './reviewed-source.mjs';
const here=path.dirname(fileURLToPath(import.meta.url)),dev=path.resolve(here,'../..'),cache=path.resolve(dev,'../Cache');const ledger='.frost-distribution.json';const digest=o=>sha(Buffer.from(JSON.stringify(Object.entries(o).sort(([a],[b])=>a.localeCompare(b,'en')))));
export function selectManaged(n){if(!safeProgram(n)||/(?:^|\/)__pycache__(?:\/|$)|\.py[co]$/i.test(n)||n==='tavern-kit/stage-release.mjs')return null;
 if(n==='Frost Courtyard.exe'||n==='tavern-neko.ico')return 'host';
 if(n.startsWith('node/'))return 'node';
 if(n.startsWith('tavern-kit/node_modules/'))return 'bridge-dependencies';
 if(n.startsWith('SillyTavern/node_modules/'))return 'web-dependencies';
 if(/(?:^|\/)(?:tests?|fixtures)(?:\/|$)|(?:^|\/)[^/]+\.test\.[cm]?js$|^tavern-kit\/voice\/profile\.json$|^SillyTavern\/public\/scripts\/extensions\/third-party\//i.test(n))return null;
 if(n.startsWith('tavern-kit/'))return 'frost-and-adapters';
 if(n.startsWith('SillyTavern/'))return 'pinned-st-base-and-reviewed-delta';
 if(n.startsWith('extensions/courtyard-workspace/'))return 'workspace';
 return null;
}
// For a native package upstream already chose the complete first-party import graph,
// UI/resources and vendor runtime closure. Do not manufacture a native package by
// dropping legacy files. Reconcile the physical outer directory even if an earlier
// caller supplied a genuine list digest; links and unlisted files are not inputs.
export function verifyNativeOuter(from,d){
 need(d.desktopTopology==='native-no-st'&&Object.keys(d.files).length>0,'Native projection requires an independently identified positive-root native build');
 const seen=new Set(),entries=Object.keys(d.files),declaredDirs=new Set();for(const entry of entries){const parts=entry.split('/');for(let i=1;i<parts.length;i++)declaredDirs.add(parts.slice(0,i).join('/'));}
 function walk(dir,base=''){for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
   const n=base?base+'/'+ent.name:ent.name,p=path.join(dir,ent.name);
   if(n===ledger){ordinary(p);continue;}
   need(!/^(?:SillyTavern|ST)(?:\/|$)/i.test(n),'A native input cannot be derived by filtering a package that contains ST');
   if(ent.isDirectory()){ordinary(p,true);need(declaredDirs.has(n),'Native input contains an unlisted directory: '+n);walk(p,n);continue;}
   ordinary(p);need(Object.hasOwn(d.files,n)&&hex(d.files[n])&&!seen.has(n.toLowerCase()),'Native input has an extra or ambiguous file: '+n);
   need(n!=='extensions/courtyard-workspace/index.js'&&selectManaged(n),'Native program contains an unapproved legacy, private or out-of-scope resource: '+n);seen.add(n.toLowerCase());
 }}
 walk(from);
 reconcileNativeSources(from,d.files);
 for(const n of ['Frost Courtyard.exe','node/node.exe',...nativeProgramEntries])need(Object.hasOwn(d.files,n),'Native runtime input absent: '+n);
 need(seen.size===entries.length&&entries.every(n=>seen.has(n.toLowerCase())),'Native input is incomplete');
}
export function projectCore(input,expected,out=null,{desktopTopology='st-compat'}={}){
 const from=path.resolve(input);ordinary(from,true);need(hex(expected)&&within(cache,from)&&!fs.existsSync(path.join(from,'frost-layout-v1')),'Use an independently identified, sealed QA package beneath Cache; never the production App');
 const d=readJson(path.join(from,ledger));need(d.schema===1&&['QA','SignedRelease'].includes(d.channel)&&digest(d.files)===expected&&d.digest===expected,'Outer package manifest differs from independent reference');
 need(['st-compat','native-no-st'].includes(desktopTopology),'Unknown projection topology');const native=desktopTopology==='native-no-st';if(native)verifyNativeOuter(from,d);
 if(out){out=path.resolve(out);need(within(cache,out)&&!within(from,out)&&!within(out,from)&&!fs.existsSync(out),'Use a brand new QA work/output area outside the package');ordinary(path.dirname(out),true);fs.mkdirSync(out);}
 const files={},counts={};let omitted=0,bytes=0;for(const [n,h] of Object.entries(d.files)){const c=selectManaged(n);if(!c){omitted++;continue;}const src=path.join(from,n);ordinary(src);const row={sha256:h,bytes:fs.statSync(src).size};const b=takeApproved(src,row);if(out){const f=path.join(out,n);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,b,{flag:'wx'});need(hfile(f)===h,'Projected bytes changed');}files[n]=h;bytes+=b.length;counts[c]=(counts[c]||0)+1;}
 if(!native)for(const n of ['Frost Courtyard.exe','node/node.exe','SillyTavern/server.js','SillyTavern/src/frost-managed-settings.js','SillyTavern/src/managed-runtime.js','SillyTavern/default/config.yaml','tavern-kit/qq/server.mjs','extensions/courtyard-workspace/manifest.json'])need(files[n],'Projected core incomplete: '+n);
 const accepted=digest(files),book={schema:1,channel:'QA',scope:'managed-core-candidate-only',...(native?{desktopTopology}:{}),origin:expected,files,digest:accepted};if(native)need(omitted===0&&accepted===expected,'Native freeze lost part of its approved positive graph');if(out){writeJson(path.join(out,ledger),book);if(!native)coldST(out,true);}
 return {desktopTopology,parentDigest:expected,distributionDigest:accepted,files:Object.keys(files).length,bytes,excluded:omitted,counts,inventoryWritten:!!out,productionApproved:false,realDataRead:false,optionalEnginesAdded:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){try{console.log(JSON.stringify(projectCore(process.argv[2],process.argv[3],process.argv[4],{desktopTopology:process.argv.includes('--native-no-st')?'native-no-st':'st-compat'}),null,2));}catch(e){console.error(e.message);process.exitCode=1;}}
