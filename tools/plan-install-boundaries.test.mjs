import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {planBoundaries} from './plan-install-boundaries.mjs';
const original=JSON.parse(fs.readFileSync(new URL('../deployment/Operations/layout-v1.contract.json',import.meta.url),'utf8'));
test('real S0: 56 directory + 5 file aliases classified without opening their targets',()=>{
 const r=planBoundaries(original);assert.equal(r.allMappingsReviewed,true);assert.equal(r.rows.filter(x=>x.kind==='directories').length,56);assert.equal(r.rows.filter(x=>x.kind==='files').length,5);assert.equal(r.trustEstablished,false);assert.equal(r.authorizedToInstall,false);
 assert.equal(r.tally['packaged-extension'],2);assert.equal(r.tally['safe-model-loader'],4);assert.equal(r.tally['verified-runtime'],10);
});
test('new aliases, retargeted package dependencies, removed settings fail closed',()=>{
 const c=structuredClone(original);c.directories['App/custom-plugins']='Data/Private/custom-plugins';c.directories['App/node']='Data/Runtime';delete c.files['App/SillyTavern/config.yaml'];
 const r=planBoundaries(c);assert.equal(r.allMappingsReviewed,false);assert.deepEqual(new Set(r.drift.map(x=>x.state)),new Set(['unreviewed-alias','remapped-target','missing-declared-alias']));assert.equal(r.rows.find(x=>x.alias==='App/node').role,null);
});
test('future schemas and missing dictionaries are not silently treated as trusted',()=>{
 assert.throws(()=>planBoundaries({...original,version:2}),/Unsupported/);assert.throws(()=>planBoundaries({...original,files:null}),/Missing/);assert.equal(planBoundaries(original).policy['safe-model-loader'].includes('nonexecuting'),true);
});