import { bridge } from './bridge-client.js';
import { agyEffort, agySelection } from './model-catalog.js';

const selectedAgy = ctx => ctx.extensionSettings?.courtyardWorkspace?.agyModel;
export const drawingModelId = ctx => selectedAgy(ctx) || ctx.getChatCompletionModel();
export const drawingModelName = ctx => selectedAgy(ctx) ? agySelection(selectedAgy(ctx)).name : ctx.getChatCompletionModel();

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

export async function completeDrawing(ctx, { systemPrompt, prompt, signal, discussion = false }) {
    signal?.throwIfAborted();
    const modelId = selectedAgy(ctx);
    if (modelId) {
        const body = drawingRequest(modelId, systemPrompt, prompt);
        const result = await bridge('/api/agy/drawing', body, signal || AbortSignal.timeout(240000));
        if (selectedAgy(ctx) !== modelId) throw Error('主模型已切换，请重新发送。');
        return result.text;
    }
    if (discussion) return ctx.generateRaw({ systemPrompt, prompt, signal, trimNames: false });
    const api = ctx.mainApi;
    const data = await ctx.generateRawData({ api, systemPrompt, prompt, signal });
    return ctx.extractMessageFromData(data, api);
}
