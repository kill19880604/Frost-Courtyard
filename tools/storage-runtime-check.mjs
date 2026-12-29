// Isolated acceptance probe for the installed EXE, never a production account.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const [mode,root,candidate] = process.argv.slice(2);
assert.ok(['write','reopen'].includes(mode));const qa=path.resolve(root);
assert.ok(fs.existsSync(path.join(qa,'synthetic-s0.marker')) && process.env.TAVERN_SKIP_EXTERNAL_QQ==='1');
const rt=JSON.parse(fs.readFileSync(path.join(qa,'data/runtime.json'),'utf8'));
for(const k of ['web','bridge','gateway'])assert.ok(rt[k]>=18000 && rt[k]<48000);
const host='http://127.0.0.1:'+rt.web;
assert.equal((await fetch(host)).status,200);
assert.equal((await fetch('http://127.0.0.1:'+rt.bridge+'/health')).status,200);
assert.equal((await fetch('http://127.0.0.1:'+rt.gateway+'/health')).status,200);
const js=await fetch(host+'/scripts/extensions/third-party/courtyard-workspace/st-conversation-adapter.js');
assert.equal(js.status,200);assert.match(await js.text(), /frostGuard/);
const csrf=await fetch(host+'/csrf-token');assert.equal(csrf.status,200);
const cookie=csrf.headers.getSetCookie().map(x=>x.split(';',1)[0]).join('; ');
const token=(await csrf.json()).token;
const headers={'content-type':'application/json',cookie,'x-csrf-token':token};
const post=(url,body)=>fetch(host+url,{method:'POST',headers,body:JSON.stringify(body)});
const r=await post('/api/chats/get',{avatar_url:'FrostStorageQA.png',file_name:'s0-old'});
assert.equal(r.status,200);
const key='FrostStorageQA.png', old='s0-old', next='s0-new';
const rows=(id,content)=>[{user_name:'QC',character_name:'FrostStorageQA',chat_metadata:{integrity:id}}, {mes:content,is_user:false}];
const oldRows=rows(old,'合成旧记录'), newRows=rows(next,'合成新开场'), changedRows=[...oldRows,{mes:'合成并发保存'}];
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
for(const kind of ['character','group']){
 const grp=kind==='group';
 let owner;
 if(grp && mode==='write'){
   const capability=await post('/api/groups/delete-preview',{id:'s0-fixture-capability-probe'});
   if(capability.status!==404){
     assert.equal(capability.status,409);assert.equal((await capability.json()).code,'GROUP_CHANGED');
     const added=await post('/api/groups/create',{name:'S0 synthetic group',chat_id:next,chats:[old,next,'d11-group'],members:[]});
     assert.equal(added.status,200);owner=await added.json();assert.ok(owner.id && owner.frostRevision);
   }
 }
 const req=(act,id,extra={})=>post('/api/chats/'+(grp?'group/':'')+act,
     grp?{id,...(owner?{group_id:owner.id,groupRevision:owner.frostRevision}:{}),...extra}:{avatar_url:key,file_name:id,chatfile:id+'.jsonl',...extra});
 const versions=new Map();
 const read=async id=>{const res=await req('get',id);assert.equal(res.status,200);versions.set(id,res.headers.get('x-frost-revision'));return res.json()};
 const save=async(id,chat)=>{
   const res=await req('save',id,{chat,revision:versions.get(id)||'missing'});
   assert.equal(res.status,200);versions.set(id,res.headers.get('x-frost-revision'));
 };
 const del=guard=>req('delete',old,{frostGuard:guard});
 if (candidate) {
   const id='d11-'+kind;
   const rev=res=>res.headers.get('x-frost-revision');
   const committed=rows(id,'新窗口乙'), pending=rows(id,'旧窗口丙');
   const file=path.join(qa,'web/default-user',grp?'group chats':'chats/FrostStorageQA',id+'.jsonl');
   const backup=path.join(qa,'web/default-user/backups');
   if (mode==='write') {
     const upload=content=>{
       const form=new FormData();
       form.set('file_type','jsonl');form.set('avatar_url',key);
       form.set('character_name','FrostStorageQA');form.set('user_name','Storage QA');
       form.set('avatar',new Blob([content]),'synthetic.jsonl');
       if(owner){form.set('group_id',owner.id);form.set('groupRevision',owner.frostRevision);form.set('operationId','s0-isolated-import');}
       return fetch(host+'/api/chats/'+(grp?'group/':'')+'import',{method:'POST',headers:{cookie,'x-csrf-token':token},body:form});
     };
     const fixture=rows(id,'合成导入');
     const text=fixture.map(row=>JSON.stringify(row)).join('\n');
     const damaged=await upload(text+'\n{"broken":');
     assert.equal(damaged.status,409);
     assert.equal((await damaged.json()).code,'CHAT_CORRUPT');
     const valid=await upload(text);
     assert.equal(valid.status,200);
     const receipt=await valid.json();
     if(owner){assert.equal(receipt.group.id,owner.id);assert.match(receipt.groupRevision,/^[a-f0-9]{64}$/);owner={...receipt.group,frostRevision:receipt.groupRevision};}
     const imported=grp ? receipt.res : path.parse(receipt.fileNames[0]).name;
     assert.deepEqual(await read(imported),fixture);
     console.log(JSON.stringify({mode,candidate,kind,upload:'CHAT_CORRUPT 409; valid reloaded'}));
     await save(id,rows(id,'初始内容'));
     const [left,right]=await Promise.all([req('get',id),req('get',id)]);
     const a=rev(left);
     assert.match(a,/^[a-f0-9]{64}$/);
     assert.equal(a,rev(right));
     const ok=await req('save',id,{revision:a,chat:committed});
     assert.equal(ok.status,200);
     assert.notEqual(rev(ok),a);
     const stale=await req('save',id,{revision:a,chat:pending,force:true});
     assert.equal(stale.status,409);
     assert.equal((await stale.json()).code,'CHAT_CHANGED');
     assert.equal((await req('delete',id,{revision:a})).status,409);
     assert.equal((await req('compaction',id,{revision:a})).status,409);
   }
   const saved=await req('get',id);
   assert.deepEqual(await saved.json(),committed);
   assert.equal(rev(saved),createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
   const drafts=fs.readdirSync(backup).filter(n=>/^conflict-[0-9a-f]{64}\.jsonl$/.test(n));
   assert.equal(drafts.filter(n=>fs.readFileSync(path.join(backup,n),'utf8')===pending.map(x=>JSON.stringify(x)).join('\n')).length,1);
   console.log(JSON.stringify({mode,candidate,kind,confirmed:'newer record and one separate draft',staleRejected:mode==='write'?['force-save','delete','compaction']:undefined}));
 }
 if(mode==='write'){
   await save(old,oldRows);await save(next,newRows);
   const guard={old:hash(await read(old)),next:hash(await read(next)),nextId:next};
   await save(old,changedRows);assert.equal((await del(guard)).status,409);
   assert.deepEqual(await read(old),changedRows);
   await save(next,[newRows[0]]);
   assert.equal((await del({...guard,old:hash(changedRows)})).status,409);
   assert.deepEqual(await read(old),changedRows);
   await save(next,newRows);assert.equal((await del({...guard,old:hash(changedRows)})).status,200);
   assert.equal((await read(old)).length,0);assert.deepEqual(await read(next),newRows);
 }else{
   assert.deepEqual(await read(next),newRows);assert.equal((await read(old)).length,0);
 }
}
console.log(JSON.stringify({mode,servicesReady:3,adapterServed:true,verified:['character','group'],passed:true}));
