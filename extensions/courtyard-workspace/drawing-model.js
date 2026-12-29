import { bridge } from './bridge-client.js';
import { completeWithDrawingProvider } from './drawing-provider.js';
import { agyEffort, agySelection } from './model-catalog.js';

const selectedAgy = ctx => ctx.extensionSettings?.courtyardWorkspace?.agyModel;
export const drawingModelId = ctx => selectedAgy(ctx) || ctx.getChatCompletionModel();
export const drawingModelName = ctx => selectedAgy(ctx) ? agySelection(selectedAgy(ctx)).name : ctx.getChatCompletionModel();

// Reuse one admitted runtime for every round of a single prompt or discussion, including after reference lookup.
export function createDrawingSession(ctx) {
    const identity=()=>{
        const b=ctx.courtyardDrawingBinding?.();
        return JSON.stringify([drawingModelId(ctx),ctx.mainApi,ctx.chatCompletionSettings?.chat_completion_source,
          b?.providerId,b?.accountRef,b?.modelId,b?.effort,b?.scope,b?.generation,b?.credentialRevision]);
    };
    const original=identity(); let admitted;
    const assertCurrent=()=>{ if(identity()!==original)throw Error('主模型或账号已切换，请重新写提示词。');admitted?.assertCurrent?.(); };
    return {assertCurrent,async get(provider,input){assertCurrent();admitted??=provider.admit?await provider.admit(input):provider;assertCurrent();return admitted;}};
}

export function drawingRequest(modelId, systemPrompt, prompt) {
    const images = [];
    const text = prompt.map(({ role, content }) => {
        const parts = Array.isArray(content) ? content : [{ type: 'text', text: content }];
        const body = parts.map(part => {
            if (part.type === 'text') return part.text;
            const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/.exec(part.image_url?.url);
            if (!match) throw Error('请使用本地参考图或已读取的预览。');
            images.push({ mimeType: match[1], data: match[2] });
            return '[参考图 ' + images.length + ']';
        }).join('\n');
        return prompt.length === 1 ? body : role + '\n' + body;
    }).join('\n\n');
    return { modelId, effort: agyEffort(modelId), systemPrompt, text, images };
}

export async function completeDrawing(ctx, { systemPrompt, prompt, signal, discussion = false, session = createDrawingSession(ctx) }) {
    signal?.throwIfAborted();session.assertCurrent();
    const binding = ctx.courtyardDrawingBinding?.();
    if (binding) {
        const variant=selectedAgy(ctx);
        if(variant && agyEffort(variant)!==binding.effort)throw Error('绘图写词档位与当前主模型不一致。');
        return completeWithDrawingProvider(binding, {modelId:drawingModelId(ctx),systemPrompt,prompt,signal,session,current:()=>ctx.courtyardDrawingBinding()});
    }
    const modelId = selectedAgy(ctx);
    if (modelId) {
        const body = drawingRequest(modelId, systemPrompt, prompt);
        const result = await bridge('/api/agy/drawing', body, signal || AbortSignal.timeout(240000));
        session.assertCurrent();
        if (selectedAgy(ctx) !== modelId) throw Error('主模型已切换，请重新发送。');
        return result.text;
    }
    if (discussion) {const reply=await ctx.generateRaw({systemPrompt,prompt,signal,trimNames:false});session.assertCurrent();return reply;}
    const api = ctx.mainApi;
    const data = await ctx.generateRawData({ api, systemPrompt, prompt, signal });
    session.assertCurrent();return ctx.extractMessageFromData(data, api);
}
