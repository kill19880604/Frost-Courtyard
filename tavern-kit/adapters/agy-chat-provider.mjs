import {createChatProvider} from '../core/chat-provider.mjs';
import {validateScope} from '../core/contracts.mjs';
import {nativeAgyKeys} from './agy-native-scope.mjs';

const nope=msg=>Object.assign(Error(msg),{statusCode:409});
const keyFor=(scope,id)=>JSON.stringify([scope.channel,scope.accountId || '',scope.conversationId,scope.roleId || '',scope.actorId || '',String(id)]);
// Real ACP service remains responsible for its private sandbox, official authentication, quota and
// permission policy. This adapter does not invent a new auth route or promote an unsupported tool.
export function createAgyChatProvider({service,id='agy-qq',nativePlan=false}={}){
  if(!service?.runTurn || nativePlan && typeof service.runNativeTurn!=='function')throw TypeError('需要已有的 AGY 会话服务与明确的原生提示合同。');
  const active=new Map();
  function admit(input){
    const bound=service.quota?.captureAccount?.();
    if(nativePlan&&(!bound?.signal||bound.generation==null||typeof input.accountRef!=='string'||!input.accountRef))throw nope('ACP 原生路径缺已核验账号引用或额度代次。');
    const assertCurrent=()=>bound?.signal?.throwIfAborted();
    const originalScope=nativePlan?validateScope(input.scope):null;
    return {assertCurrent,identity:{providerId:id,generation:bound?.generation},generate:turn=>{
      if(nativePlan&&(keyFor(originalScope,'')!==keyFor(validateScope(turn.scope),'')||input.accountRef!==turn.accountRef||input.modelId!==turn.modelId||(input.effort||'auto')!==(turn.effort||'auto')))throw nope('ACP 原生生成与已固定的账号、模型或档位不同。');
      assertCurrent();return run(turn,bound);
    }};
  }
  async function *run(input,bound){
    const scope=validateScope(input.scope), key=keyFor(scope,input.requestId),controller=new AbortController();
    if(active.has(key))throw nope('相同范围的 ACP 请求已经在运行。');
    const signals=[bound?.signal,input.signal,controller.signal].filter(Boolean), signal=AbortSignal.any(signals);
    signal.throwIfAborted();
    const {diskScope,sessionKey}=nativePlan?nativeAgyKeys(scope,input.kind||'private'):{diskScope:JSON.stringify([scope.channel,scope.accountId||'',scope.conversationId]),sessionKey:scope.channel+':'+(scope.accountId||'web')+':'+scope.conversationId};
    if(input.metadata?.diskScope && input.metadata.diskScope!==diskScope || input.metadata?.sessionKey && input.metadata.sessionKey!==sessionKey)throw nope('会话范围与此请求的绑定不符。');
    active.set(key,{id:input.requestId,controller});
    let finished=false, result, failure, wake=null,queue=[],pendingChars=0;
    const ping=()=>{wake?.();wake=null;};
    const emit=(event,bytes=0)=>{
      if(signal.aborted)return;
      pendingChars+=bytes;
      if(pendingChars>2_000_000){controller.abort(nope('生成事件消费滞后，已停止。'));return;}
      queue.push({event,bytes});ping();
    };
    signal.addEventListener('abort',ping,{once:true});
    try{
      yield {type:'start',modelId:input.modelId};
      signal.throwIfAborted();
      const execute=nativePlan?service.runNativeTurn:service.runTurn;
      const work=Promise.resolve().then(()=>execute({sessionKey,text:input.userText || (input.images?.length?'用户发送了图片，请查看并自然回复。':''),
        history:input.historyText || '',images:Array.isArray(input.images)?input.images:[],modelId:input.modelId,effort:input.effort || 'auto',
        characterFile:input.characterId || scope.roleId || '',scope:diskScope,allowOwner:scope.channel==='web' && Boolean(input.toolPermissions?.allowOwnerMemory),
        contextK:input.contextK || (input.kind==='group'?64:256),channel:scope.channel,kind:input.kind || 'private',
        resolveToolContext:input.metadata?.resolveToolContext,signal,
        ...(nativePlan?{messages:input.messages,...(input.nativeFormat==='frost-native-v1'?{nativeFormat:input.nativeFormat,currentMessageIndex:input.currentMessageIndex}:{}),turnScope:scope,toolPort:input.metadata?.toolPort,webSearch:input.toolPermissions?.webSearch===true}:{}),
        onChunk:text=>{if(typeof text==='string')emit({type:'delta',delta:text},text.length);},
      })).then(value=>{result=value;},err=>{failure=err;}).finally(()=>{finished=true;ping();});
      while(!finished || queue.length){
        signal.throwIfAborted();
        if(queue.length){const items=queue;queue=[];for(const {event,bytes} of items){signal.throwIfAborted();pendingChars-=bytes;yield event;}continue;}
        if(!finished)await new Promise(resolve=>{wake=resolve;});
      }
      await work;signal.throwIfAborted();if(failure)throw failure;
      if(result?.stopReason!=='end_turn')throw Object.assign(Error('ACP 缺少已完成的终态。'),{code:'incomplete_stream',statusCode:502});
      if(!result.text && !result.artifacts?.length)throw Error('AGY 没有返回文本回复。');
      yield {type:'done',text:result.text || '',artifacts:(result.artifacts || []).map(({type,url})=>({type,url})),usage:result.usage,compacted:result.compacted};
    }finally{controller.abort();signal.removeEventListener('abort',ping);active.delete(key);}
  }
  return createChatProvider({id,capabilities:['text','vision','tools','qq',...(nativePlan?['tavern-tools-v1']:[])],admit,
    listModels:async()=>{await service.ensureModels?.();const d=service.directory?.();return d?.observed?d.models:{supported:false,state:'unverified',source:'fallback'};},
    checkAvailability:async(_ref,mode)=>mode==='modelProbe'?{supported:false,state:'unprobed',reason:'实际生成验证需明确授权。'}:
      {ok:Boolean(service.acp?.alive),service:service.acp?.alive?'online':'unprobed',callability:'unprobed'},
    getUsage:async()=>service.quota?.snapshot?.() || {supported:false,state:'unknown'},
    cancel:async(requestId,scope)=>{
      const matches=scope?[active.get(keyFor(validateScope(scope),requestId))].filter(Boolean):[...active.values()].filter(v=>v.id===requestId);
      if(matches.length>1)return {cancelledLocally:false,remote:'unconfirmed',reason:'scope_required'};
      matches[0]?.controller.abort();return {cancelledLocally:matches.length===1,remote:'unconfirmed'};
    },
    async *generate(input){const pinned=admit(input);yield* pinned.generate(input);},
  });
}
