export const CHAT_IMAGE_PICKER_ID = 'cw-chat-image-picker';
export const CHAT_IMAGE_COUNT = 4;
export const CHAT_IMAGE_BYTES = 6 * 1024 * 1024;
export const CHAT_IMAGE_TOTAL = 12 * 1024 * 1024;
export const CHAT_IMAGE_QUESTION = '请简要说明图片里的内容，并读出清晰可见的文字。';

export const CHAT_IMAGE_FORMATS = Object.freeze({ jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' });

export function chatImageMime(bytes) {
    const startsWith = (offset, ...signature) => signature.every((byte, index) => bytes[offset + index] === byte);
    if (startsWith(0, 0xff, 0xd8, 0xff)) return CHAT_IMAGE_FORMATS.jpeg;
    if (startsWith(0, 137, 80, 78, 71, 13, 10, 26, 10)) return CHAT_IMAGE_FORMATS.png;
    if (startsWith(0, 82, 73, 70, 70) && startsWith(8, 87, 69, 66, 80)) return CHAT_IMAGE_FORMATS.webp;
    if (startsWith(0, 71, 73, 70, 56) && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97) return CHAT_IMAGE_FORMATS.gif;
    return null;
}

export function isDeepSeekImageModel(model) {
    return /^deepseek-(flash|v4-flash(?:-vision-exp)?)$/i.test(model);
}
