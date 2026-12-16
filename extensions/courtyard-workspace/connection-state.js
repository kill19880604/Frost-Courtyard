import { GATEWAY_URL } from './endpoints.js';
import { t } from '/scripts/i18n.js';
import { model_list, isChatImageInputSupported } from '/scripts/openai.js';

export function isPlanBridge(ctx) {
    if (ctx.mainApi !== 'openai' || ctx.chatCompletionSettings.chat_completion_source !== 'custom') return false;
    try {
        const url = new URL(ctx.chatCompletionSettings.custom_url);
        return ['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === new URL(GATEWAY_URL).port;
    } catch { return false; }
}

export const drawingReady = ctx => Boolean(ctx.extensionSettings?.courtyardWorkspace?.agyModel) || connectionState(ctx).ready;
export const drawingVision = ctx => Boolean(ctx.extensionSettings?.courtyardWorkspace?.agyModel) || isChatImageInputSupported();

export function connectionState(ctx) {
    const status = ctx.onlineStatus;
    if (!status || status === 'no_connection') return { ready: false, text: '文字未连接 · 点击检查' };
    if (ctx.mainApi === 'openai' && status !== t`Valid`) return { ready: false, text: '连接尚未验证 · 点击检查' };
    if (isPlanBridge(ctx) && !model_list.some(model => model.metadata?.courtyard_plan_bridge)) return { ready: false, text: '套餐模型列表未验证 · 点击检查' };
    return { ready: true, text: isPlanBridge(ctx) ? '套餐授权与模型列表已验证' : '模型列表已连接' };
}
