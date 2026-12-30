import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';

test('ordinary legacy slash-keyword text on the actual isolated Web wire; original flags, escaped slash, invalid plaintext fallback, no extension callbacks',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const settings=path.join(f.web,'settings.json'),d=JSON.parse(fs.readFileSync(settings));d.world_info_settings={world_info_depth:1,world_info_include_names:false,world_info_case_sensitive:true,world_info_match_whole_words:true};fs.writeFileSync(settings,JSON.stringify(d));
 const specs=[
  [['/雪.*风/u'],'REGEX_ZH'],
  [['/moon/gi'],'REGEX_CASE_FLAG'],
  [['/moon/'],'REGEX_CASE_NO_FLAG'],
  [['/blue\\/sky/'],'REGEX_SLASH'],
  [['/literal'],'REGEX_LITERAL_FORMAT'],
  [['/[broken/'],'REGEX_LITERAL_SYNTAX'],
  [['雪'],'REGEX_SECONDARY',{selective:true,selectiveLogic:3,keysecondary:['/quiet\\s+garden/i','/MOON/g']}],
  [['雪'],'REGEX_SECONDARY_NO',{selective:true,selectiveLogic:3,keysecondary:['/quiet\\s+garden/i','/not-here/']}]
 ];
 const book=path.join(f.worlds,'A 世界书.json'),entries=Object.fromEntries(specs.map(([key,content,opts],uid)=>[uid,{uid,key,keysecondary:[],content,order:100,position:0,constant:false,disable:false,selective:false,useProbability:false,probability:100,...opts}]));
 fs.writeFileSync(book,JSON.stringify({entries}));const original=fs.readFileSync(book);
 s=await startFixture(f);const h={Origin:s.origin,'Content-Type':'application/json'},route=(r,b)=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b})});
 const first=await route('session',{ticket:s.ticket});h.Cookie=first.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await first.json()).proof;
 const get=async(r,b)=>{const p=await route(r,b),j=await p.json();assert.equal(p.status,200,JSON.stringify(j));return j.data;};
 await get('bootstrap');const scope={roleId:'actor-a.png',historyId:'原历史.jsonl'};
 const userText='雪花随风，MOON quiet garden blue/sky /literal /[broken/ 雪';
 for(let i=0;i<2;i++){
  const w=await get('history-window',scope),p=await route('turn-start',{...scope,revision:w.revision,userText,requestId:randomUUID(),createdAt:new Date().toISOString()}),events=(await p.text()).trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1).type,'done',JSON.stringify(events));assert.equal(s.providerRequests.length,i+1);
  const actual=s.providerRequests.at(-1).messages,system=actual.filter(x=>x.role==='system').map(x=>x.content).join('\n');
  for(const marker of ['REGEX_ZH','REGEX_CASE_FLAG','REGEX_SLASH','REGEX_LITERAL_FORMAT','REGEX_LITERAL_SYNTAX','REGEX_SECONDARY'])assert.match(system,new RegExp('\\b'+marker+'\\b'));
  for(const marker of ['REGEX_CASE_NO_FLAG','REGEX_SECONDARY_NO'])assert.doesNotMatch(system,new RegExp('\\b'+marker+'\\b'));
  assert.equal(actual.at(-1).content,userText);
 }
 assert.deepEqual(fs.readFileSync(book),original);
});
