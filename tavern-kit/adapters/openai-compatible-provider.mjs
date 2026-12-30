import { createChatProvider } from '../core/chat-provider.mjs';
import { validateScope } from '../core/contracts.mjs';
import {prepareToolPort,createToolBatch,encodeHostReceipt,settleOnAbort,finalPortArtifacts,toolProblem} from './tool-stream.mjs';

// Reusable HTTP Chat Completions module. Hosts supply approved server-side clients and secrets;
// no global key lookup, upstream login automation, guessing of a provider, or automatic retries.
const unavailable = message => Object.assign(Error(message),{code:'unsupported',statusCode:422});
export function checkedNativeRequestParams(values){
 if(values==null)return Object.freeze({});
 if(typeof values!=='object'||Array.isArray(values)||![Object.prototype,null].includes(Object.getPrototypeOf(values)))throw unavailable('供应商参数必须是已核验配置对象。');
 const limits={max_tokens:[1,2_000_000,true],max_completion_tokens:[1,2_000_000,true],temperature:[0,2],top_p:[0,1],frequency_penalty:[-2,2],presence_penalty:[-2,2]};
 const out={};for(const [k,v] of Object.entries(values)){
  if(!Object.hasOwn(limits,k)||!Number.isFinite(v)||v<limits[k][0]||v>limits[k][1]||(limits[k][2]&&!Number.isSafeInteger(v)))throw unavailable('供应商采样/输出配置超出已审核字段范围：'+k);
  out[k]=v;
 }
 if(Object.hasOwn(out,'max_tokens')&&Object.hasOwn(out,'max_completion_tokens'))throw unavailable('输出上限参数不能同时指定两种合同。');
 return Object.freeze(out);
}
const incomplete = () => Object.assign(Error('提供方连接在完成回执前结束；未保存或送达。'), { code:'incomplete_stream',statusCode:502 });
function endpoint(url) {
  const u = new URL(url);
  if (u.username || u.password || u.search || u.hash || !(u.protocol==='https:' || (u.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(u.hostname))))
    throw unavailable('模型服务需使用已配置的 HTTPS 地址或本机环回地址。');
  return u.href.replace(/\/$/,'');
}
async function* frames(body,{strict=false}={}) {
  const decoder = new TextDecoder('utf-8',{fatal:true}); let buffer='';
  for await (const bytes of body) {
    buffer+=decoder.decode(bytes,{stream:true});
    let m;
    while ((m=/\r?\n\r?\n/.exec(buffer))) {
      const frame=buffer.slice(0,m.index);buffer=buffer.slice(m.index+m[0].length);
      const data=frame.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');
      if(data)yield data;
    }
    if(buffer.length>2_000_000)throw incomplete();
  }
  buffer+=decoder.decode();
  if(buffer.trim()) {
    if(strict)throw incomplete();
    const data=buffer.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');
    if(data)yield data;
  }
}
export function createChatCompletionsProvider({id, resolveBinding, fetcher=fetch, capabilities=['text'], reasoningField=null, getUsage, expectedTerminal='finish', toolProtocol=null, maxToolRounds=4, maxToolCalls=12, maxToolReceipts=2048, version}={}) {
  if(typeof resolveBinding!=='function')throw TypeError('必须提供受信任的连接绑定解析器。');
  if(!['finish','finish-and-marker'].includes(expectedTerminal)) throw TypeError('未知的完成回执规则。');
  if(![null,'shared-agent-v1'].includes(toolProtocol) || !Number.isSafeInteger(maxToolRounds) || maxToolRounds<1 || maxToolRounds>6 ||
     !Number.isSafeInteger(maxToolCalls) || maxToolCalls<1 || maxToolCalls>12 || !Number.isSafeInteger(maxToolReceipts) || maxToolReceipts<1 || maxToolReceipts>8192)throw TypeError('工具循环配置非法。');
  const enabled=toolProtocol==='shared-agent-v1';
  capabilities=[...new Set([...capabilities.filter(c=>c!=='tavern-tools-v1'),...(enabled?['tavern-tools-v1']:[])])];
  const active = new Map(), consumedRequests=new Map();
  const keyFor=(scope,id)=>JSON.stringify([scope?.channel,scope?.accountId || '',scope?.conversationId,scope?.roleId || '',scope?.actorId || '',String(id)]);
  async function request(binding, route, opts={}) {
    binding.assertCurrent?.();
    const u=endpoint(binding.baseUrl)+route;
    const res=await fetcher(u,{...opts, redirect:'error', headers:{ ...(binding.headers || {}),...(opts.headers || {}) }});
    try { binding.assertCurrent?.(); } catch(e) {await res.body?.cancel?.();throw e;}
    if(!res.ok) {await res.body?.cancel?.();throw Object.assign(Error('模型服务返回 HTTP '+res.status),{statusCode:res.status});}
    return res;
  }
  const getModels=async (accountRef,{signal}={})=> {
    const binding=await resolveBinding(accountRef);
    const res=await request(binding,'/models',{signal});
    const out=await res.json();binding.assertCurrent?.();
    if(!Array.isArray(out.data))throw unavailable('模型列表格式不符合此提供方合同。');
    return out.data.map(model=>({id:model?.id})).filter(m=>typeof m.id==='string' && m.id && (!binding.allowedModels || binding.allowedModels.includes(m.id)));
  };
  async function capture(input){
    input.signal?.throwIfAborted();
    const original=await resolveBinding(input.accountRef ?? input.scope,input);
    if(!original || !original.baseUrl)throw unavailable('已绑定的提供方地址不可用。');
    const assertCurrent=()=>original.assertCurrent?.();assertCurrent();
    const binding=Object.freeze({baseUrl:String(original.baseUrl),requestParams:checkedNativeRequestParams(original.requestParams),headers:Object.freeze({...original.headers}),
      allowedModels:original.allowedModels?Object.freeze([...original.allowedModels]):undefined,
      accountId:original.accountId,credentialRevision:original.credentialRevision,generation:original.generation,
      ...(typeof original.assertCurrent==='function'?{assertCurrent}:{})});
    const requestedScope=input.scope?validateScope(input.scope):null,selectedModel=input.modelId,selectedEffort=input.effort || 'auto',selectedAccount=input.accountRef;
    return {assertCurrent,identity:{providerId:id,accountId:binding.accountId,credentialRevision:binding.credentialRevision,generation:binding.generation},generate:turn=>{
      const scope=turn.scope?validateScope(turn.scope):null;
      if(keyFor(requestedScope,'')!==keyFor(scope,'') || turn.accountRef!==selectedAccount || turn.modelId!==selectedModel || (turn.effort || 'auto')!==selectedEffort)
        throw Object.assign(Error('生成请求与已固定的账号、模型或档位不一致。'),{statusCode:409});
      return generateBound(turn,binding);
    }};
  }
  return createChatProvider({id,version,capabilities,getUsage,listModels:getModels,admit:capture,
    checkAvailability:async (accountRef,mode,{signal}={})=>{
      if(mode==='modelProbe')return {supported:false,state:'unprobed',reason:'需要显式批准的实际生成检查。'};
      const visible=await getModels(accountRef,{signal});return {ok:true,service:'online',directory:'observed',callability:'unprobed',models:visible};
    },
    cancel: async (requestId,scope)=>{
      const matches=scope?[active.get(keyFor(scope,requestId))].filter(Boolean):[...active.values()].filter(x=>x.id===requestId);
      if(matches.length>1)return {cancelledLocally:false, remote:'unconfirmed',reason:'scope_required'};
      matches[0]?.controller.abort();return {cancelledLocally:matches.length===1,remote:'unconfirmed'};
    },
    async *generate(input){const bound=await capture(input);yield* bound.generate(input);},
  });
  async function *generateBound(input,binding) {
    const {signal,requestId,modelId,effort}=input;
    signal?.throwIfAborted();binding.assertCurrent?.();
    if (binding.allowedModels && !binding.allowedModels.includes(modelId)) throw unavailable('此连接未授权该模型。');
    if(input.tools?.length)throw unavailable('禁止外部自定义工具；只能使用宿主本轮已核验的工具合同。');
    const requestedPort=input.metadata?.toolPort;
    if((requestedPort || input.toolPermissions?.webSearch) && !enabled)throw unavailable('此提供方工具协议未启用；已保留原路线。');
    if(input.toolPermissions?.webSearch && !requestedPort)throw unavailable('本轮没有获授权的工具端口。');
    if(input.images?.length && !capabilities.includes('vision'))throw unavailable('此连接不支持视觉。');
    if(effort && effort!=='auto' && !reasoningField)throw unavailable('该提供方无已验证的思考档位映射。');
    const messages=structuredClone(input.messages || []);
    if(input.images?.length && !Array.isArray(messages[Number.isInteger(input.currentMessageIndex)?input.currentMessageIndex:messages.length-1]?.content))throw unavailable('图片尚未组装到目标消息；已停止以免丢图。');
    const usingTools=Boolean(requestedPort && enabled),scope=usingTools?validateScope(input.scope):input.scope;
    if(usingTools && (!requestId || typeof requestId!=='string' || typeof binding.assertCurrent!=='function' || !(binding.credentialRevision!=null || binding.generation!=null)))
      throw unavailable('工具通道要求固定的请求、凭据代次与账号范围。');
    const cancellation=new AbortController(),combined=signal?AbortSignal.any([signal,cancellation.signal]):cancellation.signal;
    const key=requestId?keyFor(scope,requestId):Symbol('generation');
    if(active.has(key))throw Object.assign(Error('同一请求正在执行。'),{statusCode:409});
    // No auto-replay after any tool hand-off, including a lost receipt or later generation failure.
    // The enclosing production QQ job is durably in working/review; this in-process fence also
    // protects direct callers. No uncertain state is evicted to make room for another request.
    if(consumedRequests.has(key))throw toolProblem('该次工具请求已发生交接；请核对原任务，不重复执行。','tool_review_required');
    if(usingTools && consumedRequests.size>=maxToolReceipts)throw toolProblem('工具交接记录已满；需由宿主核对原任务，未继续生成。','tool_review_required');
    const approved=usingTools?prepareToolPort(requestedPort,{...input,scope}):null;
    const assert=()=>{combined.throwIfAborted();binding.assertCurrent?.();approved?.port.assertScope(scope);};
    active.set(key,{id:requestId,controller:cancellation});
    const receipts=new Map(), semanticReceipts=new Map();
    let rounds=0,callCount=0,usedPlan=false,usage=null;
    try {
      let started=false;
      for(let round=0;round<=maxToolRounds;round++){
        assert();
        const body={...binding.requestParams,model:modelId,messages,stream:true,...(effort && effort!=='auto' ? {[reasoningField]:effort} : {}),
          ...(approved?{tools:approved.definitions,tool_choice:usedPlan?'auto':{type:'function',function:{name:'tavern_plan'}}}:{})};
        const res=await request(binding,'/chat/completions',{method:'POST',signal:combined,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        if(!res.body)throw incomplete();
        if(!started){started=true;yield {type:'start',modelId};}
        let text='',reason='',marker=false;const fragments=[],batch=createToolBatch({maxCalls:maxToolCalls});let lastUsage=null;
        for await(const frame of frames(res.body,{strict:usingTools})){
          assert();
          if(frame==='[DONE]'){marker=true;break;}
          const obj=JSON.parse(frame);
          if(obj.error)throw Object.assign(Error('模型未完成该请求。'),{statusCode:502});
          if(obj.usage)lastUsage=obj.usage;
          if(Array.isArray(obj.choices)&&obj.choices.length>1)throw unavailable('不能将多个候选答案的工具混作同一请求。');
          const choice=obj.choices?.[0];if(!choice)continue;
          if(choice.index!=null && choice.index!==0)throw unavailable('不能保真处理多个候选。');
          if(choice.delta?.tool_calls!=null){
            if(!approved)throw unavailable('当前提供方工具输出尚未验证。');
            if(reason)throw incomplete();
            batch.append(choice.delta.tool_calls);
          }
          if(choice.delta?.content){
            if(reason)throw incomplete();
            if(typeof choice.delta.content!=='string')throw unavailable('无法无损处理模型输出格式。');
            text+=choice.delta.content;
            if(text.length>2_000_000)throw incomplete();
            if(approved)fragments.push(choice.delta.content);
            else yield{type:'delta',delta:choice.delta.content};
          }
          if(choice.finish_reason){if(reason && reason!==choice.finish_reason)throw incomplete();reason=choice.finish_reason;}
        }
        assert();
        if(!reason || ((usingTools || expectedTerminal==='finish-and-marker') && !marker))throw incomplete();
        if(lastUsage)usage=mergeUsage(usage,lastUsage);
        if(reason==='stop'){
          if(batch.size)throw incomplete();
          if(approved){
            const artifacts=finalPortArtifacts(approved.port,scope,text);
            assert();if(fragments.length)yield {type:'delta',delta:fragments.join('')};
            assert();if(consumedRequests.has(key))consumedRequests.set(key,'completed');
            yield{type:'done',text,usage,artifacts};
          }else yield{type:'done',text,usage};
          return;
        }
        if(reason!=='tool_calls')throw incomplete();
        if(!approved)throw unavailable('当前提供方工具输出尚未验证。');
        if(++rounds>maxToolRounds)throw toolProblem('本轮工具回合已达上限。');
        const calls=batch.finish(approved.available);callCount+=calls.length;
        if(callCount>maxToolCalls)throw toolProblem('本轮工具调用总数已达上限。');
        if(!usedPlan && calls[0].name!=='tavern_plan')throw toolProblem('本轮工具必须先建立计划。');
        // Reject all duplicate-ID conflicts before crossing any new side-effect boundary.
        for(const call of calls){
          if(receipts.has(call.id) && receipts.get(call.id).identity!==call.identity)throw toolProblem('同一工具编号的参数发生变化，未重复执行。');
        }
        messages.push({role:'assistant',content:text || null,tool_calls:calls.map(c=>c.message)});
        for(const call of calls){
          assert();const previous=receipts.get(call.id)||semanticReceipts.get(call.identity);let receipt;
          if(previous)receipt=previous;
          else{
            yield {type:'tool',name:call.name,callId:call.id,status:'running'};
            assert();
            if(!consumedRequests.has(key)){
              if(consumedRequests.size>=maxToolReceipts)throw toolProblem('工具交接记录已满；未发起新动作。','tool_review_required');
              consumedRequests.set(key,'started');
            }
            try{
              const raw=await settleOnAbort(()=>approved.port.invoke({name:call.name,arguments:call.args,callId:call.id,signal:combined}),combined);
              assert();const content=encodeHostReceipt(call,raw);
              receipt={identity:call.identity,content};semanticReceipts.set(call.identity,receipt);
            }catch(error){
              // It may have been consumed by a local engine already. Do not emit a fictitious
              // error-as-success tool message or continue to a second upstream generation.
              if(combined.aborted)combined.throwIfAborted();
              throw toolProblem('本轮工具回执无法确认，已留待核对；不会自动重新调用。','tool_receipt_unknown');
            }
          }
          receipts.set(call.id,receipt);
          if(call.name==='tavern_plan')usedPlan=true;
          messages.push({role:'tool',tool_call_id:call.id,content:receipt.content});
          yield {type:'tool',name:call.name,callId:call.id,status:previous?'reused':'done'};
        }
      }
      throw toolProblem('本轮工具回合已达上限。');
    } catch(error){
      if(consumedRequests.has(key))consumedRequests.set(key,'review');
      throw error;
    } finally {
      if(active.get(key)?.controller===cancellation)active.delete(key);
      cancellation.abort();
    }
  }
}

function mergeUsage(previous,latest){
 if(previous==null)return latest;
 const result={...latest};
 for(const k of ['prompt_tokens','completion_tokens','total_tokens']){
  if(Number.isFinite(previous[k])&&Number.isFinite(latest[k]))result[k]=previous[k]+latest[k];
 }
 return result;
}
