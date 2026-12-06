import { isRequestDiscussion } from './request-intent.js';

export function parseVoiceRequest(message) {
    const text = message.trim();
    const prefix = /^(?:(?:姐姐|主人|请|麻烦|帮我|给我|你|现在|这次|能不能|可不可以|可以|能否|能够|能|用快速|用精细|用高质量|快速|精细|高质量)[，,\s]*)*/;
    const request = text.replace(prefix, '');
    if (/^(?:停止|停下|关闭)(?:语音|朗读|播放)/.test(request)) return { action: 'stop' };
    const command = text.split(/[：:]/, 1)[0];
    if (isRequestDiscussion(command.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/g, ''))) return null;
    if (/(?:不要|不用|不必|无需|别|先别)[^，,。！？!?\n]{0,12}(?:语音|音频|配音|朗读)/.test(command)) return null;
    if (/^(?:不要|不用|不必|别|无需|先别)/.test(request)) return null;
    const mode = /精细|高质量/.test(command) ? 'quality' : /快速/.test(command) ? 'preview' : undefined;
    if (/^(?:用|以)(?:快速|精细|高质量)?语音(?:回复|回答)|^语音(?:回复|回答)/.test(request)) return { action: 'reply', mode };
    const direct = request.match(/^(?:(?:用|以)?语音(?:说|朗读)|(?:为|给)?(?:这段话|这句话|下面这段话)?(?:配音|生成语音)|朗读|念|读|说)(?:一下|一遍|一句|出来|出)?[：:]\s*([\s\S]+)/);
    if (direct) return { action: 'text', text: direct[1], mode };
    if (/^(?:把|将).{0,30}(?:读出来|念出来|朗读)|^(?:朗读|读出|念出|念|读)(?:一下|一遍|出来|给我听|上一条|上条|刚才|这段|这句)|^我想听你的声音/.test(request)) {
        return { action: 'last', mode };
    }
    const prose = request.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/g, '');
    const askForVoice = /^(?:(?:发|发送|来|录|生成|合成|制作|回复|回)(?:给我)?(?:一)?[段条个份]?[^。！？!?\n]{0,45}(?:语音|音频|配音)(?=$|[，。！？!?,：:\s]|给我|吧|呗|哦|吗|问候|祝福|晚安)|(?:用|以)语音(?:给我)?(?:说|聊|跟|和|向|来|打|问候|道|介绍))/;
    if (askForVoice.test(prose)) return { action: 'reply', mode };
    return null;
}

export const VOICE_REPLY_PROMPT = '用户本轮明确要求语音，系统会在文字生成后用本机语音模型合成并发送。请按当前角色只写实际要说的正文，不写动作、舞台说明、制作过程或虚构的音频链接，不声称无法发送语音。问候、安慰或回答内容依照本轮要求组织。';

export function speechText(text, skipActions = true) {
    let result = text.replace(/```[\s\S]*?```/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '')
        .replace(/<[^>]+>/g, '').replace(/\*\*([^*]+)\*\*/g, '$1');
    if (skipActions) result = result.replace(/\*[^*\n]+\*/g, '');
    return result.replace(/^[#>\s]+/gm, '').replace(/[`*_]/g, '').replace(/\n{2,}/g, '\n').trim();
}
