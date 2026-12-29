import { getContext } from '/scripts/extensions.js';
import { pendingOperation } from '/scripts/frost-revisions.js';
import { isGenerating } from '/script.js';
import { bridge } from './bridge-client.js';
import { isAgyGenerating } from './agy-chat.js';

/**
 * F5: Web Chat Branching.
 * Injects 「从此消息创建分支」 into message more-actions (`.extraMesButtons`) and a quick 「返回父聊天」
 * pill in the header when viewing a branch. Never mutates parent chat or copies future summaries/QQ queues.
 */
export function setupChatBranching({ button }) {
  let busy = false;
  const parentPill = button('返回父聊天', 'arrow-right', async () => {
    const ctx = getContext();
    const meta = ctx.chatMetadata?.courtyardBranch;
    if (!meta?.parentChatId) return;
    if (isGenerating() || isAgyGenerating()) {
      window.toastr?.warning('请等待当前生成完成后再切换聊天。');
      return;
    }
    try {
      if (typeof ctx.openCharacterChat === 'function') {
        await ctx.openCharacterChat(meta.parentChatId);
        window.toastr?.info('已返回原父聊天。');
      }
    } catch (err) {
      window.toastr?.error('返回父聊天失败：' + err.message);
    }
  });
  parentPill.id = 'cw-branch-back';
  parentPill.hidden = true;

  function syncParentPill() {
    const ctx = getContext();
    const meta = ctx.chatMetadata?.courtyardBranch;
    const active = Boolean(!ctx.groupId && meta?.parentChatId);
    parentPill.hidden = !active;
    if (active) {
      parentPill.title = `返回父聊天（分叉自第 ${(meta.branchFromIndex ?? 0) + 1} 条消息）`;
    }
  }

  async function branchAt(mesIndex) {
    if (busy) return;
    const ctx = getContext();
    if (ctx.groupId) {
      window.toastr?.info('首版聊天分支仅支持单角色桌面聊天。');
      return;
    }
    if (isGenerating() || isAgyGenerating()) {
      window.toastr?.warning('请等待当前生成完成后再创建分支。');
      return;
    }
    const char = ctx.characters?.[ctx.characterId];
    const chatId = ctx.getCurrentChatId?.() || ctx.chatId;
    if (!char?.avatar || !chatId) {
      window.toastr?.warning('请先打开一条角色聊天。');
      return;
    }
    const folder = char.avatar.replace(/\.png$/i, '');
    busy = true;
    try {
      // Ensure latest web edits are flushed to disk before branching on disk.
      const revision = await ctx.saveChat();
      if (!revision || ctx.getCurrentChatId() !== chatId) throw Error('会话已变化，请重新选择分支起点。');
      const intent=pendingOperation(['branch',folder,chatId,revision,mesIndex]);
      const created = await bridge('/api/chat/branch', {
        characterFolder: folder,
        chatFile: chatId, revision, operationId: intent.id,
        messageIndex: mesIndex,
      });
      if(!created?.branchChatId)throw Error('分支回执不完整。');
      intent.ack();
      if (typeof ctx.openCharacterChat === 'function') {
        await ctx.openCharacterChat(created.branchChatId);
      }
      syncParentPill();
      window.toastr?.success(`已从第 ${mesIndex + 1} 条消息创建独立分支（父聊天保持原样）。`);
    } catch (err) {
      window.toastr?.error('创建聊天分支失败：' + err.message);
    } finally {
      busy = false;
    }
  }

  function decorateMessages(root = document) {
    const ctx = getContext();
    if (ctx.groupId || ctx.characterId === undefined || !ctx.getCurrentChatId?.()) return;
    const hosts = [...(root.matches?.('.mes') ? [root] : []), ...root.querySelectorAll('.mes')];
    for (const mes of hosts) {
      if (mes.closest('.welcomePanel')) continue;
      const box = mes.querySelector('.extraMesButtons');
      if (!box || box.querySelector('.cw-branch-btn')) continue;
      const idx = Number(mes.getAttribute('mesid'));
      if (!Number.isInteger(idx) || idx < 0) continue;
      const btn = document.createElement('div');
      btn.className = 'mes_button cw-branch-btn interactable';
      btn.setAttribute('role', 'button');
      btn.tabIndex = 0;
      btn.title = '从此消息创建分支';
      btn.setAttribute('aria-label', '从此消息创建分支');
      btn.textContent = '分支';
      const trigger = ev => {
        ev.stopPropagation();
        void branchAt(idx);
      };
      btn.addEventListener('click', trigger);
      btn.addEventListener('keydown', ev => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); trigger(ev); }
      });
      box.append(btn);
    }
  }

  const headerActions = document.querySelector('.cw-header-actions');
  if (headerActions) headerActions.prepend(parentPill);
  const ctx = getContext();
  let decorateFrame = 0;
  const scheduleDecorate = () => {
    if (decorateFrame) return;
    decorateFrame = requestAnimationFrame(() => {
      decorateFrame = 0;
      decorateMessages(document.getElementById('chat') || document);
    });
  };
  ctx.eventSource?.on?.(ctx.eventTypes?.CHAT_CHANGED, () => {
    syncParentPill();
    scheduleDecorate();
  });
  for (const type of ['MESSAGE_SENT', 'MESSAGE_RECEIVED', 'MESSAGE_RENDERED', 'MORE_MESSAGES_LOADED', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED']) {
    if (ctx.eventTypes?.[type]) ctx.eventSource?.on?.(ctx.eventTypes[type], scheduleDecorate);
  }
  syncParentPill();
  decorateMessages(document.getElementById('chat') || document);

  return { decorateMessages, syncParentPill, branchAt };
}
