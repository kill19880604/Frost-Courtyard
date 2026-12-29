import { chatImageMode } from './media-profiles.js';
import { WORKER_PORT } from './endpoints.js';
import { getContext } from '/scripts/extensions.js';
import { isGenerating, saveSettings } from '/script.js';
import { bridge } from './bridge-client.js';
import { isMediaRemoved } from './media-management.js';

export async function withImageRecipe(recipe, run) {
    const sd = getContext().extensionSettings.sd;
    const values = Object.fromEntries(['width', 'height', 'seed'].filter(key => Number.isFinite(recipe?.[key])).map(key => [key, recipe[key]]));
    const original = Object.fromEntries(Object.keys(values).map(key => [key, sd[key]]));
    Object.assign(sd, values);
    try { return await run(); } finally { Object.assign(sd, original); }
}

export async function registerMedia(origin, message, messageIndex = null, channel = location.port === WORKER_PORT ? 'qq' : 'web') {
    const ctx = getContext(), sd = ctx.extensionSettings.sd || {}, voice = ctx.extensionSettings.courtyardVoice || {};
    for (const media of message.extra?.media || []) {
        if (!['image', 'audio'].includes(media.type)) continue;
        const recipe = message.extra.cw_recipe || (media.type === 'image' ? { workflow: sd.comfy_workflow, width: sd.width, height: sd.height, steps: sd.steps, seed: sd.seed, scale: sd.scale, prompt: media.title || '', mode: chatImageMode(sd.comfy_workflow) || 'preview' } : { text: media.title || '', mode: voice.mode || 'preview', speed: voice.speed || 1 });
        message.extra.cw_recipe = recipe;
        await bridge('/api/library', { channel, origin, url: media.url, type: media.type, title: media.title || message.mes, recipe, messageIndex }).catch(error => console.warn('[霜庭素材]', error.message));
    }
}

export function captureOrigin(ctx = getContext()) {
    return { chatId: ctx.getCurrentChatId(), avatar: ctx.characters[ctx.characterId]?.avatar, groupId: ctx.groupId || null, name: ctx.name2 || '原聊天' };
}

export function sameOrigin(origin, ctx = getContext()) {
    const current = captureOrigin(ctx);
    return origin.chatId === current.chatId && origin.avatar === current.avatar && origin.groupId === current.groupId;
}

// Keep switched-away results in the existing settings file until saved to their own chat.
export function setupMediaResults(button) {
    const pending = () => ((getContext().extensionSettings.courtyardWorkspace ??= {}).pendingMedia ??= []);
    const inbox = button('待保存结果', 'save', show);
    inbox.id = 'cw-media-inbox';
    document.querySelector('.cw-header-actions').append(inbox);
    let delivering = false;
    const wasDeleted = item => !item.message.extra.media.some(media => !isMediaRemoved('web', media.url));
    function update() {
        inbox.hidden = !pending().length;
        inbox.querySelector('span').textContent = `待保存结果 · ${pending().length}`;
    }
    async function deliver() {
        if (delivering) return;
        delivering = true;
        try {
            for (const item of [...pending()]) {
                const ctx = getContext();
                if (wasDeleted(item) || !sameOrigin(item.origin, ctx)) continue;
                if (!ctx.chat.some(message => message.extra?.cw_result_id === item.message.extra.cw_result_id)) {
                    ctx.chat.push(item.message);
                    const messageId = ctx.chat.length - 1;
                    await ctx.eventSource.emit(ctx.eventTypes.MESSAGE_RECEIVED, messageId, 'extension');
                    if (!sameOrigin(item.origin)) continue;
                    ctx.addOneMessage(item.message);
                    await ctx.eventSource.emit(ctx.eventTypes.CHARACTER_MESSAGE_RENDERED, messageId, 'extension');
                }
                if (!sameOrigin(item.origin)) continue;
                await ctx.saveChat();
                await registerMedia(item.origin, item.message, ctx.chat.findIndex(message => message.extra?.cw_result_id === item.message.extra.cw_result_id));
                const group = Boolean(item.origin.groupId);
                const response = await fetch(group ? '/api/chats/group/get' : '/api/chats/get', {
                    method: 'POST', headers: ctx.getRequestHeaders(),
                    body: JSON.stringify(group ? { id: item.origin.chatId } : { ch_name: item.origin.name, avatar_url: item.origin.avatar, file_name: item.origin.chatId }),
                });
                if (!response.ok || !(await response.json()).some(message => message.extra?.cw_result_id === item.message.extra.cw_result_id)) {
                    throw new Error('保存失败。检查连接后在「待保存结果」中重试。');
                }
                pending().splice(pending().indexOf(item), 1);
                await saveSettings();
            }
        } finally { delivering = false; update(); await clearDeleted(); }
    }
    async function clearDeleted() {
        if (delivering) return;
        const items = pending(), remaining = items.filter(item => !wasDeleted(item));
        if (items.length === remaining.length) return;
        items.splice(0, items.length, ...remaining);
        update();
        await saveSettings();
    }
    async function show() {
        const ctx = getContext(), list = document.createElement('div');
        let popup;
        list.className = 'cw-result-list';
        for (const item of pending()) {
            const row = document.createElement('div');
            const title = document.createElement('p');
            title.textContent = `${item.origin.name} · ${item.message.mes}`;
            const open = button('返回原聊天并保存', 'arrow-right', async () => {
                if (isGenerating()) return window.toastr.info('请先等待当前文字回复完成。');
                open.disabled = true;
                try {
                    if (item.origin.groupId) await ctx.openGroupChat(item.origin.groupId, item.origin.chatId);
                    else {
                        const id = ctx.characters.findIndex(character => character.avatar === item.origin.avatar);
                        if (id < 0) throw new Error('原角色已不存在，生成文件仍可从下方链接打开。');
                        await ctx.selectCharacterById(id, { switchMenu: false });
                        if (getContext().characters[getContext().characterId]?.avatar !== item.origin.avatar) throw new Error('当前聊天正在保存，请稍后再试。');
                        await ctx.openCharacterChat(item.origin.chatId);
                    }
                    await deliver();
                    if (!sameOrigin(item.origin)) throw new Error('原聊天未能打开，请确认它仍然存在。');
                    await popup.complete(ctx.POPUP_RESULT.AFFIRMATIVE);
                    document.querySelector('#cw-chat-home').click();
                } catch (error) { window.toastr.error(error.message); }
                finally { open.disabled = false; }
            });
            const file = document.createElement('a');
            file.href = item.message.extra.media[0].url;
            file.target = '_blank'; file.rel = 'noopener'; file.textContent = '打开生成文件';
            row.append(title, open, file); list.append(row);
        }
        popup = new ctx.Popup(list, ctx.POPUP_TYPE.TEXT, '', { okButton: '关闭' });
        await popup.show();
    }
    const isBootNetworkError = error => /Failed to fetch|NetworkError|Load failed|AbortError/i.test(String(error?.message || error || ''));
    const ctx = getContext();
    ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, () => deliver().catch(error => {
        if (isBootNetworkError(error)) {
            document.addEventListener('cw:bridge-connected', () => { void deliver().catch(() => {}); }, { once: true });
            return;
        }
        window.toastr.error(error.message);
    }));
    document.addEventListener('cw:media-removed', () => clearDeleted().catch(error => window.toastr.error(error.message)));
    update();
    return async (origin, message) => {
        message.extra.cw_result_id = crypto.randomUUID();
        await registerMedia(origin, message);
        pending().push({ origin, message });
        update();
        await saveSettings();
        try { await deliver(); }
        catch (error) { window.toastr.error(error.message); }
        return !pending().some(item => item.message === message);
    };
}
