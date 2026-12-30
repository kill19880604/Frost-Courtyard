import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { revisionOf } from '../../core/session-repository.mjs';

test('P04 native child HTTP: solo and group creation, stale parent/index, same-name, independent parent CAS and reload',async t=>{
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'fc-native-bookmarks-'));
    const directories = Object.fromEntries(['chats','groupChats','groups','backups'].map(k=>[k,path.join(root,k)]));
    for(const dir of Object.values(directories))fs.mkdirSync(dir);
    const cfg=path.join(root,'test.yaml');fs.writeFileSync(cfg,'backups:\n  chat:\n    enabled: false\n');
    const {setConfigFilePath}=await import('../../../SillyTavern/src/util.js');setConfigFilePath(cfg);
    const {default:express}=await import('../../../SillyTavern/node_modules/express/index.js');
    const app=express();app.use(express.json(),(req,res,next)=>{req.user={directories,profile:{handle:'fixture'}};next();});
    app.use('/chats',(await import('../../../SillyTavern/src/endpoints/chats.js')).router);
    app.use('/groups',(await import('../../../SillyTavern/src/endpoints/groups.js')).router);
    const server=http.createServer(app);await bindFixtureLoopback(server);
    t.after(()=>{server.closeAllConnections();server.close();fs.rmSync(root,{recursive:true,force:true});});
    const post=(route,body)=>fetch('http://127.0.0.1:'+server.address().port+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});

    const avatar_url='Fixture.png', dir=path.join(directories.chats,'Fixture');fs.mkdirSync(dir);
    const rows=[{user_name:'unused',character_name:'unused',chat_metadata:{integrity:'original',vendor:1},vendor_header:'keep'},
        {mes:'parent start',extra:{bookmark_link:'old'},swipes:['parent start','swiped']},{mes:'future',extra:{unknown:17}}];
    const serialize=rows=>rows.map(x=>JSON.stringify(x)).join('\n');
    const oldBytes=Buffer.from('\uFEFF'+rows.map(x=>JSON.stringify(x)).join('\r\n')+'\r\n');
    const parentRevision=revisionOf(oldBytes), parentId='Parent', parent=path.join(dir,parentId+'.jsonl');
    fs.writeFileSync(parent,oldBytes);
    const childRows=[{user_name:'unused',character_name:'unused',chat_metadata:{...rows[0].chat_metadata,integrity:'new-identity',main_chat:parentId}},
        {...rows[1],mes:'swiped'}];
    const child={avatar_url,parentId,parentRevision,name:'Child',chat:childRows};
    assert.equal((await post('/chats/bookmark',{...child,parentRevision:'0'.repeat(64)})).status,409);
    assert.equal((await post('/chats/bookmark',{...child,parentRevision:undefined})).status,400);
    assert.equal((await post('/chats/bookmark',{...child,name:parentId})).status,409);
    assert.ok(!fs.existsSync(path.join(dir,'Child.jsonl')));assert.deepEqual(fs.readFileSync(parent),oldBytes);
    const created=await post('/chats/bookmark',child);assert.equal(created.status,200);
    assert.deepEqual(await created.json(),{ok:true,name:'Child',revision:revisionOf(serialize(childRows))});
    assert.equal(created.headers.get('X-Frost-Revision'),revisionOf(serialize(childRows)));
    assert.deepEqual(fs.readFileSync(parent),oldBytes);assert.equal(fs.readFileSync(path.join(dir,'Child.jsonl'),'utf8'),serialize(childRows));
    assert.equal((await post('/chats/bookmark',{...child,chat:[childRows[0],{mes:'must not overwrite'}]})).status,409);
    assert.equal(fs.readFileSync(path.join(dir,'Child.jsonl'),'utf8'),serialize(childRows));
    const other=path.join(dir,'Checkpoint.jsonl');
    assert.equal((await post('/chats/bookmark',{...child,name:'Checkpoint'})).status,200);
    const nextRows=structuredClone(rows);delete nextRows[0].vendor_header;nextRows[1].extra.bookmark_link='Checkpoint';
    nextRows[1].extra.branches=['Child'];
    const save=await post('/chats/save',{avatar_url,file_name:parentId,revision:parentRevision,chat:nextRows});
    assert.equal(save.status,200);const newParentRevision=save.headers.get('X-Frost-Revision');
    assert.notEqual(newParentRevision,parentRevision);assert.ok(fs.existsSync(other));
    assert.equal((await post('/chats/bookmark',{...child,name:'After-change'})).status,409);
    assert.ok(!fs.existsSync(path.join(dir,'After-change.jsonl')));
    const reload=await post('/chats/get',{avatar_url,file_name:parentId});const parentRows=await reload.json();
    assert.equal(reload.headers.get('X-Frost-Revision'),newParentRevision);
    assert.equal(parentRows[0].vendor_header,'keep');assert.equal(parentRows[2].mes,'future');
    assert.deepEqual(parentRows[1].extra,{bookmark_link:'Checkpoint',branches:['Child']});
    const childLoad=await post('/chats/get',{avatar_url,file_name:'Child'});assert.deepEqual(await childLoad.json(),childRows);

    const g=await(await post('/groups/create',{name:'G',chats:[parentId],chat_id:parentId})).json();
    const groupParent=path.join(directories.groupChats,parentId+'.jsonl');fs.writeFileSync(groupParent,oldBytes);
    const groupChild={group_id:g.id,groupRevision:g.frostRevision,parentId,parentRevision,id:'Group Child',operationId:'create-branch',chat:childRows};
    assert.equal((await post('/chats/group/bookmark',{...groupChild,parentRevision:'0'.repeat(64)})).status,409);
    assert.deepEqual(fs.readFileSync(groupParent),oldBytes);assert.ok(!fs.existsSync(path.join(directories.groupChats,'Group Child.jsonl')));
    const grouped=await post('/chats/group/bookmark',groupChild);assert.equal(grouped.status,200);
    const groupReceipt=await grouped.json();assert.equal(groupReceipt.group.chat_id,parentId);assert.ok(groupReceipt.group.chats.includes('Group Child'));
    assert.deepEqual(fs.readFileSync(groupParent),oldBytes);
    assert.equal(await fs.promises.readFile(path.join(directories.groupChats,'Group Child.jsonl'),'utf8'),serialize(childRows));
    assert.equal((await post('/chats/group/bookmark',{...groupChild,id:'Stale index',operationId:'stale-index'})).status,409);
    assert.equal((await post('/chats/group/bookmark',{...groupChild,groupRevision:groupReceipt.groupRevision,operationId:'different-operation'})).status,409);
    const groupSaved=await post('/chats/group/save',{id:parentId,revision:parentRevision,chat:nextRows});assert.equal(groupSaved.status,200);
    assert.equal((await post('/chats/group/bookmark',{...groupChild,groupRevision:groupReceipt.groupRevision,id:'Stale parent',operationId:'stale-parent'})).status,409);
    assert.equal((await post('/chats/group/save',{id:parentId,revision:parentRevision,chat:rows})).status,409);
    const groupReload=await post('/chats/group/get',{id:parentId});assert.deepEqual(await groupReload.json(),parentRows);
    assert.deepEqual(await(await post('/chats/group/get',{id:'Group Child'})).json(),childRows);
    // Navigation commits the group index before the editor is cleared; the
    // acknowledgement identifies both the group and the actually selected child.
    const selectChild={...groupReceipt.group,chat_id:'Group Child',frostRevision:groupReceipt.groupRevision};
    const selected=await post('/groups/edit',selectChild);assert.equal(selected.status,200);
    const indexFile=path.join(directories.groups,g.id+'.json'),indexBytes=fs.readFileSync(indexFile);
    assert.deepEqual(await selected.json(),{ok:true,groupId:g.id,chatId:'Group Child',groupRevision:revisionOf(indexBytes)});
    assert.equal(JSON.parse(indexBytes).chat_id,'Group Child');
    assert.equal((await post('/groups/edit',{...selectChild,chat_id:parentId})).status,409);
    assert.deepEqual(fs.readFileSync(indexFile),indexBytes);
});
