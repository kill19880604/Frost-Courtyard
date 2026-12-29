import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {crc32,deflateSync} from 'node:zlib';
import {createBoundNativePromptAssembler} from '../../adapters/native-prompt-boundary.mjs';
import {encodeNativeAgyPlan} from '../../adapters/agy-native-plan.mjs';
import {createQQCorePilot} from '../channel.mjs';
import {write as writeCard} from '../../characters/card.mjs';
function chunk(type,body){const a=Buffer.alloc(12+body.length);a.writeUInt32BE(body.length);a.write(type,4);body.copy(a,8);a.writeUInt32BE(crc32(a.subarray(4,-4)),a.length-4);return a;}
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(1,0);ihdr.writeUInt32BE(1,4);ihdr[8]=8;ihdr[9]=6;
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(Buffer.from([0,255,255,255,255]))),chunk('IEND',Buffer.alloc(0))]);
const scope={channel:'qq',accountId:'10001',actorId:'20001',conversationId:'a'.repeat(20),roleId:'A.png'};
const modelId='fixture-exact';
function fixture(t,s0=false){
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'frost-native-prompt-')),dataRoot=s0?path.join(d,'Data','QQ','Runtime','default-user'):d,roleDir=path.join(dataRoot,'characters'),worldDir=path.join(dataRoot,'worlds');
 if(s0){fs.mkdirSync(dataRoot,{recursive:true});for(const [logical,physical] of [[roleDir,path.join(d,'Data','Characters','QQ','characters')],[worldDir,path.join(d,'Data','Memories','QQ','worlds')]]){fs.mkdirSync(physical,{recursive:true});fs.symlinkSync(physical,logical,process.platform==='win32'?'junction':'dir');}}else{fs.mkdirSync(roleDir);fs.mkdirSync(worldDir);}
 const roleFile=scope.conversationId+'.png',f=path.join(roleDir,roleFile),world=path.join(worldDir,'Lore.json');
 const raw={spec:'chara_card_v2',spec_version:'2.0',data:{name:'雪',description:'冰原角色',personality:'',scenario:'',system_prompt:'',mes_example:'<START>\n客: 你好\n雪: 你好',extensions:{world:'Lore'}}};
 fs.writeFileSync(f,writeCard(png,JSON.stringify(raw)));
 fs.writeFileSync(world,JSON.stringify({entries:{1:{uid:1,constant:true,order:100,position:0,content:'冰原世界',key:[],keysecondary:[]}}}));
 t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 let live=true;
 const profile={scope,modelId,providerId:'fixture-provider',effort:'high',dataRoot,...(s0?{storageRoot:d}:{}),roleDir,roleFile,worldDir,format:'st-1.19-openai',independentlyVerified:true,userName:'客',countTokens:(_v,{modelId:id})=>{assert.equal(id,modelId);return 1;},countMessageTokens:(_v,{modelId:id})=>{assert.equal(id,modelId);return 42;},countExampleTokens:(_v,{modelId:id})=>{assert.equal(id,modelId);return 1;},tokenBudget:100,loreOptions:{budgetPercent:100},availableExampleTokens:10,dialogueMarkerEnabled:true,newChatSeparator:'示例开始',assertCurrent(){if(!live)throw Error('fixture stale profile');}};
 return {d,profile,world,role:f,invalidate:()=>live=false};
}
const args={scope,providerId:'fixture-provider',modelId,effort:'high',userText:'问',history:[{role:'user',content:'先前'}],images:[{mimeType:'image/png',data:png.toString('base64')}],webSearch:true};
function expected(a){return {version:1,scope:a.scope,providerId:a.providerId,modelId:a.modelId,effort:a.effort,
 messages:[{role:'system',content:'冰原世界'},{role:'system',content:'【角色名】\n雪\n\n【角色设定】\n冰原角色'},{role:'system',content:'示例开始'},{role:'system',name:'example_user',content:'你好'},{role:'system',name:'example_assistant',content:'你好'},...a.history,{role:'user',content:[{type:'text',text:'问'},...a.images]}],
 activeLoreIds:['Lore:1'],skippedLoreIds:[],tokens:42,tokenBudget:100,loreBudget:null,loreState:{scope:a.scope,timedWorldInfo:{sticky:{},cooldown:{}}},toolPermissions:{webSearch:true,allowOwnerMemory:false}};}
test('native scoped read of actual card PNG, bound worldbook, frozen named examples, history, ordered vision and model budget',async t=>{
 const x=fixture(t),refs=[];const assemble=createBoundNativePromptAssembler({resolveProfile:()=>x.profile,referencePlan:a=>{refs.push(a.sourceEvidence);return expected(a);}});
 const pack=await assemble(args);assert.equal(pack.promptRoute,'candidate');assert.equal(pack.character.name,'雪');assert.equal(pack.messages[0].content,'冰原世界');assert.equal(pack.messages.at(-1).content[1].image_url.url,'data:image/png;base64,'+png.toString('base64'));assert.equal(refs.length,1);assert.equal(refs[0].roleRevision.length,64);assert.equal(refs[0].worldRevisions.Lore.length,64);
 const acp=encodeNativeAgyPlan(pack.messages);assert.ok(acp.systemPrompt.includes('[example_user] 你好'));assert.deepEqual(JSON.parse(acp.prior),args.history);assert.deepEqual(acp.current,[{type:'text',text:'问'},{type:'image',mimeType:'image/png',data:png.toString('base64')}]);
});
test('native bound profile stale or role/world revisions change between cold plans: stop before provider',async t=>{
 const x=fixture(t);let called=0;
 const assemble=createBoundNativePromptAssembler({resolveProfile:()=>x.profile,referencePlan:a=>{called++;fs.writeFileSync(x.world,JSON.stringify({entries:{1:{uid:1,constant:true,content:'updated'}}}));return expected(a);}});
 await assert.rejects(()=>assemble(args),/世界书在冷对照期间/);assert.equal(called,1);
 const bad=createBoundNativePromptAssembler({resolveProfile:()=>({...x.profile,scope:{...scope,accountId:'10002'}}),referencePlan:a=>expected(a)});
 await assert.rejects(()=>bad(args),{code:'scope_mismatch'});
});
test('unsupported ACP historical depth/system or old images rejects rather than dropping, and QQ owner settings remain incompatible',async t=>{
 const x=fixture(t);
 const a=createBoundNativePromptAssembler({resolveProfile:()=>({...x.profile,persona:{description:'owner fixture'}}),referencePlan:expected});
 await assert.rejects(()=>a(args),/QQ 不可读取/);
 assert.throws(()=>encodeNativeAgyPlan([{role:'user',content:'先'},{role:'system',content:'depth'},{role:'user',content:'当前'}]),/深度/);
 assert.throws(()=>encodeNativeAgyPlan([{role:'user',content:[{type:'text',text:'旧图'}]},{role:'user',content:'当前'}]),/历史多媒体/);
});

test('native pilot excludes unapproved account, role, provider and QQ group context before execution',()=>{
 const p=createQQCorePilot({enabled:true,parityVerified:true,account:'10001',character:'A.png',source:'agy',providerId:'agy-native',releaseId:'fixture',referencePlan(){},nativeProfileResolver(){},resolveAccountRef(){return 'fixture';}});
 const b={kind:'private',character:'A.png',source:'agy',webSearch:false,imageMode:'off',voiceMode:'off'};
 assert.equal(p.selects(b,'10001'),true);assert.equal(p.selects({...b,kind:'group'},'10001'),false);assert.equal(p.selects(b,'10002'),false);assert.equal(p.selects({...b,source:'custom'},'10001'),false);
});

test('native S0 exact QQ junction to Characters/QQ and Memories/QQ works; wrong channel target denies before cold reference',async t=>{
 const x=fixture(t,true);let references=0;
 const assemble=createBoundNativePromptAssembler({resolveProfile:()=>x.profile,referencePlan:a=>{references++;return expected(a);}});
 assert.equal((await assemble(args)).messages[0].content,'冰原世界');assert.equal(references,1);
 const physical={...x.profile,roleDir:fs.realpathSync.native(x.profile.roleDir),worldDir:fs.realpathSync.native(x.profile.worldDir)};
 const canonical=createBoundNativePromptAssembler({resolveProfile:()=>physical,referencePlan:expected});assert.equal((await canonical(args)).character.name,'雪');
 const other=path.join(x.d,'Data','Memories','Web','worlds');fs.mkdirSync(other,{recursive:true});fs.writeFileSync(path.join(other,'Lore.json'),'ordinary alternate fixture');
 fs.unlinkSync(x.profile.worldDir);fs.symlinkSync(other,x.profile.worldDir,process.platform==='win32'?'junction':'dir');
 await assert.rejects(()=>assemble(args),{code:'S0_ROLE_ROOT_UNAPPROVED',statusCode:403});assert.equal(references,1);
});
