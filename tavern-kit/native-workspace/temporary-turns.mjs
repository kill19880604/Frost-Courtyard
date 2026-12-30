// Original Frost temporary chat is a neutral, application-memory-only
// conversation. No role, persona, worldbook, memory, archive, draft or
// history files are consulted or written by this adapter. The authenticated
// native window owns its one current ephemeral session.
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {createConversationService} from '../core/conversation.mjs';

const marker='frost-native-temporary-chat.png';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sources=new Set(['custom','deepseek','agy','work']);
const efforts=new Set(['auto','none','minimal','low','medium','high','xhigh','max','ultra']);
const maxUser=32768,maxReply=2_000_000,maxRetained=4_000_000,maxPairs=256;
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:status===499?'cancelled':'native-temporary-turn'});};
const exact=(b,keys)=>b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).length===keys.length&&keys.every(k=>Object.hasOwn(b,k));
const stamp=settings=>createHash('sha256').update(JSON.stringify(settings)).digest('hex');
const scopeFor=id=>({channel:'web',accountId:'default-user',roleId:marker,actorId:marker,conversationId:'temporary-'+id});

// The only account prompt used is the explicitly configured account-level
// system text. Resolve only neutral placeholders, never role or persona data.
function neutralPrompt(value){
 if(typeof value!=='string'||value.length>131072||value.includes('\0'))fail(422,'当前账号的系统提示不能安全用于临时聊天。');
 const text=value.replace(/\{\{\s*(?:char|character)\s*\}\}/gi,'助手').replace(/\{\{\s*user\s*\}\}/gi,'用户').replace(/\{\{\s*persona\s*\}\}/gi,'');
 return text.trim()||'You are a helpful assistant.';
}
async function defaultBudget(modelId){
 // Heavy reviewed tokenizer is needed only for an explicit model turn.
 if(/^gpt[-.]/i.test(modelId)){const {createFrozenOpenAIBudget}=await import('../adapters/frozen-openai-budget.mjs');return createFrozenOpenAIBudget({providerModelId:modelId,allowVersionedGptAlias:true,ownedMultitext:true});}
 const {createPortableNativeBudget}=await import('../adapters/native-turn-profile.mjs');return createPortableNativeBudget(modelId);
}
function checkedConfig(c){
 if(!c||!sources.has(c.source)||typeof c.modelId!=='string'||!c.modelId.trim()||c.modelId.length>256||!efforts.has(c.effort)||
   !Number.isSafeInteger(c.tokenBudget)||c.tokenBudget<64||c.tokenBudget>2_000_000||
   !Number.isSafeInteger(c.output)||c.output<1||c.output>2_000_000)fail(422,'请先保存当前模型、思考档位及可核验的上下文和输出预算。');
 return c;
}
export function createTemporaryTurns({trusted,connections=null,synthetic,selectConfig,createBudget=defaultBudget}={}){
 if(typeof trusted?.settings!=='function'||typeof synthetic!=='boolean'||typeof selectConfig!=='function'||typeof createBudget!=='function')throw TypeError('缺少当前 native 窗口的可信设置与模型选择。');
 let current=null;
 const available=!!connections;
 const snapshot=s=>({sessionId:s.id,revision:s.revision,messages:s.messages.map(x=>({...x})),available,synthetic});
 function discard(s){if(!s)return;s.active?.controller.abort();s.messages.length=0;s.requests.clear();}
 function session(id){if(typeof id!=='string'||!uuid.test(id))fail(400,'临时聊天编号无效。');if(!current||current.id!==id)fail(409,'临时聊天已关闭或重新开始。');return current;}
 function open(){
  const previous=current;current=null;discard(previous);
  current={id:randomUUID(),revision:0,messages:[],requests:new Map(),active:null,retained:0};return snapshot(current);
 }
 function read(input){if(!exact(input,['sessionId']))fail(400,'临时聊天读取只接受当前会话编号。');return snapshot(session(input.sessionId));}
 function cancel(input){
  if(!exact(input,['sessionId','requestId'])||!uuid.test(input.requestId||''))fail(400,'临时聊天取消编号无效。');
  const s=session(input.sessionId),a=s.active;if(a?.requestId!==input.requestId)return {cancelled:false};
  a.controller.abort();return {cancelled:true};
 }
 function close(input){
  if(!exact(input,['sessionId']))fail(400,'临时聊天关闭只接受当前会话编号。');
  const s=session(input.sessionId);current=null;discard(s);return {closed:true};
 }
 function dispose(){const s=current;current=null;discard(s);}
 async function execute(input,emit=()=>{}){
  if(!exact(input,['sessionId','revision','requestId','userText'])||!uuid.test(input.requestId||'')||!Number.isSafeInteger(input.revision)||input.revision<0||
    typeof input.userText!=='string'||!input.userText.trim()||input.userText.length>maxUser||input.userText.includes('\0')||typeof emit!=='function')
      fail(400,'临时聊天只接受明确发送的非空文字和当前版本。');
  const s=session(input.sessionId),prior=s.requests.get(input.requestId);
  if(prior){
   if(prior.revision!==input.revision||prior.userText!==input.userText)fail(409,'此临时操作编号已用于其他消息。');
   if(prior.result&&s.revision===prior.result.revision)return {...prior.result,replayed:true};
   fail(409,'此请求已执行或已结束，请使用新的操作编号。');
  }
  if(s.active)fail(409,'此临时聊天正在生成，先结束当前请求。');
  if(s.revision!==input.revision)fail(409,'临时聊天已变化，请刷新当前消息后再发送。');
  if(!available)fail(503,'本次安装没有已核验的模型连接，不读取其他账户。');
  if(s.messages.length>=maxPairs*2||s.requests.size>=maxPairs||s.retained+input.userText.length>maxRetained)fail(429,'临时聊天已达到本机内存上限，请重新开始。');
  const controller=new AbortController(),entry={revision:input.revision,userText:input.userText,result:null};
  s.requests.set(input.requestId,entry);s.active={requestId:input.requestId,controller};
  const verifyCurrent=()=>{if(controller.signal.aborted||current!==s)fail(499,'临时聊天已停止或关闭，未保留未完成的消息。');};
  let lease,budget;
  try{
   verifyCurrent();const settings=trusted.settings(),settingsStamp=stamp(settings),config=checkedConfig(selectConfig(settings)),scope=scopeFor(s.id);
   const assertCurrent=()=>{verifyCurrent();if(stamp(trusted.settings())!==settingsStamp)fail(409,'当前模型设置已改变；没有将旧连接回复写入临时聊天。');};
   const system={role:'system',content:neutralPrompt(config.systemPrompt??'')},user={role:'user',content:input.userText};
   budget=await createBudget(config.modelId);assertCurrent();
   if(typeof budget?.countMessageTokens!=='function'||typeof budget?.countTokens!=='function'||typeof budget?.dispose!=='function')fail(503,'临时聊天缺少已核验的输入预算器。');
   // Keep the newest complete user/assistant pairs within the real selected
   // input budget; do not touch original history or owner memory. The visible
   // ephemeral transcript is retained separately, with a bounded process cap.
   const options={modelId:config.modelId},plan=[system,user];
   if(budget.countMessageTokens(plan,options)>config.tokenBudget)fail(422,'当前消息超过已保存的模型输入预算。');
   for(let i=s.messages.length-2;i>=0;i-=2){
    const pair=s.messages.slice(i,i+2).map(x=>({role:x.role,content:x.content})),candidate=[system,...pair,...plan.slice(1)];
    if(budget.countMessageTokens(candidate,options)>config.tokenBudget)break;
    plan.splice(1,0,...pair);
   }
   assertCurrent();lease=connections.allocate({scope,source:config.source,modelId:config.modelId,requestParams:config.params,assertCurrent,kind:'private'});
   if(!lease||typeof lease.providerId!=='string'||typeof lease.accountRef!=='string'||typeof lease.release!=='function')fail(503,'没有取得本次临时聊天的模型授权。');
   let done=null;
   const service=createConversationService({chatProviders:connections,tavernAdapter:{assemblePrompt:async()=>({messages:plan,character:null,promptRoute:'frost-native-v1',currentMessageIndex:plan.length-1,assertCurrent})},
    persistTurn:async result=>{
     assertCurrent();
     if(result.requestId!==input.requestId||result.modelId!==config.modelId||result.effort!==config.effort||!isDeepStrictEqual(result.scope,scope)||
       typeof result.text!=='string'||!result.text.trim()||result.text.length>maxReply||!Array.isArray(result.output)||result.output.length!==1||result.output[0].type!=='text'||result.output[0].text!==result.text)
       fail(422,'临时聊天没有取得完整且仅含文字的回执。');
     if(budget.countTokens(result.text,options)>config.output||s.retained+input.userText.length+result.text.length>maxRetained)fail(422,'生成内容超过本机保留预算；没有保存不完整回复。');
     assertCurrent();
     s.messages.push({role:'user',content:input.userText},{role:'assistant',content:result.text,modelId:config.modelId,effort:config.effort});
     s.retained+=input.userText.length+result.text.length;s.revision++;
     done={sessionId:s.id,revision:s.revision,requestId:input.requestId,text:result.text,modelId:config.modelId,effort:config.effort,source:config.source,synthetic,replayed:false};
     entry.result=done;
    },deliverTurn:async()=>{},maxCompletedCache:1});
   await service.executeTurn({requestId:input.requestId,scope,providerId:lease.providerId,accountRef:lease.accountRef,modelId:config.modelId,effort:config.effort,
    userText:input.userText,history:plan.slice(1,-1),kind:'private',images:[],webSearch:false,allowOwnerMemory:false,signal:controller.signal,
    onChunk:(delta,text)=>{assertCurrent();if(typeof delta!=='string'||text.length>maxReply)fail(422,'临时聊天回复超出本机内存上限。');emit({type:'delta',delta,text});}});
   if(!done)fail(500,'缺少本次临时聊天的完整内存回执。');return {...done};
  }finally{
   try{lease?.release();}finally{try{budget?.dispose();}finally{if(s.active?.requestId===input.requestId)s.active=null;}}
  }
 }
 return Object.freeze({open,read,execute,cancel,close,dispose,available});
}

