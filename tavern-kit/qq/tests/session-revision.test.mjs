import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createTavernAdapter } from '../../adapters/tavern-adapter.mjs';
import { snapshot, revisionOf, withSessionLock } from '../../core/session-repository.mjs';

test('P04 late acknowledgement cannot replace another view or newer read', async () => {
    const {currentRevision,rememberRevision}=await import('../../../SillyTavern/public/scripts/frost-revisions.js');
    const response=revision=>new Response(null,{headers:{'X-Frost-Revision':revision}});
    rememberRevision('A.png','main',response('a'));
    rememberRevision(null,'main',response('group'));
    rememberRevision('A.png','main',response('new'));
    rememberRevision('A.png','main',response('late'),'a');
    assert.equal(currentRevision('A.png','main'),'new');
    assert.equal(currentRevision(null,'main'),'group');
    assert.equal(currentRevision('B.png','main'),'missing');
});

test('P04 read versions on registered ST routes and bridge writes', async t => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'revision-'));
    const cfg=path.join(dir,'test.yaml');
    fs.writeFileSync(cfg,'backups:\n  chat:\n    enabled: false\n');
    const {setConfigFilePath}=await import('../../../SillyTavern/src/util.js');
    setConfigFilePath(cfg);
    const {default:express}=await import('../../../SillyTavern/node_modules/express/index.js');
    const {router}=await import('../../../SillyTavern/src/endpoints/chats.js');
    const dirs={chats:path.join(dir,'chats'),groupChats:path.join(dir,'group chats'),groups:path.join(dir,'groups'),backups:path.join(dir,'backups')};
    for(const d of Object.values(dirs)) fs.mkdirSync(d);
    const groupBytes=JSON.stringify({id:'g',name:'g',chat_id:'main',chats:['main']});
    fs.writeFileSync(path.join(dirs.groups,'g.json'),groupBytes);
    const app=express();
    app.use(express.json(),(req,res,next)=>{
        req.user={directories:dirs,profile:{handle:'sample'}};
        if (req.body.fixture) req.file={destination:dir,filename:'fixture'};
        next();
    },router);
    const server=http.createServer(app);
    await bindFixtureLoopback(server);
    t.after(()=>{server.close();server.closeAllConnections();fs.rmSync(dir,{recursive:true,force:true});});
    const revision=r=>r.headers.get('x-frost-revision');
    const rows=mes=>[{chat_metadata:{integrity:'same',custom:1},unknown:'保留'}, {name:'A',mes,is_user:false}];
    const adapter=createTavernAdapter({webDataDir:dir});
    for(const group of [false,true]) {
        await t.test(group?'group':'character',async()=>{
            const url='http://127.0.0.1:'+server.address().port+(group?'/group/':'/');
            const post=(action,extra={})=>fetch(url+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({avatar_url:'Alice.png',file_name:'main',id:'main',...extra})});
            const save=(content,rev)=>post('save',{chat:rows(content),revision:rev});
            const file=path.join(group?dirs.groupChats:path.join(dirs.chats,'Alice'),'main.jsonl');
            assert.equal(revision(await post('get')),'missing');
            const created=await save('A','missing');
            assert.equal(created.status,200);
            const a=revision(await post('get')),b=revision(await post('get'));
            assert.equal(a,revision(created));assert.equal(a,b);
            const updated=await save('B',b);
            assert.equal(updated.status,200);
            const bytes=fs.readFileSync(file);
            assert.equal(revision(updated),revisionOf(bytes));
            assert.equal((await save('C',a)).status,409);
            assert.equal((await save('C',a)).status,409);
            assert.equal((await post('save',{force:true,chat:rows('C')})).status,409);
            assert.equal((await save('B',b)).status,200);
            assert.equal((await post('compaction',{revision:a})).status,409);
            assert.equal((await post('delete',{chatfile:'main.jsonl',revision:a})).status,409);
            if (!group) assert.equal((await post('rename',{is_group:false,original_file:'main.jsonl',renamed_file:'new.jsonl',revision:a})).status,409);
            assert.deepEqual(fs.readFileSync(file),bytes);
            assert.equal((await (await post('get')).json())[1].mes,'B');
            const memory={through:1,hash:revisionOf(JSON.stringify([[0,'A','B']])),summary:'summary'};
            const compact=await post('compaction',{revision:revision(updated),memory});
            assert.equal(compact.status,200);
            assert.equal(revision(compact),snapshot(file).revision);
            assert.equal((await save('D',revision(updated))).status,409);
            assert.equal(snapshot(file).rows[0].unknown,'保留');
            if(!group){
                const args={characterFolder:'Alice',chatFile:'main.jsonl',messageIndex:0,operationId:'op1',revision:revision(compact)};
                const branch=await adapter.createChatBranch(args);
                assert.equal((await adapter.createChatBranch(args)).branchFile,branch.branchFile);
                adapter.appendChatMessage('Alice','main.jsonl',{mes:'new',expectedRevision:args.revision});
                await assert.rejects(adapter.createChatBranch(args),{statusCode:409});
                assert.equal((await save('A',args.revision)).status,409);
            }
            const broken=Buffer.concat([bytes,Buffer.from('\n{"bad":')]);
            fs.writeFileSync(file,broken);
            assert.equal((await post('get')).status,409);
            assert.equal((await save('C',revisionOf(broken))).status,409);
            assert.deepEqual(fs.readFileSync(file),broken);
            fs.writeFileSync(path.join(dir,'fixture'),broken);
            const files=fs.readdirSync(path.dirname(file));
            const form={file_type:'jsonl',fixture:true,character_name:'Alice',user_name:'User',...(group?{group_id:'g',groupRevision:revisionOf(groupBytes),operationId:'fixture-import'}:{})};
            const imported=await post('import',form);
            assert.equal(imported.status,409);
            assert.equal((await imported.json()).code,'CHAT_CORRUPT');
            assert.deepEqual(fs.readdirSync(path.dirname(file)),files);
            fs.writeFileSync(path.join(dir,'fixture'),bytes);
            const valid=await post('import',form);
            assert.equal(valid.status,200);
            const result=await valid.json();
            const filename=group ? result.res+'.jsonl' : result.fileNames[0];
            assert.deepEqual(snapshot(path.join(path.dirname(file),filename)).rows,rows('B'));
            assert.deepEqual(fs.readFileSync(file),broken);
            fs.writeFileSync(file,JSON.stringify(rows('')[0])+'\r\n');
            const untouched=fs.readFileSync(file);
            const headerOnly=await post('get');
            assert.equal((await headerOnly.json()).length,1);
            assert.deepEqual(fs.readFileSync(file),untouched);
            const edited=rows('E');
            delete edited[0].unknown;
            const submit=()=>post('save',{chat:edited,revision:revision(headerOnly)});
            const first=await submit();
            assert.equal(first.status,200);
            const replay=await submit();
            assert.equal(replay.status,200);
            assert.equal(revision(first),revision(replay));
            assert.equal(snapshot(file).rows[0].unknown,'保留');
        });
    }
    const drafts=fs.readdirSync(dirs.backups).filter(n=>n.startsWith('conflict-'));
    assert.equal(drafts.filter(n=>snapshot(path.join(dirs.backups,n)).rows[1].mes==='C').length,2);
    await t.test('another process cannot enter the same write section',()=>{
        const file=path.join(dir,'target');
        const module=new URL('../../core/session-repository.mjs',import.meta.url).href;
        const child=withSessionLock(file,()=>spawnSync(process.execPath,['--input-type=module','-e',
            'import {withSessionLock} from '+JSON.stringify(module)+';try{withSessionLock('+JSON.stringify(file)+',()=>{})}catch(e){console.log(e.code)}'
        ],{windowsHide:true,encoding:'utf8'}));
        assert.equal(child.stdout.trim(),'CHAT_BUSY');
        assert.equal(withSessionLock(file,()=>42),42);
    });
});
