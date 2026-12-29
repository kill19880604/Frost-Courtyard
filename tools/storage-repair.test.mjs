import test from 'node:test';import {removeFixture} from './cleanup-fixture.mjs';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {fileURLToPath} from 'node:url';import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
const home=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),ops=path.join(home,'deployment/Operations');
const contract=JSON.parse(fs.readFileSync(path.join(ops,'layout-v1.contract.json'),'utf8').replace(/^\uFEFF/,''));
const put=(p,value)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,value)};
const sha=t=>createHash('sha256').update(t).digest('hex');
test('cache removal and single-engine replacement preserve data/weights using actual repair command', {skip:process.platform!=='win32',timeout:60000},t=>{
 const r=fs.mkdtempSync(path.join(os.tmpdir(),'frost-layout-synthetic-'));t.after(()=>removeFixture(r));
 fs.cpSync(ops,path.join(r,'Docs/Operations'),{recursive:true});fs.mkdirSync(path.join(r,'Source/tools'),{recursive:true});fs.mkdirSync(path.join(r,'Source/.git'));
 fs.copyFileSync(path.join(home,'tools/prepare-dev-layout.ps1'),path.join(r,'Source/tools/prepare-dev-layout.ps1'));
 for(const dest of Object.values(contract.directories)){if(!dest.startsWith('Cache/'))fs.mkdirSync(path.join(r,dest),{recursive:true})}
 for(const dest of Object.values(contract.files))put(path.join(r,dest),'synthetic settings');
 const node=path.join(r,contract.directories['App/node'],'node.exe');fs.copyFileSync(process.execPath,node,fs.constants.COPYFILE_EXCL); // Independent test binary; never hard-link a protected system or live runtime.
 for(const seed of ['Runtime/Dependencies/Web/node_modules','Runtime/Dependencies/Bridge/node_modules','Data/Settings/Bridge/k2-editorial'])put(path.join(r,seed,'fixture.txt'),'seed');
 const app=path.join(r,'App');put(path.join(app,'frost-layout-v1'),'1');put(path.join(app,'Frost Courtyard.exe'),'synthetic-only');put(path.join(app,'module.txt'),'module');
 put(path.join(app,'docs/RELEASE_MANIFEST.json'),JSON.stringify({runtimeRequired:[{path:'module.txt',sha256:sha('module')}],desktop:{executable:{path:'Frost Courtyard.exe',sha256:sha('synthetic-only')}}}));
 const repair=()=>execFileSync('pwsh.exe',['-NoProfile','-File',path.join(r,'Docs/Operations/repair-layout.ps1')],{windowsHide:true,encoding:'utf8'});
 assert.match(repair(),/195|code: 2/);const pv=path.join(r,'Data/Settings/WebView2/retained.txt');put(pv,'retained after cache rebuild');
 // Remove the synthetic compatibility junction itself, never recurse into its target.
 fs.rmdirSync(path.join(r,'Cache/webview2'));fs.rmSync(path.join(r,'Cache'),{recursive:true});assert.equal(fs.readFileSync(pv,'utf8'),'retained after cache rebuild');repair();
 assert.equal(fs.readFileSync(path.join(app,'cache/webview2/retained.txt'),'utf8'),'retained after cache rebuild');
 assert.equal(fs.readFileSync(path.join(r,'Source/SillyTavern/node_modules/fixture.txt'),'utf8'),'seed');
 const engine=path.join(r,'Engines/ComfyUI');put(path.join(r,'Models/Image/fixture.bin'),'immutable weights');fs.renameSync(engine,path.join(r,'Engines/private-test-backup'));fs.mkdirSync(engine);
 assert.throws(()=>fs.readFileSync(path.join(app,'ComfyUI_windows_portable/ComfyUI/models/fixture.bin')));
 repair();assert.equal(fs.readFileSync(path.join(app,'ComfyUI_windows_portable/ComfyUI/models/fixture.bin'),'utf8'),'immutable weights');
});
