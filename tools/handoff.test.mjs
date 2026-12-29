import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { handoff } from './handoff.mjs';

function setup(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'frost-handoff-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'000001.json'),JSON.stringify({revision:1,task:'sample',state:'待认领'}));
 return dir;
}
test('claim, release, submit, review and plan',t=>{
 const dir=setup(t);
 const run=(action,who,n)=>handoff(dir,[action,who,String(n),'evidence']);
 run('claim','A',1);
 assert.throws(()=>run('claim','B',2));
 assert.throws(()=>run('submit','B',2));
 run('update','A',2);
 run('release','A',3);
 run('claim','B',4);
 run('submit','B',5);
 assert.throws(()=>run('accept','b',6));
 run('return','A',6);
 run('claim','B',7);
 run('submit','B',8);
 run('accept','A',9);
 run('plan','A',10);
 assert.equal(handoff(dir,[]).state,'待认领');
 assert.equal(handoff(dir,['history']).length,11);
});
test('only one writer publishes a revision',async t=>{
 const dir=setup(t);
 const moduleUrl=new URL('./handoff.mjs',import.meta.url).href;
 const results=await Promise.all(['A','B','C','D'].map(name=>new Promise((resolve,reject)=>{
   const p=spawn(process.execPath,['--input-type=module','-e',`import {handoff} from '${moduleUrl}';try{handoff(${JSON.stringify(dir)},['claim','${name}','1','test']);}catch{process.exitCode=1}`],{windowsHide:true});
   p.on('error',reject);p.on('exit',resolve);
 })));
 assert.equal(results.filter(x=>x===0).length,1);
 assert.equal(handoff(dir,[]).revision,2);
});

test('explicit reassignment records both owners and rejects stale or anonymous takeovers', t=>{
 const dir=setup(t); handoff(dir,['claim','original','1','work']);
 for(const args of [['takeover','next','1','original','user requested'],['takeover','next','2','other','reason'],['takeover','next','2','original']]){
  assert.throws(()=>handoff(dir,args));
 }
 const next=handoff(dir,['takeover','next','2','original','user redirected']);
 assert.equal(next.owner,'next'); assert.match(next.note,/original/);
 assert.throws(()=>handoff(dir,['update','original','3','work']));
 assert.equal(handoff(dir,['history'])[1].owner,'original');
});
