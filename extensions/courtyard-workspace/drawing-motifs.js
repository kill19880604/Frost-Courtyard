import {
    analyzeDrawingConflicts,
    classifyOutfitIntent,
    EXPANDED_CLOTHING_ACCESSORY_RE,
} from './drawing-conflicts.js';

export const DRAWING_ASPECTS = [
    {
        id: 'portrait',
        orientation: 'portrait',
        tier: 'base',
        shortLabel: '竖 832×1216',
        label: '832 × 1216 竖图（1 MP 甜点）',
        width: 832,
        height: 1216,
        guidance: '竖构图（832×1216）：优先饱满的纵向人物主体、全身或大腿以上构图（头顶与脚下保留呼吸空间），或高角度/亲密纵向透视，用垂直层次拉开纵深。',
    },
    {
        id: 'square',
        orientation: 'square',
        tier: 'base',
        shortLabel: '方 1024×1024',
        label: '1024 × 1024 方图（1:1 甜点）',
        width: 1024,
        height: 1024,
        guidance: '方构图（1024×1024）：优先均衡的中心或微偏心焦点，适合半身特写、角色头像、对称几何母题与紧凑室内叙事，保证人物与周围环境留白协调。',
    },
    {
        id: 'landscape',
        orientation: 'landscape',
        tier: 'base',
        shortLabel: '横 1344×768',
        label: '1344 × 768 横图（1 MP 甜点）',
        width: 1344,
        height: 768,
        guidance: '横构图（1344×768）：优先电影宽银幕横向叙事，主体适度偏离中心并展开前景、中景、远景的环境空间，或横向卧姿与双人互动布局。',
    },
];

const KREA2_ASPECTS = [
    {
        id: 'portrait',
        orientation: 'portrait',
        tier: 'base',
        shortLabel: '竖 832×1248',
        label: '832 × 1248 竖图（Krea 2 原生 2:3 桶）',
        width: 832,
        height: 1248,
        guidance: '竖构图（832×1248 · Krea 2 原生 2:3 桶）：优先饱满的纵向人物主体、编辑杂志级构图比例与清晰垂直纵深。',
    },
    {
        id: 'square',
        orientation: 'square',
        tier: 'base',
        shortLabel: '方 1024×1024',
        label: '1024 × 1024 方图（Krea 2 原生 1:1 桶）',
        width: 1024,
        height: 1024,
        guidance: '方构图（1024×1024 · Krea 2 原生 1:1 桶）：优先均衡焦点、几何构图与海报级主次层次。',
    },
    {
        id: 'landscape',
        orientation: 'landscape',
        tier: 'base',
        shortLabel: '横 1376×768',
        label: '1376 × 768 横图（Krea 2 原生 16:9 桶）',
        width: 1376,
        height: 768,
        guidance: '横构图（1376×768 · Krea 2 原生 16:9 桶）：优先电影宽银幕横向叙事，主体适度偏离中心并展开前景、中景、远景的环境空间。',
    },
];

const MOSS_HD_ASPECTS = [
    {
        id: 'portrait-hd',
        orientation: 'portrait',
        tier: 'hd',
        shortLabel: '竖精绘 1056×1408',
        label: '1056 × 1408 竖精绘（MossYume 1.5 MP 原生直出）',
        width: 1056,
        height: 1408,
        guidance: '高分辨率竖构图（1056×1408 · 3:4 精绘直出）：充分利用 1.5 MP 原生细节刻画发丝、服饰织物肌理与完整纵向环境纵深。',
    },
    {
        id: 'landscape-hd',
        orientation: 'landscape',
        tier: 'hd',
        shortLabel: '横精绘 1408×1056',
        label: '1408 × 1056 横精绘（MossYume 1.5 MP 原生直出）',
        width: 1408,
        height: 1056,
        guidance: '高分辨率横构图（1408×1056 · 4:3 精绘直出）：充分利用 1.5 MP 原生细节展开丰富的室内外叙事、双人互动与三层可读绘景。',
    },
];

const ALL_PRESET_SIZES = [...DRAWING_ASPECTS, ...KREA2_ASPECTS, ...MOSS_HD_ASPECTS];

export function aspectFamilyKey(engineOrFamily = 'mossyume') {
    const key = String(engineOrFamily || '').toLowerCase();
    if (key.startsWith('krea2')) return 'krea2';
    if (key === 'moss' || key.startsWith('moss')) return 'moss';
    if (key === 'anima-3.8b') return 'anima-3.8b';
    return 'anima';
}

export function getDrawingAspects(engineOrFamily = 'mossyume') {
    const fam = aspectFamilyKey(engineOrFamily);
    if (fam === 'krea2') return KREA2_ASPECTS;
    if (fam === 'moss') return [...DRAWING_ASPECTS, ...MOSS_HD_ASPECTS];
    return DRAWING_ASPECTS;
}

export function recommendedAspectFor(engineOrFamily = 'mossyume', orientation = 'portrait', { hd = false } = {}) {
    const list = getDrawingAspects(engineOrFamily);
    const norm = orientation === 'landscape' ? 'landscape' : orientation === 'square' ? 'square' : 'portrait';
    if (hd) {
        const hitHd = list.find(item => item.orientation === norm && item.tier === 'hd');
        if (hitHd) return hitHd;
    }
    return list.find(item => item.orientation === norm && item.tier === 'base') || list[0];
}

export function remapAspectForEngine(width, height, targetEngine) {
    const w = Number(width), h = Number(height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
    const fam = aspectFamilyKey(targetEngine);
    const targetList = getDrawingAspects(fam);
    // Already an exact preset of the target family -> keep untouched.
    if (targetList.some(item => item.width === w && item.height === h)) return null;
    // If current dimensions match a preset from another family, map smoothly to the same orientation.
    const matchedOther = ALL_PRESET_SIZES.find(item => item.width === w && item.height === h);
    if (matchedOther) {
        const mapped = recommendedAspectFor(fam, matchedOther.orientation, { hd: false });
        return { width: mapped.width, height: mapped.height, orientation: mapped.orientation };
    }
    // Custom user dimensions: respect them unless switching to Anima 2B where > 1.57 MP is rejected by workflow.
    if (fam === 'anima' && w * h > 1572864) {
        const ori = w === h ? 'square' : w > h ? 'landscape' : 'portrait';
        const safe = recommendedAspectFor(fam, ori, { hd: false });
        return { width: safe.width, height: safe.height, orientation: safe.orientation };
    }
    return null;
}

export const DRAWING_MOTIFS = [
    {
        id: 'auto',
        label: '自动母题（跟随需求）',
        hint: '随画面需求与角色自动匹配光色与构图母题。',
        palette: '',
        environment: '',
        lighting: '',
        materials: '',
    },
    {
        id: 'rainy-neon',
        label: '雨夜霓虹街景',
        hint: '湿润深色柏油路、青蓝冷雾与克制暖橙招牌反光、利落边缘轮廓光。',
        palette: 'Cool deep slate-blue and damp cyan shadows anchored by selective warm amber-coral neon accents.',
        environment: 'Rain-slicked street or glass shelter with wet reflections in the foreground, detailed storefront or overpass framing in the midground, and receding rain-hazed city lights in the background.',
        lighting: 'Cool overcast night ambience with crisp directional cyan-white rim light and restrained warm signage reflections on wet edges.',
        materials: 'Wet translucent rain droplets, glossy dark asphalt reflections, matte rain-damp fabric folds.',
    },
    {
        id: 'warm-bedroom',
        label: '暖灯私密卧室',
        hint: '柔和床头暖光、褶皱棉麻织物、安静暗部衬托肌肤与发丝轮廓。',
        palette: 'Warm honey-amber highlights balanced by soft desaturated plum-indigo indoor shadows.',
        environment: 'Intimate lived-in bedroom with rumpled linen bedding or wooden floor foreground, bedside lamp, curtains, and furniture midground, and quiet depth through a curtained window or ajar doorway.',
        lighting: 'Single low warm bedside lamp key light carving clean gentle shadows on skin and fabric, with subtle cool moonlight or muted indoor shadow fill behind the head and shoulders.',
        materials: 'Soft creased cotton-linen sheets, matte brush-modeled skin with soft painterly shadow transitions, warm weathered wood grain and sheer curtain fabric.',
    },
    {
        id: 'sunset-overpass',
        label: '黄金暮色天桥',
        hint: '低角度夕阳侧逆光、冷紫阴影面、开阔栏杆与远景城际线。',
        palette: 'Crisp golden-apricot sunset key light contrasting with clear lavender-slate shadow tones.',
        environment: 'Elevated walkway, balcony, or overpass railing leading the eye past the character toward distant urban rooflines and layered twilight clouds.',
        lighting: 'Low directional late-afternoon sun carving razor-sharp golden rim highlights along hair and shoulders, with clean cool sky bounce filling the shadow side.',
        materials: 'Sun-warmed painted steel railing, wind-lifted crisp cloth folds, glowing backlit hair strands.',
    },
    {
        id: 'afternoon-classroom',
        label: '午后斜阳窗廊',
        hint: '明亮斜射窗光、课桌木地板投影、清透蓝灰暗部与走廊纵深。',
        palette: 'Clean warm sunlit ivory highlights against crisp cool sky-blue shadow planes.',
        environment: 'Quiet sunlit classroom or corridor with tall framed windows, polished wood flooring or desks in the foreground/midground, and an open doorway or window view receding into bright afternoon air.',
        lighting: 'Strong diagonal afternoon sunlight cutting crisp window-frame shadow geometry across floor and subject, lifted by bright sky bounce light.',
        materials: 'Smooth lacquered wood, crisp pressed cloth creases, clear glass reflections and airy translucent curtain edges.',
    },
    {
        id: 'gothic-hall',
        label: '星辉冷月回廊',
        hint: '清冽冷月光、石拱廊柱与垂坠织幔、局部暖烛微光勾勒边缘。',
        palette: 'Luminous cool silver-indigo and pale lavender moonlight punctuated by restrained warm candlelight.',
        environment: 'Tall stone arcade, library gallery, or cathedral balcony with carved columns and draped textiles framing a deep nocturnal vista.',
        lighting: 'Directional cool moonlight sculpting crisp silhouette and hair sheen, paired with subtle localized warm bounce on metal trim and nearby surfaces.',
        materials: 'Chiseled cool stone, heavy matte velvet or silk drapery, sharp specular glints on metal ornaments.',
    },
    {
        id: 'misty-shore',
        label: '薄雾水岸栈桥',
        hint: '清透天光水面倒影、微风扬起发衣、开阔呼吸感与柔和远景雾层。',
        palette: 'Airy pale cyan-silver daylight with soft warm sand/wood accents and clean neutral skin tones.',
        environment: 'Weathered wooden pier or wet stone shoreline in the foreground, calm reflective water and mooring posts in the midground, fading into light coastal mist on the horizon.',
        lighting: 'High diffused bright overcast-coastal key light with crisp specular water-reflection bounce lifting the underside of the jaw and fabric.',
        materials: 'Weathered damp timber, glassy water ripples, airy wind-swept cloth and hair ribbons.',
    },
    {
        id: 'character-sheet',
        label: '纯净精绘展示',
        hint: '干净低干扰浅色/微渐变背景、清晰接地阴影，聚焦五官、发型与材质结构。',
        palette: 'Clean harmonious studio tones tailored to the character palette with quiet low-contrast background.',
        environment: 'Minimal clean studio backdrop with subtle tonal gradient and crisp grounding contact shadow under the figure, keeping all visual attention on silhouette, face, and tailoring.',
        lighting: 'Clean three-quarter soft directional studio key light with crisp hairline rim highlight and transparent shadow transitions.',
        materials: 'Fine muted sepia ink linework, visible dry-brush gouache brushwork, tactile matte cloth folds, and restrained specular glints on metal ornaments.',
    },
];

export function countPromptWords(text = '') {
    const cleaned = String(text || '').replace(/"[^"]*"/g, ' quoted_text ').trim();
    if (!cleaned) return 0;
    return cleaned.split(/\s+/).filter(Boolean).length;
}

export function getMotif(id) {
    return DRAWING_MOTIFS.find(item => item.id === id) || DRAWING_MOTIFS[0];
}

export function formatAspectRule(aspect = '') {
    const match = /(\d{3,4})\s*[×xX*]\s*(\d{3,4})/.exec(String(aspect || ''));
    if (!match) return '';
    const width = Number(match[1]), height = Number(match[2]);
    const exact = ALL_PRESET_SIZES.find(item => item.width === width && item.height === height);
    if (exact) return exact.guidance;
    return width > height
        ? `当前为横画幅（${width}×${height}）：优先横向叙事构图、主体偏心留白与三层环境展开。`
        : width < height
            ? `当前为竖画幅（${width}×${height}）：优先纵向人物存在感、合理景别与垂直纵深层次。`
            : `当前为方画幅（${width}×${height}）：保持均衡焦点与清晰主体剪影。`;
}

const EXPLICIT_SCENE_RE = /(?:酒吧|吧台|酒馆|居酒屋|卧室|卧房|房间|床上|浴室|温泉|浴池|教室|走廊|校园|操场|天台|天桥|街道|街头|小巷|巷子|咖啡厅|咖啡馆|餐厅|餐馆|食堂|书店|图书馆|森林|树林|公园|花园|车站|月台|站台|地铁|列车|车厢|办公室|实验室|工坊|宫殿|城堡|教堂|神殿|神社|寺庙|庭院|阳台|客厅|厨房|舞台|泳池|海边|海滩|沙滩|雪地|山顶|诊所|医院|病房|牢房|地下室|阁楼|船舱|甲板|机舱|车内|商店|便利店|商场|\b(?:bar|counter|tavern|pub|bedroom|room|bed|bathroom|onsen|classroom|corridor|hallway|school|rooftop|overpass|street|alley|cafe|coffee shop|restaurant|bookstore|library|forest|woods|park|garden|station|platform|subway|train|office|lab|laboratory|palace|castle|church|cathedral|shrine|temple|courtyard|balcony|living room|kitchen|stage|pool|beach|shore|snowfield|clinic|hospital|dungeon|basement|attic|cabin|deck|cockpit|shop|store|mall)\b)/i;

export function userHasExplicitScene(text = '') {
    return EXPLICIT_SCENE_RE.test(String(text || ''));
}

const GLOSSY_OUTFIT_MATERIAL_RE = /(?:乳胶|胶衣|漆皮|亮面|反光材质|紧身胶|金属铠甲|亮漆|透明雨衣|透明塑料|PVC|湿身反光|\b(?:latex|vinyl|patent leather|pvc|shiny bodysuit|glossy bodysuit|shiny swimsuit|plugsuit|chrome armor|metallic armor|wet shiny|holographic fabric)\b)/i;

export function userHasOutfitOverride(text = '', selectedOutfit = null) {
    return classifyOutfitIntent(text, selectedOutfit).isOverride;
}

export function outfitConflictsWithMatteDStyle(text = '', selectedOutfit = null) {
    const blob = [
        String(text || ''),
        selectedOutfit?.zh || '',
        selectedOutfit?.note || '',
        ...(Array.isArray(selectedOutfit?.tags) ? selectedOutfit.tags : []),
        selectedOutfit?.fields?.cloth_mat || '',
    ].join(' ');
    return GLOSSY_OUTFIT_MATERIAL_RE.test(blob);
}

export function formatMotifRule(motifId = 'auto', aspect = '', customMotif = null, userText = '', engine = 'mossyume') {
    const aspectNote = formatAspectRule(aspect);
    const isKrea2 = String(engine || '').startsWith('krea2');
    const explicitScene = userHasExplicitScene(userText);
    const sceneOverrideLaw = explicitScene
        ? '【母题场景优先律（铁律）】用户已在画面需求中写明了具体场所/场景——本轮母题仅提供「镜头构图、主体动作参考、单一主光方向、色彩基调与氛围」，严禁将母题自带的无关建筑装置、水池管道、阀门、海报边框或标尺文字塞入用户的场景！背景必须完全忠于用户指定的真实空间。'
        : '【母题场景优先律】用户未另行改写场景，必须严格按下方已选母题的核心视觉主景、镜头机位、空间纵深、光影逻辑与色彩基调落地，确保成图与母题图鉴高度对齐；同时只舍弃母题原文里的默认占位人物与默认衣物。';

    if (customMotif && (customMotif.digest || customMotif.concept || customMotif.camera || customMotif.environment || customMotif.lighting || customMotif.palette)) {
        const label = [customMotif.zh, customMotif.title && customMotif.title !== customMotif.zh ? `(${customMotif.title})` : ''].filter(Boolean).join(' ');
        const meta = [customMotif.branchZh, customMotif.shot, customMotif.aspectZh, customMotif.styleModeZh].filter(Boolean).join(' · ');
        const styleMode = customMotif.styleMode || 'd-compatible';
        const styleDirective = isKrea2
            ? '【Krea 2 白垩光母题原生展开】当前为 Krea 2 原生长文引擎——请充分展开该母题的核心概念、构图几何、主景建筑、主导材质、色彩比例、三层光影与原生媒介质感，用流畅自然英语成段描述，绝不强行套用 D 图画师串或 Danbooru 标签！'
            : styleMode === 'override'
                ? '【母题画风冲突让位】该母题明确要求平面设计/海报/版画/特定媒介风格，与默认 D 图半厚涂存在冲突——本轮以母题原生媒介与视觉风格为准，不要强行叠加 D 图水粉画师串或 muted earthy colors！'
                : styleMode === 'palette-override'
                    ? '【D 图笔触保留 + 母题配色优先】保持默认 D 图半厚涂的画师笔触与细腻有色线稿（@ask / @lm7 / @liduke），但严格遵循下方母题的色彩基调与明暗对比，不要写入 muted earthy colors 冲淡母题配色！'
                    : '【保持类 D 图半厚涂画风】在严格还原下方母题构图、主景、光影与空间层次的同时，完整保留默认类 D 图半厚涂概念绘景笔触与质感。';

        const lines = [
            `【已选本地扩展母题：${label}${meta ? `（${meta}）` : ''}】`,
            sceneOverrideLaw,
            styleDirective,
            customMotif.concept && !explicitScene && `- 母题核心概念：${customMotif.concept}`,
            customMotif.camera && `- 镜头与构图（务必对齐）：${customMotif.camera}`,
            customMotif.action && `- 主体站位与动作参考（若用户另有指定则以用户为准）：${customMotif.action}`,
            !explicitScene && customMotif.environment && `- 空间与纵深（核心主景务必对齐）：${customMotif.environment}`,
            customMotif.lighting && `- 光影逻辑（务必对齐）：${customMotif.lighting}`,
            customMotif.palette && `- 色彩基调（务必对齐）：${customMotif.palette}`,
            !explicitScene && customMotif.materials && `- 主导材质：${customMotif.materials}`,
            (isKrea2 || styleMode === 'override') && customMotif.medium && `- 母题原生媒介：${customMotif.medium}`,
            !explicitScene && customMotif.closing && `- 画面整体落点：${customMotif.closing}`,
            (!customMotif.camera && !customMotif.lighting && !customMotif.palette && !customMotif.environment && customMotif.digest)
                && `- 母题完整参考：${customMotif.digest}`,
            aspectNote,
        ].filter(Boolean);
        return lines.join('\n');
    }
    const motif = getMotif(motifId);
    if (motif.id === 'auto') {
        return [
            '【单母题统筹】动笔前先为整张画面确立唯一的一套视觉母题（统一主色调、单一主光方向、2–3 种主导材质与自然前中远层次），确保人物与环境处于同一空气和光色，不要拼贴互相打架的灯光与道具。',
            aspectNote,
        ].filter(Boolean).join('\n');
    }
    return [
        `【已选画面母题：${motif.label}】`,
        sceneOverrideLaw,
        `- 色彩基调：${motif.palette}`,
        !explicitScene && `- 空间层次：${motif.environment}`,
        `- 光影逻辑：${motif.lighting}`,
        `- 主导材质：${motif.materials}`,
        aspectNote,
    ].filter(Boolean).join('\n');
}

export function formatActiveLoras(loras = []) {
    const active = (Array.isArray(loras) ? loras : []).filter(item => item && item.name).slice(0, 3);
    if (!active.length) return '';
    const kindLabel = { character: '角色 LoRA', style: '画风 LoRA', concept: '概念 LoRA' };
    const lines = [
        '【当前已挂载本机 LoRA（请严格配合生效）】',
        ...active.map(item => {
            const label = kindLabel[item.kind] || '角色 LoRA';
            const trigger = String(item.trigger || '').trim();
            const strength = Number.isFinite(Number(item.strength)) ? Number(item.strength).toFixed(2) : '0.85';
            const base = `- ${item.alias || item.name}（${label} · 强度 ${strength}）${trigger ? `：触发词 \`${trigger}\`` : '（未填触发词，按外观特征正常描写）'}`;
            if (item.kind === 'style') return base + ' → 让该画风 LoRA 主导笔触与色调，正文精简风格词避免与 LoRA 互相打架。';
            if (item.kind === 'concept') return base + ' → 将触发词自然融入动作或场景描写。';
            return base + ' → 将精确触发词放在主体描写靠前位置；若用户要求换装、半脱或 R18 裸露，严格执行服装冲突让位，绝不重复强化原设服饰。';
        }),
    ];
    return lines.join('\n');
}

export function formatOutfitSelection(outfit, userText = '') {
    const hasSelected = Boolean(outfit && Array.isArray(outfit.tags) && outfit.tags.length);
    const glossyConflict = outfitConflictsWithMatteDStyle(userText, outfit);
    if (!hasSelected && !glossyConflict) return '';
    const lines = [];
    if (hasSelected) {
        const fields = outfit.fields && typeof outfit.fields === 'object' ? outfit.fields : {};
        const structured = [
            fields.top && `上装: ${fields.top}`,
            fields.bottom && `下装: ${fields.bottom}`,
            fields.socks && `袜饰: ${fields.socks}`,
            fields.shoes && `鞋履: ${fields.shoes}`,
            fields.cloth_color && `主色: ${fields.cloth_color}`,
            fields.cloth_mat && `材质: ${fields.cloth_mat}`,
            fields.cloth_state_sfw && `穿着状态: ${fields.cloth_state_sfw}`,
        ].filter(Boolean).join('；');
        lines.push(
            `【已选本地换装参考（最高优先级 · 必须逐项落地）：${outfit.zh || outfit.id}】`,
            `- 核心单品英文标签（必须紧跟在角色身份/发色瞳色之后立刻写入，不得遗漏）：${outfit.tags.join(', ')}`,
            structured && `- 结构分解：${structured}`,
            outfit.note && `- 穿搭基调：${outfit.note}`,
            '- 强制让位规则：这套换装已完全替代角色原设上下装与鞋袜；Anima 系提示词务必加上 `alternate costume` 以压制模型对原设服装的记忆惯性。若用户在文字中额外指定了局部脱衣或 R18 裸露，仅冲突部位以用户文字为准。',
        );
    }
    if (glossyConflict) {
        lines.push('【服饰材质与哑光 D 图局部让位】本轮服装明确包含亮面/漆皮/胶衣/金属/反光材质：人物五官、肌肤与背景仍保持类 D 图半厚涂手绘质感，但服装本身必须如实刻画锐利的高光反光、紧贴折光或金属光泽，切勿把该服装强行画成哑光棉麻！');
    }
    return lines.filter(Boolean).join('\n');
}

function stripClothingAccessories(text = '') {
    return String(text || '')
        .split(',')
        .map(s => s.trim())
        .filter(item => item && !EXPANDED_CLOTHING_ACCESSORY_RE.test(item))
        .join(', ');
}

export function formatArchiveCharacters(records = [], { omitCanonOutfit = false } = {}) {
    if (!Array.isArray(records) || !records.length) return '';
    const items = records.slice(0, 4).map(row => {
        const slots = row.slots || {};
        const safeAccessories = omitCanonOutfit ? stripClothingAccessories(slots.accessories) : slots.accessories;
        const lines = [
            `角色：${row.name}${row.englishName && row.englishName !== row.name ? ` (${row.englishName})` : ''}${row.work ? ` · 作品：${row.work}${row.englishWork ? ` / ${row.englishWork}` : ''}` : ''}`,
            row.booruTag && `Booru 标签：${row.booruTag}`,
            slots.identity && `1. 身份与体态(identity)：${slots.identity}`,
            slots.hairEyes && `2. 发型与五官(hairEyes)：${slots.hairEyes}`,
            !omitCanonOutfit && slots.upper && `3. 上装结构(upper)：${slots.upper}`,
            !omitCanonOutfit && slots.lower && `4. 下装结构(lower)：${slots.lower}`,
            !omitCanonOutfit && slots.legsShoes && `5. 腿部与鞋袜(legsShoes)：${slots.legsShoes}`,
            safeAccessories && `6. 标志配饰(accessories)：${safeAccessories}`,
            row.worldHint && `世界观氛围：${row.worldHint}`,
        ].filter(Boolean);
        return lines.join('\n');
    });
    return [
        '【本地已核实角色档案（可直接离线复用，无需重复联网检索以下角色）】',
        omitCanonOutfit
            ? '重要服装冲突让位规则（程序已自动隐藏原设衣物槽位）：用户本轮已指定换装、特定着装或裸露状态——上方档案仅保留身份、五官发型与非衣物配饰。请在提示词中紧接角色名与发色瞳色后立刻写出本轮指定的服装/体态（Anima 系请加入 `alternate costume`），严禁凭模型记忆回填该角色的任何原设服装！'
            : '重要服装冲突让位规则与原设锁定：用户未要求换装——请务必把上方可见的 3(upper)、4(lower)、5(legsShoes) 与 6(accessories) 具象细节紧跟在角色身份与发色瞳色之后完整写入提示词，切勿省略或泛写。',
        ...items,
    ].join('\n\n');
}

export function requestedLettering(text = '') {
    const pattern = /(?:原样保留|画内文字|文字(?:写|为|是|显示|改成)?|(?:招牌|牌匾|路牌|屏幕|标语)(?:上|上的字)?(?:写着?|显示|改为|改成)|写着)\s*[:：]?\s*["“「]([^"”」\r\n]{1,100})["”」]/g;
    return [...new Set(Array.from(String(text || '').matchAll(pattern), match => match[1]))];
}

const FEATURE_STOPWORDS = new Set([
    'the', 'and', 'with', 'from', 'like', 'very', 'soft', 'fine', 'narrow', 'small', 'large', 'long', 'short',
    'worn', 'over', 'into', 'onto', 'her', 'his', 'its', 'that', 'this', 'pair', 'style', 'design', 'shaped',
]);

function featureMatched(bodyNorm, feature) {
    const norm = String(feature || '').toLowerCase().trim().replace(/[\s_-]+/g, ' ');
    if (!norm) return true;
    if (bodyNorm.includes(norm)) return true;
    const tokens = norm.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(t => t.length >= 3 && !FEATURE_STOPWORDS.has(t));
    if (!tokens.length) return true;
    const hits = tokens.filter(token => bodyNorm.includes(token.length > 4 && token.endsWith('s') ? token.slice(0, -1) : token));
    return hits.length >= Math.max(1, Math.ceil(tokens.length * 0.5));
}

export function splitDrawingPromptIssues(text, {
    engine = 'mossyume',
    lettering = [],
    characters = [],
    selectedOutfit = null,
    customMotif = null,
    hasCustomMotif = false,
    userText = '',
    negativePrompt = '',
    activeLoras = [],
    archiveCharacters = [],
    width = 0,
    height = 0,
    steps = 0,
    cfg = 0,
} = {}) {
    const raw = String(text || '').trim();
    const blocking = [];
    const warnings = [];
    const isKrea2 = String(engine || '').startsWith('krea2');
    if (!raw) return { blocking: ['提示词不能为空。'], warnings: [], conflicts: [] };
    if (/^fusal style\./im.test(raw) || /\[TASK:\s*[A-Z_]+\]/i.test(raw) || /^\[(?:Subject|Appearance|Composition|Lighting|Style)\]\s+/m.test(raw)) {
        blocking.push('请使用纯英文自然语言或标签混合提示词，不要残留 fusal style. 或 [Subject] 等旧分栏头。');
    }
    const proseWithoutQuotes = raw.replace(/"[^"]*"/g, '');
    if (!/[a-z]{3,}/i.test(proseWithoutQuotes)) {
        warnings.push('提示词主体建议使用英文描述以获得更稳定画质。');
    }
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(proseWithoutQuotes)) {
        warnings.push('除英文双引号内的画内文字外，建议将正文中文全部译为英文（含中文不会阻止直接生成）。');
    }
    for (const literal of lettering) {
        if (!raw.includes('"' + literal + '"')) warnings.push('提醒：如需画内文字，建议用英文双引号保留 "' + literal + '"。');
    }
    if (/\b(?:canonical (?:in[- ]game )?(?:design|appearance)|(?:official|original) (?:hairstyle|outfit)|outfit colors, garment layers|signature accessories)\b/i.test(raw)) {
        warnings.push('提醒：检测到“官方服装/原设外观”占位泛称，建议替换为具体的发型、发色、服饰剪裁或体态细节。');
    }
    const wordCount = countPromptWords(raw);
    if (isKrea2) {
        if (/(?:^|[\s,(])@[a-z0-9_-]{2,}/i.test(proseWithoutQuotes) || /\bscore_\d+\b/i.test(proseWithoutQuotes) || /\([^():\n]{2,50}:\s*\d+(?:\.\d+)?\)/.test(proseWithoutQuotes)) {
            warnings.push('Krea 2 特化提醒：检测到 @画师 / score_* / 权重括号语法，Krea 2 吃纯自然英语视觉描述，建议改写为自然句以防稀释画质（不会阻止生成）。');
        }
        const kreaCap = hasCustomMotif || wordCount > 600 ? 2600 : 900;
        if (wordCount > kreaCap) {
            warnings.push(`提醒：当前 Krea 2 提示词约 ${wordCount} 词，已超过 ${kreaCap} 词建议上限，可适当收紧（不会阻止生成）。`);
        }
    } else if (wordCount > 190) {
        warnings.push(`提醒：当前提示词约 ${wordCount} 词，已超出 130–190 词建议上限，可适当精简以免稀释面部与笔触质感（不会阻止生成）。`);
    }
    const conflictReport = analyzeDrawingConflicts({
        prompt: raw,
        negativePrompt,
        userText,
        selectedOutfit,
        customMotif,
        archiveCharacters,
        activeLoras,
        lettering,
        engine,
        width,
        height,
        steps,
        cfg,
    });
    const isOverride = Boolean(conflictReport.intent?.isOverride);
    const bodyNorm = raw.toLowerCase().trim().replace(/[\s_-]+/g, ' ');
    for (const row of characters || []) {
        const details = [...(row.features || []), ...(!isOverride && row.outfit ? [row.outfit] : [])].filter(Boolean);
        const missing = details.filter(feature => !featureMatched(bodyNorm, feature));
        if (missing.length) warnings.push(`参考提醒：角色 ${row.name} 以下细节可按需补充：${missing.join('、')}（换装或改写时可忽略，不会阻止生成）。`);
    }
    if (selectedOutfit && Array.isArray(selectedOutfit.tags) && selectedOutfit.tags.length && conflictReport.intent?.mode !== 'nude') {
        const garmentTags = selectedOutfit.tags.filter(t => !/\b(?:crossed legs|messy hair|office lady|loungewear|oversized clothes|tucked in)\b/i.test(t)).slice(0, 4);
        const missingOutfit = garmentTags.filter(tag => !featureMatched(bodyNorm, tag));
        if (missingOutfit.length >= Math.max(2, Math.ceil(garmentTags.length * 0.6))) {
            warnings.push(`服装提醒：已选换装「${selectedOutfit.zh || selectedOutfit.id}」的以下关键单品未出现在提示词中：${missingOutfit.join('、')}，建议补充或重新写词。`);
        }
    }
    for (const c of conflictReport.conflicts) {
        if (c.severity === 'error') blocking.push(`${c.title}：${c.detail}`);
        else if (c.severity === 'warn') warnings.push(`${c.title}：${c.detail}`);
    }
    return {
        blocking: [...new Set(blocking)],
        warnings: [...new Set(warnings)],
        conflicts: conflictReport.conflicts,
        intent: conflictReport.intent,
    };
}

export function validateDrawingPrompt(text, options = {}) {
    const { blocking, warnings } = splitDrawingPromptIssues(text, options);
    return [...blocking, ...warnings];
}
