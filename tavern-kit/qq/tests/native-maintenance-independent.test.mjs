// Independent disposable fixtures only: confirmations bind physical cache
// candidates and live Web/QQ references, never the user's storage.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createGlobalCleanup} from '../../workspace/cleanup.mjs';import {createFixture} from './native-workspace-fixture.mjs';
function setup(t){
 const f=createFixture({write:true});t.after(()=>f.cleanup());const p=(...n)=>path.join(f.storage,...n);
 const paths={managed:true,desktopTopology:'native-no-st',storageRoot:f.storage,dataDir:p('Data','Settings','Bridge'),logsDir:p('Logs'),drawingOutputDir:p('Library','Images','ComfyUI'),qqStoreDir:p('Data','QQ','Store'),qqRuntimeDataDir:p('Data','QQ','Runtime','default-user'),customDataDir:null};
 const cache=p('Cache','ComfyUI','Managed','temp');for(const d of [cache,paths.logsDir,paths.qqStoreDir])fs.mkdirSync(d,{recursive:true});
 const svc=createGlobalCleanup({root:f.program,source:f.web,resolvedPaths:paths,getProtected:()=>({})});
 const old=new Date(Date.now()-20*86400000);const write=(name,bytes)=>{const x=path.join(cache,name);fs.writeFileSync(x,bytes);fs.utimesSync(x,old,old);return x;};
 return {f,paths,cache,svc,write,old};
}
test('old cleanup confirmation cannot delete a file replaced after scan with identical length and restored timestamp',async t=>{
 const {svc,write,cache,old}=setup(t);const candidate=write('independent-replaced.png','ORIGINAL-A');
 const original=fs.statSync(candidate,{bigint:true});const found=(await svc.scan()).files.find(x=>x.name==='independent-replaced.png');assert.ok(found);
 const next=path.join(cache,'independent-stage-not-listed.bin');fs.writeFileSync(next,'REPLACED-B');fs.utimesSync(next,old,old);fs.renameSync(next,candidate);
 const changed=fs.statSync(candidate,{bigint:true});assert.notEqual(changed.ino,original.ino);assert.equal(changed.size,original.size);assert.equal(changed.mtimeNs,original.mtimeNs);
 const result=await svc.remove([found.id]);
 assert.equal(result.removed,0,'stale confirmation removed replacement physical file');
 assert.equal(fs.readFileSync(candidate,'utf8'),'REPLACED-B');
 const fresh=(await svc.scan()).files.find(x=>x.name==='independent-replaced.png');
 assert.ok(fresh);assert.notEqual(fresh.id,found.id);assert.equal(fresh.bytes,found.bytes);assert.equal(fresh.modified,found.modified);
 assert.equal(Object.hasOwn(fresh,'stamp'),false,'raw physical identity must remain private');
 const freshResult=await svc.remove([fresh.id]);assert.equal(freshResult.removed,1);assert.equal(fs.existsSync(candidate),false);
});
test('new Web and QQ reference created after scan protects the physical cache candidate; hardlinks never listed',async t=>{
 const {f,paths,svc,write,cache}=setup(t);const web=write('late-web.png','late-web'),qq=write('late-qq.png','late-qq'),unrelated=write('still-unused.png','unused'),hard=write('hardlink.png','hardlink');
 fs.linkSync(hard,path.join(cache,'hardlink-copy.png'));
 const initial=(await svc.scan()).files;assert.ok(!initial.some(x=>x.name==='hardlink.png'||x.name==='hardlink-copy.png'));
 const ids=Object.fromEntries(initial.map(x=>[x.name,x.id]));assert.ok(ids['late-web.png']&&ids['late-qq.png']&&ids['still-unused.png']);
 fs.appendFileSync(path.join(f.chats,'actor-a','原历史.jsonl'),JSON.stringify({mes:'late-web.png'})+String.fromCharCode(10));
 fs.writeFileSync(path.join(paths.qqStoreDir,'100001-'+'b'.repeat(20)+'.json'),JSON.stringify([{role:'assistant',text:'late-qq.png'}]));
 const result=await svc.remove([ids['late-web.png'],ids['late-qq.png'],ids['still-unused.png']]);
 assert.equal(result.removed,1);assert.ok(fs.existsSync(web)&&fs.existsSync(qq)&&!fs.existsSync(unrelated)&&fs.existsSync(hard));
});
