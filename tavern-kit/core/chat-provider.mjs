import { createDescriptor, createContractError, ERROR_CODES } from './contracts.mjs';

const unsupported = feature => ({ supported:false, state:'unsupported', reason:feature });
const fail = (code, message, statusCode=400) => createContractError(code,message,{source:'chat-provider',statusCode});
const stop = signal => signal?.throwIfAborted();
export function createChatProvider({id, capabilities=['text'], listModels, checkAvailability, getUsage, generate, admit, cancel, dispose, version='1.0.0'}={}) {
  if (!id || typeof generate !== 'function') throw TypeError('模型适配器缺少 id 或 generate。');
  const descriptor = createDescriptor({id,capabilities,version});
  return Object.freeze({
    describe:()=>descriptor,
    ...(admit ? { async admit(request) {
      stop(request.signal);
      const bound=await admit(request);
      stop(request.signal);
      if(!bound || typeof bound.generate!=='function' || typeof bound.assertCurrent!=='function')throw fail(ERROR_CODES.FAILED,'提供方未返回已固定的请求绑定。',502);
      bound.assertCurrent();
      return Object.freeze({
        assertCurrent:()=>bound.assertCurrent(),
        identity:Object.freeze(Object.fromEntries(Object.entries(bound.identity || {}).filter(([k,v])=>['providerId','accountId','credentialRevision','generation'].includes(k) && ['string','number'].includes(typeof v)))),
        generate:input=>run(input,bound.generate),
      });
    } } : {}),
    supportsImages:descriptor.capabilities.includes('vision'),
    listModels: async (...args)=>listModels ? listModels(...args) : unsupported('model-directory'),
    checkAvailability: async (...args)=>checkAvailability ? checkAvailability(...args) : unsupported('connection-probe'),
    getUsage: async (...args)=>getUsage ? getUsage(...args) : unsupported('account-quota'),
    health: async signal=>checkAvailability ? checkAvailability(null,'connection',{signal}) : {ok:false,reason:'connection_not_verified'},
    generate:request=>run(request || {},generate),
    cancel:async (...args)=>cancel ? cancel(...args) : unsupported('remote-cancel'),
    dispose:async()=>dispose?.(),
  });
  async function *run(request, executor) {
      stop(request.signal);
      if (!request.modelId) throw fail(ERROR_CODES.UNSUPPORTED,'必须显式选择模型，不能静默降档。');
      if (request.images?.length && !descriptor.capabilities.includes('vision')) throw fail(ERROR_CODES.UNSUPPORTED,'该提供方不支持图片。');
      const events = await executor(request);
      if (!events?.[Symbol.asyncIterator]) throw fail(ERROR_CODES.FAILED,'模型适配器未返回事件流。',502);
      let done=false;
      for await (const event of events) {
        stop(request.signal);
        if (!event || !['start','delta','chunk','artifact','tool','done','error','cancel'].includes(event.type)) throw fail(ERROR_CODES.FAILED,'提供方事件无效。',502);
        if (event.type==='done') done=true;
        yield event;
        if (['done','error','cancel'].includes(event.type)) return;
      }
      if (!done) throw fail(ERROR_CODES.FAILED,'提供方提前结束，未收到完成回执。',502);
  }
}
