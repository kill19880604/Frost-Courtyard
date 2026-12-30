// Work uses only the canonical Bridge's already-authorized local gateway.
// The local key and credential revision never cross into the Web process.
import http from 'node:http';import {randomBytes} from 'node:crypto';import {bindLocalLoopback} from './local-loopback-listener.mjs';
import {createChatCompletionsProvider} from './openai-compatible-provider.mjs';
import {createFrozenOpenAIBudget} from './frozen-openai-budget.mjs';
import {createPortableNativeBudget} from './native-turn-profile.mjs';
const fail=m=>Object.assign(Error(m),{statusCode:503});
export async function createNativeWorkService({resolveBinding,fetcher=fetch}){
 const pinned=await resolveBinding();if(!pinned?.credentialRevision||!pinned?.localKey||!pinned?.proof||!pinned?.baseUrl)throw fail('未确认本轮 Work 账号。');
 const controller=new AbortController(),generation=pinned.credentialRevision;
 const verify=async()=>{const current=await resolveBinding();if(current.credentialRevision!==generation||current.localKey!==pinned.localKey||current.baseUrl!==pinned.baseUrl)throw Object.assign(Error('Work 账号已更换。'),{statusCode:409});};
 return {quota:{captureAccount:()=>({generation,signal:controller.signal})},async runNativeTurn(turn){
  await verify();turn.signal?.throwIfAborted();const scope=turn.turnScope,ref=randomBytes(16).toString('hex'),provider=createChatCompletionsProvider({id:'work-native',capabilities:['text','vision'],reasoningField:'reasoning_effort',expectedTerminal:'finish-and-marker',toolProtocol:'shared-agent-v1',fetcher,resolveBinding(accountRef){
   if(accountRef!==ref)throw fail('Work 会话授权不符。');return {baseUrl:pinned.baseUrl,headers:{Authorization:'Bearer '+pinned.localKey,'X-Frost-Native-Gateway-Proof':pinned.proof,'X-Frost-Credential-Revision':generation,'X-Tavern-Channel':'web','X-Tavern-Kind':turn.kind==='group'?'group':'private',...(scope.actorId==='drawing-writer'?{'X-Frost-Native-Work-Purpose':'drawing'}:{})},allowedModels:[turn.modelId],credentialRevision:generation,accountId:'work-local',assertCurrent(){turn.signal?.throwIfAborted();}};}});
  const request={scope,accountRef:ref,providerId:'work-native',modelId:turn.modelId,effort:turn.effort,signal:turn.signal,requestId:turn.requestId||turn.sessionKey,messages:turn.messages,currentMessageIndex:turn.currentMessageIndex,webSearch:turn.webSearch===true,toolPermissions:{webSearch:turn.webSearch===true},...(turn.toolPort?{metadata:{toolPort:turn.toolPort}}:{})};
  const admission=await provider.admit(request);let text='',terminal=false,artifacts=[];
  const budget=/^gpt[-.]/i.test(turn.modelId)?createFrozenOpenAIBudget({providerModelId:turn.modelId,allowVersionedGptAlias:true}):createPortableNativeBudget(turn.modelId);
  try{for await(const ev of admission.generate(request)){turn.signal?.throwIfAborted();if(ev.type==='delta'){text+=ev.delta;if(Number.isInteger(turn.outputLimit)&&budget.countTokens(text,{modelId:turn.modelId})>turn.outputLimit)throw fail('Work 输出超过本机保留预算，未保存不完整回复。');turn.onChunk?.(ev.delta);}
    if(ev.type==='done'){if(ev.artifacts?.length&&!turn.toolPort)throw fail('无权发布 Work 对话工具产物。');artifacts=ev.artifacts||[];text=ev.text||text;terminal=true;}}
   if(!terminal||!text)throw fail('Work 缺少完整流式结束回执。');await verify();turn.signal?.throwIfAborted();return {text,stopReason:'end_turn',artifacts};
  }finally{budget.dispose();}
 }};
}
export function createSyntheticWorkHost(){
 const key=randomBytes(32).toString('hex'),proof=randomBytes(32).toString('hex'),revision='synthetic-work-'+randomBytes(8).toString('hex');let server=null,started=null,closed=false;
 async function ready(){if(closed)throw fail('合成 Work 已关闭。');if(started)return started;return started=(async()=>{
  server=http.createServer(async(req,res)=>{try{if(req.method!=='POST'||req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer '+key||req.headers['x-frost-native-gateway-proof']!==proof||req.headers['x-frost-credential-revision']!==revision){res.writeHead(403);return res.end();}
   let n=0;const chunks=[];for await(const c of req){n+=c.length;if(n>20*1024*1024)throw fail('合成请求超限。');chunks.push(c);}const b=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   const frame=(delta={},finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';res.writeHead(200,{'content-type':'text/event-stream'});
   if(req.headers['x-frost-native-work-purpose']==='drawing'){
     const hasImage=(b.messages||[]).some(m=>Array.isArray(m.content)&&m.content.some(p=>p.type==='image_url'));
     const prompt='safe, masterpiece, best quality, painterly, semi-realistic anime, textured gouache brushwork, delicate colored linework, muted earthy colors, full background, detailed background, atmospheric perspective. A quiet concept art illustration shows an adult explorer at a wooden desk near a window, with refined facial features and a thoughtful expression; the figure wears a muted blue woven coat, holds a closed notebook with one hand, and rests the other against the desk. The matte paper, weathered wood grain, and heavy fabric create tactile contrast, while a single warm desk lamp shapes the foreground and a cool grey sky lifts the shadows. Books and a folded map define the middle ground, and distant buildings recede through pale evening air beyond the window, with contact shadows anchoring each object. This is a synthetic prompt fixture, not real model output.';
     const cue=(b.messages?.[0]?.content||'').match(/触发词 `([^`\n]{1,200})`/);const checkedPrompt=cue?prompt+' Fixture LoRA cue: '+cue[1]+'.':prompt;
     res.end(frame({content:(hasImage?'[REFERENCES] {\"sources\":[],\"characters\":[]}\n':'')+checkedPrompt})+frame({},'stop')+'data: [DONE]\n\n');return;
   }
   const tools=new Set((b.tools||[]).map(t=>t.function?.name)),user=b.messages?.findLast(x=>x.role==='user')?.content,text=typeof user==='string'?user:(user||[]).filter(x=>x.type==='text').map(x=>x.text).join(' '),receipts=(b.messages||[]).filter(x=>x.role==='tool');
   const requested=[...(tools.has('tavern_search')&&/搜索|检索/.test(text)?['search']:[]),...(tools.has('tavern_image')&&/画图|画一|绘图|生成图/.test(text)?['image']:[]),...(tools.has('tavern_speech')&&/语音|朗读/.test(text)?['speech']:[])];
   const call=(name,args,i)=>{res.end(frame({tool_calls:[{index:0,id:'synthetic-tool-'+i,type:'function',function:{name,arguments:JSON.stringify(args)}}]})+frame({},'tool_calls')+'data: [DONE]\n\n');};
   if(tools.has('tavern_plan')&&!receipts.length)return call('tavern_plan',{steps:requested,goal:'合成工具计划'},0);
   const step=requested[receipts.length-1];if(step==='search')return call('tavern_search',{query:'合成公开资料',url:null,requiresLogin:false},1);if(step==='image')return call('tavern_image',{prompt:'synthetic tile',mode:'preview',width:512,height:512,seed:1},2);if(step==='speech')return call('tavern_speech',{text:'合成语音工具',mode:'preview',speed:1},3);
   res.end(frame({content:'合成 Work 对话确认（无真实账号）。'})+frame({},'stop')+'data: [DONE]\n\n');
  }catch{if(!res.headersSent)res.writeHead(503);res.end();}});await bindLocalLoopback(server);
 })();}
 async function getService(){await ready();return createNativeWorkService({resolveBinding:async()=>({baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',localKey:key,proof,credentialRevision:revision})});}
 return {getService,close(){closed=true;server?.closeAllConnections();server?.close();}};
}
