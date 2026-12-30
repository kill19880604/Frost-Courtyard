// P-09: this port consumes the already selected account/model. It never chooses a
// substitute provider, and a failure cannot silently fall through to a second billable call.
export async function completeWithDrawingProvider(binding, { modelId, systemPrompt, prompt, signal, session, current }) {
    const { provider, providerId, accountRef, effort, scope } = binding;
    const fingerprint = b => JSON.stringify([b?.providerId,b?.accountRef,b?.modelId,b?.effort,b?.scope]);
    const original = fingerprint(binding);
    if (!provider || provider.describe?.().id !== providerId || binding.modelId !== modelId || !accountRef || !scope) {
        throw Error('绘图写词的账号或模型绑定不一致，未发起请求。');
    }
    if (!Array.isArray(prompt)) throw Error('绘图写词消息序列无效。');
    const input = [{role:'system',content:systemPrompt},...prompt.map(row=>({role:row.role,content:structuredClone(row.content)}))];
    const images=input.flatMap(row=>Array.isArray(row.content) ? row.content.filter(p=>p.type==='image_url').map(p=>p.image_url) : []);
    const validate=()=>{ signal?.throwIfAborted();session?.assertCurrent(); if (current && fingerprint(current())!==original) throw Error('主模型或账号已切换，请重新写提示词。'); };
    validate();
    let text='', complete=false;
    const request={requestId:crypto.randomUUID(),accountRef,scope,modelId,effort,messages:input,images,signal,toolPermissions:[]};
    const target=session?await session.get(provider,request):provider.admit?await provider.admit(request):provider;
    for await (const event of target.generate(request)) {
        validate();
        if (event.type==='delta' || event.type==='chunk') text+=String(event.text ?? event.delta ?? '');
        if (event.type==='error' || event.type==='cancel') throw Error(event.message || event.error?.message || '写词请求未完成。');
        if (event.type==='done') { if (!text && typeof event.text==='string') text=event.text; complete=true; break; }
    }
    validate();
    if (!complete || !text.trim()) throw Error('主模型未返回完整的绘图提示词。');
    return text;
}

