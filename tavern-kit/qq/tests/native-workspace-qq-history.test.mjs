import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawn} from 'node:child_process';import readline from 'node:readline';import {fileURLToPath} from 'node:url';import {bindingId} from '../core.mjs';
const fixture=fileURLToPath(new URL('./native-workspace-qq-fixture.mjs',import.meta.url));
test('read-only native QQ saved association, exact pref/account/role and row revision, no raw asset path',async t=>{
 const p=spawn(process.execPath,[fixture,'--history'],{stdio:['pipe','pipe','pipe'],windowsHide:true});let err='';p.stderr.on('data',x=>err+=x);
 const lines=readline.createInterface({input:p.stdout})[Symbol.asyncIterator]();
 t.after(async()=>{if(p.exitCode===null){p.stdin.write('stop\n');await Promise.race([new Promise(r=>p.once('exit',r)),new Promise(r=>setTimeout(r,2500))]);if(p.exitCode===null&&p.signalCode===null)p.kill();}});
 let i;while(!i){const x=await lines.next();assert.ok(!x.done,err);try{i=JSON.parse(x.value);}catch{}}
 const headers={Origin:i.origin,'Content-Type':'application/json'},raw=(r,b={})=>fetch(i.origin+'/native-api/'+r,{method:'POST',headers,body:JSON.stringify({version:1,account:'default-user',...b})});
 const first=await raw('session',{ticket:i.ticket});headers.Cookie=first.headers.get('set-cookie').split(';')[0];headers['X-Frost-Native-Session']=(await first.json()).proof;await raw('bootstrap');
 const get=async(r,b)=>{const x=await raw(r,b),j=await x.json();assert.equal(x.status,200,JSON.stringify(j));return j.data;};
 const state=await get('qq-state'),owner={qqAccount:'10001',revision:state.revision},id=bindingId('group','30123','10001'),other=bindingId('group','30123','10002');
 assert.equal(state.online,false);assert.equal((await raw('qq-history',{...owner,id:other})).status,403);assert.equal((await raw('qq-history',{...owner,qqAccount:'10002',id:other})).status,409);
 const h=await get('qq-history',{...owner,id});assert.equal(h.associated,true);assert.equal(h.total,2);assert.equal(h.rows[0].text,'已关联的原群历史一');assert.ok(!JSON.stringify(h).includes('/user/')&&!JSON.stringify(h).includes('另一账号历史不可见'));
 const media={...owner,id,historyRevision:h.historyRevision,index:0,attachment:0};const im=await get('qq-history-media',media);assert.equal(im.mime,'image/png');assert.equal(Buffer.from(im.data,'base64').subarray(0,8).toString('hex'),'89504e470d0a1a0a');
 assert.equal((await raw('qq-history-media',{...media,historyRevision:'0'.repeat(64)})).status,409);assert.equal((await raw('qq-history-media',{...media,index:1})).status,404);
 const older=await get('qq-history',{...owner,id,historyRevision:h.historyRevision,end:1});assert.equal(older.total,2);assert.equal(older.rows[0].text,'已关联的原群历史一');const now=await get('qq-state');assert.equal(now.online,false);assert.equal(now.revision,state.revision);
});

