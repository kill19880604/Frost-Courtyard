import { getContext } from '/scripts/extensions.js';
import { bridge, subscribe } from './bridge-client.js';

const windows = navigator.platform.startsWith('Win');
const removed = new Set();
const attachmentSelector = '.mes_img_container, .mes_audio_container';

export function mediaKey(channel, url) {
    let decoded;
    try { decoded = decodeURIComponent(url); } catch { decoded = url; }
    return channel + ':' + (windows ? decoded.toLowerCase() : decoded);
}

export function isMediaRemoved(channel, url) { return removed.has(mediaKey(channel, url)); }

function noteRemovals(keys) {
    const added = keys.filter(key => !removed.has(key));
    if (!added.length) return;
    for (const key of added) removed.add(key);
    document.dispatchEvent(new CustomEvent('cw:media-removed', { detail: added }));
}

export function mediaDeleteButton(button, item, { onDeleted, onError = message => window.toastr.error(message) } = {}) {
    const label = item.type === 'image' ? '删除图片' : '删除语音';
    const action = button(label, 'trash', async () => {
        const { Popup, POPUP_RESULT } = getContext();
        let deleted = false;
        action.disabled = true;
        try {
            const message = item.channel === 'qq'
                ? '从本机素材库和酒馆的 QQ 记录中永久删除这份附件。'
                : '从本机素材库和聊天中永久删除这份附件。';
            const result = await Popup.show.confirm(label + '？', message, { okButton: label, cancelButton: '取消', defaultResult: POPUP_RESULT.NEGATIVE });
            if (result !== POPUP_RESULT.AFFIRMATIVE) return;
            const { key } = await bridge('/api/library/delete', { id: item.id }, AbortSignal.timeout(60000));
            noteRemovals([key]);
            deleted = true;
            onDeleted?.();
        } catch (error) { onError(error.message); }
        finally {
            action.disabled = false;
            if (!deleted && action.isConnected) action.focus({ preventScroll: true });
        }
    }, 'cw-media-delete');
    return action;
}

function stripExtra(extra) {
    if (!extra) return false;
    const shouldRemove = url => isMediaRemoved('web', url);
    let changed = false;
    if (Array.isArray(extra.media)) {
        const previous = extra.media, next = previous.filter(item => !shouldRemove(item.url));
        if (next.length !== previous.length) {
            const index = Number(extra.media_index) || 0, selected = next.indexOf(previous[index]);
            extra.media = next;
            extra.media_index = selected < 0 ? Math.max(0, Math.min(index, next.length - 1)) : selected;
            changed = true;
        }
    }
    if (Object.prototype.propertyIsEnumerable.call(extra, 'image') && shouldRemove(extra.image)) {
        delete extra.image;
        changed = true;
    }
    if (Array.isArray(extra.image_swipes) && extra.image_swipes.some(shouldRemove)) {
        extra.image_swipes = extra.image_swipes.filter(url => !shouldRemove(url));
        changed = true;
    }
    return changed;
}

export function setupWebMediaManagement(button, renderRecentImage) {
    const chat = document.querySelector('#chat');
    const composer = document.querySelector('#send_textarea');
    function sync() {
        if (!removed.size) return;
        const ctx = getContext();
        ctx.chat.forEach((message, index) => {
            for (const swipe of message.swipe_info || []) stripExtra(swipe.extra);
            if (!stripExtra(message.extra)) return;
            const row = chat.querySelector(`.mes[mesid="${index}"]`);
            if (row) ctx.appendMediaToMessage(message, $(row), 'keep');
        });
        renderRecentImage();
    }
    function decorate(root) {
        if (!chat.contains(root)) return;
        const containers = root.matches(attachmentSelector) ? [root] : root.querySelectorAll(attachmentSelector);
        for (const container of containers) {
            if (container.classList.contains('cw-managed-media')) continue;
            const row = container.closest('.mes[mesid]'), ctx = getContext();
            if (!row) continue;
            const message = ctx.chat[Number(row.getAttribute('mesid'))];
            const url = container.querySelector('.mes_img, .mes_audio')?.getAttribute('src');
            if (!/^\/user\/(images|files)\//.test(url)) continue;
            if (isMediaRemoved('web', url)) {
                container.remove();
                if (message) {
                    stripExtra(message.extra);
                    ctx.appendMediaToMessage(message, $(row), 'keep');
                }
                continue;
            }
            const item = message?.extra?.media?.[Number(container.dataset.index)];
            if (item?.url !== url || (item.source ? item.source !== 'generated' : message.is_user)) continue;
            const action = mediaDeleteButton(button, { ...item, id: 'web:' + url, channel: 'web' }, {
                onDeleted() { composer.focus({ preventScroll: true }); window.toastr.success('素材已删除。'); },
            });
            container.classList.add('cw-managed-media');
            (container.querySelector('.audio-player-header') || container).append(action);
        }
    }
    const { eventSource, eventTypes } = getContext();
    eventSource.on(eventTypes.CHAT_CHANGED, sync);
    document.addEventListener('cw:media-removed', sync);
    subscribe('media', ({ keys }) => noteRemovals(keys));
    return decorate;
}
