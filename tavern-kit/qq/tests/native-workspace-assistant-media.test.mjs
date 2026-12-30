import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';import {createNativeReadonlyRepository} from '../../native-workspace/repository.mjs';
test('terminal confirmed Web tool artifact attachment in assistant JSONL, old actual image/audio playback and no vision recirculation',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const paths={managed:true,managedProfile:'synthetic',storageRoot:f.storage,webDataDir:f.web,workspaceFile:path.join(f.storage,'Data','Settings','Bridge','workspace.json')};
 const repo=createNativeReadonlyRepository(paths,{writeEnabled:true}),roleId='actor-b.png',historyId='原历史.jsonl',dir=path.join(f.storage,'Library','Images','Web'),audioDir=path.join(f.storage,'Library','Audio','Web');
 const png=fs.readFileSync(path.join(dir,'合成封面.png')),wav=fs.readFileSync(path.join(audioDir,'静音样本.wav')),a='agent-'+randomUUID()+'.png',v='agent-'+randomUUID()+'.wav';fs.writeFileSync(path.join(dir,a),png);fs.writeFileSync(path.join(audioDir,v),wav);
 const old=await repo.historyWindow(roleId,historyId);const scope={roleId,historyId},b={...scope,revision:old.revision,requestId:randomUUID(),userText:'请看独立工具结果',assistantText:'',modelId:'synthetic-only',createdAt:new Date().toISOString(),artifacts:[{type:'image',url:'/user/images/'+a},{type:'audio',url:'/user/files/'+v}]};
 const result=repo.writes.appendTurn(b),next=repo.writes.prepareTurn({...scope,revision:result.revision,requestId:randomUUID(),userText:'下一轮普通话'});assert.equal(next.history.at(-1).role,'assistant');assert.equal(next.history.at(-1).content,'');
 const row=JSON.parse(fs.readFileSync(path.join(f.chats,'actor-b',historyId),'utf8').trim().split('\n').at(-1));assert.equal(row.extra.media.length,2);assert.ok(row.extra.media.every(m=>m.source==='generated'&&m.vision_input===undefined));
 s=await startFixture(f);const h={Origin:s.origin,'Content-Type':'application/json'},post=(r,x={})=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({account:'default-user',version:1,...x})});
 const initial=await post('session',{ticket:s.ticket});h.Cookie=initial.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await initial.json()).proof;await post('bootstrap');
 const win=(await (await post('history-window',scope)).json()).data;assert.equal(win.rows.at(-1).attachments.length,2);
 for(const [index,bytes,mime] of [[0,png,'image/png'],[1,wav,'audio/wav']]){const x=await post('history-media-bytes',{...scope,revision:win.revision,line:win.total,index});assert.equal(x.status,200);assert.equal(x.headers.get('content-type'),mime);assert.deepEqual(Buffer.from(await x.arrayBuffer()),bytes);}
 assert.equal(s.providerRequests.length,0);
});

