import {
    formatActiveLoras, formatArchiveCharacters, formatMotifRule, formatOutfitSelection,
    requestedLettering, splitDrawingPromptIssues, userHasOutfitOverride,
} from './drawing-motifs.js';
import {
    DRAWING_LOOKUP_RULES, DRAWING_REPORT_RULES, DRAWING_SEARCH_PROTOCOL, FULL_BODY_DESIGN_RULE, FIND_DRAWING_IMAGES,
    drawingEvidence, drawingImageQuery, drawingSearchRequest, mergeDrawingSources, readDrawingReport,
} from './drawing-references.js';

export const SCENE_RULES = `以用户最后明确的要求为准，保留没被改动的人数、角色、外观、服装颜色、动作、道具、镜头、绘画风格和指定文字。画面中的角色均为成年人；用户要求亲密、裸露或 R18 内容时，客观准确地保留指定的着装、裸露、体态、表情与亲密互动细节，不擅自加衣、遮挡或淡化。已采纳的方案用来补充可见细节，最近对话、角色资料、场景设定与已查证的世界观信息用来锚定环境。
【默认画风基调：类 D 图 · GPT Image 2.5 半厚涂概念绘景（除非与母题/服饰冲突，否则严禁跑偏）】整套系统默认锁定「偏写实比例的精致动漫五官 + 细腻有色线稿 + 干笔水粉半厚涂肌理 + 低饱和自然大地色 + 抬起暗部的冷暖光学层次 + 靠空气透视拉开的可读三层绘景」，严禁滑向塑料油光、均匀死黑粗线或糊成一片的无意义光斑背景。仅在以下三种明确冲突时让位：① 用户明确指定其他画风或挂载画风 LoRA；② 所选母题图鉴明确要求平面海报/版画/特定媒介（全让位）或特定高对比/冷黑/霓虹配色（保留 D 图笔触线稿，仅让位大地色）；③ 服装明确包含胶衣/漆皮/亮面/金属铠甲等反光材质（仅服装按真实反光质感刻画，人物五官与场景保持类 D 图半厚涂）。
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
    archiveCharacters = [], search, sources = [], referenceImage, referenceImages = [], findImages, onStage = () => {}, signal,
}) {
    const resolved = resolveEngineMode(mode, engine);
    const userText = [description, ...revisions].join('\n');
    const lettering = sceneLettering(description, revisions);
    const literalGuide = lettering.length ? '\n逐字保留的画内文字：' + lettering.map(text => '"' + text + '"').join('、') : '';
    const motifGuide = formatMotifRule(motif, aspect, customMotif, userText);
    const omitCanonOutfit = userHasOutfitOverride(userText, selectedOutfit);
    const outfitGuide = formatOutfitSelection(selectedOutfit, userText);
    const loraGuide = formatActiveLoras(activeLoras);
    const archiveGuide = formatArchiveCharacters(archiveCharacters, { omitCanonOutfit });
    const base = [
        SCENE_RULES,
        motifGuide,
        outfitGuide,
        loraGuide,
        archiveGuide,
        resolved.rules + literalGuide,
    ].filter(Boolean);
    const request = {
        当前工作流: resolved.title, 画面需求: description, 后续要求: revisions, 已选画面方案: advice,
        对话背景: background, 画幅参考: aspect, 已有正向前缀: prefix,
    };
    const api = ctx.mainApi, model = ctx.getChatCompletionModel();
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
        const data = await ctx.generateRawData({ api, systemPrompt: rules.join('\n\n'), prompt: [{ role: 'user', content }], signal });
        signal?.throwIfAborted();
        const reply = ctx.extractMessageFromData(data, api);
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
        const split = splitDrawingPromptIssues(report.text, { engine: resolved.key, lettering, characters: report.characters, selectedOutfit });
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
        };
    }
}
