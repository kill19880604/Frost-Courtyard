import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import http from 'node:http';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import { revisionOf } from '../../core/session-repository.mjs';
test('legacy groups in registered HTTP routes: numeric IDs and original single-history cards open with exact original bytes',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'fc-legacy-http-')),d=Object.fromEntries(['chats','groupChats','groups','backups','characters'].map(k=>[k,path.join(root,k)]));for(const v of Object.values(d))fs.mkdirSync(v);
 const cfg=path.join(root,'cfg.yaml');fs.writeFileSync(cfg,'backups:\n  chat:\n    enabled: false\n');
 const {setConfigFilePath}=await import('../../../SillyTavern/src/util.js');setConfigFilePath(cfg);
 const {default:express}=await import('../../../SillyTavern/node_modules/express/index.js');const app=express();
 app.use(express.json(),(req,res,next)=>{req.user={directories:d,profile:{handle:'fixture'}};next();});
 app.use('/chats',(await import('../../../SillyTavern/src/endpoints/chats.js')).router);app.use('/groups',(await import('../../../SillyTavern/src/endpoints/groups.js')).router);
 const srv=http.createServer(app);await bindFixtureLoopback(srv);
 t.after(()=>{srv.closeAllConnections();srv.close();fs.rmSync(root,{recursive:true,force:true});});
 const post=(route,obj)=>fetch('http://127.0.0.1:'+srv.address().port+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(obj)});
 for(const [group,file] of [[{id:91,chat_id:901,chats:[901],members:[],custom:{abc:99}},'901'],[{id:92,members:[],vendor:'legacy'},'92']]){
    const bytes=Buffer.from('\ufeff'+JSON.stringify(group,null,2)+'\r\n'),gf=path.join(d.groups,group.id+'.json'),chat=path.join(d.groupChats,file+'.jsonl'),raw=Buffer.from('{"chat_metadata":{}}\r\n{"name":"Fixture","mes":"legacy words"}\r\n');fs.writeFileSync(gf,bytes);fs.writeFileSync(chat,raw);
    const all=await(await post('/groups/all',{})).json();assert.ok(all.some(g=>String(g.id)===String(group.id)&&g.frostRevision===revisionOf(bytes)));
    const found=await(await post('/chats/search',{group_id:String(group.id),query:'legacy words'})).json();assert.deepEqual(found.map(g=>g.file_name),[file]);assert.equal(found[0].revision,revisionOf(raw));
    const preview=await(await post('/groups/delete-preview',{id:String(group.id)})).json();assert.equal(preview.groupRevision,revisionOf(bytes));assert.equal(preview.chats[file],revisionOf(raw));
    const recent=await(await post('/chats/recent',{})).json();assert.ok(recent.some(row=>String(row.group)===String(group.id)||String(row.groupId)===String(group.id)),JSON.stringify(recent));
    assert.deepEqual(fs.readFileSync(gf),bytes);assert.deepEqual(fs.readFileSync(chat),raw);
    // Exercise the actual frontend normalization, not a fabricated modern card.
    const source=fs.readFileSync(new URL('../../../SillyTavern/public/scripts/group-chats.js',import.meta.url),'utf8').replace(/\r\n/g,'\n');
    const start=source.indexOf('async function getGroups()'),end=source.indexOf('\n\n/**',start);assert.ok(start>=0&&end>start);
    const readClientGroups=new Function('fetch','getRequestHeaders','groups','characters','onlyUnique',source.slice(start,end)+'\nreturn async()=>{await getGroups();return groups;};')((url)=>post(url.replace('/api',''),{}),()=>({}),[],[],(x,i,a)=>a.indexOf(x)===i);
    const view=(await readClientGroups()).find(g=>g.id===String(group.id));
    assert.equal(typeof view.id,'string');assert.equal(typeof view.chat_id,'string');
    assert.ok(!fs.existsSync(path.join(d.backups,'frost-group-legacy',revisionOf(bytes)+'.json')),'Read-only legacy access must not migrate');
    const edited=await post('/groups/edit',{...view,name:'Legacy test group'});assert.equal(edited.status,200);
    const migrated=fs.readFileSync(gf);
    assert.deepEqual(await edited.json(),{ok:true,groupId:String(group.id),chatId:file,groupRevision:revisionOf(migrated)});
    assert.deepEqual(fs.readFileSync(path.join(d.backups,'frost-group-legacy',revisionOf(bytes)+'.json')),bytes);
    assert.deepEqual(fs.readFileSync(chat),raw);
 }
 assert.deepEqual(fs.readdirSync(d.backups),['frost-group-legacy']);
 assert.equal(fs.readdirSync(path.join(d.backups,'frost-group-legacy')).length,2);
});