import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {resolveNativePersonaNote} from '../../native-workspace/persona-note.mjs';
const base={roleId:'actor-b.png',settings:{},meta:{},userMessages:2};
const persona=(position,depth=1,role=2)=>({values:{description:'F11独聊人设定位',position,depth,role}});
test('frozen persona positions and in-chat note interval, per-role before/after, unsupported placement refuses instead of moving text',()=>{
 const d=resolveNativePersonaNote({...base,persona:persona(4)});assert.deepEqual(d.personaDepth,{content:'F11独聊人设定位',depth:1,role:'assistant'});assert.equal(d.persona,undefined);
 for(const k of [0,1])assert.equal(resolveNativePersonaNote({...base,persona:persona(k)}).persona.description,'F11独聊人设定位');
 assert.equal(resolveNativePersonaNote({...base,persona:persona(9)}).persona,undefined);
 const settings={extension_settings:{note:{default:'默认注',defaultInterval:2,defaultRole:1,allowWIScan:true,chara:[{name:'actor-b',useChara:true,position:1,prompt:'B专属注'},{name:'actor-a',useChara:true,position:0,prompt:'A秘密'}]}}};
 const top=resolveNativePersonaNote({...base,persona:persona(2),settings});assert.deepEqual(top.authorNote,{content:'B专属注\n默认注',depth:4,role:1,personaPosition:'top',personaContent:'F11独聊人设定位'});assert.equal(top.authorNoteScan,'B专属注\n默认注');
 const bottom=resolveNativePersonaNote({...base,persona:persona(3),settings});assert.equal(bottom.authorNote.personaPosition,'bottom');
 assert.equal(resolveNativePersonaNote({...base,persona:persona(2),settings,userMessages:3}).authorNote,undefined);
 assert.equal(resolveNativePersonaNote({...base,persona:persona(2),meta:{note_interval:0}}).authorNote,undefined);
 assert.equal(resolveNativePersonaNote({...base,persona:persona(2),meta:{note_position:2}}).authorNote.relativeMain.placement,'start');assert.throws(()=>resolveNativePersonaNote({...base,persona:persona(2),meta:{note_position:2},settings:{oai_settings:{prompt_order:[{character_id:100001,order:[{identifier:'main',enabled:true}]}]}}}),/未猜测主提示位置/);
});
async function login(s){
 const h={Origin:s.origin,'Content-Type':'application/json'},post=(r,b)=>fetch(s.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b})});
 const first=await post('session',{ticket:s.ticket});h.Cookie=first.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await first.json()).proof;
 const get=async(r,b)=>{const p=await post(r,b),j=await p.json();assert.equal(p.status,200,JSON.stringify(j));return j.data;};await get('bootstrap');
 return {get,stream:async b=>(await(await post('turn-start',b)).text()).trim().split('\n').map(JSON.parse)};
}
test('actual owned HTTP scope sends persona at its intended depth or author note top/bottom, interval skips, group does not inherit owner note',async t=>{
 const f=createFixture({write:true,owned:true});let s;t.after(async()=>{try{await s?.stop();}finally{f.cleanup();}});
 const settingsFile=path.join(f.web,'settings.json'),b={roleId:'actor-b.png',historyId:'原历史.jsonl'},p=path.join(f.chats,'actor-b',b.historyId);
 function configure(position,interval=1){
  const settings=JSON.parse(fs.readFileSync(settingsFile,'utf8'));const active=settings.user_avatar,original=settings.power_user.persona_descriptions[active];Object.assign(original,persona(position).values);
  settings.extension_settings??={};settings.extension_settings.note={default:'F11已核作者注',defaultPosition:1,defaultInterval:interval,defaultDepth:1,defaultRole:0,chara:[{name:'actor-b',useChara:true,position:1,prompt:'F11本角色作者注'},{name:'actor-a',useChara:true,position:0,prompt:'F11其他角色作者注'}]};fs.writeFileSync(settingsFile,JSON.stringify(settings));
 }
 const original=fs.readFileSync(p,'utf8').split('\n').filter(Boolean)[0];
 fs.writeFileSync(p,[original,JSON.stringify({name:'合成人',is_user:true,mes:'F11旧问题'}),JSON.stringify({name:'合成角色',is_user:false,mes:'F11旧回答'})].join('\n'));
 configure(4);s=await startFixture(f);const {get,stream}=await login(s);
 async function send(text){const r=await get('history-window',b),out=await stream({...b,revision:r.revision,requestId:randomUUID(),createdAt:new Date().toISOString(),userText:text});assert.equal(out.at(-1).type,'done',JSON.stringify(out));return s.providerRequests.at(-1).messages;}
 const depth=await send('F11新深度问题'),at=depth.findIndex(x=>x.role==='assistant'&&typeof x.content==='string'&&x.content.includes('F11独聊人设定位'));assert.ok(at>0);assert.equal(depth.at(-1).content,'F11新深度问题');assert.equal(at,depth.length-3);assert.equal(depth.at(-2).role,'system');assert.equal(depth.at(-2).content,'F11本角色作者注\nF11已核作者注');assert.doesNotMatch(JSON.stringify(depth),/F11其他角色作者注/);
 configure(2);const top=await send('F11作者注顶部问题'),tn=top.find(x=>x.role==='system'&&typeof x.content==='string'&&x.content.includes('F11本角色作者注'));assert.equal(tn.content,'F11独聊人设定位\nF11本角色作者注\nF11已核作者注');
 configure(3);const bottom=await send('F11作者注底部问题'),bn=bottom.find(x=>x.role==='system'&&typeof x.content==='string'&&x.content.includes('F11本角色作者注'));assert.equal(bn.content,'F11本角色作者注\nF11已核作者注\nF11独聊人设定位');
 configure(3,10);const skip=await send('F11作者注间隔未中问题');assert.doesNotMatch(JSON.stringify(skip),/F11独聊人设定位|F11已核作者注/);
 const group=await get('group-create',{name:'F11群不读人设',members:['actor-a.png','actor-b.png'],operationId:randomUUID()});
 const scope={groupId:group.id,groupRevision:group.revision,historyId:group.active+'.jsonl'},win=await get('group-window',scope);
 const out=await stream({...scope,roleId:b.roleId,revision:win.revision,createdAt:new Date().toISOString(),requestId:randomUUID(),userText:'F11群问题'});
 assert.equal(out.at(-1).type,'done',JSON.stringify(out));assert.doesNotMatch(JSON.stringify(s.providerRequests.at(-1).messages),/F11独聊人设定位|F11已核作者注|F11本角色作者注|F11其他角色作者注/);
});
