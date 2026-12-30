import {test} from 'node:test';
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createHash} from 'node:crypto';
import {beginHistoryIndex,historySummary,readHistoryWindow,openHistoryWindow,readLatestHistoryAssistantForVoice} from '../../core/history-window.mjs';
const digest=x=>createHash('sha256').update(x).digest('hex');
function fixture(t,rows,trail=false){
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'frost-synthetic-window-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 const p=path.join(d,'x.jsonl'),s=Buffer.from(rows.join('\r\n')+(trail?'\r\n':''));fs.writeFileSync(p,s);return {p,s,revision:digest(s)};
}
const msg=i=>JSON.stringify({name:'合成角色甲',mes:'消息 '+i+' 天地🌏'.repeat(12)});
test('daily conversation keeps full visible body and original display metadata without changing preview or source bytes',async t=>{
 const full='独立合成正文🌏'.repeat(300),row={name:'合成角色',mes:full,is_user:false,is_system:false,send_date:'2023-05-12T21:32:00Z',gen_started:'2023-05-12T21:31:50Z',gen_finished:'2023-05-12T21:32:00Z',extra:{model:'fixture-model',api:'fixture-provider',reasoning:'仅合成记录',display_text:'仅合成显示文本'}};
 const {p,revision}=fixture(t,['{}',JSON.stringify(row)]);
 const brief=await openHistoryWindow(p),visible=await readHistoryWindow(p,{revision,view:'conversation'});
 assert.equal(brief.rows[0].mes.length,500);assert.equal(brief.rows[0].shortened,true);assert.equal(brief.rows[0].sentAt,undefined);
 assert.equal(visible.rows[0].mes,full);assert.equal(visible.rows[0].shortened,false);assert.equal(visible.rows[0].messageLength,full.length);
 assert.equal(visible.rows[0].sentAt,row.send_date);assert.equal(visible.rows[0].modelId,row.extra.model);assert.equal(visible.rows[0].provider,row.extra.api);assert.equal(visible.rows[0].displayText,row.extra.display_text);assert.equal(visible.rows[0].reasoning,row.extra.reasoning);
 assert.deepEqual((await openHistoryWindow(p,{view:'conversation'})).rows,visible.rows);
 await assert.rejects(readHistoryWindow(p,{revision,view:'arbitrary'}),{code:'HISTORY_CURSOR'});
 assert.equal(digest(fs.readFileSync(p)),revision);
});
for(const n of [1000,10000])test('synthetic '+n+': cold digest/last 24, warm previous/first, exact offsets and no original edit', async t=>{
 const {p,s,revision}=fixture(t,['\ufeff{"chat_metadata":{}}',...Array.from({length:n},(_,i)=>msg(i+1))],true);
 const start=performance.now(),a=await readHistoryWindow(p,{revision}),msCold=performance.now()-start;
 assert.equal(a.total,n);assert.equal(a.start,n-24);assert.equal(a.end,n);assert.equal(a.rows.at(-1).mes,JSON.parse(msg(n)).mes);assert.equal(a.coldBytes,s.length);
 const warm=performance.now(), b=await readHistoryWindow(p,{revision,end:a.start}), msWarm=performance.now()-warm;
 assert.equal(b.start,n-48);assert.equal(b.coldBytes,0);assert.ok(b.windowBytes<s.length/10);
 const c=await readHistoryWindow(p,{revision,end:24});assert.equal(c.rows[0].number,1);assert.equal(c.rows[0].mes,JSON.parse(msg(1)).mes);
 assert.equal(digest(fs.readFileSync(p)),revision);t.diagnostic(JSON.stringify({messages:n,fileBytes:s.length,firstPageRead:a.coldBytes+a.windowBytes,warmRead:b.windowBytes,warmResponse:Buffer.byteLength(JSON.stringify(b)),msCold,msWarm}));
});
test('existing streamed snapshot reused without second full scan; stale external same-length edit invalidates',async t=>{
 const {p,s,revision}=fixture(t,['{}',msg(2)]),i=beginHistoryIndex(),fd=fs.openSync(p,'r');try{i.opened(fd);i.append(s);i.seal(p,fd,revision,{revision});}finally{fs.closeSync(fd);}
 assert.deepEqual(historySummary(p),{revision});assert.equal((await readHistoryWindow(p,{revision})).coldBytes,0);
 const replace=p+'.next';fs.writeFileSync(replace,Buffer.from(s.toString().replace('消息 2','消息 3')));fs.renameSync(replace,p);
 assert.equal(historySummary(p),null);await assert.rejects(readHistoryWindow(p,{revision}),{code:'HISTORY_CHANGED'});assert.equal((await readHistoryWindow(p,{revision:digest(fs.readFileSync(p))})).rows[0].mes,JSON.parse(msg(3)).mes);
});
test('malformed/unknown/oversize bodies, boundaries and empty are non-destructive',async t=>{
 const {p,revision}=fixture(t,['{}','nojson','{"x":2}',JSON.stringify({name:'棠',mes:'字'.repeat(1000)})]);
 const a=await readHistoryWindow(p,{revision});assert.equal(a.rows.length,3);assert.ok(a.rows[0].mes.includes('没有'));assert.equal(a.rows[2].shortened,true);assert.equal(a.rows[2].mes.length,500);
 for(const opt of [{revision:'xx'},{revision,end:-1},{revision,limit:64},{revision,end:4}])await assert.rejects(readHistoryWindow(p,opt),{code:'HISTORY_CURSOR'});
 const huge=fixture(t,['{}',JSON.stringify({mes:'x'.repeat(3*1024*1024)})]);await assert.rejects(readHistoryWindow(huge.p,{revision:huge.revision}),{code:'HISTORY_LARGE_LINE'});assert.equal(digest(fs.readFileSync(huge.p)),huge.revision);
 for(const rows of [[],['{}']]){const r=fixture(t,rows);assert.equal((await readHistoryWindow(r.p,{revision:r.revision})).total,0);}
});

test('reselect current file without a revision: only the first open scans; replace invalidates old pages',async t=>{
 const {p,s,revision}=fixture(t,['{}',...Array.from({length:10000},(_,i)=>msg(i+1))]);
 const first=await openHistoryWindow(p),second=await openHistoryWindow(p);
 assert.equal(first.revision,revision);assert.equal(first.coldBytes,s.length);assert.equal(second.coldBytes,0);
 assert.deepEqual(first.rows,second.rows);assert.equal(second.rows.length,24);assert.equal(second.rows[0].number,9977);
 const changed=Buffer.from(s.toString('utf8').replace('消息 10000','改稿 10000'));assert.equal(changed.length,s.length);
 fs.writeFileSync(p+'.replace',changed);fs.renameSync(p+'.replace',p);
 const next=await openHistoryWindow(p);assert.equal(next.coldBytes,changed.length);assert.equal(next.revision,digest(changed));
 assert.match(next.rows.at(-1).mes,/改稿 10000/);assert.equal((await openHistoryWindow(p)).coldBytes,0);
 await assert.rejects(readHistoryWindow(p,{revision,end:24}),{code:'HISTORY_CHANGED'});
 await assert.rejects(readHistoryWindow(p,{end:24}),{code:'HISTORY_CURSOR'});
 await assert.rejects(openHistoryWindow(fixture(t,[]).p),{code:'history-empty'});
});

test('latest voice uses the existing sparse index across old pages, excludes media/system/users, and caches only the exact revision',async t=>{
 const row=v=>JSON.stringify(v),user=i=>row({is_user:true,mes:'合成用户 '+i+'x'.repeat(100)}),assistant=row({is_user:false,mes:'真正最近角色回复',extra:{reasoning:'合成推理'}});
 const history=['{}',...Array.from({length:9900},(_,i)=>user(i)),assistant,...Array.from({length:70},(_,i)=>i%2?row({is_user:false,is_system:true,mes:'合成系统 '+i}):user(i)),row({is_user:false,mes:'旧快捷不选媒体正文',extra:{media:[{}]}})];
 const {p,s,revision}=fixture(t,history,true);const first=await openHistoryWindow(p);assert.equal(first.rows.some(r=>r.number===9901),false);assert.equal(first.coldBytes,s.length);
 const result=await readLatestHistoryAssistantForVoice(p,{revision});assert.equal(result.line,9901);assert.equal(result.coldBytes,0);assert.ok(result.lookupBytes>0&&result.lookupBytes<s.length/10);assert.ok(!Object.hasOwn(result,'text'));
 assert.equal((await readHistoryWindow(p,{revision,end:first.start})).rows.some(r=>r.number===9901),false);
 const repeated=await readLatestHistoryAssistantForVoice(p,{revision});assert.equal(repeated.line,result.line);assert.equal(repeated.lookupBytes+repeated.coldBytes,0);
 fs.appendFileSync(p,row({is_user:false,mes:'全新合成角色回复'})+'\r\n');await assert.rejects(readLatestHistoryAssistantForVoice(p,{revision}),{code:'HISTORY_CHANGED'});
 const current=await openHistoryWindow(p);assert.equal((await readLatestHistoryAssistantForVoice(p,{revision:current.revision})).line,current.total);
 const none=fixture(t,['{}',...Array.from({length:65},(_,i)=>user(i))]);await openHistoryWindow(none.p);const empty=await readLatestHistoryAssistantForVoice(none.p,{revision:none.revision});assert.equal(empty.line,null);assert.equal((await readLatestHistoryAssistantForVoice(none.p,{revision:none.revision})).lookupBytes,0);
 t.diagnostic(JSON.stringify({rows:history.length-1,bytes:s.length,backwardsLookupBytes:result.lookupBytes,repeatedLookupBytes:repeated.lookupBytes}));
});
