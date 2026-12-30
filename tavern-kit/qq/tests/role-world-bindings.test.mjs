import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {makePng,v2,v3} from './fixtures/card-transfer-fixtures.mjs';
import {readRoleAuxBindings,writeRoleAuxBindings,assertNoOwnedRoleAuxReference,ROLE_AUX_FILE} from '../../core/role-world-bindings.mjs';
import {createWorldbookRepository} from '../../core/worldbook-repository.mjs';
import {revisionOf} from '../../core/session-repository.mjs';
const j=v=>Buffer.from(JSON.stringify(v,null,2));
function fixture(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'frost-role-bindings-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const d={root},write=(p,b)=>fs.writeFileSync(p,b);
    for(const k of ['characters','chats','worlds']){d[k]=path.join(root,k);fs.mkdirSync(d[k]);}
    for(const id of ['A','B']){write(path.join(d.characters,id+'.png'),makePng(v2,v3));fs.mkdirSync(path.join(d.chats,id));}
    for(const id of ['AuxOne','AuxTwo','Other'])write(path.join(d.worlds,id+'.json'),j({entries:{0:{uid:0,key:['fixture'],content:id}}}));
    const settings=path.join(root,'settings.json'),raw=j({world_info_settings:{world_info:{charLore:[{name:'A',extraBooks:['AuxOne']},{name:'B',extraBooks:['Other']}]}}});
    write(settings,raw);
    return {d,settings,raw};
}
test('legacy role binding reads exact avatar, first CAS migrates only that role, stale old settings cannot overwrite canonical, empty list remains authoritative',t=>{
    const {d,settings,raw}=fixture(t);
    const a=readRoleAuxBindings(d,'A.png'),b=readRoleAuxBindings(d,'B.png');assert.equal(a.source,'legacy');assert.deepEqual(a.additional,['AuxOne']);assert.deepEqual(b.additional,['Other']);
    const next=writeRoleAuxBindings(d,'A.png',a.revision,['AuxTwo']);assert.equal(next.source,'repository');assert.deepEqual(next.additional,['AuxTwo']);
    assert.deepEqual(fs.readFileSync(settings),raw);assert.equal(readRoleAuxBindings(d,'B.png').revision,b.revision);
    assert.throws(()=>writeRoleAuxBindings(d,'A.png',a.revision,['AuxOne']),{code:'role-binding-changed'});
    fs.writeFileSync(settings,j({world_info_settings:{world_info:{charLore:[{name:'A',extraBooks:['AuxOne','Other']},{name:'B',extraBooks:['Other']}]}}}));
    assert.equal(readRoleAuxBindings(d,'A.png').revision,next.revision);assert.deepEqual(readRoleAuxBindings(d,'A.png').additional,['AuxTwo']);
    const empty=writeRoleAuxBindings(d,'A.png',next.revision,[]);assert.deepEqual(empty.additional,[]);assert.equal(readRoleAuxBindings(d,'A.png').source,'repository');
    assert.deepEqual(readRoleAuxBindings(d,'A.png').additional,[]);
    assert.ok(fs.existsSync(path.join(d.chats,'A',ROLE_AUX_FILE)));
});
test('bound world removal runs under original world lock, rejects canonical owned reference, after explicit detachment deletion is possible',t=>{
    const {d}=fixture(t);const a=readRoleAuxBindings(d,'A.png'),r=writeRoleAuxBindings(d,'A.png',a.revision,['AuxTwo']);
    const repo=createWorldbookRepository({directory:d.worlds,write:(p,b)=>fs.writeFileSync(p,b)}),book=repo.read('AuxTwo');
    assert.throws(()=>repo.remove('AuxTwo',book.revision,()=>assertNoOwnedRoleAuxReference(d,'AuxTwo')),{code:'role-binding-world-in-use'});
    assert.equal(repo.read('AuxTwo').revision,book.revision);assert.deepEqual(readRoleAuxBindings(d,'A.png').additional,['AuxTwo']);
    writeRoleAuxBindings(d,'A.png',r.revision,[]);
    assert.deepEqual(repo.remove('AuxTwo',book.revision,()=>assertNoOwnedRoleAuxReference(d,'AuxTwo')),{revision:'missing'});
    assert.equal(repo.read('AuxTwo',{allowMissing:true}).revision,'missing');
});
test('same display name and directory restore do not share bindings; marker moves with actor history',t=>{
    const {d}=fixture(t),a=readRoleAuxBindings(d,'A.png');const migrated=writeRoleAuxBindings(d,'A.png',a.revision,['AuxOne','AuxTwo']);
    fs.renameSync(path.join(d.characters,'A.png'),path.join(d.characters,'Renamed.png'));fs.renameSync(path.join(d.chats,'A'),path.join(d.chats,'Renamed'));
    const renamed=readRoleAuxBindings(d,'Renamed.png');assert.equal(renamed.identity,migrated.identity);assert.equal(renamed.revision,migrated.revision);assert.deepEqual(renamed.additional,['AuxOne','AuxTwo']);
    assert.deepEqual(readRoleAuxBindings(d,'B.png').additional,['Other']);assert.throws(()=>writeRoleAuxBindings(d,'Renamed.png',renamed.revision,['Missing']),{code:'role-binding-world-missing'});
});
test('actual ST role-aux HTTP and world removal route share authenticated scope and on-disk revision',async t=>{
    const f=fixture(t),other=fixture(t),cfg=path.join(f.d.root,'config.yaml');fs.writeFileSync(cfg,'backups:\n  chat:\n    enabled: false\n');
    const {setConfigFilePath}=await import('../../../SillyTavern/src/util.js');setConfigFilePath(cfg);
    const {default:express}=await import('../../../SillyTavern/node_modules/express/index.js');
    const app=express();app.use(express.json(),(req,res,next)=>{if(req.get('x-test-csrf')!=='fixture')return res.sendStatus(403);const d=req.get('x-fixture')==='other'?other.d:f.d;req.user={directories:d,profile:{handle:'fixture'}};next();});
    app.use('/world',(await import('../../../SillyTavern/src/endpoints/worldinfo.js')).router);
    const srv=http.createServer(app);await bindFixtureLoopback(srv);t.after(()=>{srv.closeAllConnections();srv.close();});
    const p=(route,body,{account='one',rev,auth=true}={})=>fetch('http://127.0.0.1:'+srv.address().port+'/world/'+route,{method:'POST',headers:{'content-type':'application/json','x-fixture':account,...(auth?{'x-test-csrf':'fixture'}:{}),...(rev?{'X-Frost-World-Revision':rev}:{})},body:JSON.stringify(body)});
    assert.equal((await p('role-aux/read',{avatar:'A.png'},{auth:false})).status,403);
    const baseline=await(await p('role-aux/read',{avatar:'A.png'})).json();
    const wrote=await p('role-aux/write',{avatar:'A.png',revision:baseline.revision,additional:['AuxTwo']});assert.equal(wrote.status,200);
    const receipt=await wrote.json();assert.deepEqual(receipt.additional,['AuxTwo']);assert.equal(receipt.source,'repository');
    assert.equal(revisionOf(fs.readFileSync(path.join(f.d.chats,'A',ROLE_AUX_FILE))),receipt.revision);
    assert.equal((await p('role-aux/write',{avatar:'A.png',revision:baseline.revision,additional:[]})).status,409);
    const otherState=await(await p('role-aux/read',{avatar:'A.png'},{account:'other'})).json();assert.deepEqual(otherState.additional,['AuxOne']);
    const world=await p('get',{name:'AuxTwo'});assert.equal(world.status,200);
    assert.equal((await p('delete',{name:'AuxTwo'},{rev:world.headers.get('X-Frost-World-Revision')})).status,409);
    assert.ok(fs.existsSync(path.join(f.d.worlds,'AuxTwo.json')));
});
