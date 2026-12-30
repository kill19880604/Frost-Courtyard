import {test} from 'node:test';
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {readGroupSnapshot,groupDeletePreview,mutateGroupFiles,editGroupSnapshot} from '../../core/group-sessions.mjs';
import {revisionOf} from '../../core/session-repository.mjs';
const ids=['groups','groupChats','backups'];
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'fc-legacy-face-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));let d=Object.fromEntries(ids.map(k=>[k,path.join(root,k)]));for(const v of Object.values(d))fs.mkdirSync(v);return d;}
const data=Buffer.from('{"chat_metadata":{"vendor":3}}\r\n{"name":"F","mes":"legacy"}\r\n');
function put(d,g,name=String(g.id)){const f=path.join(d.groups,name+'.json'),bytes=Buffer.from('\uFEFF'+JSON.stringify(g,null,2)+'\r\n');fs.writeFileSync(f,bytes);return {f,bytes};}
test('numeric legacy group and chat IDs: no rewrite on read, byte-exact prior index retained when authorized rename commits', t=>{
 const d=fixture(t),{f,bytes}=put(d,{id:71,chat_id:810,chats:[810,811],members:['Alice.png'],vendor:{x:71}});
 for(const id of ['810','811'])fs.writeFileSync(path.join(d.groupChats,id+'.jsonl'),data);
 const g=readGroupSnapshot(d,'71');assert.equal(g.group.id,'71');assert.equal(g.revision,revisionOf(bytes));assert.deepEqual(g.group.chats,['810','811']);assert.equal(g.group.chat_id,'810');
 assert.deepEqual(groupDeletePreview(d,'71').chats,{'810':revisionOf(data),'811':revisionOf(data)});assert.deepEqual(fs.readFileSync(f),bytes);assert.deepEqual(fs.readdirSync(d.backups),[]);
 const other=put(d,{id:82,chats:[811],chat_id:811,members:[]});
 const op={id:'71',groupRevision:g.revision,oldId:'811',newId:'named',revision:revisionOf(data)};
 assert.throws(()=>mutateGroupFiles(d,op),{code:'GROUP_SHARED_CHAT'});assert.deepEqual(fs.readFileSync(f),bytes);fs.unlinkSync(other.f);
 const out=mutateGroupFiles(d,op);assert.equal(out.group.vendor.x,71);assert.deepEqual(out.group.chats,['810','named']);assert.deepEqual(fs.readFileSync(path.join(d.groupChats,'named.jsonl')),data);
 const originals=fs.readdirSync(path.join(d.backups,'frost-group-legacy'));assert.equal(originals.length,1);assert.deepEqual(fs.readFileSync(path.join(d.backups,'frost-group-legacy',originals[0])),bytes);
});
test('old single-history group without chats: stable non-writing view, known ownership, no upgrade without an available old-index archive',t=>{
 const d=fixture(t),{f,bytes}=put(d,{id:72,members:['Alice'],vendor:'preserved'});fs.writeFileSync(path.join(d.groupChats,'72.jsonl'),data);
 const {group,revision}=readGroupSnapshot(d,'72');assert.deepEqual(group.chats,['72']);assert.equal(group.chat_id,'72');assert.deepEqual(group.members,['Alice']);assert.deepEqual(fs.readFileSync(f),bytes);
 const archive=path.join(d.backups,'frost-group-legacy');fs.writeFileSync(archive,'unavailable');
 assert.throws(()=>editGroupSnapshot(d,{...group,frostRevision:revision,name:'New'}));assert.deepEqual(fs.readFileSync(f),bytes);assert.deepEqual(fs.readFileSync(path.join(d.groupChats,'72.jsonl')),data);
 fs.unlinkSync(archive);assert.equal(editGroupSnapshot(d,{...group,frostRevision:revision,name:'New'}).group.vendor,'preserved');
});
test('ambiguous legacy scalar or duplicate converted history names do not authorize any migration',t=>{
 const d=fixture(t);
 for(const [id,attrs] of [['75',{chats:[10,'10'],chat_id:10}],['76',{chats:[{}],chat_id:'x'}],['77',{chats:12}],['78',{chats:['x'],chat_id:'unrelated'}]]){
   const {f,bytes}=put(d,{id:Number(id),members:[],...attrs});
   assert.throws(()=>readGroupSnapshot(d,id),{code:'GROUP_RECOVERY_REQUIRED'});assert.deepEqual(fs.readFileSync(f),bytes);
 }
 assert.deepEqual(fs.readdirSync(d.backups),[]);
});