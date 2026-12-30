import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {importCard,write} from '../../characters/card.mjs';

async function login(s){
 const h={Origin:s.origin,'Content-Type':'application/json'};
 const route=(r,body)=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...body})});
 const first=await route('session',{ticket:s.ticket});h.Cookie=first.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await first.json()).proof;
 const get=async(r,b)=>{const p=await route(r,b),j=await p.json();assert.equal(p.status,200,JSON.stringify(j));return j.data;};
 const stream=async b=>{const response=await route('turn-start',b),rows=(await response.text()).trim().split('\n').map(JSON.parse);assert.equal(rows.at(-1).type,'done',JSON.stringify(rows));return rows.at(-1).result;};
 await get('bootstrap');return {get,stream};
}
function request(scope,revision,extra){return {...scope,revision,requestId:randomUUID(),createdAt:new Date().toISOString(),...extra};}
const word='FROST_NEUTRAL_ACTIVATION_KEY';
const literal=word+' {{outlet::neutral}}';
const open='OUTLET_OPEN';
const close='OUTLET_CLOSE';
function prepare(f){
 const settingsFile=path.join(f.web,'settings.json'),settings=JSON.parse(fs.readFileSync(settingsFile));
 settings.tags=[{id:'tag-a',name:'合成甲'},{id:'tag-b',name:'合成乙'}];
 settings.tag_map={'actor-a.png':['tag-a'],'actor-b.png':['tag-b']};
 fs.writeFileSync(settingsFile,JSON.stringify(settings));
 const paths=[settingsFile];
 for(const name of ['a','b']){
  const file=path.join(f.roles,'actor-'+name+'.png'),old=fs.readFileSync(file),record=importCard(old).card;
  const card=record.data||record;card.creator_notes='CREATOR_'+name.toUpperCase()+'_KEY';
  card.extensions={...card.extensions,world:'A 世界书',depth_prompt:{prompt:'DEPTH_'+name.toUpperCase()+'_KEY',depth:2,role:'system'}};
  card.system_prompt=open+' {{outlet:: neutral }} '+close+' {{OUTLET::missing}}';
  fs.writeFileSync(file,write(old,JSON.stringify(record)));paths.push(file);
 }
 const entries={},add=(content,extra={})=>{const uid=Object.keys(entries).length;entries[uid]={uid,key:[word],keysecondary:[],content,disable:false,constant:false,selective:false,order:100,position:0,useProbability:false,probability:100,...extra};};
 add('LORE_NORMAL',{triggers:['normal']});
 add('LORE_REGEN',{triggers:['regenerate']});
 add('LORE_SWIPE',{triggers:['swipe']});
 add('LORE_ROLE_A',{characterFilter:{isExclude:false,names:['actor-a'],tags:[]}});
 add('LORE_ROLE_B',{characterFilter:{isExclude:false,names:['actor-b'],tags:[]}});
 add('LORE_TAG_A',{characterFilter:{isExclude:false,names:[],tags:['tag-a']}});
 add('LORE_TAG_B',{characterFilter:{isExclude:false,names:[],tags:['tag-b']}});
 add('LORE_DEPTH_A',{key:['DEPTH_A_KEY'],matchCharacterDepthPrompt:true});
 add('LORE_DEPTH_B',{key:['DEPTH_B_KEY'],matchCharacterDepthPrompt:true});
 add('LORE_CREATOR_A',{key:['CREATOR_A_KEY'],matchCreatorNotes:true});
 add('LORE_CREATOR_B',{key:['CREATOR_B_KEY'],matchCreatorNotes:true});
 add('LORE_OUTLET_HIGH',{position:7,outletName:'neutral',order:120});
 add('LORE_OUTLET_LOW',{position:7,outletName:'neutral',order:80});
 add('LORE_PRIVATE_PERSONA',{key:['真实原位合成人设'],matchPersonaDescription:true});
 const book=path.join(f.worlds,'A 世界书.json');fs.writeFileSync(book,JSON.stringify({entries}));paths.push(book);
 return paths.map(p=>[p,fs.readFileSync(p)]);
}
function system(req){return req.messages.filter(x=>x.role==='system').map(x=>x.content).join('\n');}
function verify(req,actor,trigger,{group=false}={}){
 const text=system(req),other=actor==='A'?'B':'A';
 assert.match(text,new RegExp('LORE_'+trigger));for(const missing of ['NORMAL','REGEN','SWIPE'].filter(x=>x!==trigger))assert.doesNotMatch(text,new RegExp('LORE_'+missing));
 for(const marker of ['ROLE','TAG','DEPTH','CREATOR']){assert.match(text,new RegExp('LORE_'+marker+'_'+actor));assert.doesNotMatch(text,new RegExp('LORE_'+marker+'_'+other));}
 assert.ok(text.includes(open+' LORE_OUTLET_HIGH\nLORE_OUTLET_LOW '+close+' '),text);
 assert.equal(text.split('LORE_OUTLET_HIGH').length-1,1);assert.equal(text.split('LORE_OUTLET_LOW').length-1,1);
 assert.doesNotMatch(text,/\{\{[Oo][Uu][Tt][Ll][Ee][Tt]::/);
 if(group)assert.doesNotMatch(text,/LORE_PRIVATE_PERSONA|真实原位合成人设/);else assert.match(text,/LORE_PRIVATE_PERSONA/);
 assert.equal(req.messages.at(-1).role,'user');assert.equal(req.messages.at(-1).content,literal);
}
test('actual isolated owned Web solo and group use legacy trigger, filename stem, avatar tags, depth, creator and named outlet; swipe only selects',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const preserved=prepare(f),privateB=path.join(f.chats,'actor-b','原历史.jsonl'),privateBBytes=fs.readFileSync(privateB);
 s=await startFixture(f);const {get,stream}=await login(s);
 const a={roleId:'actor-a.png',historyId:'原历史.jsonl'};
 let w=await get('history-window',a);await stream(request(a,w.revision,{userText:literal}));assert.equal(s.providerRequests.length,1);verify(s.providerRequests[0],'A','NORMAL');
 w=await get('history-window',a);await stream(request(a,w.revision,{regenerateLine:w.total}));assert.equal(s.providerRequests.length,2);verify(s.providerRequests[1],'A','REGEN');
 w=await get('history-window',a);const chosen=await get('history-swipe',{...a,revision:w.revision,line:w.total,index:0});assert.equal(chosen.index,0);assert.equal(s.providerRequests.length,2);
 const group=await get('group-create',{name:'合成双角色群',members:['actor-a.png','actor-b.png'],operationId:randomUUID()});
 const gs={groupId:group.id,groupRevision:group.revision,historyId:group.active+'.jsonl'};
 w=await get('group-window',gs);await stream(request({...gs,roleId:'actor-b.png'},w.revision,{userText:literal}));assert.equal(s.providerRequests.length,3);verify(s.providerRequests[2],'B','NORMAL',{group:true});
 w=await get('group-window',gs);await stream(request({...gs,roleId:'actor-b.png'},w.revision,{regenerateLine:w.total}));assert.equal(s.providerRequests.length,4);verify(s.providerRequests[3],'B','REGEN',{group:true});
 w=await get('group-window',gs);await get('history-swipe',{...gs,roleId:'actor-b.png',revision:w.revision,line:w.total,index:0});assert.equal(s.providerRequests.length,4);
 for(const [p,b] of preserved)assert.deepEqual(fs.readFileSync(p),b,p);
 assert.deepEqual(fs.readFileSync(privateB),privateBBytes);
});


test('actual native formatting settings accepts only named textual outlet macro; saved template and literal current user reach provider separately',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const settingsFile=path.join(f.web,'settings.json'),book=path.join(f.worlds,'A 世界书.json'),keyword='TEMPLATE_NEUTRAL_KEY';
 const entries=Object.fromEntries(['TEMPLATE_OUTLET_HIGH','TEMPLATE_OUTLET_LOW'].map((content,uid)=>[uid,{uid,key:[keyword],keysecondary:[],content,disable:false,constant:false,selective:false,order:120-uid*40,position:7,outletName:'合成出口',useProbability:false,probability:100}]));
 fs.writeFileSync(book,JSON.stringify({entries}));const rawBook=fs.readFileSync(book);
 s=await startFixture(f);const h={Origin:s.origin,'Content-Type':'application/json'},route=(r,b)=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b})});
 const first=await route('session',{ticket:s.ticket});h.Cookie=first.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await first.json()).proof;
 const get=async(r,b)=>{const p=await route(r,b),j=await p.json();assert.equal(p.status,200,JSON.stringify(j));return j.data;};
 await get('bootstrap');const before=await get('settings-read');
 const template='{{character}}\n{{system}}\nTPL_OPEN {{OUTLET:: 合成出口 }} TPL_CLOSE {{outlet::没有找到}}';
 const saved=await get('settings-save',{revision:before.revision,section:'format',patch:{systemTemplate:template,systemPrompt:'合成模板系统正文'}});
 assert.equal(saved.systemTemplate,template);assert.equal(JSON.parse(fs.readFileSync(settingsFile)).extension_settings.courtyardWorkspace.nativeFormattingV1.systemTemplate,template);
 const stored=fs.readFileSync(settingsFile);
 for(const value of ['{{ordinary-unknown-placeholder}}','{{outlet::}}','{{outlet::   }}','{{outlet::{{character}}}}']){
  const bad=await route('settings-save',{revision:saved.revision,section:'format',patch:{systemTemplate:value}});assert.equal(bad.status,400);assert.deepEqual(fs.readFileSync(settingsFile),stored);
 }
 const scope={roleId:'actor-a.png',historyId:'原历史.jsonl'},w=await get('history-window',scope),literal=keyword+' {{outlet::合成出口}}';
 const response=await route('turn-start',{...scope,revision:w.revision,userText:literal,requestId:randomUUID(),createdAt:new Date().toISOString()}),events=(await response.text()).trim().split('\n').map(JSON.parse);
 assert.equal(events.at(-1).type,'done',JSON.stringify(events));assert.equal(s.providerRequests.length,1);
 const wire=s.providerRequests[0].messages,actual=wire.filter(m=>m.role==='system').map(m=>m.content).join('\n');
 assert.match(actual,/合成模板系统正文/);assert.ok(actual.includes('TPL_OPEN TEMPLATE_OUTLET_HIGH\nTEMPLATE_OUTLET_LOW TPL_CLOSE '),actual);assert.doesNotMatch(actual,/\{\{(?:outlet|OUTLET)::/);
 for(const item of ['TEMPLATE_OUTLET_HIGH','TEMPLATE_OUTLET_LOW'])assert.equal(actual.split(item).length-1,1);
 assert.equal(wire.at(-1).content,literal);assert.deepEqual(fs.readFileSync(book),rawBook);
});
