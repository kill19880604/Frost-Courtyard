import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
const image=b=>({mimeType:'image/png',data:b.toString('base64')});
test('managed native Web two picked images, old local vision, actual bytes/JSONL, group scope, idempotence and cancellation',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const dir=path.join(f.storage,'Library','Images','Web'),old=fs.readFileSync(path.join(dir,'合成封面.png')),picked=[image(fs.readFileSync(path.join(f.roles,'actor-a.png'))),image(fs.readFileSync(path.join(f.roles,'actor-b.png')))],file=path.join(f.chats,'actor-b','原历史.jsonl');
 fs.appendFileSync(file,JSON.stringify({name:'合成主人',is_user:true,mes:'旧原位图片',extra:{media:[{type:'image',url:'/user/images/合成封面.png',title:'旧合成图',vision_input:true}]}})+'\n');
 async function login(){const h={Origin:s.origin,'Content-Type':'application/json'},raw=(r,b={})=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b})});
  const a=await raw('session',{ticket:s.ticket});h.Cookie=a.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await a.json()).proof;
  const get=async(r,b)=>{const res=await raw(r,b),j=await res.json();assert.equal(res.status,200,JSON.stringify(j));return j.data;};
  const stream=async b=>(await (await raw('turn-start',b)).text()).trim().split('\n').map(JSON.parse);await get('bootstrap');return {get,raw,stream};}
 s=await startFixture(f);let {get,raw,stream}=await login();const role={roleId:'actor-b.png',historyId:'原历史.jsonl'},r=await get('history-window',role),oldrow=r.rows.at(-1);assert.equal(oldrow.attachments[0].title,'旧合成图');
 const oldResponse=await raw('history-media-bytes',{...role,revision:r.revision,line:oldrow.number,index:0});assert.deepEqual(Buffer.from(await oldResponse.arrayBuffer()),old);
 const body={...role,revision:r.revision,requestId:randomUUID(),userText:'看两张合成图',createdAt:new Date().toISOString(),images:picked};const events=await stream(body);assert.equal(events.at(-1).type,'done',JSON.stringify(events));
 const sent=s.providerRequests[0],all=sent.messages.flatMap(m=>Array.isArray(m.content)?m.content:[]).filter(x=>x.type==='image_url');for(const im of [image(old),...picked])assert.ok(all.some(x=>x.image_url.url==='data:'+im.mimeType+';base64,'+im.data));
 const complete=fs.readFileSync(file,'utf8'),rows=complete.trim().split('\n').map(JSON.parse),current=rows.at(-2);assert.equal(current.extra.media.length,2);assert.ok(current.extra.media.every(m=>m.vision_input&&m.url.startsWith('/user/images/frost-native-chat/')));assert.equal(current.extra.frost_native_request.images.length,2);
 const latest=await get('history-window',role);for(let k=0;k<2;k++){const resp=await raw('history-media-bytes',{...role,revision:latest.revision,line:latest.total-1,index:k});assert.deepEqual(Buffer.from(await resp.arrayBuffer()),Buffer.from(picked[k].data,'base64'));}
 assert.equal((await stream(body)).at(-1).result.replayed,true);assert.equal((await stream({...body,images:[image(old)]})).at(-1).type,'error');assert.equal(s.providerRequests.length,1);
 const before=fs.readdirSync(path.join(dir,'frost-native-chat'),{recursive:true}).sort();
 const stop={...body,revision:latest.revision,requestId:randomUUID(),userText:'停止带图回复'};const res=await raw('turn-start',stop),reader=res.body.getReader(),first=await reader.read();assert.match(Buffer.from(first.value).toString(),/delta/);assert.equal((await get('turn-cancel',{...role,requestId:stop.requestId})).cancelled,true);let tail='';for(;;){const n=await reader.read();if(n.done)break;tail+=Buffer.from(n.value).toString();}assert.match(tail,/error/);assert.equal(fs.readFileSync(file,'utf8'),complete);assert.deepEqual(fs.readdirSync(path.join(dir,'frost-native-chat'),{recursive:true}).sort(),before);
 const g=await get('group-create',{name:'图片小群',members:['actor-b.png'],operationId:randomUUID()}),group={groupId:g.id,historyId:g.active+'.jsonl',groupRevision:g.revision},gw=await get('group-window',group);
 const ev=await stream({...group,roleId:role.roleId,revision:gw.revision,requestId:randomUUID(),createdAt:new Date().toISOString(),userText:'群图片',images:picked});assert.equal(ev.at(-1).type,'done',JSON.stringify(ev));const groupWin=await get('group-window',group);assert.equal(groupWin.rows[0].attachments.length,2);const gimage=await raw('history-media-bytes',{...group,revision:groupWin.revision,line:1,index:0});assert.deepEqual(Buffer.from(await gimage.arrayBuffer()),Buffer.from(picked[0].data,'base64'));
 await s.stop();s=await startFixture(f);({get,raw,stream}=await login());const restart=await get('history-window',role);assert.equal(restart.rows.at(-2).attachments.length,2);assert.equal(s.providerRequests.length,0);
});

