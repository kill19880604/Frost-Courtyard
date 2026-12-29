import { isAgyActive } from './agy-chat.js';
import { getContext } from '/scripts/extensions.js';
import { isGenerating } from '/script.js';
import { isChatImageInputSupported } from '/scripts/openai.js';
import { CHAT_IMAGE_BYTES, CHAT_IMAGE_COUNT, CHAT_IMAGE_FORMATS, CHAT_IMAGE_PICKER_ID, CHAT_IMAGE_TOTAL, chatImageMime } from '/scripts/vision-input.js';

export async function validateChatImages(files) {
    if (files.length > CHAT_IMAGE_COUNT || files.some(file => file.size > CHAT_IMAGE_BYTES) || files.reduce((size, file) => size + file.size, 0) > CHAT_IMAGE_TOTAL) {
        throw Error('每条可发 4 张图片，单张最多 6 MiB，合计最多 12 MiB。');
    }
    const transfer = new DataTransfer();
    for (const file of files) {
        const mime = chatImageMime(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
        if (!mime) throw Error('请选择有效的 PNG、JPEG、WebP 或 GIF 图片。');
        transfer.items.add(new File([file], file.name, { type: mime }));
    }
    return transfer.files;
}

export function setupChatImages(button) {
    const context = getContext(), form = document.querySelector('#file_form');
    const chooser = document.createElement('input');
    chooser.type = 'file'; chooser.multiple = true; chooser.hidden = true;
    chooser.accept = Object.values(CHAT_IMAGE_FORMATS).join(',');
    const staged = chooser.cloneNode(); staged.id = CHAT_IMAGE_PICKER_ID;
    form.append(chooser, staged);

    const action = button('发图片', 'image', () => {
        if (!context.getCurrentChatId()) return window.toastr.info('先打开要发送图片的聊天。');
        if (!isAgyActive() && !isChatImageInputSupported()) return window.toastr.warning('当前模型不支持识图，请切换到支持图片输入的模型。');
        if (!isGenerating()) chooser.click();
    }, 'cw-chat-image-action');
    action.id = 'cw-send-image';
    action.title = '选择图片，再与消息一起发送';
    document.querySelector('#leftSendForm').prepend(action);

    const draft = document.createElement('div');
    draft.className = 'cw-chat-image-draft'; draft.hidden = true;
    const previews = document.createElement('div'); previews.className = 'cw-chat-image-previews';
    const status = document.createElement('span'); status.setAttribute('role', 'status');
    draft.append(previews, status, button('移除图片', 'x', () => { staged.value = ''; render(); action.focus(); }));
    document.querySelector('#nonQRFormItems').before(draft);

    let selection = 0;
    function render() {
        for (const image of previews.querySelectorAll('img')) URL.revokeObjectURL(image.src);
        previews.replaceChildren();
        for (const file of staged.files) {
            const image = document.createElement('img');
            image.alt = ''; image.title = file.name; image.src = URL.createObjectURL(file);
            previews.append(image);
        }
        draft.hidden = !staged.files.length;
        status.textContent = staged.files.length ? `${staged.files.length} 张待发送图片` : '';
    }
    chooser.addEventListener('change', async () => {
        const files = [...chooser.files]; chooser.value = '';
        if (!files.length) return;
        const request = ++selection;
        try {
            const selected = await validateChatImages(files);
            if (request !== selection) return;
            staged.files = selected;
            render();
            document.querySelector('#send_textarea').focus({ preventScroll: true });
        } catch (error) { if (request === selection) window.toastr.warning(error.message); }
    });
    staged.addEventListener('change', render);
    window.jQuery(form).on('reset', () => { selection++; queueMicrotask(render); });
    context.eventSource.on(context.eventTypes.CHAT_CHANGED, () => { selection++; staged.value = ''; render(); });
}
