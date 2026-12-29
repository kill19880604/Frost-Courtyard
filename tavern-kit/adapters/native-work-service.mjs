// Work uses only the canonical Bridge's already-authorized local gateway.
// The local key and credential revision never cross into the Web process.
import http from 'node:http';import {once} from 'node:events';import {randomBytes} from 'node:crypto';
import {createChatCompletionsProvider} from './openai-compatible-provider.mjs';
import {createFrozenOpenAIBudget} from './frozen-openai-budget.mjs';
import {createPortableNativeBudget} from './native-turn-profile.mjs';
const fail=m=>Object.assign(Error(m),{statusCode:503});
export async function createNativeWorkService({resolveBinding,fetcher=fetch}){
 const pinned=await resolveBinding();if(!pinned?.credentialRevision||!pinned?.localKey||!pinned?.proof||!pinned?.baseUrl)throw fail('未确认本轮 Work 账号。');
 const controller=new AbortController(),generation=pinned.credentialRevision;
 const verify=async()=>{const current=await resolveBinding();if(current.credentialRevision!==generation||current.localKey!==pinned.localKey||current.baseUrl!==pinned.baseUrl)throw Object.assign(Error('Work 账号已更换。'),{statusCode:409});};
 return {quota:{captureAccount:()=>({generation,signal:controller.signal})},async runNativeTurn(turn){
  await verify();turn.signal?.throwIfAborted();const scope=turn.turnScope,ref=randomBytes(16).toString('hex'),provider=createChatCompletionsProvider({id:'work-native',capabilities:['text','vision'],reasoningField:'reasoning_effort',expectedTerminal:'finish-and-marker',fetcher,resolveBinding(accountRef){
   if(accountRef!==ref)throw fail('Work 会话授权不符。');return {baseUrl:pinned.baseUrl,headers:{Authorization:'Bearer '+pinned.localKey,'X-Frost-Native-Gateway-Proof':pinned.proof,'X-Frost-Credential-Revision':generation,'X-Tavern-Channel':'web','X-Tavern-Kind':turn.kind==='group'?'group':'private'},allowedModels:[turn.modelId],credentialRevision:generation,accountId:'work-local',assertCurrent(){turn.signal?.throwIfAborted();}};}});
  const request={scope,accountRef:ref,providerId:'work-native',modelId:turn.modelId,effort:turn.effort,signal:turn.signal,requestId:turn.sessionKey,messages:turn.messages};
  const admission=await provider.admit(request);let text='',terminal=false;
  const budget=/^gpt[-.]/i.test(turn.modelId)?createFrozenOpenAIBudget({providerModelId:turn.modelId,allowVersionedGptAlias:true}):createPortableNativeBudget(turn.modelId);
  try{for await(const ev of admission.generate(request)){turn.signal?.throwIfAborted();if(ev.type==='delta'){text+=ev.delta;if(Number.isInteger(turn.outputLimit)&&budget.countTokens(text,{modelId:turn.modelId})>turn.outputLimit)throw fail('Work 输出超过本机保留预算，未保存不完整回复。');turn.onChunk?.(ev.delta);}
    if(ev.type==='done'){if(ev.artifacts?.length)throw fail('无权发布 Work 对话工具产物。');text=ev.text||text;terminal=true;}}
   if(!terminal||!text)throw fail('Work 缺少完整流式结束回执。');await verify();turn.signal?.throwIfAborted();return {text,stopReason:'end_turn'};
  }finally{budget.dispose();}
 }};
}
export function createSyntheticWorkHost(){
 const key=randomBytes(32).toString('hex'),proof=randomBytes(32).toString('hex'),revision='synthetic-work-'+randomBytes(8).toString('hex');let server=null,started=null,closed=false;
 async function ready(){if(closed)throw fail('合成 Work 已关闭。');if(started)return started;return started=(async()=>{
  server=http.createServer(async(req,res)=>{try{if(req.method!=='POST'||req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer '+key||req.headers['x-frost-native-gateway-proof']!==proof||req.headers['x-frost-credential-revision']!==revision){res.writeHead(403);return res.end();}
   let n=0;for await(const c of req){n+=c.length;if(n>20*1024*1024)throw fail('合成请求超限。');}
   const frame=(delta={},finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';res.writeHead(200,{'content-type':'text/event-stream'});res.end(frame({content:'合成 Work 对话确认（无真实账号）。'})+frame({},'stop')+'data: [DONE]\n\n');
  }catch{if(!res.headersSent)res.writeHead(503);res.end();}});server.listen(0,'127.0.0.1');await once(server,'listening');
 })();}
 async function getService(){await ready();return createNativeWorkService({resolveBinding:async()=>({baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',localKey:key,proof,credentialRevision:revision})});}
 return {getService,close(){closed=true;server?.closeAllConnections();server?.close();}};
}
