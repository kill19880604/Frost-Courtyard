import test from 'node:test';import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
// Registered in tavern-kit verify. The probe creates and removes its own marked temporary
// account, calls the normal registered handlers locally, and permits no external fetch.
test('whole-card rename: cannot adopt another retained directory or existing card; legacy delete remains opt-in',()=>{
 const script=fileURLToPath(new URL('../../../tools/qa-actor-lifecycle-compat.mjs',import.meta.url));
 const result=JSON.parse(execFileSync(process.execPath,[script],{encoding:'utf8',timeout:20000,windowsHide:true}));
 assert.deepEqual(result.cases.reusedName,{status:409,oldCardVisible:true,originalRecordsStillOnDisk:true,priorRecordsIntact:true});
 assert.match(result.cases.rename,/exact JSONL unchanged/);assert.equal(result.cases.keep.chatDirectoryKept,true);assert.equal(result.cases.drop.chatDirectoryKept,false);
 assert.match(result.cases.existingCard,/409/);
});