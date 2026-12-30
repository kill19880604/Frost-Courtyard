import {test} from 'node:test';import assert from 'node:assert/strict';
import {compareConflict,downloadComparedChat} from '../../../SillyTavern/public/scripts/frost-revisions.js';
const lines=rows=>rows.map(x=>JSON.stringify(x));
test('bounded cooperative comparison counts all changes but renders only 20 recent excerpts; disk and editor untouched',async()=>{
 const n=4097,head={chat_metadata:{vendor:'hello'}};
 const disk=[head,...Array.from({length:n},(_,i)=>({name:'F',mes:'disk '+i+' '+('x'.repeat(700))}))];
 const edit=lines([head,...Array.from({length:n-1},(_,i)=>({name:'F',mes:'draft '+i+' '+('y'.repeat(700))}))]);const before=[disk[41].mes,edit[41]];
 let yields=0;const result=await compareConflict(disk,edit,{yieldControl:async()=>{yields++;}});
 assert.equal(result.nr,n);assert.equal(result.nl,n-1);assert.equal(result.changed,n);assert.equal(result.rows.length,20);assert.deepEqual([result.rows[0].number,result.rows.at(-1).number],[n-19,n]);assert.ok(yields>=31);
 assert.ok(result.rows[0].disk.includes('…')&&result.rows[0].disk.length<520);assert.match(result.rows.at(-1).local,/没有这条/);assert.deepEqual(before,[disk[41].mes,edit[41]]);
 let turns=0;const cancelled=await compareConflict(disk,edit,{yieldControl:async()=>{turns++;},active:()=>false});assert.equal(cancelled,null);assert.equal(turns,1);
});
test('identical content is not a body change; metadata-only differences, headerless history and literal backslash-n stay distinguished',async()=>{
 const h={chat_metadata:{v:1}},r={name:'F',mes:'literal '+String.raw`\n`,extra:{one:1}};
 const same=await compareConflict([h,r],lines([h,r]));assert.equal(same.changed,0);assert.equal(same.other,0);assert.deepEqual(same.rows,[]);
 const metadata=await compareConflict([h,r],lines([{chat_metadata:{v:2}},{...r,extra:{one:2}}]));assert.equal(metadata.nr,1);assert.equal(metadata.changed,0);assert.equal(metadata.other,1);assert.notDeepEqual(metadata.diskHeader,JSON.parse(metadata.editHeader));
 const old=await compareConflict([r],lines([{...r,mes:'new'}]));assert.equal(old.nr,1);assert.equal(old.nl,1);assert.equal(old.diskHeader,null);assert.match(old.rows[0].disk,/literal \\n/);
});
test('disk download asks for exact bytes only of the compared revision and refuses a newer disk response',async t=>{
 const owner={is_group:true,file:'history.jsonl',group_id:'synthetic'},raw=Buffer.from('\ufeff { "test" : 4 }\r\n');
 let request;const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async(url,opts)=>{request={url,opts};return new Response(raw);};
 const blob=await downloadComparedChat(()=>({'fixture':'yes'}),owner,'seen-revision');
 assert.deepEqual(Buffer.from(await blob.arrayBuffer()),raw);assert.equal(request.url,'/api/chats/export');assert.deepEqual(JSON.parse(request.opts.body),{...owner,revision:'seen-revision',format:'bytes'});
 globalThis.fetch=async()=>new Response(null,{status:409});
 await assert.rejects(downloadComparedChat(()=>({}),owner,'seen-revision'),/已变化/);await assert.rejects(downloadComparedChat(()=>({}),owner,'missing'),/没有可下载/);
});
