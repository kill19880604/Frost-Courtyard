import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {createHash} from 'node:crypto';
import {assembleChatCompletionExamples} from '../../adapters/dialogue-examples.mjs';import {compilePromptPlan} from '../../core/prompt-compiler.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex'),src=fs.readFileSync(new URL('../../../SillyTavern/public/script.js',import.meta.url),'utf8').replaceAll('\r\n','\n'),oa=fs.readFileSync(new URL('../../../SillyTavern/public/scripts/openai.js',import.meta.url),'utf8').replaceAll('\r\n','\n');
const f=(s,n,h)=>{const i=s.indexOf('function '+n+'('),end=s.indexOf('\n}',i)+2,v=s.slice(i,end);assert.equal(sha(v),h,'Pinned reference body changed: '+n);return v};
const cardParse=f(src,'parseMesExamples','3634381ee78f7417ebc1ac6dddafefbc406f6114f19f6d37d5aa2821217b015d'),turns=f(oa,'parseExampleIntoIndividual','6619d059eb31b36c3dbc38d6d5c05889b4b3d9fd5c46969a350f15af1ffd8e37'),setExamples=f(oa,'setOpenAIMessageExamples','615d7ec570d3219cd6f01daa16ebbb982225b190a39599e8c4a20fa2324671b5'),populate='async '+f(oa,'populateDialogueExamples','3a9cd356bfb7c161cfb5902e59915ce7d356e045c4e69699df18dc6f025f79bf');
const names={char:'雪',user:'客'},modelId='fixture-exact',sub=s=>s.replaceAll('{{user}}','客').replaceAll('{{char}}','雪');
const count=m=>m.name?3:2; // explicit synthetic ledger; never a claim about a live tokenizer.
const base={scope:{channel:'web',conversationId:'demo'},version:1,format:'st-1.19-openai',dialogueMarkerEnabled:true,isGroup:false,groupNames:[],characterExamples:'{{user}}: 你好\n{{char}}: 第一行\n第二行',newChatSeparator:'新示例 {{char}}',availableExampleTokens:100};
async function ref(p,lore){
 const ps=new Function('power_user','main_api','substituteParams',cardParse+';return parseMesExamples')({context:{example_separator:''}},'openai',sub);
 const ms=new Function('getGroupNames','name1','name2','selected_group',turns+';\n'+setExamples+';return setOpenAIMessageExamples')(()=>p.groupNames,names.user,names.char,p.isGroup);
 const arr=ps(sub(p.characterExamples).replace(/\r/g,''),false);
 for(const e of lore){const add=ps(sub(e.content).replace(/\r/g,''),false);e.position===0?arr.unshift(...add):arr.push(...add);}
 const result=[];let budget=p.availableExampleTokens;
 class Msg{static async createAsync(role,content,id){const m=Object.assign(new Msg(),{role,content,id,cost:content?count({role,content}):0});return m;}async setName(name){this.name=name;this.cost=count(this);}}
 const run=new Function('Message','MessageCollection','substituteParams','oai_settings',populate+';return populateDialogueExamples')(Msg,class{},sub,{new_example_chat_prompt:p.newChatSeparator});
 await run({has:()=>p.dialogueMarkerEnabled,index:()=>0},{add(){},canAffordAll:a=>a.reduce((t,m)=>t+m.cost,0)<=budget,insert(m){if(m.content){budget-=m.cost;result.push({role:m.role,content:m.content,...(m.name?{name:m.name}:{})});}}},ms(arr));return result;
}
const input=lore=>({names,scope:base.scope,modelId,loreExamples:lore,substitute:sub,countExampleTokens:(m,o)=>{assert.equal(o.modelId,modelId);return count(m);}});
for(const [name,variant,lore] of [
 ['single multiline role card',{},[]],['ordered EMTop/EMBottom + card examples',{},[{position:0,content:'客: 上一'},{position:0,content:'客: 上二'},{position:1,content:'雪: 下一'}]],
 ['group members and alternating speaker quirk',{isGroup:true,groupNames:['云','雨'],characterExamples:'客: 我\n云: 云\n雨: 雨\n客: 再问\n雪: 好'},[]],
 ['several example blocks and CRLF',{characterExamples:'<START>\r\n客: one\r\n雪: two\r\n<START>\r\n客: three\n雪: four'},[]],
 ['empty group/empty speaker line budget accounting',{characterExamples:'<START>\n客:\n雪: next',newChatSeparator:''},[]],
 ['exact grouped budget admits full first block only',{availableExampleTokens:8},[{position:1,content:'客: 莫提前花下组的预算'}]],
 ['one below cost omits whole block, not a truncated speaker',{availableExampleTokens:7},[]],
 ['missing dialogue marker means no examples',{dialogueMarkerEnabled:false},[]],
 ['unexpected prose and repeated START match the old parser',{characterExamples:'<start>\n数\n<START>\n无说话者\n<START>\n客: 一\n客: 二'},[]],
])test('P-02/03 pinned old formatter: '+name,async()=>{const p={...base,...variant};assert.deepEqual(await assembleChatCompletionExamples(p,input(lore)),await ref(p,lore))});
test('compiler inserts examples as named system messages before current user; never calls external models',async()=>{const lore=[{position:0,content:'雪: 天气'}],scope={channel:'web',conversationId:'demo'},p={...base};const plan=await compilePromptPlan({scope,modelId,userText:'现在',character:{name:'雪'},persona:{name:'客'},frozenExamplesProfile:p,countExampleTokens:count,frozenLoreScanner:async()=>({before:'',after:'',depth:[],examples:lore,outlets:{},activeIds:[],nextTimers:{scope}}),frozenLoreProfile:{maxContext:100}});assert.deepEqual(plan.messages,[...await ref(p,lore),{role:'user',content:'现在'}]);});
test('reject unsupported profiles, ambiguous double sources, missing/tokenizer error and aborts',async()=>{await assert.rejects(()=>assembleChatCompletionExamples({...base,scope:{channel:'web',conversationId:'other'}},input([])),{code:'scope_mismatch'});for(const p of [{...base,rogue:true},{...base,availableExampleTokens:-1},{...base,format:'instruct'}])await assert.rejects(()=>assembleChatCompletionExamples(p,input([])));await assert.rejects(()=>assembleChatCompletionExamples(base,{...input([]),countExampleTokens:undefined}));await assert.rejects(()=>assembleChatCompletionExamples(base,{...input([]),countExampleTokens:()=>NaN}));await assert.rejects(()=>assembleChatCompletionExamples(base,{...input([]),signal:AbortSignal.abort()}));await assert.rejects(()=>compilePromptPlan({scope:{channel:'web',conversationId:'f'},modelId,examples:[{role:'system',content:'x'}],frozenExamplesProfile:base}),/同一示例/);});
