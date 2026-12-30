import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';import {setTimeout as wait} from 'node:timers/promises';
import {PNG} from 'pngjs';import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {splitDrawingPromptIssues,countPromptWords} from '../../../extensions/courtyard-workspace/drawing-motifs.js';
const sha=s=>createHash('sha256').update(s).digest('hex');
async function login(s){const headers={Origin:s.origin,'Content-Type':'application/json'},raw=(r,b={})=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers,body:JSON.stringify({version:1,account:'default-user',...b})});
 const h=await raw('session',{ticket:s.ticket});assert.equal(h.status,200);headers.Cookie=h.headers.get('set-cookie').split(';')[0];headers['X-Frost-Native-Session']=(await h.json()).proof;const get=async(r,b)=>{const p=await raw(r,b),j=await p.json();assert.equal(p.status,200,JSON.stringify({r,j}));return j.data;};await get('bootstrap');return {raw,get};}
const draft={engine:'krea2-turbo',prompt:'score_9, @ask, (soft light:1.2), a quiet blue room',negativePrompt:'soft light',description:'安静房间',width:1344,height:768,steps:8,cfg:1,loras:[]};
test('actual read-only native diagnostic same original Krea format, word count and explicit quick fix; stale or invented action refused',async t=>{
 const f=createFixture({write:true,owned:true,k2:true}),s=await startFixture(f);t.after(async()=>{await s.stop();f.cleanup();});const {raw,get}=await login(s),before=f.snapshot(),r=await get('tools-drawing-check',{draft});
 const old=splitDrawingPromptIssues(draft.prompt,{engine:draft.engine,negativePrompt:draft.negativePrompt,userText:draft.description,width:draft.width,height:draft.height,steps:draft.steps,cfg:draft.cfg});
 assert.equal(r.wordCount,countPromptWords(draft.prompt));assert.deepEqual(r.blocking,old.blocking);assert.deepEqual(r.warnings,old.warnings);assert.deepEqual(r.conflicts,old.conflicts);
 const conflictIndex=r.conflicts.findIndex(c=>c.actions?.some(a=>a.id==='clean-krea2-syntax'));assert.ok(conflictIndex>=0);
 const b={draft,reviewRevision:r.reviewRevision,conflictIndex,actionId:'clean-krea2-syntax'};
 assert.equal((await raw('tools-drawing-fix',{...b,draft:{...draft,prompt:'other draft'}})).status,409);
 assert.equal((await raw('tools-drawing-fix',{...b,actionId:'strip-canon-leak'})).status,404);
 const fix=await get('tools-drawing-fix',b);assert.equal(fix.command.prompt,'soft light, a quiet blue room');assert.equal(fix.command.negativePrompt,'soft light');assert.equal(fix.command.kind,'prompt');
 const cleared=await get('tools-drawing-check',{draft:{...draft,prompt:fix.command.prompt}});assert.ok(!cleared.conflicts.some(c=>c.id==='krea2-syntax-clash'));
 const header=await get('tools-drawing-check',{draft:{...draft,prompt:'[Subject] a quiet blue room'}});assert.ok(header.blocking.length);
 assert.deepEqual(f.snapshot(),before);assert.equal(s.providerRequests.length,0);
});
test('ephemeral actual discussion with same model/effort/frame/local image, second context, explicit adopt, no implicit write or model, repair original draft SHA and actual old fixed prompt wire',async t=>{
 const f=createFixture({write:true,owned:true,k2:true});let s=await startFixture(f);t.after(async()=>{await s.stop();f.cleanup();});let {raw,get}=await login(s);const before=f.snapshot(),st=await get('tools-state'),{source,modelId,effort,settingsRevision}=st.writing.selection,expected={source,modelId,effort,settingsRevision};
 const png=new PNG({width:2,height:2});png.data.fill(160);const images=[{mimeType:'image/png',data:PNG.sync.write(png).toString('base64')}],base={engine:'anima-turbo',description:'安静图书馆',referenceImages:images,expected,frame:{width:1344,height:768},loras:[],motif:'auto'},sessionId=randomUUID();
 const begin=async(message)=>{const requestId=randomUUID(),b={...base,sessionId,requestId,message};await get('tools-discussion-start',b);let v;for(let i=0;i<120;i++){v=await get('tools-discussion-status',{sessionId,requestId});if(['done','failed','cancelled'].includes(v.status))break;await wait(45);}assert.equal(v.status,'done',JSON.stringify(v));return v;};
 const one=await begin('先给我画面建议');assert.equal(one.turns.length,1);assert.match(one.proposal,/侧窗光/);assert.ok(s.providerRequests.length===1);
 const two=await begin('第二轮：改用冷色窗光');assert.equal(two.turns.length,2);assert.match(two.turns[1].reply,/第二轮补充/);assert.equal(s.providerRequests.length,2);const wire=s.providerRequests.at(-1);assert.equal(wire.model,modelId);assert.equal(wire.reasoning_effort,effort);assert.match(JSON.stringify(wire.messages),/先给我画面建议|本机合成建议/);assert.match(JSON.stringify(wire.messages),/1344×768/);assert.equal(wire.messages.at(-1).content.filter(x=>x.type==='image_url').length,1);
 const noDraft=await get('tools-state');assert.equal(noDraft.writing.recent.length,0);assert.deepEqual(f.snapshot(),before);
 const wrong=await raw('tools-writer-start',{...base,frame:{width:1328,height:768},requestId:randomUUID(),discussionSelection:{sessionId,revision:two.revision}});assert.equal(wrong.status,409);assert.equal(s.providerRequests.length,2);
 const waitWriter=async(body)=>{const requestId=randomUUID();await get('tools-writer-start',{...body,requestId});let v;for(let i=0;i<120;i++){v=await get('tools-writer-status',{requestId});if(['done','failed','cancelled'].includes(v.status))break;await wait(45);}assert.equal(v.status,'done',JSON.stringify(v));return v;};
 const adopted=await waitWriter({...base,discussionSelection:{sessionId,revision:two.revision}});assert.equal(adopted.adopted,true);assert.deepEqual(adopted.frame,base.frame);assert.match(JSON.stringify(s.providerRequests.at(-1).messages),/柔和侧窗光|第二轮/);assert.equal(s.providerRequests.length,3);
 const repairDraft={...draft,engine:base.engine,description:base.description,prompt:'bright daylight and a starry night sky, quiet room',negativePrompt:'bad anatomy',steps:10,cfg:1};
 const review=await get('tools-drawing-check',{draft:repairDraft}),conflictIndex=review.conflicts.findIndex(c=>c.actions?.some(a=>a.id==='rewrite-conflicts'));assert.ok(conflictIndex>=0);
 const repair={draft:repairDraft,reviewRevision:review.reviewRevision,conflictIndex,actionId:'rewrite-conflicts'};
 assert.equal((await raw('tools-writer-start',{...base,requestId:randomUUID(),repair:{...repair,draft:{...repairDraft,prompt:'changed'}}})).status,409);
 const repaired=await waitWriter({...base,repair});assert.deepEqual(repaired.repairOrigin,{promptSha:sha(repairDraft.prompt),negativeSha:sha(repairDraft.negativePrompt)});const repairWire=JSON.stringify(s.providerRequests.at(-1).messages);assert.match(repairWire,/定点冲突纠偏模式/);assert.match(repairWire,/bright daylight and a starry night sky/);assert.match(repairWire,/昼夜光影互相矛盾/);assert.equal(s.providerRequests.length,4);assert.deepEqual(f.snapshot(),before);
 await s.stop();s=await startFixture(f);({raw,get}=await login(s));assert.equal((await raw('tools-discussion-status',{sessionId,requestId:two.requestId})).status,404);assert.equal((await get('tools-state')).writing.recent.length,2);assert.equal(s.providerRequests.length,0);
});

