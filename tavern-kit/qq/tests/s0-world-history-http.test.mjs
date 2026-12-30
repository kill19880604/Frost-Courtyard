import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import http from 'node:http';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';
import {beginHistoryIndex} from '../../core/history-window.mjs';import {setConfigFilePath} from '../../../SillyTavern/src/util.js';
import express from '../../../SillyTavern/node_modules/express/index.js';
const sha=x=>createHash('sha256').update(x).digest('hex');
test('authenticated legacy + Frost worldbook and history use the migrated Web/QQ storage, retain hot page indices and preserve original files',async t=>{
 const top=fs.mkdtempSync(path.join(os.tmpdir(),'frost-s0-http-fixture-'));t.after(()=>{assert.equal(path.dirname(top),os.tmpdir());fs.rmSync(top,{recursive:true,force:true});});
 const cfg=path.join(top,'qa-config.yaml');fs.writeFileSync(cfg,'backups:\n  chat:\n    enabled: false\n'.replaceAll('\n','\n'));setConfigFilePath(cfg);
 const {getUserTargetByType}=await import('../../../SillyTavern/src/endpoints/content-manager.js');const {router:worlds,readWorldInfoFile}=await import('../../../SillyTavern/src/endpoints/worldinfo.js');const {router:chats}=await import('../../../SillyTavern/src/endpoints/chats.js');
 const fixtures={};
 for(const ch of ['Web','QQ']){const ctx=fixtures[ch]={};const root=ch==='Web'?path.join(top,'Data','Settings','Web','default-user'):path.join(top,'Data','QQ','Runtime','default-user');fs.mkdirSync(root,{recursive:true});
  ctx.d={root};for(const [key,leaf,category] of [['worlds','worlds','Memories'],['chats','chats','Conversations'],['groups','groups','Conversations'],['groupChats','group chats','Conversations']]){
   const phys=path.join(top,'Data',category,ch,leaf);fs.mkdirSync(phys,{recursive:true});ctx.d[key]=path.join(root,leaf);fs.symlinkSync(phys,ctx.d[key],'junction');ctx[key]=phys;
  }
  ctx.wpath=path.join(ctx.worlds,'Fixture.json');const content=ch+' 合成世界';ctx.raw=' { "name":"Fixture", "foreign":9007199254740993123, "entries":{"0":{"uid":0,"content":'+JSON.stringify(content)+'}} }\r\n';fs.writeFileSync(ctx.wpath,ctx.raw);
  assert.equal(getUserTargetByType('world',ctx.d),ctx.worlds);assert.equal(readWorldInfoFile(ctx.d,'Fixture',false).entries['0'].content,content);
  const raw=Buffer.from(['{}',...Array.from({length:1000},(_,i)=>JSON.stringify({name:'Role',mes:ch+'-'+i}))].join('\r\n')+'\r\n');ctx.rev=sha(raw);
  const actorDir=path.join(ctx.chats,'Role');fs.mkdirSync(actorDir);const p=path.join(ctx.d.chats,'Role','Fixture.jsonl');fs.writeFileSync(p,raw);const fd=fs.openSync(p,'r');try{const idx=beginHistoryIndex();idx.opened(fd);idx.append(raw);idx.seal(p,fd,ctx.rev,{revision:ctx.rev});}finally{fs.closeSync(fd);}
  fs.writeFileSync(path.join(ctx.groups,'901.json'),JSON.stringify({id:'901',name:'Fixture',chats:['Group'],chat_id:'Group',members:['Role.png']}));fs.writeFileSync(path.join(ctx.groupChats,'Group.jsonl'),raw);
 }
 const app=express();app.use(express.json(),(req,res,next)=>{const ch=req.get('x-qa-context');if(!Object.hasOwn(fixtures,ch))return res.sendStatus(403);req.user={profile:{handle:ch},directories:fixtures[ch].d};next();});app.use('/w',worlds);app.use('/c',chats);
 const server=http.createServer(app);await bindFixtureLoopback(server);t.after(()=>{server.closeAllConnections();server.close();});
 const post=(ch,route,data)=>fetch('http://127.0.0.1:'+server.address().port+route,{method:'POST',headers:{'content-type':'application/json','x-qa-context':ch},body:JSON.stringify(data)});
 for(const ch of ['Web','QQ']){const f=fixtures[ch],user={version:1,account:ch};assert.deepEqual((await(await post(ch,'/w/list',{})).json()).map(e=>e.file_id),['Fixture']);
  assert.equal((await(await post(ch,'/w/get',{name:'Fixture'})).json()).entries[0].content,ch+' 合成世界');assert.deepEqual((await(await post(ch,'/w/courtyard-world/list',user)).json()).books,['Fixture']);
  const before=await(await post(ch,'/w/courtyard-world/read',{...user,name:'Fixture'})).json();assert.equal(before.revision,sha(f.raw));
  const w=await post(ch,'/w/courtyard-world/write',{...user,name:'Fixture',action:'edit',revision:before.revision,id:0,patch:{content:ch+' 已验证'}});assert.equal(w.status,200,await w.clone().text());assert.equal(fs.readFileSync(f.wpath,'utf8'),f.raw.replace(ch+' 合成世界',ch+' 已验证'));assert.equal((await post(ch,'/w/courtyard-world/write',{...user,name:'Fixture',action:'edit',revision:before.revision,id:0,patch:{content:'stale'}})).status,409);
  const resp=await post(ch,'/c/window',{avatar_url:'Role.png',file_name:'Fixture',revision:f.rev});assert.equal(resp.status,200,await resp.clone().text());const a=await resp.json();assert.equal(a.rows.length,24);assert.equal(a.rows.at(-1).mes,ch+'-999');assert.equal(a.coldBytes,0,'must reuse the index streamed through the logical account link');
  const b=await post(ch,'/c/window',{group_id:'901',file_name:'Group',revision:f.rev});assert.equal(b.status,200,await b.clone().text());assert.equal((await b.json()).rows.at(-1).mes,ch+'-999');assert.equal(sha(fs.readFileSync(path.join(f.chats,'Role','Fixture.jsonl'))),f.rev);
 }
});
