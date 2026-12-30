// Read-only: a nearby working-tree test may only be attributed to a frozen QA build if its
// actual shipped source files and its recorded tests agree. Host and dependency checks are separate.
import {analyzeProjectDependencies} from '../tavern-kit/release-manifest.mjs';
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {fileURLToPath} from 'node:url';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function regular(root,relative){
 if(!relative||relative.includes('\\')||relative.includes(':')||relative.startsWith('/')||relative.split('/').some(x=>!x||x==='.'||x==='..')||
 /(^|\/)(node_modules|Data|Library|Models|credentials|browser-profile|store|logs)(\/|$)/i.test(relative)||/tavern-kit\/qq\/backend\.json/i.test(relative))throw Error('Unexpected non-code path: '+relative);
 const file=path.join(root,...relative.split('/'));
 if(!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())return null;
 const actual=fs.realpathSync.native(file);if(actual.toLowerCase()!==file.toLowerCase())throw Error('Non-physical source path: '+relative);
 return sha(fs.readFileSync(file));
}
export function compare(source,qa){
 source=fs.realpathSync.native(source);qa=fs.realpathSync.native(qa);const app=path.join(qa,'App'), read=p=>JSON.parse(fs.readFileSync(path.join(qa,p),'utf8'));
 const receipt=read('qa-candidate.json'), packaged=read('frozen-program.json'), m=read('App/docs/RELEASE_MANIFEST.json');
 if(sha(fs.readFileSync(path.join(qa,'frozen-program.json')))!==receipt.index||receipt.releaseEligible!==false)throw Error('Unexpected QA receipt');
 const rows=new Map([...m.runtimeRequired,...m.testFiles,...m.buildTools].map(x=>[x.path,x.sha256]));
 for(const [p,h] of Object.entries(packaged)){
  if(/^SillyTavern\/(public|src)\/.+\.(js|mjs|css|html)$/.test(p)&&!p.includes('/lib/'))rows.set(p,h);
  if(/^desktop-app\/src-tauri\/(src\/.*\.rs|app\.manifest|build\.rs|Cargo\.(lock|toml)|tauri\.conf\.json)$/.test(p))rows.set(p,h);
 }
 const graph=analyzeProjectDependencies(source,{includeWorkflowHashes:false});
 const newlyRequired=graph.runtimeEntries.map(r=>r.path).filter(k=>!rows.has(k));
 const removed=m.runtimeRequired.map(r=>r.path).filter(k=>!graph.runtimeEntries.some(r=>r.path===k));
 const missing=[],different=[],badFrozen=[];
 for(const [p,expected]of rows){const local=regular(source,p);if(!local)missing.push(p);else if(local!==expected)different.push(p);if(regular(app,p)!==expected)badFrozen.push(p);}
 return {candidate:receipt.id,programDigest:receipt.index,rows:rows.size,missing,different,badFrozen,newlyRequired,removed,sourceAndCandidateAgree:!missing.length&&!different.length&&!badFrozen.length&&!newlyRequired.length&&!removed.length,limits:'Not a dependency-trust, compiler, full desktop or production acceptance.'};
}
if(import.meta.main){const source=fileURLToPath(new URL('../',import.meta.url)), id=process.argv[2];if(!/^[A-Za-z0-9_-]+$/.test(id||''))throw Error('Expected synthetic QA candidate id');const r=compare(source,path.resolve(source,'../Cache/S0-QA',id));console.log(JSON.stringify(r,null,2));if(!r.sourceAndCandidateAgree)process.exitCode=2;}