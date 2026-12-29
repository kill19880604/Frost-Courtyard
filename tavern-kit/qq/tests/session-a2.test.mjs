import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { withSessionLock, revisionOf, parseSnapshotBytes } from '../../core/session-repository.mjs';
import { mutateGroupFiles,readGroupSnapshot,groupDeletePreview,editGroupSnapshot,recoverGroupOperation } from '../../core/group-sessions.mjs';
import { createTavernAdapter } from '../../adapters/tavern-adapter.mjs';

const rows=[{chat_metadata:{extension:{opaque:1}}},{name:'S',mes:'A',extra:{media:[{url:'/private/fixture.png'}]}}];
const chatBytes=Buffer.from(rows.map(x=>JSON.stringify(x)).join('\r\n')+'\r\n');
function fixture(t) {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'fc-sessions-a2-'));
    const d=Object.fromEntries(['chats','groupChats','groups','backups'].map(k=>[k,path.join(root,k)]));
    Object.values(d).forEach(s=>fs.mkdirSync(s));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const g={id:'g',name:'fixture',chat_id:'one',chats:['one','two'],x:{future:true}};
    fs.writeFileSync(path.join(d.groups,'g.json'),JSON.stringify(g));
    for(const n of g.chats)fs.writeFileSync(path.join(d.groupChats,n+'.jsonl'),chatBytes);
    return {d,root,g,get:()=>readGroupSnapshot(d,'g'), opts:()=>({id:'g',groupRevision:readGroupSnapshot(d,'g').revision,oldId:'one',revision:revisionOf(chatBytes)})};
}
test('an exited owner is recovered; malformed and live locks are left untouched',t=>{
    const {root}=fixture(t), f=path.join(root,'file'), url=new URL('../../core/session-repository.mjs',import.meta.url).href;
    const c=spawnSync(process.execPath,['--input-type=module','-e','import {withSessionLock} from '+JSON.stringify(url)+';withSessionLock('+JSON.stringify(f)+',()=>{process.exit(27)});'],{windowsHide:true});
    assert.equal(c.status,27);assert.equal(withSessionLock(f,()=>42),42);
    const lock=path.join(root,'.frost-write.lock');fs.mkdirSync(lock);assert.throws(()=>withSessionLock(f,()=>{}),{code:'CHAT_BUSY'});assert.ok(fs.existsSync(lock));
});
test('rename replays a durable intent after process interruption without changing chat bytes',t=>{
    const {d,opts,get}=fixture(t);const opts0=opts();
    assert.throws(()=>mutateGroupFiles(d,{...opts0,newId:'renamed'},at=>{if(at==='after-files')throw Error('interrupted')}),/interrupted/);
    assert.ok(fs.existsSync(path.join(d.groups,'.frost-group-operation')));
    recoverGroupOperation(d);recoverGroupOperation(d);
    assert.deepEqual(get().group,{id:'g',name:'fixture',chat_id:'renamed',chats:['renamed','two'],x:{future:true}});
    assert.deepEqual(fs.readFileSync(path.join(d.groupChats,'renamed.jsonl')),chatBytes);
    assert.throws(()=>mutateGroupFiles(d,{...opts0,newId:'another'}),{code:'GROUP_CHANGED'});
});
test('recovery refuses to overwrite an unexpected file; deletion backs up exact JSONL including media references',t=>{
    const {d,opts,get}=fixture(t);
    assert.throws(()=>mutateGroupFiles(d,opts(),at=>{if(at==='after-files')throw Error('interrupted')}),/interrupted/);
    const f=path.join(d.groupChats,'one.jsonl');fs.writeFileSync(f,'NEW');
    assert.throws(()=>recoverGroupOperation(d),{code:'GROUP_RECOVERY_REQUIRED'});assert.equal(fs.readFileSync(f,'utf8'),'NEW');
    fs.unlinkSync(f);recoverGroupOperation(d);assert.equal(get().group.chat_id,'two');
    const [tx]=fs.readdirSync(path.join(d.backups,'frost-history'));
    assert.deepEqual(fs.readFileSync(path.join(d.backups,'frost-history',tx,'one.jsonl')),chatBytes);
});
test('group deletion checks displayed group and child versions before any removal; group edit is versioned',t=>{
    const {d,get}=fixture(t), before=get(),p=groupDeletePreview(d,'g');
    const f=path.join(d.groupChats,'two.jsonl');fs.appendFileSync(f,'{}');
    assert.throws(()=>mutateGroupFiles(d,{id:'g',groupRevision:p.groupRevision,chatRevisions:p.chats,deleteGroup:true}),{code:'GROUP_CHANGED'});
    assert.deepEqual(get(),before);assert.ok(fs.existsSync(path.join(d.groupChats,'one.jsonl')));
    const updated=editGroupSnapshot(d,{...before.group,frostRevision:before.revision,name:'New'});
    assert.deepEqual(updated.group.x,{future:true});
    assert.throws(()=>editGroupSnapshot(d,{...before.group,frostRevision:before.revision,name:'Stale'}),{code:'GROUP_CHANGED'});
    const p2=groupDeletePreview(d,'g');mutateGroupFiles(d,{id:'g',groupRevision:p2.groupRevision,chatRevisions:p2.chats,deleteGroup:true});
    assert.ok(!fs.existsSync(path.join(d.groups,'g.json')));assert.equal(fs.readdirSync(d.groupChats).length,0);
});
test('shared group chat and unavailable backup keep both owners and file intact',t=>{
    const {d,g,opts,get}=fixture(t);const other=path.join(d.groups,'other.json');fs.writeFileSync(other,JSON.stringify({...g,id:'other'}));
    assert.throws(()=>mutateGroupFiles(d,opts()),{code:'GROUP_SHARED_CHAT'});fs.unlinkSync(other);
    const bad=path.join(d.backups,'frost-history');fs.writeFileSync(bad,'not a directory');
    assert.throws(()=>mutateGroupFiles(d,opts()));assert.deepEqual(fs.readFileSync(path.join(d.groupChats,'one.jsonl')),chatBytes);
    assert.ok(!fs.existsSync(path.join(d.groups,'.frost-group-operation')));
    fs.unlinkSync(bad);recoverGroupOperation(d);assert.ok(get().group.chats.includes('one'));
});
test('adapter append rejects missing / stale versions and replays only identical operation contents',t=>{
    const {d,root}=fixture(t), dir=path.join(d.chats,'A');fs.mkdirSync(dir);const f=path.join(dir,'one.jsonl');fs.writeFileSync(f,chatBytes);
    const a=createTavernAdapter({webDataDir:root}),v=a.readChatHistoryDetailed('A','one.jsonl').revision,p={name:'A',mes:'next',extra:{requestId:'once'}};
    assert.throws(()=>a.appendChatMessage('A','one.jsonl',p),{code:'CHAT_CHANGED'});
    a.appendChatMessage('A','one.jsonl',{...p,expectedRevision:v});
    assert.equal(a.appendChatMessage('A','one.jsonl',{...p,expectedRevision:v}).mes,'next');
    assert.throws(()=>a.appendChatMessage('A','one.jsonl',{...p,mes:'different',expectedRevision:v}),{code:'CHAT_OPERATION_CONFLICT'});
    assert.throws(()=>a.appendChatMessage('A','one.jsonl',{name:'A',mes:'stale',expectedRevision:v}),{code:'CHAT_CHANGED'});
    assert.equal(a.readChatHistoryDetailed('A','one.jsonl').messages.length,2);
});

test('bridge append and native byte reader agree on malformed whitespace, while empty and valid legacy endings remain writable',t=>{
    const {d,root}=fixture(t),folder='Format',base=path.join(d.chats,folder);fs.mkdirSync(base);const a=createTavernAdapter({webDataDir:root});
    const head='{"chat_metadata":{"other":7}}',body='{"name":"F","mes":"old"}';
    for(const [name,bytes,badLine] of [
      ['white',Buffer.from(' \r\n'),1],['only-bom',Buffer.from('\uFEFF'),1],
      ['interior',Buffer.from(head+'\r\n \t\r\n'+body+'\r\n'),2],['bad-utf8',Buffer.from([0xef,0xbf,0xff]),1],
    ]){
      const id=name+'.jsonl',target=path.join(base,id);fs.writeFileSync(target,bytes);
      assert.throws(()=>parseSnapshotBytes(bytes),{code:'CHAT_CORRUPT'});
      assert.throws(()=>a.appendChatMessage(folder,id,{name:'F',mes:'next',expectedRevision:revisionOf(bytes)}),err=>err.code==='CHAT_CORRUPTED'&&err.statusCode===409&&err.corruptedLines?.[0].lineNumber===badLine);
      assert.deepEqual(fs.readFileSync(target),bytes);
    }
    const cases=[['fresh',null],['empty',Buffer.alloc(0)],['crlf',Buffer.from(head+'\r\n'+body+'\r\n')],['without-final-lf',Buffer.from(head+'\n'+body)]];
    for(const [name,bytes] of cases){
      const id=name+'.jsonl',target=path.join(base,id);if(bytes!==null)fs.writeFileSync(target,bytes);
      a.appendChatMessage(folder,id,{name:'F',mes:'next',expectedRevision:bytes===null?'missing':revisionOf(bytes)});
      const {rows}=parseSnapshotBytes(fs.readFileSync(target));assert.equal(rows.at(-1).mes,'next');
      if(bytes?.length){assert.equal(rows[0].chat_metadata.other,7);assert.equal(rows[1].mes,'old');}
    }
});
