import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createWorkspaceService} from '../../workspace/service.mjs';
import {createGlobalCleanup} from '../../workspace/cleanup.mjs';
import {inspectMediaRetention,requireMediaUnretained} from '../../workspace/media-retention.mjs';
import {discardArtifacts} from '../../agent/cleanup.mjs';
const guid='b92390e6-bd4d-4845-8649-5326ea790e3a';
const chat=(url)=>'{}\n'+JSON.stringify({mes:'synthetic',extra:{media:[{type:'image',url}]}})+'\n';
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'frost-keep-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const web=path.join(root,'web');
  const write=async (dir,name,data)=>{const f=path.join(dir,name);await fs.mkdir(path.dirname(f),{recursive:true});await fs.writeFile(f,data);return f;};
  return {root,web,write};}
test('D5 deleted, conflict and individual/group revision snapshots keep attachments; unreadable history or budget only permits preview',async t=>{
  const {root,web,write}=await fixture(t),name='fixture 1.png',url='/user/images/fixture%201.png';
  const backups=['chat_deleted_1.jsonl','conflict-1.jsonl','frost-history/'+guid+'/group-v1.jsonl'];
  const raw=Buffer.from('prepared fixture bytes');const target=await write(web,'user/images/'+name,raw);
  const svc=createWorkspaceService({root,webData:web,qqData:path.join(root,'qq'),publish(){},json(r,s,v){r.out=v;}});
  t.after(()=>svc.close?.());await svc.store.addMedia({channel:'web',type:'image',url,source:'generated',origin:{chatId:'my-chat'}});
  const erase=()=>svc.handle({method:'POST'},{},new URL('http://local.invalid/api/library/delete'),{id:'web:'+url});
  for(const rel of backups){
    const f=await write(web,'backups/'+rel,chat(url));await assert.rejects(erase(),/备份仍引用/);
    assert.deepEqual(await fs.readFile(target),raw);assert.deepEqual(svc.removedKeys(),[]);assert.ok(svc.store.findMedia('web:'+url));
    await fs.unlink(f);
  }
  const first=await write(web,'chats/actor/my-chat.jsonl',chat(url));
  const second=await write(web,'group chats/other-chat.jsonl',chat(url));
  await assert.rejects(erase(),/仍引用/);await fs.unlink(first);await assert.rejects(erase(),/仍引用/);await fs.unlink(second);
  const broken=await write(web,'backups/conflict-test.jsonl','not JSON');await assert.rejects(erase(),/未能完整核对/);
  const view=await inspectMediaRetention(web,[url],{maxFiles:0});assert.equal(view.complete,false);
  await fs.unlink(broken);await erase();await assert.rejects(fs.stat(target),{code:'ENOENT'});
});
test('D5 global orphan cleanup is preview-only on recovery use, pending or newly appeared reference',async t=>{
  const {root,web,write}=await fixture(t), ref='c'.repeat(64)+'.png',loose='a'.repeat(64)+'.png';
  const f=await write(root,'tavern-kit/data/drawing-references/'+ref,'keep'),ok=await write(root,'tavern-kit/data/drawing-references/'+loose,'spare');
  for(const file of [f,ok])await fs.utimes(file,new Date(0),new Date(0));
  const service=createGlobalCleanup({root,source:web,getProtected:()=>({})});
  const first=(await service.scan()).files;assert.equal(first.length,2);assert.ok(first.every(x=>!x.keepReason));
  await write(web,'backups/frost-history/'+guid+'/revision.jsonl',JSON.stringify({meta:{recipe:{references:[{id:ref}]}}}));
  const result=await service.remove(first.map(x=>x.id));assert.equal(result.removed,1);assert.equal(result.skipped.length,1);
  assert.equal(await fs.readFile(f,'utf8'),'keep');await assert.rejects(fs.stat(ok),{code:'ENOENT'});
  await write(web,'group chats/version.jsonl','unknown');
  const latest=(await service.scan()).files;assert.match(latest[0].keepReason,/仅供预览/);
  assert.equal((await service.remove([latest[0].id])).removed,0);
});
test('D5 interrupted diagnostic/agent cleanup uses the same recovery guard and does not remove a protected index entry',async t=>{
  const {root,write}=await fixture(t);const profile=path.join(root,'SillyTavern/data/default-user');
  const url='/user/files/agent-'+guid+'.wav';await write(profile,url.slice(1),'fixture');await write(profile,'backups/conflict-test.jsonl',chat(url));
  let invoked=0;await assert.rejects(discardArtifacts(root,'web',{removeMediaByIds:()=>invoked++},[{url}]),/备份仍引用/);
  assert.equal(invoked,0);assert.equal(await fs.readFile(path.join(profile,url.slice(1)),'utf8'),'fixture');
  await assert.rejects(requireMediaUnretained(profile,url),/备份仍引用/);
});

