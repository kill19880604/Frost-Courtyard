import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {analyzeProjectDependencies} from '../tavern-kit/release-manifest.mjs';import {removeFixture} from './cleanup-fixture.mjs';
test('even a detached frozen adapter is shipped with its license and notice; missing attribution is an actionable manifest failure',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'frost-adapter-license-'));t.after(()=>removeFixture(dir));const code=path.join(dir,'tavern-kit/adapters/frozen-vision-1_19');fs.mkdirSync(code,{recursive:true});
 for(const [p,v] of [['vision-input.mjs','export const fixture=true;'],['LICENSE','Synthetic public fixture license']])fs.writeFileSync(path.join(code,p),v);
 let g=analyzeProjectDependencies(dir);assert.ok(g.missingDependencies.some(e=>e.resolved.endsWith('frozen-vision-1_19/NOTICE.md')));fs.writeFileSync(path.join(code,'NOTICE.md'),'Synthetic fixture notice');
 g=analyzeProjectDependencies(dir);assert.deepEqual(g.runtimeEntries.filter(v=>v.category==='third-party-license').map(v=>v.path.split('/').pop()).sort(),['LICENSE','NOTICE.md']);});
