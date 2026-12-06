import { getContext } from '/scripts/extensions.js';
import { isGenerating } from '/script.js';

export async function openConversation({ origin, channel = 'web', messageIndex = null }) {
    if (origin.unavailable) throw Error('原群聊资料已不存在，素材文件仍可查看。');
    const ctx = getContext();
    if (channel === 'qq') {
        document.querySelector('#cw-qq-nav').click();
        document.dispatchEvent(new CustomEvent('cw:qq-select', { detail: { id: origin.bindingId, account: origin.account } })); return;
    }
    const same = ctx.getCurrentChatId() === origin.chatId && (origin.groupId ? String(ctx.groupId) === String(origin.groupId) : ctx.characters[ctx.characterId]?.avatar === origin.avatar);
    if (!same) {
        if (isGenerating()) throw Error('请先等待当前网页回复完成，再切换会话。');
        if (origin.groupId) await ctx.openGroupChat(ctx.groups.find(g => String(g.id) === String(origin.groupId))?.id || origin.groupId, origin.chatId);
        else {
            const id = ctx.characters.findIndex(c => c.avatar === origin.avatar);
            if (id < 0) throw Error('原角色已不存在，素材文件仍可查看。');
            await ctx.selectCharacterById(id, { switchMenu: false });
            if (getContext().characters[getContext().characterId]?.avatar !== origin.avatar) throw Error('当前聊天正在保存，请稍后重试。');
            await ctx.openCharacterChat(origin.chatId);
        }
    }
    document.querySelector('#cw-chat-home').click();
    if (messageIndex !== null) document.querySelector('#chat .mes[mesid="' + messageIndex + '"]')?.scrollIntoView({ block: 'center' });
}
