import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import {randomUUID,createHash} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
async function open(service){
 const basic={'Content-Type':'application/json',Origin:service.origin};
 const post=(route,v={},auth={})=>fetch(service.origin+'/native-api/'+route,{method:'POST',headers:{...basic,...auth},body:JSON.stringify({version:1,account:'default-user',...v})});
 const s=await post('session',{ticket:service.ticket}),headers={Cookie:s.headers.get('set-cookie').split(';')[0],'X-Frost-Native-Session':(await s.json()).proof};
 const raw=(r,v)=>post(r,v,headers),read=async(r,v)=>{const res=await raw(r,v);const j=await res.json();assert.equal(res.status,200,JSON.stringify(j));return j.data;};
 await read('bootstrap');return {raw,read};
}
test('scoped native tools on the same actual S0 profile; read/save/reopen/restart',async t=>{
 const f=createFixture({write:true});let service; t.after(async()=>{try{await service?.stop();}finally{f.cleanup();}});
 service=await startFixture(f);let {raw,read}=await open(service);
 const css=await(await fetch(service.origin+'/native/provider-theme.css')).text();for(const m of css.matchAll(/url\(['"]?(\.[^)'"]+)['"]?\)/g)){const r=await fetch(new URL(m[1],service.origin+'/native/provider-theme.css'));assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'image/webp');assert.equal(Buffer.from(await r.arrayBuffer()).toString('ascii',8,12),'WEBP');}
 const baseline=f.snapshot(),file=path.join(f.roles,'actor-a.png');
 const seen=await read('persona-list'),ps=await read('persona-save',{action:'edit',requestId:randomUUID(),revision:seen.revision,avatarId:'fixture.png',patch:{title:'合成新标题'}});
 assert.equal(ps.items.find(i=>i.id==='fixture.png').values.title,'合成新标题');assert.equal((await raw('persona-save',{action:'edit',requestId:randomUUID(),revision:seen.revision,avatarId:'fixture.png',patch:{description:'不同'}})).status,409);
 const second=await read('persona-save',{action:'create',requestId:randomUUID(),revision:ps.revision,name:'新建人设',patch:{description:'未切换'}});assert.equal(second.activeId,'fixture.png');assert.ok(second.items.find(i=>i.id===second.savedId).avatarAvailable);
 const name='A 世界书';assert.ok((await read('world-list')).books.includes(name));const book=await read('world-read',{name}),edit={action:'edit',name,id:0,revision:book.revision,patch:{comment:'新的条目标题'}};
 const saved=await read('world-save',edit);assert.equal(saved.entries[0].values.comment,'新的条目标题');assert.equal(saved.entries[0].values.content,book.entries[0].values.content);
 const roleId='actor-a.png',aux=await read('role-aux',{roleId});assert.equal(aux.source,'legacy');assert.equal((await read('role-aux-save',{roleId,revision:aux.revision,additional:['Lore']})).source,'repository');assert.equal((await read('role',{roleId})).worldbook,name);
 const card=fs.readFileSync(file),preview=await read('card-preview',{format:'png',data:card.toString('base64')});assert.equal(preview.fields.name,'同名角色');
 const output=await read('card-export',{format:'png',data:card.toString('base64'),originalSha256:preview.sha256,changes:{name:'副本'}});assert.notEqual(output.sha256,sha(card));assert.deepEqual(fs.readFileSync(file),card);
 const media=await read('media-list');assert.equal(media.total,2);
 for(const m of media.items){const res=await raw('media-bytes',{id:m.id,revision:media.revision}),b=Buffer.from(await res.arrayBuffer());assert.equal(res.status,200);assert.equal(res.headers.get('content-type'),m.type==='image'?'image/png':'audio/wav');assert.deepEqual(b,fs.readFileSync(path.join(f.storage,'Library',m.type==='image'?'Images':'Audio','Web',m.type==='image'?'合成封面.png':'静音样本.wav')));}
 const archive=await read('vault-export',{roleId});assert.equal(archive.actor.avatar,roleId);const p=await read('vault-preview',{archive});assert.equal(p.canRestore,true,p.blockers.join(';'));
 const r=await read('vault-restore',{archive,nonce:p.nonce,planSha:p.planSha});assert.equal(r.archiveDigest,archive.digest);assert.equal(r.avatar,p.targetAvatar);assert.deepEqual(fs.readFileSync(file),card);
 const pick=await read('vault-selection',{roleId:r.avatar});assert.equal(pick.activeChat,'原历史');assert.deepEqual((await read('role-aux',{roleId:r.avatar})).additional,['Lore']);
 assert.deepEqual((await read('role-aux',{roleId:'actor-b.png'})).additional,[]);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.web,'settings.json'),'utf8')).username,'合成主人');
 await service.stop();service=await startFixture(f);({raw,read}=await open(service));assert.equal((await read('world-read',{name})).entries[0].values.comment,'新的条目标题');assert.equal((await read('persona-list')).items.length,2);assert.ok((await read('bootstrap')).roles.find(x=>x.id===r.avatar));
 const current=f.snapshot();for(const i of [1,2,3,5,6,7,8,9,10])assert.equal(current[i],baseline[i],'original '+i);
 assert.equal(service.providerRequests.length,0);
});

