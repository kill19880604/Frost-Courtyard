// Freeze an unpublished developer candidate from Source; never creates a production release slot or links to Data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const source=fileURLToPath(new URL('../',import.meta.url)), root=path.resolve(source,'..');
const id=process.argv[2] || '', host=path.resolve(process.argv[3] || '');
assert.match(id,/^[A-Za-z0-9_-]{1,80}$/);
const qaParent=path.join(root,'Cache','S0-QA'),qa=path.join(qaParent,id),app=path.join(qa,'App');
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const physical=p=>assert.equal(fs.realpathSync.native(p).toLowerCase(),path.resolve(p).toLowerCase());
const ordinary=p=>{assert.ok(fs.lstatSync(p).isFile());physical(p)};
physical(qaParent);ordinary(host);
assert.ok(host.toLowerCase().startsWith(path.join(root,'Cache').toLowerCase()+path.sep) || host.toLowerCase()===path.join(source,'Frost Courtyard.exe').toLowerCase());
fs.mkdirSync(qa);
const node=path.join(root,'App','node','node.exe'), runtimeHash=sha(node);
const run=(p,args=[])=>execFileSync(node,[p,...args],{cwd:source,windowsHide:true,stdio:'inherit'});
run(path.join(source,'tavern-kit/stage-release.mjs'),[app,'--host='+host]);
// ST tracks two harmless placeholder areas. Move only those expected seed sets inside QA (not from Source or App).
const seedRows={}; const m=JSON.parse(fs.readFileSync(path.join(app,'docs/RELEASE_MANIFEST.json'),'utf8'));
for(const folder of ['data','backups']){
  const v=path.join(app,'SillyTavern',folder); if(!fs.existsSync(v))continue;
  physical(v);
  function verifySeed(d){for(const entry of fs.readdirSync(d,{withFileTypes:true})){
    const p=path.join(d,entry.name),rel=path.relative(app,p).split(path.sep).join('/');
    if(entry.isDirectory()){physical(p);verifySeed(p);continue;} ordinary(p);
    assert.ok(['SillyTavern/data/.gitkeep','SillyTavern/backups/!README.md','SillyTavern/data/default-user/user/workflows/anima-preview.json','SillyTavern/data/default-user/user/workflows/anima-quality.json'].includes(rel),'Unrecognized QA seed');
    const sum=sha(p); if(rel.includes('/workflows/'))assert.equal(sum,m.workflowTemplates.find(row=>row.path===rel)?.sha256,rel);seedRows[rel]=sum;
  }}
  verifySeed(v);fs.renameSync(v,path.join(qa,'seed-'+folder));
}
for(const [pkg,kind] of [['SillyTavern','Web'],['tavern-kit','Bridge']]){
  const deps=path.join(root,'Cache','DevelopmentDependencies',kind,'node_modules');physical(deps);
  fs.symlinkSync(deps,path.join(app,pkg,'node_modules'),'junction');
}
fs.mkdirSync(path.join(app,'node'));fs.copyFileSync(node,path.join(app,'node/node.exe'),fs.constants.COPYFILE_EXCL);
fs.copyFileSync(path.join(app,'SillyTavern/default/config.yaml'),path.join(app,'SillyTavern/config.yaml'),fs.constants.COPYFILE_EXCL);
run(path.join(app,'tavern-kit/build-st-assets.mjs'));
const exclusions=new Set(['SillyTavern/node_modules','tavern-kit/node_modules']);
const rows={};
function walk(d){
 for(const e of fs.readdirSync(d,{withFileTypes:true})){
  const p=path.join(d,e.name), rel=path.relative(app,p).split(path.sep).join('/');
  if(exclusions.has(rel))continue;
  if(e.isDirectory()){physical(p);walk(p)}else{ordinary(p);rows[rel]=sha(p)}
 }
}
walk(app);
for(const row of [...m.runtimeRequired,...m.testFiles,...m.workflowTemplates,m.desktop.executable])assert.equal(rows[row.path]||seedRows[row.path],row.sha256,row.path);
for(const forbid of ['tavern-kit/qq/backend.json','tavern-kit/data/','tavern-kit/qq/store/','SillyTavern/data/']){
 assert.ok(!Object.keys(rows).some(k=>k===forbid || k.startsWith(forbid)),'Private path in QA candidate');
}
const hash=rows['Frost Courtyard.exe'];assert.equal(hash,sha(host));assert.equal(rows['node/node.exe'],runtimeHash);
fs.writeFileSync(path.join(qa,'frozen-program.json'),JSON.stringify(rows,null,2),{flag:'wx'});
const index=sha(path.join(qa,'frozen-program.json'));
const receipt={id,host:hash,index,verified:{packaged:Object.keys(rows).length,code:m.runtimeRequired.length+1},nodeSHA256:runtimeHash,isolated:true,releaseEligible:false};
fs.writeFileSync(path.join(qa,'qa-candidate.json'),JSON.stringify(receipt,null,2),{flag:'wx'});
console.log(JSON.stringify(receipt));
