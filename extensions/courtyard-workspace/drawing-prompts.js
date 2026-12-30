import { completeDrawing, createDrawingSession, drawingModelId } from './drawing-model.js';
import { classifyOutfitIntent } from './drawing-conflicts.js';
import {
    formatActiveLoras, formatArchiveCharacters, formatMotifRule, formatOutfitSelection,
    requestedLettering, splitDrawingPromptIssues,
} from './drawing-motifs.js';
import {
    DRAWING_LOOKUP_RULES, DRAWING_REPORT_RULES, DRAWING_SEARCH_PROTOCOL, FULL_BODY_DESIGN_RULE, FIND_DRAWING_IMAGES,
    drawingEvidence, drawingImageQuery, drawingSearchRequest, mergeDrawingSources, readDrawingReport,
} from './drawing-references.js';

export const SCENE_RULES = `以用户最后明确的要求为准，保留没被改动的人数、角色、外观、服装颜色、动作、道具、镜头、绘画风格和指定文字。画面中的角色均为成年人；用户要求亲密、裸露或 R18 内容时，客观准确地保留指定的着装、裸露、体态、表情与亲密互动细节，不擅自加衣、遮挡或淡化。已采纳的方案用来补充可见细节，最近对话、角色资料、场景设定与已查证的世界观信息用来锚定环境。
【默认画风基调：类 D 图 · GPT Image 2.5 半厚涂概念绘景（除非为 Krea 2 引擎或与母题/服饰冲突，否则严禁跑偏）】整套系统在 MossYume / Anima 引擎下默认锁定「偏写实比例的精致动漫五官 + 细腻有色线稿 + 干笔水粉半厚涂肌理 + 低饱和自然大地色 + 抬起暗部的冷暖光学层次 + 靠空气透视拉开的可读三层绘景」，严禁滑向塑料油光、均匀死黑粗线或糊成一片的无意义光斑背景。仅在以下四种明确情形让位：① 当前引擎为 Krea 2（遵循 Krea 2 原生编辑级美学与白垩光母题媒介，绝不强加 D 图水粉画师串）；② 用户明确指定其他画风或挂载画风 LoRA；③ 所选母题图鉴明确要求平面海报/版画/特定媒介（全让位）或特定高对比/冷黑/霓虹配色（保留 D 图笔触线稿，仅让位大地色）；④ 服装明确包含胶衣/漆皮/亮面/金属铠甲等反光材质（仅服装按真实反光质感刻画，人物五官与场景保持类 D 图半厚涂）。
【单母题统筹与空间物理】为整张画面确立唯一一套自洽的视觉母题：统一色彩基调、单一主导光源方向、2 至 3 种主导材质反差与清晰的景别构图，保持单一画面的物理与空间逻辑。已选本地母题时，必须优先把该母题的镜头构图、主景结构、光影方向与配色完整落进正文。景别与机位严格匹配用户意图及当前画幅比例（竖图 832×1216 侧重纵向人物张力与层次，横图 1344×768 侧重宽幅叙事与环境纵深），不擅自套用呆板立绘姿势。除用户明确要求纯色背景、纯白底或极简设定表外，把场景构筑成贴合角色背景且有明确用途与生活痕迹的具体空间，通过前景、中景、远景或室内纵深出口拉开层次，在人物头肩后方保留相对安静的色调衬出轮廓，并写出人物与环境的接触关系（接触阴影、扶靠承托、衣摆搭落或风动）及同源光影。
【六槽角色锚定、服装前置与冲突让位】还原已有角色时按身份体态(identity)、发型五官(hairEyes)、上装(upper)、下装(lower)、腿部鞋袜(legsShoes)、标志配饰(accessories)拆解可见细节，用具体结构取代“原设外观”“官方服装”等占位泛称。**服装防失效铁律**：无论还原原设还是换装，都必须紧跟在角色身份、发色与瞳色之后**第一时间**写出具体的服装款式、颜色、剪裁、面料与鞋袜（不要埋到段尾导致扩散模型忽略）；一旦用户选择了本地换装或要求自定义服装、半脱、R18 裸露，必须彻底舍弃冲突的原设衣物并在 Anima 系加入 \`alternate costume\`，绝不让原设服饰回流到画面里。多人场景使用稳定外观称呼，把服装、动作、画面左右（frame left / frame right）与各自左右手准确分配给对应的人。非画内台词省略，指定画内文字用英文双引号逐字保留。`;

export const MOSSYUME_PROMPT_RULES = `为 MossYume 5B（基于 MOSS-Image-Base + Danbooru/Pixiv 精选微调 + Qwen3.5-9B 文本编码器 + Flux.2 VAE，CFG 4.0 / er_sde + beta）定稿，直接输出「精炼画师与主体开篇标签 + 3 段紧凑英文自然语言」的高质感混合提示词。
【总字数硬限（必须遵守）】整篇最终输出的全部英文单词数必须严格控制在 **130 至 185 词之间（硬上限 190 词）**——总词数已包含画师/画风锚点、角色与配饰、环境光影、已挂载 LoRA 触发词以及画内双引号文字；系统不会在外部再拼接任何前后缀，请自行平衡配额，绝不写超 190 词！不要出现 score_*、fusal style.、[TASK: ...] 或 [Subject] 等旧分栏头，也不要输出标题、Markdown、解释、反向词列表或出图参数。画内指定文字用英文半角双引号原样嵌入（例如 a wooden sign reading "霜庭"）。

按以下结构精准展开（总计 ~150–175 词）：
1. 画师与画风锚点行（约 20–30 词）：若用户未指定其他画风且**未挂载画风 LoRA**，首行直接用经实机验证的 D 图半厚涂概念绘景锚点开篇：\`masterpiece, best quality, @ask (askzy), @lm7, @liduke, painterly, semi-realistic anime, textured gouache brushwork, delicate colored linework, muted earthy colors, detailed background, atmospheric perspective.\`（MossYume 原生支持无权重括号的 \`@artist\` 画师语法，不要写 \`(@artist:1.2)\` 权重括号）；若用户明确指定其他画风或已挂载「画风 LoRA」，则彻底让位给用户画风或画风 LoRA 触发词，绝不叠加冲突画师。
2. 构图、人物五官与物理材质（约 70–85 词）：换行用自然语言交代景别构图，点出精准角色名/作品概念，写清精致清隽的东亚半写实二次元五官（delicate anime-proportioned facial features, refined jawline, expressive almond eyes，避免欧美写实重骨相或显老面相）与哑光笔触塑形的肌肤（matte brush-modeled skin）、发型层次、神态、重心姿势与双手各自单一清晰动作。不同配饰与面部印记分句锚定精确位置（如发绳系在脑后高马尾根部、羽饰别在发结旁、额纹居中于双眉之间），绝不混写。挑出 2–3 种真实物理微材质（哑光重织布压实褶皱、磨损皮革、拉丝黄铜、温润哑光肌肤）；换装、半脱或 R18 裸露严格执行服装冲突让位，绝不回填原设衣物。
3. 可读三层绘景与冷暖双轴光影（约 40–60 词）：背景完全忠于用户指定的真实空间，用紧凑 2 句交代前景触感承托面、中景清晰结构/道具与远景靠空气透视雾气退远的纵深（绝不用模糊光斑 bokeh 敷衍背景）。确立单一主光方向与冷暖对撞（暖主光配冷青灰/淡蓝紫抬起暗部，或冷天光配局部克制暖灯），写出环境反光与接触阴影。`;

export const ANIMA_38B_PROMPT_RULES = `为 Anima 3.8B v1.1（52 层 DiT + Qwen3-0.6B 原生标签编码器 + Qwen3.5-4B Semantic Connector v2 语义双编码器，CFG 4.0 / er_sde + beta）定稿，直接输出「精炼实体标签 + 平衡画师锚点 + 2 至 3 句完整英文自然语言」的混合正向提示词，充分发挥双编码器各自优势。
【总字数硬限】整篇最终输出的全部英文单词数严格控制在 **110 至 175 词之间（硬上限 190 词）**。用户明确要求直出原提示词时沿用原文。

1. 评级与前缀：省去 score_*，不重复 \`已有正向前缀\`。全年龄用 safe，轻度擦边用 sensitive，明确裸露或成人 R18 用 nsfw, explicit 且绝不写 safe。
2. 标签层（给 Qwen3-0.6B 精准锁主体与画风）：英文小写逗号分隔、普通下划线换空格、Danbooru 与 Gelbooru 冲突时优先 Gelbooru、字面括号用反斜杠转义（如 \`\\(askzy\\)\`）。单人用 1girl / 1boy 配 solo，多人按人数分写且绝不混写 solo。指定角色时把官方角色/作品标签放最前；换装、半脱或 R18 严格执行服装冲突让位，绝不回填原设衣物；已挂载兼容 LoRA 时放精确触发词。
3. 默认半厚涂画师锚点（与画风 LoRA 互斥让位）：若用户未指定其他画师/画风且**未挂载画风 LoRA**，在角色标签后纳入经实机去白底验证的平衡 D 图画师串：\`(@ask \\(askzy\\):1.05), (@lm7:0.95), (@liduke:0.9), painterly, semi-realistic anime, textured gouache brushwork, delicate colored linework, muted earthy colors, full background, detailed background, atmospheric perspective\`（切勿把 \`@liduke\` 权重拉超 1.0，否则易触发白底立绘抠图）；一旦用户指定其他画风/画师或已挂载「画风 LoRA」，直接替换为对应画风与触发词，绝不叠加冲突画师。非纯白底设定图切勿写 \`Arknights\`、\`character sheet\` 或泛用 \`official art\`。
4. 语义自然语言层（2 至 3 句，给 Qwen3.5-4B 释放强项）：换行后用 **2 至 3 句** 清晰具体的英文自然语言展开——开篇点明 full-bleed concept art illustration 避免留白黑边，第一句写清精致东亚半写实五官神态、肢体承重与双手/多人空间左右互动关系（frame left / frame right、握持/接触物理细节）；第二句写清 2–3 种干笔哑光物理材质与细腻有色线稿；第三句写清前景、中景与空气透视远景的三层可读空间以及抬起暗部的冷暖主光对撞。

输出单份可直接送绘图的正向正文，省略标题、Markdown、解释、反向词列表、\`<lora:...>\` 字样和出图参数。`;

export const ANIMA_AESTHETIC_PROMPT_RULES = `为 Anima 2B 精画（Anima-Aesthetic v1.1，单 Qwen3-0.6B 编码器，CFG 4.0 / er_sde + beta）写直接可送入绘图节点的英文正向提示词。
【总字数硬限】为确保加上 \`已有正向前缀\` 后语义高密度且不溢出，整篇提示词严格控制在 **90 至 155 个英文单词以内**（加上 \`已有正向前缀\` 后绝不超过 185 词）。用户明确要求直出原提示词时沿用原文。

1. 评级与前缀：省去 score_*，不重写 \`已有正向前缀\` 中已有的质量词。按实际尺度选 safe / sensitive / nsfw, explicit（成人 R18 绝不写 safe）。
2. 高命中实体标签：单人用 1girl / 1boy 配 solo，多人按人数分写不混 solo；英文小写逗号分隔、普通下划线换空格、冲突时优先 Gelbooru、字面括号反斜杠转义（如 \`\\(askzy\\)\`），权重仅给核心项。换装、半脱或 R18 严格执行服装冲突让位；已加载兼容 LoRA 时放入其精确触发词。
3. 默认 GPT Image 2.5 半厚涂画师锚点（与画风 LoRA 互斥让位）：若用户未指定其他画师/画风且**未挂载画风 LoRA**，在角色标签后纳入经实机验证的 D/G 平衡配方：\`(@ask \\(askzy\\):1.05), (@lm7:0.95), (@liduke:0.95), painterly, semi-realistic anime, textured gouache brushwork, delicate colored linework, muted earthy colors, full background, detailed background, atmospheric perspective\`；用户指定其他画风或挂载画风 LoRA 时直接让位，切勿堆叠冲突画风。非纯白底场景切勿写 \`character sheet\` 或泛用的 \`official art\`。
4. 精炼收尾句（1 至 2 句）：标签锁定发型配饰位置、神情、实际着装或 R18 体态、单一清晰手部动作与场所后，换行用 **1 至 2 句** 紧凑英文自然语言收束细腻有色线稿、哑光材质、前中远三层空间与抬起暗部的冷暖对撞光影。

输出单份可送绘图的正向正文，省略标题、Markdown、解释、反向词列表、\`<lora:...>\` 字样和出图参数。`;

export const ANIMA_TURBO_PROMPT_RULES = `为 Anima 2B 快速（Anima-Turbo v1.1，10 步蒸馏 / CFG 1 / euler + simple，忽略负面提示词）写高命中、极精炼的英文正向提示词。
【总字数硬限】10 步蒸馏档位忌冗长堆砌，整篇提示词严格控制在 **65 至 125 个英文单词以内**（加上 \`已有正向前缀\` 后绝不超过 155 词）。用户明确要求直出原提示词时沿用原文。

1. 前缀与评级：可用适量质量词或 score_7 起步（score_ 保留下划线），不重复 \`已有正向前缀\`。按画面尺度选 safe / sensitive / nsfw, explicit（成人 R18 绝不写 safe）。由于 CFG 1 不读取负面提示词，正向措辞务必干净聚焦、不写多余修饰与无关道具。
2. 核心标签直给：单人用 1girl / 1boy 配 solo，多人分写不混 solo；英文小写逗号分隔、冲突优先 Gelbooru、字面括号反斜杠转义。角色名与核心发色瞳色配饰放最前；换装/半脱/R18 严格执行服装冲突让位；有兼容 LoRA 时放入触发词。
3. 画风锚点（与画风 LoRA 互斥让位）：未指定其他画风且未挂载画风 LoRA 时纳入 \`(@liduke:1.15), (@ask \\(askzy\\):0.85), (@lm7:0.75), painterly, semi-realistic anime, muted earthy colors\`；有自定义画风或画风 LoRA 时直接让位。
4. 一句精炼光影收尾：换行只写 **1 句** 简明英文交代镜头景别、具体空间层次与主光冷暖氛围即可，保证 10 步内快速收敛出干净结构。

输出单份可送绘图的正向正文，省略标题、Markdown、解释、反向词列表、\`<lora:...>\` 字样和出图参数。`;

export const ANIMA_PROMPT_RULES = ANIMA_AESTHETIC_PROMPT_RULES;

export const KREA2_TURBO_PROMPT_RULES = `为 Krea 2 Turbo（12.9B Single-Stream DiT + Qwen3-VL-4B 12-layer tap 视觉语言编码器，8 步蒸馏 / CFG 1.0 / euler + simple，不读取负面提示词）撰写**100% 纯自然英语视觉散文**正向提示词。
【严禁语法污染（铁律）】Krea 2 不是 Danbooru 标签模型，严禁出现任何 \`@artist\` 画师语法（如 \`@ask\`、\`@lm7\`、\`@liduke\`）、\`score_1..9\`、\`masterpiece, best quality\`、\`1girl, solo\` 裸标签堆或 \`(word:1.2)\` 权重括号！所有角色特征、发型、服装与材质必须全部自然改写为流畅、具体的英文视觉描写句子。
【篇幅弹性】Krea 2 原生擅长长文结构化视觉描述：未选本地白垩光母题时推荐 **220 至 500 词**；已选本地白垩光母题时推荐 **450 至 1,600 词**（充分展开母题的空间架构、材质对比与三层光影，不要暴力压缩成干瘪短句）。
【美学基调】严格尊重用户指定媒介（高定杂志编辑摄影、电影静帧、精致二次元/半厚涂插画、平面设计海报、水彩/版画等）；若已选白垩光母题，优先忠实落地该母题的原生白垩光编辑媒介、构图几何、配色比例与光影层次，绝不擅自套用不相关的 D 图水粉词。

按「视觉建筑 8 要素」自然成段展开（不输出任何小标题、编号、Markdown 或解释）：
1. 媒介与画幅定调：开篇明确画面媒介、画幅比例感、机位视角与镜头焦段/景别。
2. 主体身份与服装前置：立刻写清人物年龄感（成年人）、精致自然的面部比例与神态、发型发色与瞳色，并**第一时间**完整写出具体的着装剪裁、面料、配色、鞋袜与配饰落位（换装、半脱或 R18 严格舍弃冲突原设衣物，不回流）。
3. 唯一核心动作与接触物理：给出清晰单一的重心姿势、双手各自动作及人物与环境之间的承托、扶靠、衣摆搭落和接触阴影。
4. 单一视觉母题与三层空间：围绕唯一视觉主景展开前景触感锚点、中景可读主体结构与远景空气透视纵深，人物头肩后方保持相对安静的色调承托轮廓。
5. 主导材质与三层光影：交代 2–3 种真实物理材质反差（如哑光织物、冷冽石材、磨砂玻璃、金属拉丝或细腻肌肤），写清单一主光方向、环境反光与克制的色彩面积比例。
6. CFG 1.0 正向防崩与防意外文字铁律：由于 Turbo 档不读负面提示词，末尾用一句自然英文收束整体完成度与解剖干净度（不要堆 \`worst quality, bad hands\` 等旧标签）。**若用户未明确要求画内文字且非海报母题**，正文严禁提及 signage / logo / caption / typography 等诱导词，并在最末附上一句：\`Absolutely no unintended text, typography, letters, words, logos, watermarks, or captions, pure imagery only.\`；**若用户明确指定了画内文字**，用英文半角双引号逐字嵌入并交代其物理载体与排版位置。`;

export const KREA2_RAW_PROMPT_RULES = `为 Krea 2 Raw（12.9B 未蒸馏完整基座 + Qwen3-VL-4B 12-layer tap 编码器，28 步 / CFG 4.0 / euler + simple，支持独立负面提示词）撰写**100% 纯自然英语视觉散文**正向提示词。
【严禁语法污染（铁律）】严禁出现任何 \`@artist\` 画师语法、\`score_1..9\`、\`masterpiece, best quality\`、\`1girl, solo\` 裸标签堆或 \`(word:1.2)\` 权重括号，所有角色外貌与服装标签必须转化为自然精准的英文视觉描述。
【篇幅弹性】未选本地白垩光母题时推荐 **240 至 550 词**；已选本地白垩光母题时推荐 **500 至 1,800 词**，充分利用未蒸馏基座的高可塑性与细节层次。
【美学与防文字规范】严格尊重用户指定媒介或已选白垩光母题的原生媒介、色彩比例、建筑构图与三层光影，不强加 D 图水粉画师串；角色身份、发色瞳色与服装/体态紧跟前置，明确人物与环境的物理接触关系与前中远三层空间纵深。**未要求画内文字且非海报母题时**，严禁诱导文字词并在段尾附 \`Absolutely no unintended text, typography, letters, words, logos, watermarks, or captions, pure imagery only.\`；指定文字时用英文半角双引号逐字保留。

直接输出纯英文正向正文，省略标题、Markdown、解释、负面词列表或出图参数。`;

function sceneLettering(description, revisions) {
    for (const text of revisions.toReversed()) {
        const lettering = requestedLettering(text);
        if (lettering.length) return lettering;
        if (/(?:不要|去掉|删除|移除|取消)(?:任何|所有|原有的?|招牌上的)?(?:画内文字|招牌|站牌|文字)/.test(text)) return [];
    }
    return requestedLettering(description);
}

export function sceneFromChat(chat = [], character) {
    const dialogue = (chat || []).filter(message => !message.is_system && message.mes).slice(-8)
        .map(message => (message.name || '角色') + '：' + message.mes).join('\n').slice(-5200);
    const characterNotes = (character?.description || character?.data?.description || '').trim().slice(0, 2000);
    const scenarioNotes = (character?.scenario || character?.data?.scenario || '').trim().slice(0, 1000);
    return [
        characterNotes && '角色资料\n' + (character?.name || '角色') + '：' + characterNotes,
        scenarioNotes && '场景与世界设定\n' + scenarioNotes,
        dialogue && '最近对话\n' + dialogue,
    ].filter(Boolean).join('\n\n');
}

function resolveEngineMode(mode, engine) {
    const key = engine || mode || 'mossyume';
    if (key === 'krea2-turbo') {
        return { key: 'krea2-turbo', rules: KREA2_TURBO_PROMPT_RULES, title: 'Krea 2 Turbo · 12.9B INT8 + Qwen3-VL-4B（白垩光长文）' };
    }
    if (key === 'krea2-raw') {
        return { key: 'krea2-raw', rules: KREA2_RAW_PROMPT_RULES, title: 'Krea 2 Raw · 12.9B INT8 精绘 + Qwen3-VL-4B' };
    }
    if (key === 'mossyume' || key === 'moss') {
        return { key: 'mossyume', rules: MOSSYUME_PROMPT_RULES, title: 'MossYume 5B · INT8 + Qwen3.5-9B BF16' };
    }
    if (key === 'anima-3.8b') {
        return { key: 'anima-3.8b', rules: ANIMA_38B_PROMPT_RULES, title: 'Anima 3.8B v1.1 · 52-Block + Qwen3.5-4B' };
    }
    if (key === 'preview' || key === 'anima-turbo') {
        return { key: 'anima-turbo', rules: ANIMA_TURBO_PROMPT_RULES, title: 'Anima-Turbo · 2B 快速' };
    }
    return { key: 'anima-aesthetic', rules: ANIMA_AESTHETIC_PROMPT_RULES, title: 'Anima-Aesthetic · 2B 精画' };
}

export async function writeDrawingPrompt(ctx, {
    mode, engine, motif = 'auto', customMotif = null, selectedOutfit = null, activeLoras = [], description = '', background = '', advice = '', revisions = [], prefix = '', aspect = '',
    archiveCharacters = [], search, sources = [], referenceImage, referenceImages = [], findImages, negativePrompt = '', existingPrompt = '', conflictFixNotes = [], onStage = () => {}, signal,
}) {
    const resolved = resolveEngineMode(mode, engine);
    const userText = [description, ...revisions].join('\n');
    const outfitCheckText = [description, ...revisions, advice].filter(Boolean).join('\n');
    const outfitIntent = classifyOutfitIntent(outfitCheckText, selectedOutfit);
    const lettering = sceneLettering(description, revisions);
    const literalGuide = lettering.length ? '\n逐字保留的画内文字：' + lettering.map(text => '"' + text + '"').join('、') : '';
    const motifGuide = formatMotifRule(motif, aspect, customMotif, outfitCheckText, resolved.key);
    const omitCanonOutfit = outfitIntent.isOverride;
    const outfitGuide = formatOutfitSelection(selectedOutfit, outfitCheckText);
    const loraGuide = formatActiveLoras(activeLoras);
    const archiveGuide = formatArchiveCharacters(archiveCharacters, { omitCanonOutfit });
    const overrideIsolationRule = omitCanonOutfit
        ? [
            '【服装/尺度强隔离围栏（最高优先级 · 严禁原皮回流）】',
            '1. 检测到本轮属于换装、半脱或成人 R18 需求：参考图（含官方立绘）、联网资料与对话历史中的原设服装**全部作废**，仅可用于核对角色的五官、发色发型、瞳色与非衣物身体特征（角/耳/尾/印记），**严禁把参考图或角色卡里的任何原设衣物抄进最终英文提示词**！',
            '2. 请把本轮实际指定的着装、半脱或裸露体态紧跟在角色身份、发色与瞳色之后**第一时间**明确写出；Anima 系请加入 `alternate costume`（全裸请写 `nude, completely nude, no clothes`，半脱请写 `undressing / topless / bare breasts` 等精确可视描述）。',
            (outfitIntent.isR18 || outfitIntent.mode === 'nude' || outfitIntent.mode === 'partial')
                ? '3. 严禁擅自加衣、遮挡或偷换成 `safe`、`modest`、`fully clothed`、`tastefully covered` 等保守词汇；角色均为成年人，请准确客观地输出对应的英文视觉描述（Anima 系使用 `nsfw, explicit` 或 `sensitive`，绝不写 `safe`）。'
                : '',
        ].filter(Boolean).join('\n')
        : '';
    const conflictRepairGuide = Array.isArray(conflictFixNotes) && conflictFixNotes.length && existingPrompt
        ? `【定点冲突纠偏模式】请直接基于下方「当前提示词」做局部外科手术修正：保留原本良好的构图、场景与光影，逐条彻底解决以下检测到的冲突，输出修正后的完整英文提示词：\n- ${conflictFixNotes.join('\n- ')}`
        : '';
    const base = [
        SCENE_RULES,
        overrideIsolationRule,
        conflictRepairGuide,
        motifGuide,
        outfitGuide,
        loraGuide,
        archiveGuide,
        resolved.rules + literalGuide,
    ].filter(Boolean);
    const request = {
        当前工作流: resolved.title, 画面需求: description, 后续要求: revisions, 已选画面方案: advice,
        对话背景: background, 画幅参考: aspect, 已有正向前缀: prefix,
        ...(existingPrompt && conflictRepairGuide ? { 当前提示词: existingPrompt } : {}),
    };
    const model = drawingModelId(ctx), session = createDrawingSession(ctx);
    const started = Date.now();
    const fullBody = /全身|主视图|正视图|三视图|\bfull[- ]body\b|\bturnaround\b/i.test(userText);
    const canSearch = Boolean(search) && !/(?:不要|请勿|不用|无需|禁止|别)(?:再)?\s*(?:联网|上网|搜索|查资料)|\b(?:do not|don't) (?:search|browse)\b/i.test(userText);
    let evidence = sources.length ? [...sources] : [];
    let characterRequired = false;
    let images = referenceImage ? [referenceImage] : [...referenceImages], triedImages = false;
    const searched = new Set();
    const maxSearches = 3;

    for (;;) {
        signal?.throwIfAborted();
        const hasEvidence = Boolean(evidence.length || images.length);
        const canFindImages = canSearch && findImages && evidence.length && !images.length && !triedImages;
        const rules = [...base];
        if (canSearch || hasEvidence) rules.push(DRAWING_LOOKUP_RULES);
        if (canSearch && searched.size < maxSearches) rules.push(DRAWING_SEARCH_PROTOCOL);
        if (searched.size === maxSearches) rules.push('检索已结束。用已有证据完成定稿，证据不够时请明确要补充的参考。');
        if (hasEvidence) rules.push(DRAWING_REPORT_RULES);
        if (hasEvidence && fullBody) rules.push(FULL_BODY_DESIGN_RULE);
        if (canFindImages) rules.push(FIND_DRAWING_IMAGES);
        if (triedImages && !images.length) rules.push('图库尚无可用参考。根据已核实的资料完成可以确认的部分。关键造型缺资料时说明要补充什么。');
        const payload = JSON.stringify(evidence.length ? { ...request, 检索资料: drawingEvidence(evidence) } : request);
        const content = images.length ? [
            { type: 'text', text: payload },
            ...images.map(url => ({ type: 'image_url', image_url: { url, detail: 'high' } })),
        ] : payload;
        if (drawingModelId(ctx) !== model) throw Error('主模型已切换，请重新写提示词。');
        const reply = await completeDrawing(ctx, { systemPrompt: rules.join('\n\n'), prompt: [{ role: 'user', content }], signal, session });
        signal?.throwIfAborted();
        if (typeof reply !== 'string' || !reply.trim()) throw Error('主模型没有返回绘图提示词。');
        const imagePlan = canFindImages && drawingImageQuery(reply);
        if (imagePlan) {
            triedImages = true;
            onStage('正在找参考图…');
            images = await findImages(imagePlan, signal);
            onStage('主模型正在写定稿…');
            continue;
        }
        const plan = canSearch && drawingSearchRequest(reply, userText);
        if (plan) {
            const key = JSON.stringify(plan.request);
            if (searched.size >= maxSearches || searched.has(key)) throw Error('没有查到足够的角色外观资料。请添加参考图或补充外观。');
            searched.add(key);
            characterRequired ||= plan.character;
            onStage('正在查找官方资料与角色外观…');
            const result = await search(plan.request, signal);
            if (!result.results.length) throw Error('没有找到相关资料。请添加参考图或补充外观。');
            evidence = mergeDrawingSources(evidence, result);
            onStage('主模型正在按资料写提示词…');
            continue;
        }
        if (reply.trimStart().startsWith('[NEED_REFERENCE]')) throw Error(reply.trim().slice('[NEED_REFERENCE]'.length).trim() || '请添加角色参考图或补充外观。');
        const report = hasEvidence ? readDrawingReport(reply, evidence, Boolean(images.length), characterRequired, fullBody) : { text: reply, sources: [], characters: [] };
        if (canFindImages && characterRequired && report.characters.length && !images.length && !triedImages) {
            triedImages = true;
            const primary = report.characters[0] || {};
            const subject = primary.name || '';
            const englishName = primary.englishName || (/^[\x00-\x7f]+$/.test(subject) ? subject : '');
            const fallbackQuery = [englishName || subject, primary.englishWork || primary.work].filter(Boolean).join(' ') || userText.slice(0, 120);
            onStage('正在找参考图…');
            try {
                images = await findImages({
                    query: fallbackQuery, subject, englishName, japaneseName: primary.japaneseName || '',
                    work: primary.work || '', englishWork: primary.englishWork || '',
                    character: primary.booruTag || '', artist: '', outfit: '', pose: '',
                }, signal);
            } catch (error) {
                if (signal?.aborted) throw error;
                images = [];
            }
            if (images.length) {
                onStage('主模型正在按参考图定稿…');
                continue;
            }
        }
        const split = splitDrawingPromptIssues(report.text, {
            engine: resolved.key,
            lettering,
            characters: report.characters,
            archiveCharacters,
            selectedOutfit,
            hasCustomMotif: Boolean(customMotif),
            userText: outfitCheckText,
            negativePrompt,
            activeLoras,
        });
        return {
            ...report,
            engine: resolved.key,
            model,
            lettering,
            imageCount: images.length,
            elapsedMs: Date.now() - started,
            issues: [...split.blocking, ...split.warnings],
            blockingIssues: split.blocking,
            warnings: split.warnings,
            conflicts: split.conflicts || [],
            intent: split.intent || outfitIntent,
        };
    }
}
