import { isRequestDiscussion } from './request-intent.js';

// Match requests to draw, rather than mentions of drawing in ordinary conversation.
export function parseImageRequest(message) {
    const visible = message.replace(/```[\s\S]*?```|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/g, '');
    if (isRequestDiscussion(visible)) return null;
    const prefix = /^(?:(?:姐姐|主人|你|麻烦你|麻烦|拜托|请|现在|这次|再|来|帮我|给我|为我|能不能|可以|能|我想要|我想|我要|想要|想|要|用精画|用快速|精画|快速|高质量)[，,、：:\s]*)*/;
    const draw = /^(?:画(?:一|个|张|幅|下|出|图|画)|绘制|生成(?:一张|一幅|张|幅|图片|图像|配图)|制作(?:一张|一幅).{0,20}(?:图|画)|出(?:一张|一幅|张|图)|配(?:一张|一幅|个|张|图)|(?:给|为).{0,35}配(?:一张|一幅|张|图))/;
    const clauses = visible.split(/[。！？!?；;\n]/).map(part => part.trim()).filter(Boolean);
    const clause = clauses.find(part => {
        const request = part.replace(prefix, '');
        if (!draw.test(request)) return false;
        return !/(?:怎么|如何)(?:画|生成|配|用|使用)|(?:教程|代码|提示词)(?:就行|即可|怎么写|如何写|是什么)|(?:功能|能力)(?:吗|么)?$/.test(part);
    });
    if (!clause) return null;
    const mode = /(?:用|切换到|使用)?精画|高质量(?:出图|绘制|生成)/.test(clause) ? 'quality'
        : /(?:用|使用)快速|快速(?:出|画|生成|配)|(?:先|来)张草图/.test(clause) ? 'preview' : undefined;
    return { text: message, mode };
}

