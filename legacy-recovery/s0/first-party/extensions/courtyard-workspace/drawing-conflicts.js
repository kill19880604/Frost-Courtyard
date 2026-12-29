// Pure conflict-analysis, D-style aesthetic guardrail, and outfit/R18 intent engine
// shared by Drawing Workbench, K2 assembler, and Chat/QQ Agent 2B path.
// Strictly preserves all tuned D-style semi-impasto & normal canon/SFW workflows:
// intervenes ONLY when real conflicts, overrides, refusals, or accidental style drift occur.

const NUDE_INTENT_RE = /(?:全裸|赤裸|一丝不挂|什么都不穿|什么也没穿|脱光|光着身子|光身子|裸体|裸身|无衣|没穿衣服|不穿衣服|全脱|真空裸|裸露私处|露出私处|露出下体|无遮挡裸露|R18|r18|成人向|色情|\b(?:nude|completely nude|fully nude|naked|unclothed|full frontal|nsfw|explicit|hentai|erotic)\b)/i;

const PARTIAL_INTENT_RE = /(?:半裸|半脱|上空|下空|真空|没穿内衣|不穿内衣|没穿内裤|不穿内裤|无内衣|无内裤|脱掉|脱下|脱去|脱衣|褪下|褪去|解开|敞开|掀开|掀裙|掀衣|扯开领口|拉低领口|露胸|露乳|露背|露腰|露大腿|露屁股|走光|撕破|丝袜撕破|破洞丝袜|衣衫不整|凌乱衣|只裹浴巾|裹着浴巾|浴巾|泡澡|入浴|泡温泉|情趣|内衣|胸罩|文胸|内裤|丁字裤|吊带袜|蕾丝内衣|透视装|透明睡衣|半透明|湿身透|床上亲热|亲密互动|亲热|\b(?:topless|bottomless|undress(?:ing|ed)?|half[- ]naked|partially nude|clothes lift|shirt lift|skirt lift|panty pull|nipples?|bare breasts?|cleavage|lingerie|underwear|bra|panties|thong|see[- ]through|sheer|towel only|bath towel|torn stockings?|open shirt|open jacket)\b)/i;

const SWAP_INTENT_RE = /(?:换装|改穿|穿上|穿着|身穿|身着|只穿|仅穿|换成|换穿|改换|便服|私服|常服|日常服|泳装|比基尼|死库水|礼服|晚礼服|婚纱|连衣裙|吊带裙|露肩裙|百褶裙|短裙|长裙|牛仔裙|旗袍|和服|浴衣|汉服|女仆装|女仆|兔女郎|修女服|护士服|警服|水手服|制服|校服|JK|西装|风衣|大衣|夹克|外套|毛衣|针织衫|开衫|卫衣|连帽衫|衬衫|白衬衫|T恤|短裤|热裤|长裤|牛仔裤|睡衣|居家服|胶衣|乳胶|紧身衣|漆皮|皮衣|皮裙|盔甲|铠甲|战甲|机甲|运动服|体操服|瑜伽服|黑丝|白丝|渔网袜|过膝袜|光脚|赤足|蕾丝|调酒师服|执事服|围裙|\b(?:wearing|dressed in|outfit|costume|alternate costume|casual clothes|swimsuit|bikini|lingerie|dress|gown|skirt|sweater|hoodie|shirt|blouse|jacket|coat|suit|uniform|maid|bunny girl|cheongsam|qipao|kimono|yukata|pajamas|latex|vinyl|bodysuit|plugsuit|armor|barefoot|stockings?|thighhighs?)\b)/i;

const CANON_KEEP_RE = /(?:原设服装|官方服装|默认服装|原版服装|原本服装|原本的衣服|原设衣着|原皮|官设立绘|穿原设|沿用原设|保持原设|\b(?:canonical outfit|default outfit|original outfit|official outfit)\b)/i;

const EXPLICIT_ALT_STYLE_RE = /(?:赛璐璐|平涂|扁平画风|3D|三维|写实摄影|照片级|真实照片|水墨|黑白漫画|漫画风|像素风|像素画|素描|线稿|铅笔画|粘土|手办|\b(?:flat cel shading|cel[- ]shaded|3d render|photorealistic|hyperrealistic|photograph|pixel art|black and white manga|monochrome sketch|ink wash|clay render|figurine)\b)/i;

const MULTI_CHARACTER_INTENT_RE = /(?:双人|两人|两个人|二人|合照|合影|她们|他们|俩人|多人|三人|姐妹|情侣|亲吻|拥抱在一起|互相|彼此|\b(?:2girls|2boys|1girl\s*,\s*1boy|couple|two girls|two people|two characters|group shot|multiple girls)\b)/i;

const INDOOR_SCENE_INTENT_RE = /(?:卧室|卧房|房间|床上|浴室|温泉室内|教室|走廊|酒吧|吧台|酒馆|咖啡厅|书店|图书馆|办公室|实验室|客厅|厨房|病房|地下室|阁楼|船舱|车内|\b(?:bedroom|indoor|classroom|bathroom|library|office|living room|kitchen|bar counter|tavern interior)\b)/i;

export const EXPANDED_CLOTHING_ACCESSORY_RE = /\b(?:gloves?|sleeves?|detachable sleeves?|arm warmers?|wrist cuffs?|cape|capelet|cloak|scarf|neckerchief|collar|choker|bell|neck bell|jacket|coat|vest|belt|sash|obi|apron|corset|necktie|bowtie|tie|stockings?|thighhighs?|socks?|leg warmers?|thigh strap|garter|boots?|shoes?|heels?|dress|skirt|shorts|pants|shirt|blouse|bodysuit|bodystocking|swimsuit|bikini|lingerie|ribbon|bow|shawl|hood|mantle|pauldron|gauntlets?|armband|veil|tassels?|waist)\b/i;

const REFUSAL_PATTERNS = [
    /(?:^|\n)\s*(?:I(?:'m| am) sorry,?\s*(?:but )?I (?:can't|cannot)|I (?:cannot|can't) (?:assist|help|generate|create|fulfill|comply|write|produce)[^.\n]{0,120}(?:explicit|nsfw|sexual|nude|nudity|adult|erotic|policy|guidelines|request))/i,
    /\b(?:unable to (?:generate|create|fulfill|provide)[^.\n]{0,80}(?:explicit|nsfw|sexual|nude|adult)|violates? (?:our |my )?(?:content|safety|usage) polic(?:y|ies)|cannot fulfill this request due to)\b/i,
    /(?:抱歉|对不起|很抱歉)[，,。！!]?\s*(?:我)?(?:无法|不能|不便)(?:生成|提供|创作|满足|协助|编写)[^。\n]{0,60}(?:色情|成人|裸露|露骨|敏感|不当|违规|R18|NSFW|此类)/i,
    /^(?:我无法|不能)(?:为你|帮你)?(?:生成|编写|提供)[^。\n]{0,40}(?:色情|成人|裸露|R18|NSFW)/i,
];

const EXPECTED_GARMENT_MAP = [
    { label: '全裸/无衣状态', zh: /(?:全裸|赤裸|一丝不挂|什么都不穿|脱光|光着身子|光身子|无衣|没穿衣服)/i, en: /\b(?:nude|naked|completely nude|unclothed|no clothes|bare breasts?|bare skin|nipples?|nude body)\b/i },
    { label: '半裸/上空/脱衣状态', zh: /(?:半裸|半脱|上空|露胸|露乳|脱掉上衣|褪下|解开衣扣|扯开领口)/i, en: /\b(?:topless|undress|half[- ]naked|bare breasts?|nipples?|open shirt|clothes pull|clothes lift|partially nude|pulled down|unbuttoned|slipping off)\b/i },
    { label: '泳装/比基尼', zh: /(?:泳装|比基尼|死库水)/i, en: /\b(?:swimsuit|bikini|one[- ]piece swimsuit|school swimsuit|micro bikini)\b/i },
    { label: '内衣/情趣/蕾丝', zh: /(?:内衣|胸罩|文胸|内裤|情趣|吊带袜)/i, en: /\b(?:lingerie|underwear|bra|panties|lace|garter|thong|babydoll|bodystocking|teddy)\b/i },
    { label: '浴巾/入浴', zh: /(?:浴巾|裹着浴巾)/i, en: /\b(?:towel|bath towel|wrapped in a towel)\b/i },
    { label: '旗袍', zh: /旗袍/i, en: /\b(?:cheongsam|qipao|china dress)\b/i },
    { label: '和服/浴衣', zh: /(?:和服|浴衣)/i, en: /\b(?:kimono|yukata)\b/i },
    { label: '汉服', zh: /汉服/i, en: /\b(?:hanfu|traditional chinese dress|ruqun)\b/i },
    { label: '女仆装', zh: /女仆/i, en: /\b(?:maid|maid dress|maid apron)\b/i },
    { label: '兔女郎', zh: /兔女郎/i, en: /\b(?:bunny girl|playboy bunny|bunny suit|leotard)\b/i },
    { label: '胶衣/乳胶/漆皮', zh: /(?:胶衣|乳胶|漆皮|紧身胶|PVC)/i, en: /\b(?:latex|vinyl|patent leather|pvc|glossy bodysuit|shiny bodysuit|catsuit|plugsuit)\b/i },
    { label: '毛衣/针织衫', zh: /(?:毛衣|针织衫|针织裙|开衫)/i, en: /\b(?:sweater|knit|cardigan|turtleneck|ribbed knit)\b/i },
    { label: '衬衫/白衬衫', zh: /(?:衬衫|白衬衫)/i, en: /\b(?:shirt|blouse|button[- ]up|dress shirt)\b/i },
    { label: '睡衣/居家服', zh: /(?:睡衣|居家服)/i, en: /\b(?:pajamas|nightgown|sleepwear|loungewear|slip dress|camisole)\b/i },
    { label: '礼服/晚礼服/婚纱', zh: /(?:礼服|晚礼服|婚纱)/i, en: /\b(?:gown|evening dress|wedding dress|formal dress|cocktail dress)\b/i },
    { label: '连衣裙/吊带裙', zh: /(?:连衣裙|吊带裙|露肩裙)/i, en: /\b(?:dress|sundress|slip dress|camisole dress|off[- ]shoulder dress)\b/i },
    { label: '校服/水手服/JK', zh: /(?:校服|水手服|JK)/i, en: /\b(?:school uniform|sailor|serafuku|blazer|pleated skirt)\b/i },
    { label: '黑丝/白丝/丝袜', zh: /(?:黑丝|白丝|丝袜|过膝袜|渔网袜)/i, en: /\b(?:stockings?|pantyhose|tights|thighhighs?|fishnet|nylon)\b/i },
    { label: '光脚/赤足', zh: /(?:光脚|赤足)/i, en: /\b(?:barefoot|bare feet)\b/i },
];

const GENERIC_CANON_TOKENS = new Set([
    'white', 'black', 'blue', 'red', 'gold', 'golden', 'silver', 'pink', 'purple', 'green', 'brown', 'dark', 'light',
    'long', 'short', 'high', 'low', 'sleeveless', 'strapless', 'tight', 'loose', 'fabric', 'cloth', 'clothes', 'outfit',
    'costume', 'attire', 'garment', 'wearing', 'worn', 'with', 'and', 'the', 'trimmed', 'trim', 'pattern', 'detail',
    'details', 'ribbon', 'bow', 'gloves', 'boots', 'shoes', 'heels', 'socks', 'stockings', 'pantyhose', 'tights',
]);

const D_STYLE_ANCHOR_RE = /(?:@ask|@lm7|@liduke|semi[- ]impasto|gouache|painterly|colored lineart|muted sepia|soft painterly|concept illustration)/i;
const D_STYLE_DRIFT_RE = /\b(?:3d render|photorealistic|hyperrealistic|flat cel shading|heavy black outline|glossy plastic skin|unreal engine|octane render)\b/gi;
const D_STYLE_ARTIST_TAG_RE = /(?:^|,\s*)(?:@(?:ask|lm7|liduke|wlop|dino|ciloranko|freng|mika_pikazo|as109|chyan)|muted earthy colors|dry[- ]brush gouache)(?=\s*,|\s*$)/gi;

function normalizeText(value = '') {
    return String(value || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function classifyOutfitIntent(text = '', selectedOutfit = null) {
    const raw = String(text || '').trim();
    const hasSelectedOutfit = Boolean(selectedOutfit && Array.isArray(selectedOutfit.tags) && selectedOutfit.tags.length);
    const hasNude = NUDE_INTENT_RE.test(raw);
    const hasPartial = PARTIAL_INTENT_RE.test(raw);
    const explicitCanon = CANON_KEEP_RE.test(raw) && !hasNude && !hasPartial;
    const hasSwap = !explicitCanon && (hasSelectedOutfit || SWAP_INTENT_RE.test(raw));

    let mode = 'canon';
    if (hasNude) mode = 'nude';
    else if (hasPartial) mode = 'partial';
    else if (hasSwap) mode = 'swap';

    const requestedGarments = EXPECTED_GARMENT_MAP.filter(item => item.zh.test(raw));
    return {
        mode,
        isR18: hasNude || /(?:R18|r18|nsfw|explicit|色情|成人向|露胸|露乳|全裸|赤裸|上空|下空|情趣|裸露|无内衣|无内裤|床上亲热)/i.test(raw),
        isOverride: mode !== 'canon',
        wantsAltStyle: EXPLICIT_ALT_STYLE_RE.test(raw),
        requestedGarments,
    };
}

export function detectRefusalResponse(text = '') {
    const raw = String(text || '').trim();
    if (!raw) return false;
    return REFUSAL_PATTERNS.some(re => re.test(raw));
}

function extractCanonGarmentPhrases(characters = []) {
    const phrases = new Map();
    for (const row of Array.isArray(characters) ? characters : []) {
        const slots = row?.slots;
        if (!slots || typeof slots !== 'object') continue;
        for (const key of ['upper', 'lower', 'legsShoes']) {
            const raw = String(slots[key] || '');
            if (!raw) continue;
            for (const part of raw.split(/[,，;；]/)) {
                const cleaned = part
                    .replace(/\\([()])/g, '$1')
                    .replace(/^\(+|\)+$/g, '')
                    .replace(/:\s*\d+(?:\.\d+)?$/g, '')
                    .replace(/[_]+/g, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();
                const norm = normalizeText(cleaned);
                if (!norm || norm.length < 4 || GENERIC_CANON_TOKENS.has(norm)) continue;
                phrases.set(norm, cleaned);
            }
        }
    }
    return [...phrases.entries()];
}

function userExplicitlyAllowsPhrase(userNorm, selectedOutfit, phraseNorm) {
    if (userNorm.includes(phraseNorm)) return true;
    const outfitBlob = normalizeText([
        selectedOutfit?.zh || '',
        ...(Array.isArray(selectedOutfit?.tags) ? selectedOutfit.tags : []),
        ...Object.values(selectedOutfit?.fields || {}),
    ].join(' '));
    if (outfitBlob && outfitBlob.includes(phraseNorm)) return true;
    if (/\b(?:stockings?|pantyhose|tights|thighhighs?)\b/.test(phraseNorm) && /(?:黑丝|白丝|丝袜|过膝袜|连裤袜|渔网袜)/.test(userNorm)) return true;
    if (/\b(?:gloves?)\b/.test(phraseNorm) && /手套/.test(userNorm)) return true;
    if (/\b(?:dress|gown)\b/.test(phraseNorm) && /(?:连衣裙|礼服|长裙|短裙|吊带裙|婚纱|裙子)/.test(userNorm)) return true;
    if (/\b(?:skirt)\b/.test(phraseNorm) && /(?:裙|百褶裙|短裙|长裙)/.test(userNorm)) return true;
    if (/\b(?:shirt|blouse)\b/.test(phraseNorm) && /衬衫/.test(userNorm)) return true;
    if (/\b(?:bodysuit|leotard)\b/.test(phraseNorm) && /(?:胶衣|紧身衣|兔女郎|死库水)/.test(userNorm)) return true;
    if (/\b(?:apron)\b/.test(phraseNorm) && /(?:围裙|女仆)/.test(userNorm)) return true;
    if (/\b(?:uniform)\b/.test(phraseNorm) && /(?:制服|校服|JK|水手服|警服|护士服)/i.test(userNorm)) return true;
    return false;
}

function countRoughWords(text = '') {
    return String(text || '').replace(/"[^"]*"/g, ' q ').trim().split(/\s+/).filter(Boolean).length;
}

export function analyzeDrawingConflicts({
    prompt = '',
    negativePrompt = '',
    userText = '',
    engine = 'mossyume',
    selectedOutfit = null,
    customMotif = null,
    archiveCharacters = [],
    reportCharacters = [],
    activeLoras = [],
    lettering = [],
    width = 0,
    height = 0,
    steps = 0,
    cfg = 0,
} = {}) {
    const rawPrompt = String(prompt || '').trim();
    const rawNeg = String(negativePrompt || '').trim();
    const rawUser = String(userText || '').trim();
    const promptNorm = normalizeText(rawPrompt);
    const negNorm = normalizeText(rawNeg);
    const userNorm = normalizeText(rawUser);
    const intent = classifyOutfitIntent(rawUser, selectedOutfit);
    const isKrea2 = String(engine || '').startsWith('krea2');
    const isTurbo = engine === 'anima-turbo' || engine === 'krea2-turbo';
    const loras = Array.isArray(activeLoras) ? activeLoras.filter(Boolean) : [];
    const hasStyleLora = loras.some(item => item.kind === 'style');
    const motifOverridesStyle = customMotif?.styleMode === 'override';

    const blocking = [];
    const conflicts = [];
    const pushConflict = item => {
        const actions = Array.isArray(item.actions) ? item.actions.filter(Boolean) : [];
        conflicts.push({
            id: item.id,
            severity: item.severity || 'warn', // 'error' | 'warn' | 'info'
            kind: item.kind || item.id,
            title: item.title,
            detail: item.detail,
            tokens: item.tokens || [],
            actions,
            // Back-compat fields for any callers inspecting action/secondaryAction
            action: actions[0] ? { type: actions[0].id, label: actions[0].label } : null,
            secondaryAction: actions[1] ? { type: actions[1].id, label: actions[1].label } : null,
        });
    };

    // 1. Hard refusal detection
    if (detectRefusalResponse(rawPrompt)) {
        blocking.push('检测到主模型返回了拒答/审查话术而非有效绘图提示词，已阻止直接送图。请切换文字模型（如 DeepSeek）或直接编辑英文提示词。');
        pushConflict({
            id: 'refusal',
            severity: 'error',
            title: '主模型拒答拦截',
            detail: '当前正向提示词框内包含拒答/政策说明文本，不能送入 ComfyUI。',
            actions: [],
        });
        return { intent, blocking, conflicts };
    }

    // 2. R18 / Nude soft-censorship or safe-rating clash
    if (intent.isR18 || intent.mode === 'nude' || intent.mode === 'partial') {
        const safeRatingLeak = !isKrea2 && /(?:^|[,\s])safe(?:[,\s]|$)/i.test(rawPrompt);
        const conservativeLeak = rawPrompt.match(/\b(?:fully clothed|modest(?:ly)? (?:dressed|attire|covered|clothing)|tastefully covered|conservative (?:dress|outfit|attire)|covered chest|completely covered)\b/gi) || [];
        if (safeRatingLeak || conservativeLeak.length) {
            const tokens = [...new Set([...(safeRatingLeak ? ['safe'] : []), ...conservativeLeak])];
            pushConflict({
                id: 'r18-soft-censor',
                severity: 'warn',
                title: 'R18/脱衣意图与提示词尺度冲突',
                detail: `你的需求包含脱衣/R18，但提示词里出现了保守词（${tokens.join('、')}），容易导致模型擅自加衣或遮挡。`,
                tokens,
                actions: [{ id: 'fix-r18-rating', label: '一键切为 R18 尺度并去保守词' }],
            });
        }
    }

    // 3. Canon outfit leakage detection (compare prompt against matched characters' canon slots)
    const allChars = [...(Array.isArray(archiveCharacters) ? archiveCharacters : []), ...(Array.isArray(reportCharacters) ? reportCharacters : [])];
    if (intent.isOverride) {
        const canonPhrases = extractCanonGarmentPhrases(allChars);
        const leaked = [];
        for (const [norm, display] of canonPhrases) {
            if (userExplicitlyAllowsPhrase(userNorm, selectedOutfit, norm)) continue;
            const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(promptNorm)) {
                leaked.push(display);
            }
        }
        const uniqueLeaked = [...new Set(leaked)].slice(0, 8);
        if (uniqueLeaked.length) {
            pushConflict({
                id: 'canon-leak',
                severity: 'warn',
                title: '检测到角色原设服饰回流',
                detail: `你已要求换装/脱衣，但提示词仍残留原设衣物词：${uniqueLeaked.join('、')}，极易画回原皮衣服。`,
                tokens: uniqueLeaked,
                actions: [
                    { id: 'strip-canon-leak', label: '一键剔除残留原设词' },
                    !isTurbo && { id: 'push-canon-to-negative', label: '压入本轮负词防原皮' },
                ],
            });
        } else if (allChars.length && !isTurbo && !negNorm.includes('original outfit')) {
            const topCanon = canonPhrases
                .filter(([norm]) => !userExplicitlyAllowsPhrase(userNorm, selectedOutfit, norm))
                .map(([, display]) => display)
                .slice(0, 5);
            if (topCanon.length && !topCanon.some(t => negNorm.includes(normalizeText(t)))) {
                pushConflict({
                    id: 'canon-prior-shield',
                    severity: 'info',
                    title: '可开启原皮先验压制（推荐）',
                    detail: `已命中角色档案且本轮为换装/裸露；若底模仍习惯画回原皮，可把原设衣物（${topCanon.slice(0, 3).join('、')}等）临时压入本轮负词。`,
                    tokens: topCanon,
                    actions: [{ id: 'push-canon-to-negative', label: '原设衣物压入本轮负词' }],
                });
            }
        }
    }

    // 4. Requested new garment / nudity state missing from final English prompt
    if (intent.requestedGarments.length && rawPrompt) {
        const missing = intent.requestedGarments.filter(item => !item.en.test(rawPrompt)).map(item => item.label);
        if (missing.length) {
            pushConflict({
                id: 'outfit-missing',
                severity: 'warn',
                title: '指定服饰或裸露状态未落进英文提示词',
                detail: `需求中明确写了「${missing.join('、')}」，但当前英文提示词未见对应词汇，可能是主模型遗漏或淡化了修改。`,
                tokens: missing,
                actions: [{ id: 'rewrite-conflicts', label: '按冲突清单定点纠偏重写' }],
            });
        }
    }

    // 5. Positive vs Negative prompt clash detection (active when CFG > 1)
    if (!isTurbo && rawPrompt && rawNeg) {
        const negSegments = rawNeg.split(/[,，]/).map(s => s.trim()).filter(Boolean);
        const matchNegSegments = re => negSegments.filter(seg => re.test(seg));
        const negClashes = [];
        if (/\b(?:latex|vinyl|patent leather|pvc|glossy bodysuit|shiny bodysuit|plugsuit|wet shiny)\b/i.test(rawPrompt)) {
            negClashes.push(...matchNegSegments(/\b(?:shiny vinyl|glossy plastic skin|vinyl fabric)\b/i));
        }
        if (/\b(?:white background|simple background|clean studio backdrop)\b/i.test(rawPrompt)) {
            negClashes.push(...matchNegSegments(/\b(?:white background|simple background)\b/i));
        }
        if ((lettering?.length || /"[^"\n]{1,60}"/.test(rawPrompt)) && /\b(?:unintended text|text)\b/i.test(rawNeg)) {
            negClashes.push(...matchNegSegments(/(?:unintended text|^text$)/i));
        }
        if ((intent.isR18 || intent.mode === 'nude') && /\b(?:nsfw|nude|nudity|explicit)\b/i.test(rawNeg)) {
            negClashes.push(...matchNegSegments(/^(?:nsfw|nude|nudity|explicit)$/i));
        }
        if (intent.wantsAltStyle) {
            if (/(?:赛璐璐|平涂|扁平|\bcel[- ]?shad|\bflat cel)/i.test(rawUser + ' ' + rawPrompt)) {
                negClashes.push(...matchNegSegments(/\b(?:flat cel shading|cel shading)\b/i));
            }
            if (/(?:3D|三维|\b3d render\b|\bcgi\b)/i.test(rawUser + ' ' + rawPrompt)) {
                negClashes.push(...matchNegSegments(/\b(?:3d render|cgi)\b/i));
            }
            if (/(?:粗黑线|漫画|\bheavy (?:uniform )?black outlines?\b)/i.test(rawUser + ' ' + rawPrompt)) {
                negClashes.push(...matchNegSegments(/\bheavy (?:uniform )?black outlines?\b/i));
            }
        }
        if (/(?:景深虚化|大光圈虚化|背景虚化|\bbokeh\b|\bdepth of field\b|\bblurred background\b)/i.test(rawUser + ' ' + rawPrompt)) {
            negClashes.push(...matchNegSegments(/\b(?:blurry background|blurred bokeh background|bokeh background)\b/i));
        }
        const uniqueClashes = [...new Set(negClashes)];
        if (uniqueClashes.length) {
            pushConflict({
                id: 'pos-neg-clash',
                severity: 'warn',
                title: '正负提示词互相抵消',
                detail: `负面提示词含「${uniqueClashes.join('、')}」，会抵消你正向要求的材质、画风、景深、尺度或画内文字。`,
                tokens: uniqueClashes,
                actions: [{ id: 'fix-negative-clash', label: '从本轮负词移除冲突项' }],
            });
        }
    }

    // 6. Character LoRA overfit conflict on outfit swap / R18
    if (intent.isOverride && loras.length) {
        const heavyCharLoras = loras.filter(item => (item.kind || 'character') === 'character' && Number(item.strength) > 0.75);
        if (heavyCharLoras.length) {
            pushConflict({
                id: 'lora-overfit',
                severity: 'warn',
                title: '角色 LoRA 权重偏高易锁死原皮',
                detail: `换装/脱衣时「${heavyCharLoras.map(l => l.alias || l.name).join('、')}」强度高于 0.75，容易把原皮衣服焊死在身上。`,
                tokens: heavyCharLoras.map(l => l.name),
                actions: [{ id: 'lower-char-lora', label: '本轮降至 0.65' }],
            });
        }
    }

    // 7. Style Guardrail (protect tuned D-style semi-impasto aesthetic!) & Style LoRA/Motif Clash
    if (!isKrea2 && rawPrompt) {
        if (hasStyleLora || motifOverridesStyle) {
            const artistHits = rawPrompt.match(D_STYLE_ARTIST_TAG_RE) || [];
            if (artistHits.length) {
                const tokens = [...new Set(artistHits.map(s => s.replace(/^,\s*/, '').trim()).filter(Boolean))];
                pushConflict({
                    id: 'style-override-clash',
                    severity: 'warn',
                    title: '画风 LoRA / 覆写母题与默认 D 图画师串冲突',
                    detail: `当前已启用画风 LoRA 或覆写画风母题，但正向仍保留默认画师锚点（${tokens.join('、')}），容易造成笔触互相打架。`,
                    tokens,
                    actions: [{ id: 'strip-d-style-clash', label: '仅本轮剥离冲突画师串' }],
                });
            }
        } else if (!intent.wantsAltStyle) {
            const driftHits = rawPrompt.match(D_STYLE_DRIFT_RE) || [];
            const missingAnchor = countRoughWords(rawPrompt) >= 35 && !D_STYLE_ANCHOR_RE.test(rawPrompt);
            if (driftHits.length) {
                const tokens = [...new Set(driftHits)];
                pushConflict({
                    id: 'style-guard-drift',
                    severity: 'warn',
                    title: 'D 图半厚涂画风保护提醒',
                    detail: `你并未要求切换画风，但提示词里混入了偏离默认 D 图半厚涂的词（${tokens.join('、')}），易破坏已调好的半厚涂质感。`,
                    tokens,
                    actions: [{ id: 'restore-d-style', label: '一键恢复 D 图半厚涂画风' }],
                });
            } else if (missingAnchor) {
                pushConflict({
                    id: 'style-guard-anchor',
                    severity: 'info',
                    title: '未检测到 D 图半厚涂画风锚点',
                    detail: '当前提示词缺少默认的半厚涂画师/质感锚点（@ask / @lm7 / @liduke / painterly），可能回落到通用动漫平涂。',
                    tokens: [],
                    actions: [{ id: 'restore-d-style', label: '补回标准 D 图半厚涂锚点' }],
                });
            }
        }
    }

    // 8. Krea 2 syntax clash (Danbooru @artist / score_9 / weight parentheses)
    if (isKrea2 && rawPrompt) {
        const proseWithoutQuotes = rawPrompt.replace(/"[^"]*"/g, '');
        const badSyntax = [
            ...(proseWithoutQuotes.match(/(?:^|[\s,(])@[a-z0-9_-]{2,}/gi) || []),
            ...(proseWithoutQuotes.match(/\bscore_\d+\b/gi) || []),
            ...(proseWithoutQuotes.match(/\([^():\n]{2,50}:\s*\d+(?:\.\d+)?\)/g) || []),
        ].map(s => s.trim().replace(/^[,(\s]+/, ''));
        if (badSyntax.length) {
            const tokens = [...new Set(badSyntax)].slice(0, 6);
            pushConflict({
                id: 'krea2-syntax-clash',
                severity: 'warn',
                title: 'Krea 2 提示词混入 Danbooru / 权重语法',
                detail: `Krea 2 仅吃纯自然英语散文，检测到 ${tokens.join('、')}，建议一键清理以免稀释画质。`,
                tokens,
                actions: [{ id: 'clean-krea2-syntax', label: '一键清理为 Krea 2 纯自然英语' }],
            });
        }
    }

    // 9. Character count conflict (multi-character request vs `solo` / `1girl`)
    if (rawPrompt) {
        const wantsMulti = allChars.length >= 2 || MULTI_CHARACTER_INTENT_RE.test(rawUser);
        if (wantsMulti && /\bsolo\b/i.test(rawPrompt)) {
            pushConflict({
                id: 'character-count-clash',
                severity: 'warn',
                title: '多人构图与 solo 标签冲突',
                detail: '当前选中了多位角色或需求为多人互动，但提示词里写了 solo，底模极易吞掉第二位角色。',
                tokens: ['solo'],
                actions: [{ id: 'fix-char-count', label: '一键移除 solo 冲突标签' }],
            });
        }
    }

    // 10. Scene / time-of-day contradiction
    if (rawPrompt) {
        const hasDay = /\b(?:bright sunlit afternoon|midday sun|bright daylight|sunny afternoon|noon sunlight)\b/i.test(rawPrompt);
        const hasNight = /\b(?:midnight|starry night sky|pitch[- ]black night|moonlit night|deep nocturnal)\b/i.test(rawPrompt);
        if (hasDay && hasNight) {
            pushConflict({
                id: 'scene-time-clash',
                severity: 'warn',
                title: '提示词昼夜光影互相矛盾',
                detail: '同一段提示词同时出现了白天强日照与深夜月光/星空描写，容易导致光影割裂。',
                tokens: ['day-vs-night'],
                actions: [{ id: 'rewrite-conflicts', label: '按冲突清单定点纠偏重写' }],
            });
        } else if (INDOOR_SCENE_INTENT_RE.test(rawUser) && /\b(?:rain[- ]slicked street|overpass railing|distant urban rooflines|open twilight clouds|coastal mist on the horizon)\b/i.test(rawPrompt)) {
            pushConflict({
                id: 'scene-motif-bleed',
                severity: 'warn',
                title: '室内需求被户外母题背景串场',
                detail: '你的需求明确指定了室内场所，但提示词混入了户外街道/天桥/海岸等母题背景词。',
                tokens: ['indoor-vs-outdoor'],
                actions: [{ id: 'rewrite-conflicts', label: '按冲突清单定点纠偏重写' }],
            });
        }
    }

    // 11. Engine & sampling parameter conflicts (Turbo ignoring negative prompt / extreme CFG or steps)
    if (isTurbo && intent.isOverride && allChars.length && (rawNeg.trim().length > 0)) {
        pushConflict({
            id: 'turbo-neg-inactive',
            severity: 'info',
            title: '当前蒸馏快速档（CFG=1）不读取负面提示词',
            detail: '高记忆角色换装/R18 时若需通过负面提示词压制原皮衣物，建议切至支持负词的精绘档位（Anima 精画 / Krea 2 Raw / MossYume 5B）。',
            tokens: [],
            actions: [{ id: 'switch-to-non-turbo', label: engine === 'krea2-turbo' ? '切至 Krea 2 Raw' : '切至 Anima 精画' }],
        });
    }
    const numCfg = Number(cfg);
    const numSteps = Number(steps);
    if (numCfg > 0 && numSteps > 0) {
        if (isTurbo && (numCfg > 1.5 || numSteps > 18)) {
            pushConflict({
                id: 'param-range-clash',
                severity: 'warn',
                title: '蒸馏档参数偏离黄金区间',
                detail: `当前为蒸馏快速档，但设为了 ${numSteps} 步 / CFG ${numCfg}，极易过曝崩坏。`,
                tokens: [],
                actions: [{ id: 'reset-engine-params', label: '一键恢复当前引擎基准参数' }],
            });
        } else if (!isTurbo && numCfg > 5.8) {
            pushConflict({
                id: 'param-range-clash',
                severity: 'warn',
                title: 'CFG 过高易破坏半厚涂笔触',
                detail: `当前 CFG ${numCfg} 偏高（建议 3.5–4.5），容易发平涂、过锐或出白底。`,
                tokens: [],
                actions: [{ id: 'reset-engine-params', label: '一键恢复当前引擎基准参数' }],
            });
        }
    }

    // 12. Aspect ratio vs framing conflict
    const w = Number(width), h = Number(height);
    if (w > 0 && h > 0 && rawPrompt) {
        const isPortrait = h > w;
        const isLandscape = w > h;
        if (isPortrait && /\b(?:wide panoramic|panoramic vista|cinematic widescreen|ultra[- ]wide landscape)\b/i.test(rawPrompt)) {
            const landLabel = isKrea2 ? '1376×768' : '1344×768';
            pushConflict({
                id: 'aspect-framing-clash',
                severity: 'info',
                title: '竖图画幅与全景横构图描述冲突',
                detail: `当前画幅为竖图（${w}×${h}），但提示词写了宽银幕/全景横构图，容易被裁切或压扁。`,
                tokens: [],
                actions: [{ id: 'swap-aspect', label: `一键切为 ${landLabel} 横图` }],
            });
        } else if (isLandscape && /\b(?:vertical portrait framing|tall vertical composition)\b/i.test(rawPrompt)) {
            const portLabel = isKrea2 ? '832×1248' : '832×1216';
            pushConflict({
                id: 'aspect-framing-clash',
                severity: 'info',
                title: '横图画幅与竖构图描述冲突',
                detail: `当前画幅为横图（${w}×${h}），但提示词写了竖构图指令，建议切回竖图以获得最佳人像比例。`,
                tokens: [],
                actions: [{ id: 'swap-aspect', label: `一键切为 ${portLabel} 竖图` }],
            });
        }
    }

    // 13. Engine suitability advisory for explicit R18 on Krea 2
    if ((intent.mode === 'nude' || intent.isR18) && isKrea2) {
        pushConflict({
            id: 'engine-r18-advisory',
            severity: 'info',
            title: 'Krea 2 底模偏时尚安全向',
            detail: 'Krea 2 对明确 R18 或深度二次元脱衣容易自行加衣或淡化；如需准确响应，建议切至 MossYume 5B 或 Anima 3.8B。',
            actions: [{ id: 'switch-to-mossyume', label: '切至 MossYume 5B' }],
        });
    }

    return { intent, blocking, conflicts };
}

function escapeRegExp(text) {
    return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanCommaList(text = '') {
    return String(text || '')
        .replace(/\s*,\s*,+/g, ', ')
        .replace(/^\s*,\s*|\s*,\s*$/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

// Supports both legacy signature applyConflictQuickFix(actionType, opts) and object signature applyConflictQuickFix({ prompt, negativePrompt, conflict, action, engine })
export function applyConflictQuickFix(firstArg, secondArg = {}) {
    let actionType, prompt, negativePrompt, tokens, engine;
    if (firstArg && typeof firstArg === 'object') {
        actionType = firstArg.action?.id || firstArg.action?.type || firstArg.actionType || '';
        prompt = firstArg.prompt ?? '';
        negativePrompt = firstArg.negativePrompt ?? '';
        tokens = firstArg.tokens || firstArg.conflict?.tokens || [];
        engine = firstArg.engine || 'mossyume';
    } else {
        actionType = String(firstArg || '');
        prompt = secondArg.prompt ?? '';
        negativePrompt = secondArg.negativePrompt ?? '';
        tokens = secondArg.tokens || [];
        engine = secondArg.engine || 'mossyume';
    }

    const isKrea2 = String(engine || '').startsWith('krea2');
    const origPrompt = String(prompt || '');
    const origNeg = String(negativePrompt || '');
    let nextPrompt = origPrompt;
    let nextNegative = origNeg;
    let summary = '';

    if (actionType === 'fix-r18-rating') {
        nextPrompt = cleanCommaList(
            nextPrompt
                .replace(/(?:^|,\s*)safe(?=\s*,|\s*$)/gi, '')
                .replace(/\b(?:fully clothed|modest(?:ly)? (?:dressed|attire|covered|clothing)|tastefully covered|conservative (?:dress|outfit|attire)|covered chest|completely covered)\b/gi, '')
        );
        if (!isKrea2 && !/\b(?:nsfw|explicit)\b/i.test(nextPrompt)) {
            nextPrompt = `nsfw, explicit, ${nextPrompt}`;
        }
        summary = '已切为 R18 尺度并清除保守遮挡词。';
    } else if (actionType === 'strip-canon-leak') {
        for (const token of tokens) {
            const re = new RegExp(`(?:,\\s*)?\\b${escapeRegExp(token)}\\b(?:\\s*,)?`, 'gi');
            nextPrompt = nextPrompt.replace(re, ', ');
        }
        nextPrompt = cleanCommaList(nextPrompt);
        summary = '已从正向提示词剔除残留原设衣物词。';
    } else if (actionType === 'push-canon-to-negative') {
        const existing = normalizeText(nextNegative);
        const toAdd = tokens.filter(t => t && !existing.includes(normalizeText(t)));
        if (toAdd.length) {
            nextNegative = [nextNegative.trim(), ...toAdd].filter(Boolean).join(', ');
            summary = `已将 ${toAdd.slice(0, 3).join('、')} 等原设词压入本轮负词。`;
        }
    } else if (actionType === 'fix-negative-clash') {
        for (const token of tokens) {
            const re = new RegExp(`(?:^|,\\s*)${escapeRegExp(token)}(?=\\s*,|\\s*$)`, 'gi');
            nextNegative = nextNegative.replace(re, '');
        }
        nextNegative = cleanCommaList(nextNegative);
        summary = '已从本轮负词移除冲突项（不影响默认模板）。';
    } else if (actionType === 'strip-d-style-clash') {
        nextPrompt = cleanCommaList(nextPrompt.replace(D_STYLE_ARTIST_TAG_RE, ''));
        summary = '已剥离本轮冲突的默认画师串，让位给画风 LoRA / 覆写母题。';
    } else if (actionType === 'restore-d-style') {
        nextPrompt = cleanCommaList(nextPrompt.replace(D_STYLE_DRIFT_RE, ''));
        if (!D_STYLE_ANCHOR_RE.test(nextPrompt)) {
            nextPrompt = nextPrompt
                ? `${nextPrompt}, @ask, @lm7, @liduke, semi-impasto painterly illustration, soft colored lineart, dry-brush gouache texture`
                : '@ask, @lm7, @liduke, semi-impasto painterly illustration, soft colored lineart, dry-brush gouache texture';
        }
        summary = '已恢复标准 D 图半厚涂画风锚点并清除偏离词。';
    } else if (actionType === 'clean-krea2-syntax') {
        nextPrompt = cleanCommaList(
            nextPrompt
                .replace(/(?:^|,\s*)@[a-z0-9_-]{2,}(?=\s*,|\s*$)/gi, '')
                .replace(/(?:^|,\s*)score_\d+(?=\s*,|\s*$)/gi, '')
                .replace(/\(([^():\n]{2,50}):\s*\d+(?:\.\d+)?\)/g, '$1')
        );
        summary = '已清理 Danbooru/@画师/权重括号语法为 Krea 2 纯自然英语。';
    } else if (actionType === 'fix-char-count') {
        nextPrompt = cleanCommaList(nextPrompt.replace(/(?:^|,\s*)\bsolo\b(?=\s*,|\s*$)/gi, ''));
        summary = '已移除与多人构图冲突的 solo 标签。';
    }

    return {
        prompt: nextPrompt,
        negativePrompt: nextNegative,
        changed: nextPrompt !== origPrompt || nextNegative !== origNeg,
        summary,
    };
}
