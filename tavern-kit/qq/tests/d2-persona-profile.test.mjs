import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {readPersonas,writePersona,guardLegacyPersonaSave} from '../../core/persona-profile.mjs';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+YTuoAAAAASUVORK5CYII=','base64');
const stock=Buffer.concat([png,Buffer.from('synth-stock')]);
const data=(account)=>({username:'同名',user_avatar:'first.png',firstRun:false,extension_settings:{unrelated:['x',account]},unknownTop:{future:true},
    power_user:{personas:{'first.png':'同名','second.png':'备用'},persona_descriptions:{
        'first.png':{description:'旧设定-'+account,position:0,depth:2,role:0,title:'旧标题',lorebook:'测试世界书',connections:[{type:'character',id:'actor-1'}],future:{opaque:[1,'未知']}},
        'second.png':{description:'另一份',position:1,depth:3,role:0,title:'备用标题',lorebook:'另一本',connections:[],future:{value:7}}
    },persona_description:'旧设定-'+account,persona_description_position:0,persona_description_depth:2,persona_description_role:0,persona_description_lorebook:'测试世界书',default_persona:'second.png',futureNested:'keep'}});
function fixture(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'cw-d2-persona-synthetic-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const defaultAvatar=path.join(root,'stock.png');fs.writeFileSync(defaultAvatar,stock);
    const profiles={};
    for(const account of ['profile-a','profile-b']){
        let dir=path.join(root,account);fs.mkdirSync(dir);const avatarsDir=path.join(dir,'User Avatars');fs.mkdirSync(avatarsDir);
        const file=path.join(dir,'settings.json');fs.writeFileSync(file,JSON.stringify(data(account)));
        fs.writeFileSync(path.join(avatarsDir,'first.png'),png);
        fs.writeFileSync(path.join(avatarsDir,'second.png'),Buffer.concat([png,Buffer.from(account)]));
        const write=(file,content,encoding)=>{const tmp=file+'.tmp';fs.writeFileSync(tmp,content,encoding);fs.renameSync(tmp,file);};
        const options={file,avatarsDir,defaultAvatar,account,write};
        profiles[account]={...options,read:()=>readPersonas({...options,input:{version:1,account}}),
            writeAction:(input,override={})=>writePersona({...options,...override,input:{version:1,account,...input}}),
            disk:()=>JSON.parse(fs.readFileSync(file,'utf8'))};
    }
    return profiles;
}
const edit=(s,patch,id='first.png')=>({action:'edit',avatarId:id,revision:s.revision,requestId:randomUUID(),patch});
const create=(s,patch={description:'创建'} )=>({action:'create',revision:s.revision,requestId:randomUUID(),name:'新人设',patch});
test('read and cancel have no writes; stable id, original avatar and native positions observed',t=>{
    const a=fixture(t)['profile-a'], bytes=fs.readFileSync(a.file), originals=fs.readdirSync(a.avatarsDir);
    const s=a.read();assert.equal(s.activeId,'first.png');assert.equal(s.defaultId,'second.png');
    assert.deepEqual(s.items[0].values,{description:'旧设定-profile-a',title:'旧标题',position:0,depth:2,role:0});
    assert.equal(s.items[1].values.position,1);assert.equal(s.items[0].connectionCount,1);assert.equal(s.items[0].lorebook,'测试世界书');
    assert.deepEqual(fs.readFileSync(a.file),bytes);assert.deepEqual(fs.readdirSync(a.avatarsDir),originals);
});
test('edit only requested fields, native active mirror, unknown fields, stable names, identity & avatar bytes; restart sees changes',t=>{
    const a=fixture(t)['profile-a'], old=a.disk(), req=edit(a.read(),{description:'{{user}} 修改\n中文',position:4,role:2,depth:5,title:'新显示标题'});
    const result=a.writeAction(req);assert.equal(result.state,'saved');assert.equal(result.epoch,req.requestId);
    const disk=a.disk(), pu=disk.power_user;
    assert.equal(disk.username,old.username);assert.equal(disk.user_avatar,old.user_avatar);
    assert.deepEqual(disk.extension_settings,old.extension_settings);assert.deepEqual(disk.unknownTop,old.unknownTop);
    assert.deepEqual(pu.personas,old.power_user.personas);assert.deepEqual(pu.persona_descriptions['second.png'],old.power_user.persona_descriptions['second.png']);
    assert.deepEqual(pu.persona_descriptions['first.png'].future,old.power_user.persona_descriptions['first.png'].future);
    assert.deepEqual(pu.persona_descriptions['first.png'].connections,old.power_user.persona_descriptions['first.png'].connections);
    assert.equal(pu.persona_description_lorebook,'测试世界书');assert.equal(pu.persona_description,'{{user}} 修改\n中文');
    assert.equal(pu.persona_description_position,4);assert.equal(pu.persona_description_depth,5);assert.equal(pu.persona_description_role,2);
    assert.equal(pu.default_persona,'second.png');assert.equal(pu.futureNested,'keep');
    assert.deepEqual(fs.readFileSync(path.join(a.avatarsDir,'first.png')),png);
    assert.equal(a.read().items[0].values.description,'{{user}} 修改\n中文');assert.equal(a.read().revision,result.revision);
});
test('edit inactive persona does not switch active identity, does not rewrite legacy position 1 or unknown values',t=>{
    const a=fixture(t)['profile-a'], before=a.disk();
    a.writeAction(edit(a.read(),{title:'改了显示标题'},'second.png'));
    const after=a.disk();assert.equal(after.user_avatar,before.user_avatar);assert.equal(after.username,before.username);
    assert.equal(after.power_user.persona_description,before.power_user.persona_description);
    assert.equal(after.power_user.persona_descriptions['second.png'].position,1);
    assert.deepEqual(after.power_user.persona_descriptions['second.png'].future,before.power_user.persona_descriptions['second.png'].future);
});
test('explicit creation unique stock copy, never overwrites either original or selects itself; retry is idempotent',t=>{
    const a=fixture(t)['profile-a'], old=a.disk(), request=create(a.read(),{description:'新人内容',position:9,title:'新人标题'});
    const r=a.writeAction(request);assert.equal(r.state,'saved');assert.equal(r.activeId,'first.png');assert.equal(r.defaultId,'second.png');
    const id=r.savedId;assert.match(id,/^cw-persona-.*\.png$/);assert.deepEqual(fs.readFileSync(path.join(a.avatarsDir,id)),stock);
    for(const key of Object.keys(old.power_user.personas))assert.equal(a.disk().power_user.personas[key],old.power_user.personas[key]);
    assert.equal(a.read().items.find(x=>x.id===id).name,'新人设');
    assert.equal(a.writeAction(request).state,'already-saved');assert.equal(fs.readdirSync(a.avatarsDir).length,3);
    assert.deepEqual(fs.readFileSync(path.join(a.avatarsDir,'first.png')),png);
});
test('account/scope never trusts body selector and another account cannot touch same avatar ID',t=>{
    const {['profile-a']:a,['profile-b']:b}=fixture(t), bBefore=fs.readFileSync(b.file), req=edit(a.read(),{description:'仅 A'});
    assert.throws(()=>a.writeAction({...req,account:'profile-b'}),/profile-scope/);
    assert.throws(()=>b.writeAction({...req,account:'profile-a'}),/profile-scope/);
    a.writeAction(req);assert.deepEqual(fs.readFileSync(b.file),bBefore);assert.equal(b.read().items[0].values.description,'旧设定-profile-b');
});
test('stale scoped write and stale all-profile save cannot erase committed persona; current legacy saves preserve marker and unknown top-level fields',t=>{
    const a=fixture(t)['profile-a'], s=a.read(), old=a.disk(), req=edit(s,{description:'先写对'});
    a.writeAction(req);
    assert.throws(()=>a.writeAction(edit(s,{description:'后来旧标签'})),/profile-changed/);
    assert.throws(()=>guardLegacyPersonaSave({file:a.file,payload:old,expectedEpoch:''}),/persona-epoch-changed/);
    const payload=a.disk();delete payload.unknownTop;delete payload.courtyardPersonaEpoch;payload.username='same-tab normal';
    const guarded=guardLegacyPersonaSave({file:a.file,payload,expectedEpoch:req.requestId});
    assert.equal(guarded.courtyardPersonaEpoch,req.requestId);assert.deepEqual(guarded.unknownTop,old.unknownTop);assert.equal(guarded.power_user.persona_description,'先写对');
    assert.equal(a.writeAction(req).state,'already-saved');
});
test('write failure does not modify originals; creation rolls back only a proven uncommitted copy; lost acknowledgement retries exactly once',t=>{
    const a=fixture(t)['profile-a'], old=fs.readFileSync(a.file), req=create(a.read());
    assert.throws(()=>a.writeAction(req,{write:()=>{throw Error('simulated-write-denied');}}),/simulated-write-denied/);
    assert.deepEqual(fs.readFileSync(a.file),old); assert.equal(fs.readdirSync(a.avatarsDir).length,2);
    assert.throws(()=>a.writeAction(req,{write:(...args)=>{a.write(...args);throw Error('lost-ack');}}),/lost-ack/);
    assert.equal(fs.readdirSync(a.avatarsDir).length,3);assert.equal(a.writeAction(req).state,'already-saved');
});
test('path/name abuse, unknown field, missing avatar, and collision fail without writes',t=>{
    const a=fixture(t)['profile-a'], s=a.read(), old=fs.readFileSync(a.file);
    assert.throws(()=>a.writeAction(edit(s,{description:'bad'},'../other.png')),/invalid-avatar-id/);
    assert.throws(()=>a.writeAction(edit(s,{name:'rename'})),/invalid-persona-patch/);
    assert.throws(()=>a.writeAction(edit(s,{position:1})),/invalid-persona-field/);
    assert.throws(()=>a.writeAction(edit(s,{depth:10000})),/invalid-persona-field/);
    const req=create(s), collide=path.join(a.avatarsDir,'cw-persona-'+req.requestId+'.png');fs.writeFileSync(collide,png);
    assert.throws(()=>a.writeAction(req),/avatar-id-in-use/);assert.deepEqual(fs.readFileSync(collide),png);
    fs.unlinkSync(path.join(a.avatarsDir,'second.png'));
    assert.throws(()=>a.writeAction(edit(s,{title:'no avatar'},'second.png')),/avatar-unavailable/);
    assert.deepEqual(fs.readFileSync(a.file),old);
});
test('unsafe numeric values in old settings are not silently rounded by scoped writes',t=>{
    const a=fixture(t)['profile-a']; const s=a.read(), bad=JSON.stringify(a.disk()).replace('"future":true','"future":9007199254740999');
    fs.writeFileSync(a.file,bad);
    assert.throws(()=>a.writeAction(edit(s,{description:'no'})),/unsupported-settings-number/);assert.equal(fs.readFileSync(a.file,'utf8'),bad);
});

test('all native supported insertion positions roundtrip unchanged without resetting depth/role/links',t=>{
    const a=fixture(t)['profile-a'];
    for(const position of [2,3,4,9,0]){
        const before=a.disk(), result=a.writeAction(edit(a.read(),{position}));
        assert.equal(result.items[0].values.position,position);
        const after=a.disk();
        assert.equal(after.power_user.persona_description_position,position);
        assert.equal(after.power_user.persona_description_depth,before.power_user.persona_description_depth);
        assert.equal(after.power_user.persona_description_role,before.power_user.persona_description_role);
        assert.deepEqual(after.power_user.persona_descriptions['first.png'].connections,before.power_user.persona_descriptions['first.png'].connections);
    }
});
