import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {WorkspaceStore} from '../../workspace/store.mjs';
import {OWNER_MEMORY_SCOPE,recallFacts} from '../../workspace/bm25.mjs';
import {captureNativeMemory} from '../../adapters/native-memory-plan.mjs';
import {createFrozenOpenAIBudget} from '../../adapters/frozen-openai-budget.mjs';
import {buildNativeQQHistory,readScopedNativeQQImages} from '../native-history.mjs';
const f=JSON.parse(fs.readFileSync(new URL('./fixtures/tokenizer-1.19/frozen-memory-source.json',import.meta.url),'utf8'));
const pins={fixed:'d01a09b16594e58bcdd773cecf747abfb2bf8fd1fd9d39f13c9373128bf2ffd9',recall:'32e3df1489e4d477d9e1f1836411690a8e3ec227eb17a79c3b762a10a68f3e33',generatedFilter:'0a61733c2dad32220ff07ce856639c5196b58dcbccf5b72d910daaf384f48fce'};
for(const[k,v]of Object.entries(pins))assert.equal(createHash('sha256').update(f.snippets[k]).digest('hex'),v);
const web={channel:'web',accountId:'fixture-web',conversationId:'chat',roleId:'A.png',actorId:'owner-fixture'},group={channel:'qq',accountId:'10001',conversationId:'a'.repeat(20),roleId:'A.png',actorId:'20001'},direct={...group,conversationId:'b'.repeat(20)};
const keys={web:JSON.stringify(['web','A.png','','chat']),role:JSON.stringify(['character','web','A.png']),group:JSON.stringify(['qq','10001',group.conversationId]),direct:JSON.stringify(['qq','10001',direct.conversationId]),owner:OWNER_MEMORY_SCOPE};
function fixture(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'frost-memory-g2-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;}
async function seeded(t){const d=fixture(t),store=new WorkspaceStore(path.join(d,'workspace.json')),budget=createFrozenOpenAIBudget({providerModelId:'gpt-4o'});t.after(()=>budget.dispose());
 const facts={web:['冰原聊天事实','重复冰原'],role:['冰原角色事实','重复冰原'],group:['冰原群聊事实'],direct:['冰原私聊事实'],owner:['冰原主人事实']};
 for(const [k,rows] of Object.entries(facts))await store.setMemory(keys[k],{revision:0,facts:rows.map(text=>({text}))});
 return {store,budget,profile:{modelId:'gpt-4o',tokenBudget:5000,memoryStore:store,countTokens:budget.countTokens}};
}
async function oldFixed(store,budget,scope,charScope){
 let prompt;
 const ctx={setExtensionPrompt(_name,text){prompt=text;},getTokenCountAsync:text=>budget.countTokens(text,{modelId:'gpt-4o'})};
 const fn=new Function('initializeMemory','getContext','memoryScope','characterMemoryScope','PROMPT','memoryFor',f.snippets.fixed.replace('export ','')+';return applyFixedMemory')(()=>{},()=>ctx,()=>scope,()=>charScope,'fixture',async k=>store.memory(k));
 const remaining=await fn(5000);return {prompt,tokens:5000-remaining};
}
test('real WorkspaceStore fixed chat/role dedup and budget are identical to frozen Web memory.js, owner never included by default',async t=>{
 const {store,budget,profile}=await seeded(t),old=await oldFixed(store,budget,keys.web,keys.role);
 const result=await captureNativeMemory({scope:web,userText:'冰原',profile:{...profile,memoryPolicy:{mode:'fixed-st'}}});
 assert.equal(result.items[0].content,old.prompt);assert.equal(result.tokens,old.tokens);assert.doesNotMatch(result.items[0].content,/主人事实/);assert.deepEqual(Object.keys(result.revisions),[keys.role,keys.web]);
});
test('authorized Web owner recall is exact old AGY BM25 block; QQ group/private cannot read owner or another conversation',async t=>{
 const {store,budget,profile}=await seeded(t);
 const oldRecall=new Function('OWNER_MEMORY_SCOPE','recallFacts',f.snippets.recall+';return buildMemoryBlock')(OWNER_MEMORY_SCOPE,recallFacts);
 const q='冰原';const own=await captureNativeMemory({scope:web,userText:q,allowOwnerMemory:true,profile:{...profile,memoryPolicy:{mode:'agy-recalled',includeOwner:true}}});
 assert.equal(own.items[0].content,oldRecall(store,keys.web,q,{includeOwner:true,characterScope:keys.role,limit:6}));assert.equal(own.items[0].ownerOnly,true);
 const groupRes=await captureNativeMemory({scope:group,kind:'group',userText:q,profile:{...profile,memoryPolicy:{mode:'fixed-st'}}});
 const groupRef=await oldFixed(store,budget,keys.group,'');assert.equal(groupRes.items[0].content,groupRef.prompt);assert.deepEqual(Object.keys(groupRes.revisions),[keys.group]);
 const member2=await captureNativeMemory({scope:{...group,actorId:'20002'},kind:'group',userText:q,profile:{...profile,memoryPolicy:{mode:'fixed-st'}}});assert.equal(member2.items[0].content,groupRes.items[0].content);
 const privateRes=await captureNativeMemory({scope:direct,kind:'private',userText:q,profile:{...profile,memoryPolicy:{mode:'fixed-st'}}});assert.doesNotMatch(privateRes.items[0].content,/群聊|主人/);
 await assert.rejects(()=>captureNativeMemory({scope:group,kind:'group',allowOwnerMemory:true,profile:{...profile,memoryPolicy:{mode:'agy-recalled',includeOwner:true}}}),{code:'scope_mismatch'});
 await store.setMemory(keys.group,{revision:1,facts:[{text:'新事实'}]});assert.throws(()=>groupRes.assertCurrent(),/修订|发生变化/);
});
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==','base64');
function attachment(t){
 const storage=fixture(t),dataRoot=path.join(storage,'Data','QQ','Runtime','default-user'),logical=path.join(dataRoot,'user','images'),library=path.join(storage,'Library','Images','QQ'),name='a'.repeat(36)+'.png';
 fs.mkdirSync(path.dirname(logical),{recursive:true});fs.mkdirSync(library,{recursive:true});fs.symlinkSync(library,logical,process.platform==='win32'?'junction':'dir');
 const folder=path.join(library,'qq-incoming',group.accountId,group.conversationId);fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,name),png);
 const item={type:'image',source:'upload',vision_input:true,url:'/user/images/qq-incoming/'+group.accountId+'/'+group.conversationId+'/'+name};
 return {storage,dataRoot,item,file:path.join(folder,name)};
}
test('S0 QQ current and historical data attachment has exact scope/metadata; generated media remains journal evidence and frozen ST system-row exclusion matches',t=>{
 const x=attachment(t),opts={scope:group,dataRoot:x.dataRoot,storageRoot:x.storage};
 assert.deepEqual(readScopedNativeQQImages({...opts,items:[x.item],expected:1}),[{mimeType:'image/png',data:png.toString('base64')}]);
 const rows=[{role:'user',jobId:'old1',text:'甲（QQ 20001）：看图',imageCount:1,inputMedia:[x.item],mediaStatus:{expected:1,succeeded:1,missing:0}},{role:'assistant',jobId:'old1',output:[{type:'text',text:'已看'},{type:'image',url:'/user/images/generated.png'},{type:'audio',url:'/user/files/generated.wav'}]},{role:'user',jobId:'current',text:'乙（QQ 20002）：继续'}];
 const result=buildNativeQQHistory({...opts,rows,job:{id:'current',kind:'group'},allowHistoryImages:true});
 assert.deepEqual(result.history,[{role:'user',content:[{type:'text',text:'甲（QQ 20001）：看图'},{type:'image_url',image_url:{url:'data:image/png;base64,'+png.toString('base64')}}]},{role:'assistant',content:'已看'}]);
 const oldFilter=new Function('chat','canUseTools',f.snippets.generatedFilter+';return coreChat');
 const old=oldFilter([{is_user:true,mes:'甲（QQ 20001）：看图'},{is_system:true,mes:'本机配图已生成。'},{is_system:true,mes:'本机语音已生成。'},{is_user:false,mes:'已看'}],true);
 assert.deepEqual(old.map(r=>r.mes),['甲（QQ 20001）：看图','已看']);
 assert.deepEqual(result.mediaEvidence,[{jobId:'old1',type:'input',count:1},{jobId:'old1',type:'generated-system-excluded',count:2}]); assert.equal(rows[0].inputMedia[0].url,x.item.url);
 // Removal/retention never redownloads or promotes a missing attachment to complete.
 fs.unlinkSync(x.file);assert.throws(()=>buildNativeQQHistory({...opts,rows,job:{id:'current',kind:'group'},allowHistoryImages:true}),/附件路径/);
});
test('explicit saved legacy QQ association preserves original images and new-image history without changing model scope',t=>{
 const x=attachment(t),scope=direct,alias=group.conversationId,job={id:'current',kind:'private',binding:{id:direct.conversationId,account:direct.accountId,character:direct.roleId,legacyHistoryId:alias}};
 const folder=path.join(x.storage,'Library','Images','QQ','qq-incoming',direct.accountId,direct.conversationId),name='b'.repeat(36)+'.png';fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,name),png);
 const current={...x.item,url:'/user/images/qq-incoming/'+direct.accountId+'/'+direct.conversationId+'/'+name},rows=[{role:'user',jobId:'past',text:'原先已关联图与新图',imageCount:2,inputMedia:[x.item,current],mediaStatus:{expected:2,missing:0}},{role:'user',jobId:'current',text:'继续'}];
 const opts={scope,rows,job,allowHistoryImages:true,dataRoot:x.dataRoot,storageRoot:x.storage};assert.equal(buildNativeQQHistory(opts).history[0].content.filter(x=>x.type==='image_url').length,2);
 assert.throws(()=>buildNativeQQHistory({...opts,job:{...job,binding:{...job.binding,legacyHistoryId:undefined}}}),/附件来源/);
 assert.throws(()=>buildNativeQQHistory({...opts,job:{...job,binding:{...job.binding,account:'10002'}}}),/旧历史关联/);
 assert.throws(()=>buildNativeQQHistory({...opts,allowHistoryImages:false}),/视觉合同/);
});
test('history from another QQ binding or a historical media route without capability stays closed',t=>{
 const x=attachment(t),opts={scope:direct,dataRoot:x.dataRoot,storageRoot:x.storage};
 assert.throws(()=>readScopedNativeQQImages({...opts,items:[x.item],expected:1}),/附件/);
 const rows=[{role:'user',jobId:'old1',text:'甲（QQ 20001）：看图',imageCount:1,inputMedia:[x.item],mediaStatus:{expected:1,missing:0}},{role:'user',jobId:'current',text:'继续'}];
 assert.throws(()=>buildNativeQQHistory({...opts,scope:group,rows,job:{id:'current',kind:'group'},allowHistoryImages:false}),/视觉合同/);
});
