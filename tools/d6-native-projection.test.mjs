import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {execFileSync} from 'node:child_process';import {fileURLToPath,pathToFileURL} from 'node:url';
import {selectManaged} from '../deployment/Programs-B/project.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),script=path.join(root,'tools/d6-native-projection.mjs');
const run=(entry,args=[],options={})=>execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','--experimental-vm-modules',...entry,...args],{windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe'],...options});
const fn=pathToFileURL(script).href;
const plan=src=>JSON.parse(run(['--input-type=module','-e','const m=await import('+JSON.stringify(fn)+');console.log(JSON.stringify(m.planNative(process.argv[1])));'],[src]));
const stage=(src,dst)=>run(['--input-type=module','-e','const m=await import('+JSON.stringify(fn)+');console.log(m.stageNative(process.argv[1],process.argv[2]).sourceDigest);'],[src,dst]).trim();
function fresh(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'frost-native-closure-test-'));t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));return dir;}
test('the whole first-party/native closure can be reconstructed twice without even an ST source directory; actual B path contract agrees',t=>{
 const d=fresh(t),f=path.join(d,'frozen-only'),p=plan(root);fs.mkdirSync(f);for(const rel of Object.keys(p.files)){const to=path.join(f,rel);fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(path.join(root,rel),to);}
 assert.equal(fs.existsSync(path.join(f,'SillyTavern')),false);assert.equal(fs.existsSync(path.join(f,'tavern-kit/voice/profile.json')),false);
 const a=path.join(d,'a'),b=path.join(d,'b');assert.equal(stage(f,a),p.sourceDigest);assert.equal(stage(f,b),p.sourceDigest);
 for(const n of Object.keys(p.files)){const rel=n.replace(/^deployment\/release-inputs\/seeds\//,'tavern-kit/drawing/seeds/');assert.equal(fs.readFileSync(path.join(a,rel)).equals(fs.readFileSync(path.join(b,rel))),true);assert.ok(selectManaged(rel),rel);}
 assert.deepEqual(p.directImports,['@modelcontextprotocol/node','@modelcontextprotocol/server','cheerio','image-size','pngjs','tiktoken','ws','zod']);
 assert.ok(Object.keys(p.servedRoutes).includes('/native/settings-panel.js'));assert.ok(fs.existsSync(path.join(a,'tavern-kit/native-workspace/source-inventory.json')));assert.ok(fs.existsSync(path.join(a,'tavern-kit/config/managed-engine-launch.mjs')));assert.ok(fs.existsSync(path.join(a,'tavern-kit/voice/managed_voice_entry.py')));assert.ok(fs.existsSync(path.join(a,'tavern-kit/voice/managed_voice_backend.py')));assert.ok(fs.existsSync(path.join(a,'tavern-kit/drawing/managed_comfy_entry.py')));assert.equal(fs.existsSync(path.join(a,'tavern-kit/voice/profile.json')),false);
 for(const n of ['liquid-controls.js','provider-emblem.js','emblem-motion.js','emblem-optics.webp','vendor/liquid-glass.js','vendor/LICENSE-LIQUID-GLASS.txt'])assert.ok(fs.existsSync(path.join(a,'extensions/courtyard-workspace',n)),n);
 for(const n of ['LICENSE','NOTICE.md'])assert.ok(fs.existsSync(path.join(a,'tavern-kit/adapters/frozen-prompt-relative-1_19',n)),n);
 assert.ok(p.servedRoutes['/native/native-material.js']);assert.ok(p.servedRoutes['/native/emblem-optics.webp']);assert.equal(fs.existsSync(path.join(a,'extensions/courtyard-workspace/index.js')),false);
 assert.throws(()=>stage(f,a));
 // Real static syntax parser must reject an import to another tree even if the file happens to exist on the host.
 const x=path.join(f,'tavern-kit/native-workspace/server.mjs');fs.appendFileSync(x,"\nimport '../../SillyTavern/package.json' with {type:'json'};\n");assert.throws(()=>plan(f),/forbidden/);
});
