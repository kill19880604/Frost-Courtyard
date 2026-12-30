import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {makePng,v2,v3} from './fixtures/card-transfer-fixtures.mjs';
import {revisionOf} from '../../core/session-repository.mjs';
import {resolveS0RoleDataDirectories,resolveS0RoleDataDirectory} from '../../core/s0-role-data-roots.mjs';

const keys={'characters':'characters','chats':'chats','groups':'groups','groupChats':'group chats','worlds':'worlds'};
function fixture(t,linked,channel='Web'){
    const base=fs.mkdtempSync(path.join(os.tmpdir(),'frost-s0-role-root-'));
    // Exercise normal Windows deep Data trees regardless of the runner TEMP length.
    const top=linked&&process.platform==='win32'&&base.length<170?path.join(base,'nested-synthetic-profile-'+('x'.repeat(170-base.length))):base;
    t.after(()=>{assert.ok(base.startsWith(path.join(os.tmpdir(),'frost-s0-role-root-')));fs.rmSync(path.toNamespacedPath(base),{recursive:true,force:true});});
    const storage=path.join(top,'storage'), root=linked?(channel==='QQ'?path.join(storage,'Data','QQ','Runtime','default-user'):path.join(storage,'Data','Settings','Web','default-user')):path.join(storage,'plain','default-user');
    fs.mkdirSync(root,{recursive:true});
    const d={root},physical={};
    for(const [key,folder] of Object.entries(keys)){
        const dir=d[key]=path.join(root,folder);
        const family=key==='characters'?'Characters':key==='worlds'?'Memories':'Conversations';
        physical[key]=linked?path.join(storage,'Data',family,channel,folder):dir;
        fs.mkdirSync(physical[key],{recursive:true});
        if(linked)fs.symlinkSync(physical[key],dir,'junction');
    }
    const card=makePng(v2,v3.replace('"extensions":{','"extensions":{"world":"FixtureBook",'));
    const chat=Buffer.from('\ufeff{"chat_metadata":{"integrity":"S0-role"}}\r\n{"mes":"contract-owned chat"}\r\n');
    const world=Buffer.from(' { "entries": { "0": {"uid":0,"content":"fixture book"} } }\r\n');
    fs.writeFileSync(path.join(physical.characters,'Actor.png'),card);fs.mkdirSync(path.join(physical.chats,'Actor'));
    fs.writeFileSync(path.join(physical.chats,'Actor','owned.jsonl'),chat);
    fs.writeFileSync(path.join(physical.chats,'Actor','secondary.jsonl'),Buffer.from('{"mes":"other owned chat"}\r\n'));
    fs.writeFileSync(path.join(physical.worlds,'FixtureBook.json'),world);
    fs.writeFileSync(path.join(physical.groups,'92.json'),JSON.stringify({id:'92',members:['Actor.png'],chat_id:'owned-group',chats:['owned-group']}));
    fs.writeFileSync(path.join(physical.groupChats,'owned-group.jsonl'),chat);
    fs.writeFileSync(path.join(root,'settings.json'),'{}');
    const config=path.join(top,'cfg.yaml');fs.writeFileSync(config,'backups:\n  chat:\n    enabled: false\n');
    return {top,storage,d,physical,card,chat,world,config};
}
async function serve(t,fixtures){
    const {setConfigFilePath}=await import('../../../SillyTavern/src/util.js');setConfigFilePath(fixtures[0].config);
    const {default:express}=await import('../../../SillyTavern/node_modules/express/index.js');
    const app=express();app.use(express.json(),(req,res,next)=>{
        const n=Number(req.get('x-qa-fixture'));if(req.get('x-qa-csrf')!=='synthetic-authenticated' || !fixtures[n])return res.status(403).send({error:'fixture auth denied'});
        req.user={profile:{handle:'synthetic-'+n},directories:fixtures[n].d};next();
    });
    app.use('/api/characters',(await import('../../../SillyTavern/src/endpoints/characters.js')).router);
    const server=http.createServer(app);await bindFixtureLoopback(server);t.after(()=>{server.closeAllConnections();server.close();});
    return (idx,route,body,auth=true)=>fetch('http://127.0.0.1:'+server.address().port+'/api/characters/'+route,{method:'POST',headers:{'content-type':'application/json','x-qa-fixture':String(idx),...(auth?{'x-qa-csrf':'synthetic-authenticated'}:{})},body:JSON.stringify(body)});
}
test('actual role vault HTTP accepts only published five S0 junctions or ordinary original roots; wrong target and child junction rejected',async t=>{
    const s0=fixture(t,true),legacy=fixture(t,false),bad=fixture(t,true);const post=await serve(t,[s0,legacy,bad]);
    assert.ok(Object.entries(s0.physical).every(([key,dir])=>fs.lstatSync(s0.d[key]).isSymbolicLink()&&fs.realpathSync.native(s0.d[key])===dir));
    assert.equal((await post(0,'role-vault/export',{avatar_url:'Actor.png'},false)).status,403);
    const exported=await post(0,'role-vault/export',{avatar_url:'Actor.png'});assert.equal(exported.status,200,await exported.clone().text());const v=await exported.json();
    assert.deepEqual(Buffer.from(v.files.find(x=>x.kind==='card-png').data,'base64'),s0.card);assert.deepEqual(Buffer.from(v.files.find(x=>x.kind==='chat').data,'base64'),s0.chat);
    assert.deepEqual(Buffer.from(v.files.find(x=>x.kind==='world').data,'base64'),s0.world);
    assert.ok(v.files.some(x=>x.kind==='group-index')&&v.files.some(x=>x.kind==='group-chat'));
    const preview=await post(0,'role-vault/preview',{archive:v});assert.equal(preview.status,200);const p=await preview.json();assert.equal(p.canRestore,true);
    const restored=await post(0,'role-vault/restore',{archive:v,nonce:p.nonce,planSha:p.planSha});assert.equal(restored.status,200);const r=await restored.json();
    assert.deepEqual(fs.readFileSync(path.join(s0.physical.characters,r.avatar)),s0.card);
    assert.deepEqual(fs.readFileSync(path.join(s0.physical.chats,r.avatar.slice(0,-4),'owned.jsonl')),s0.chat);
    assert.deepEqual(fs.readFileSync(path.join(s0.physical.characters,'Actor.png')),s0.card);assert.deepEqual(fs.readFileSync(path.join(s0.physical.worlds,'FixtureBook.json')),s0.world);
    const pointer=path.join(s0.physical.chats,r.avatar.slice(0,-4),'.frost-role-selection.json');
    if(process.platform==='win32')assert.ok(path.join(path.dirname(pointer),'.frost-ticket-').length>260);
    const beforeSelection=revisionOf(fs.readFileSync(pointer));
    const first=JSON.parse(fs.readFileSync(pointer)).activeChat;
    const wanted=first==='secondary'?'owned':'secondary';
    const selected=await post(0,'role-vault/select-chat',{avatar_url:r.avatar,chatId:wanted,revision:beforeSelection});assert.equal(selected.status,200,await selected.clone().text());
    const receipt=await selected.json();assert.equal(receipt.activeChat,wanted);assert.notEqual(receipt.revision,beforeSelection);
    assert.equal(revisionOf(fs.readFileSync(pointer)),receipt.revision);
    const stale=await post(0,'role-vault/select-chat',{avatar_url:r.avatar,chatId:first,revision:beforeSelection});assert.equal(stale.status,409);
    assert.equal(JSON.parse(fs.readFileSync(pointer)).activeChat,wanted);
    const retry=await post(0,'role-vault/select-chat',{avatar_url:r.avatar,chatId:wanted,revision:receipt.revision});assert.equal(retry.status,200);assert.equal((await retry.json()).revision,receipt.revision);
    assert.ok(!fs.readdirSync(path.dirname(pointer)).some(n=>n.startsWith('.frost-ticket-')||n.startsWith('.frost-retired-')||n==='.frost-write.lock'));
    assert.deepEqual(fs.readFileSync(path.join(s0.physical.characters,r.avatar)),s0.card);
    const plain=await post(1,'role-vault/export',{avatar_url:'Actor.png'});assert.equal(plain.status,200);
    const wrong=path.join(bad.storage,'Data','Conversations','QQ','chats');fs.mkdirSync(wrong,{recursive:true});fs.mkdirSync(path.join(wrong,'Actor'));fs.writeFileSync(path.join(wrong,'Actor','wrong.jsonl'),'{"mes":"unrelated wrong target"}');
    fs.rmdirSync(bad.d.chats);fs.symlinkSync(wrong,bad.d.chats,'junction');
    const denied=await post(2,'role-vault/export',{avatar_url:'Actor.png'});assert.equal(denied.status,403);assert.ok(!(await denied.text()).includes('unrelated wrong target'));
    // Correct S0 link alone is insufficient if a child was redirected.
    const foreign=path.join(s0.top,'foreign-child');fs.mkdirSync(foreign);fs.writeFileSync(path.join(foreign,'secret.jsonl'),'{"mes":"not owned"}');
    const child=path.join(s0.physical.chats,'Actor'),saved=path.join(s0.physical.chats,'Actor-original');fs.renameSync(child,saved);fs.symlinkSync(foreign,child,'junction');
    const blocked=await post(0,'role-vault/export',{avatar_url:'Actor.png'});assert.ok([403,409].includes(blocked.status));assert.ok(!(await blocked.text()).includes('not owned'));
    assert.deepEqual(fs.readFileSync(path.join(saved,'owned.jsonl')),s0.chat);
});

test('resolver validates exact host storage and Web/QQ channel independently; accepts explicit subsets, rejects aliases and wrong physical candidates',t=>{
    const web=fixture(t,true,'Web'),qq=fixture(t,true,'QQ'),plain=fixture(t,false);
    for(const [f,channel] of [[web,'Web'],[qq,'QQ']]){
        const r=resolveS0RoleDataDirectories(f.d,{storageRoot:f.storage,channel,kinds:['characters','worlds']});
        assert.equal(r.characters,f.physical.characters);assert.equal(r.worlds,f.physical.worlds);assert.equal(r.chats,f.d.chats);
        for(const key of Object.keys(keys))assert.equal(resolveS0RoleDataDirectory({accountRoot:f.d.root,directory:f.physical[key],kind:key,storageRoot:f.storage}),f.physical[key]);
        assert.throws(()=>resolveS0RoleDataDirectories(f.d,{storageRoot:f.top,kinds:['worlds']}),{code:'S0_ROLE_ROOT_UNAPPROVED',status:403});
        assert.throws(()=>resolveS0RoleDataDirectories(f.d,{channel:channel==='Web'?'QQ':'Web',kinds:['worlds']}),{code:'S0_ROLE_ROOT_UNAPPROVED'});
    }
    assert.equal(resolveS0RoleDataDirectories(plain.d,{kinds:['worlds']}).worlds,plain.d.worlds);
    assert.throws(()=>resolveS0RoleDataDirectories({...plain.d,worlds:web.physical.worlds},{kinds:['worlds']}),{code:'S0_ROLE_ROOT_UNAPPROVED'});
    assert.throws(()=>resolveS0RoleDataDirectories(web.d,{kinds:['userImages']}),{code:'S0_ROLE_ROOT_UNAPPROVED'});
    // A correct canonical path by itself cannot excuse a broken authenticated
    // logical junction. The repository must not silently select another root.
    fs.rmdirSync(web.d.worlds);fs.symlinkSync(web.physical.chats,web.d.worlds,'junction');
    assert.throws(()=>resolveS0RoleDataDirectory({accountRoot:web.d.root,directory:web.physical.worlds,kind:'worlds',storageRoot:web.storage}),{code:'S0_ROLE_ROOT_UNAPPROVED'});
    const shadow=fixture(t,true,'Web');
    fs.rmdirSync(shadow.d.worlds);fs.mkdirSync(shadow.d.worlds);
    assert.throws(()=>resolveS0RoleDataDirectories(shadow.d,{storageRoot:shadow.storage,kinds:['worlds']}),{code:'S0_ROLE_ROOT_UNAPPROVED'});
    assert.throws(()=>resolveS0RoleDataDirectory({accountRoot:shadow.d.root,directory:shadow.physical.worlds,kind:'worlds',storageRoot:shadow.storage}),{code:'S0_ROLE_ROOT_UNAPPROVED'});
    assert.deepEqual(fs.readdirSync(shadow.d.worlds),[]);assert.deepEqual(fs.readFileSync(path.join(shadow.physical.worlds,'FixtureBook.json')),shadow.world);
    assert.equal(resolveS0RoleDataDirectories(shadow.d,{kinds:['worlds']}).worlds,shadow.d.worlds);
    fs.renameSync(shadow.physical.worlds,shadow.physical.worlds+'-retained');
    assert.throws(()=>resolveS0RoleDataDirectories(shadow.d,{storageRoot:shadow.storage,kinds:['worlds']}),{code:'S0_ROLE_ROOT_UNAPPROVED'});
    assert.equal(fs.existsSync(shadow.physical.worlds),false);assert.deepEqual(fs.readdirSync(shadow.d.worlds),[]);
    const alias=path.join(qq.top,'alias-to-account');fs.symlinkSync(qq.d.root,alias,'junction');
    assert.throws(()=>resolveS0RoleDataDirectory({accountRoot:alias,directory:path.join(alias,'worlds'),kind:'worlds'}),{code:'S0_ROLE_ROOT_UNAPPROVED'});
});
