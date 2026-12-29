import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import {execFileSync} from 'node:child_process';
import {preparePublicTree} from './recovery-public-tree.mjs';import {audit} from './recovery-public-eligibility.mjs';
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'frost-public-synthetic-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const git=process.platform==='win32'?path.join(process.env.ProgramFiles,'Git/cmd/git.exe'):'/usr/bin/git';const work=path.join(dir,'public'),bare=path.join(dir,'public.git'),snapshot=path.join(dir,'snapshot');fs.mkdirSync(work);fs.mkdirSync(snapshot);
 const run=(args,o={})=>execFileSync(git,args,{cwd:work,windowsHide:true,stdio:['pipe','pipe','pipe'],...o}).toString().trim();
 run(['init','-b','main']);fs.writeFileSync(path.join(work,'README.md'),'public sentinel\n');run(['add','README.md']);
 run(['-c','core.hooksPath='+os.devNull,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-m','synthetic public head']);const base=run(['rev-parse','HEAD']);
 run(['clone','--bare','--no-local',work,bare]);const files={};for(const [p,c] of [['new.mjs','export const version=2;'],['example.md','test@example.invalid']]){fs.writeFileSync(path.join(snapshot,p),c);files[p]=sha(c);}
 const sourceDigest=sha(JSON.stringify(files));fs.writeFileSync(path.join(snapshot,'.frost-source.json'),JSON.stringify({schema:1,files,sourceDigest}));
 const c=audit(snapshot,bare,base,git),review={schema:1,publicBase:base,sourceDigest,reviewedFiles:c.checks,decisions:c.issues.map(x=>({path:x.p,sha256:x.sha256,reasons:x.reasons,decision:'approved-for-public',basis:'synthetic email in reserved example domain'}))};
 return{snapshot,bare,base,git,review,run};
}
test('fully reviewed files produce a verifiable new Git tree; never change refs, carry private .git or delete unrelated public files',t=>{
 const s=setup(t),refs=()=>s.run(['--git-dir='+s.bare,'show-ref']);const before=refs(),r=preparePublicTree(s);assert.equal(r.verifiedFiles,2);assert.equal(r.remoteChanged,false);assert.equal(refs(),before);
 assert.equal(s.run(['--git-dir='+s.bare,'show',r.tree+':README.md']),'public sentinel');assert.equal(s.run(['--git-dir='+s.bare,'show',r.tree+':new.mjs']),'export const version=2;');assert.throws(()=>s.run(['--git-dir='+s.bare,'cat-file','-e',r.tree+':.frost-source.json']));
});
test('skip flag, stale SHA, duplicate decision or changing the source blocks before creating a public tree',t=>{
 const s=setup(t);for(const changes of [{reviewedFiles:1},{decisions:[]},{decisions:s.review.decisions.concat(s.review.decisions)},{decisions:s.review.decisions.map(x=>({...x,sha256:'0'.repeat(64)}))}])assert.throws(()=>preparePublicTree({...s,review:{...s.review,...changes}}));
 fs.writeFileSync(path.join(s.snapshot,'new.mjs'),'altered after audit');assert.throws(()=>preparePublicTree(s));
});
