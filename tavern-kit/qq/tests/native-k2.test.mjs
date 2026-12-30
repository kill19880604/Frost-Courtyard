import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {setTimeout as wait} from 'node:timers/promises';
import {createK2Library} from '../../drawing/k2-library.mjs';
import {createNativeK2} from '../../native-workspace/native-k2.mjs';
import {formatAspectRule} from '../../../extensions/courtyard-workspace/drawing-motifs.js';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
const root=f=>path.join(f.storage,'Data','Settings','Bridge','k2-editorial');
async function service(t,f){const s=await startFixture(f);t.after(async()=>{await s.stop();f.cleanup();});const headers={Origin:s.origin,'Content-Type':'application/json'};
 const raw=(route,b={})=>fetch(s.origin+'/native-api/'+route,{method:'POST',headers,body:JSON.stringify({version:1,account:'default-user',...b})});
 const first=await raw('session',{ticket:s.ticket});assert.equal(first.status,200);headers.Cookie=first.headers.get('set-cookie').split(';')[0];headers['X-Frost-Native-Session']=(await first.json()).proof;
 const get=async(route,b)=>{const r=await raw(route,b),d=await r.json();assert.equal(r.status,200,route+' '+JSON.stringify(d));return d.data;};await get('bootstrap');return {raw,get,s};}
test('same original K2 catalogue filtering/metadata/thumbs and local assembly, native reads fixed original data only',async t=>{
 const f=createFixture({write:true,k2:true}),before=f.snapshot(),old=createK2Library({dir:root(f)}),{get,raw,s}=await service(t,f),meta=await get('tools-k2-meta');
 assert.deepEqual({...meta,revision:undefined},{...old.meta(),revision:undefined});
 assert.deepEqual(await get('tools-k2-motifs',{q:'copper',genre:'room',series:'indus',aspect:'landscape',limit:12,offset:0}),old.searchMotifs({q:'copper',genre:'room',series:'indus',aspect:'landscape',limit:12,offset:0}));
 assert.deepEqual(await get('tools-k2-motif',{id:'fixture-lamp'}),old.getMotif('fixture-lamp'));
 assert.deepEqual(await get('tools-k2-characters',{q:'铜灯向导',limit:12}),old.searchCharacters({q:'铜灯向导',limit:12}));
 assert.deepEqual(await get('tools-k2-outfits',{q:'蓝外套'}),old.searchOutfits({q:'蓝外套'}));
 for(const [kind,id,leaf] of [['motif','fixture-lamp','thumbs/motifs/lamp.webp'],['char','k2:fixture_copper','thumbs/anima/copper.webp']]){
  const thumb=await get('tools-k2-thumb',{kind,id});assert.equal(thumb.type,'image/webp');assert.deepEqual(Buffer.from(thumb.base64,'base64'),fs.readFileSync(path.join(root(f),leaf)));}
 const selection={motifId:'fixture-lamp',characterIds:['k2:fixture_copper'],outfitId:'fixture-jacket',revision:meta.revision,aspect:'landscape'};
 for(const density of ['full','editorial','compact']){
 const value=await get('tools-k2-assemble',{selection,description:'A calm table.',density});
 assert.deepEqual(value,old.assembleK2Prompt({motifId:selection.motifId,characterIds:selection.characterIds,outfitId:selection.outfitId,customText:'A calm table.',aspect:selection.aspect,density}));assert.match(value.prompt,/TEST-LANTERN/);assert.match(value.prompt,/blue jacket/i);}
 assert.equal((await raw('tools-k2-assemble',{selection:{...selection,outfitId:'unselected'},description:'',density:'full'})).status,409);assert.equal((await raw('tools-k2-thumb',{kind:'char',id:'copper.webp'})).status,404);
 assert.equal((await raw('tools-k2-assemble',{selection:{...selection,revision:'0'.repeat(64)},description:'',density:'full'})).status,409);
 assert.deepEqual(f.snapshot(),before);assert.equal(s.providerRequests.length,0);
});
test('selected K2 atlas enters the exact original writer via a real local provider, not a renderer-provided prompt',async t=>{
 const f=createFixture({write:true,owned:true,k2:true}),{get,s}=await service(t,f),meta=await get('tools-k2-meta'),state=await get('tools-state');
 const {source,modelId,effort,settingsRevision}=state.writing.selection,expected={source,modelId,effort,settingsRevision};
 const selection={motifId:'fixture-lamp',characterIds:['k2:fixture_copper'],outfitId:'fixture-jacket',revision:meta.revision,aspect:'landscape'};
 const b={requestId:randomUUID(),engine:'anima-turbo',description:'安静的铜灯向导',referenceImages:[],expected,motif:'auto',k2Selection:selection,frame:{width:1344,height:768}};
 await get('tools-writer-start',b);let row;for(let i=0;i<120;i++){row=await get('tools-writer-status',{requestId:b.requestId});if(['done','failed'].includes(row.status))break;await wait(40);}
 assert.equal(row.status,'done',JSON.stringify(row));assert.deepEqual(row.k2Selection,selection);assert.deepEqual(row.frame,b.frame);assert.ok(s.providerRequests.length>=1);
 const wire=s.providerRequests.flatMap(x=>x.messages).map(x=>typeof x.content==='string'?x.content:JSON.stringify(x.content)).join('\n');
 assert.match(wire,/TEST-LANTERN|Distinct copper arcs/);assert.match(wire,/blue jacket/);assert.match(wire,/铜灯向导|Copper Guide/);assert.ok(wire.includes(formatAspectRule('1344×768'))&&wire.includes('1344×768'));
 const count=s.providerRequests.length;const stale={...b,requestId:randomUUID(),k2Selection:{...selection,revision:'0'.repeat(64)}};await get('tools-writer-start',stale);
 for(let i=0;i<80;i++){row=await get('tools-writer-status',{requestId:stale.requestId});if(row.status==='failed')break;await wait(35);}
 assert.equal(row.status,'failed');assert.equal(s.providerRequests.length,count);
});
test('local catalogue updates invalidate previously displayed selection and absent archive remains harmless',t=>{
 const f=createFixture({write:true,k2:true});t.after(f.cleanup);const k=createNativeK2({storageRoot:f.storage}),meta=k.dispatch('tools-k2-meta',{}),selection={motifId:'fixture-lamp',characterIds:[],outfitId:'',revision:meta.revision,aspect:'portrait'};
 assert.ok(k.resolve(selection).customMotif);const file=path.join(root(f),'presets','seeds_extra.json');fs.appendFileSync(file,' ');assert.throws(()=>k.resolve(selection),{status:409});assert.notEqual(k.dispatch('tools-k2-meta',{}).revision,meta.revision);
 const fresh=createFixture({write:true});t.after(fresh.cleanup);const empty=createNativeK2({storageRoot:fresh.storage});assert.equal(empty.dispatch('tools-k2-meta',{}).available,false);assert.deepEqual(empty.resolve(null,'合成场景',true).archiveCharacters,[]);
});
