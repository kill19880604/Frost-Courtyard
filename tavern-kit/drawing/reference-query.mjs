const intent = [
  { words: /服装设定图?|衣装设定图?|服装设计|costume (?:design|sheet)/gi, art: 'costume design' },
  { words: /武器设定图?|武器设计|weapon (?:design|sheet)/gi, art: 'weapon design' },
  { words: /过程图|绘制过程|work in progress|process breakdown/gi, art: 'process breakdown' },
  { words: /三视图|\b(?:character )?turnaround\b/gi, tag: 'character_sheet', art: 'character turnaround' },
  { words: /设定图|角色设定(?:表)?|character sheet|model sheet|reference sheet/gi, tag: 'character_sheet', art: 'character sheet' },
  { words: /全身(?:照|立绘)?|full[ _-]body/gi, tag: 'full_body', art: 'full body' },
  { words: /正面(?:视图|立绘)?|主视图|front[ _-]view/gi, tag: 'from_front', art: 'front view' },
  { words: /侧面(?:视图)?|side[ _-]view/gi, tag: 'from_side', art: 'side view' },
  { words: /背面(?:视图)?|rear[ _-]view/gi, tag: 'from_behind', art: 'back view' },
  { words: /官方立绘|官图|原设(?:定)?|official (?:character )?(?:artwork|art)|canon outfit/gi, tag: 'official_art', art: 'official character art' },
];
const fieldLabels = { character: '角色', artist: '画师', outfit: '服装', pose: '姿势' };
const translated = {
  全身: 'full_body', 正面: 'from_front', 侧面: 'from_side', 背面: 'from_behind', front_view: 'from_front',
  站立: 'standing', 站姿: 'standing', 坐着: 'sitting', 坐姿: 'sitting', 走路: 'walking', 跪姿: 'kneeling', 跪坐: 'seiza',
  斗篷: 'cape', 披风: 'cape', 校服: 'school_uniform', 制服: 'uniform', 连衣裙: 'dress',
  黑色外套: 'black_coat', 白色外套: 'white_coat',
};
export const KNOWN_WORKS = [
  { pattern: /明日方舟\s*[:：]?\s*终末地|明日方舟\s*[:：]?\s*終末地|终末地|終末地|(?:arknights\s*:?\s*)?endfield/i, name: 'Arknights: Endfield', forceCanonical: true, qualifiers: ['arknights:_endfield', 'endfield', 'arknights'] },
  { pattern: /明日方舟|\barknights\b/i, name: 'Arknights', qualifiers: ['arknights'] },
  { pattern: /绝区零|絕區零|zenless\s*zone\s*zero|\bzzz\b/i, name: 'Zenless Zone Zero', qualifiers: ['zenless_zone_zero'] },
  { pattern: /原神|genshin(?:\s*impact)?/i, name: 'Genshin Impact', qualifiers: ['genshin_impact', 'genshin'] },
  { pattern: /崩坏\s*[:：]?\s*星穹铁道|星穹铁道|崩铁|honkai\s*:?\s*star\s*rail|\bhsr\b/i, name: 'Honkai: Star Rail', qualifiers: ['honkai:_star_rail', 'star_rail'] },
  { pattern: /崩坏\s*3(?:rd)?|崩3|honkai\s*impact(?:\s*3rd)?/i, name: 'Honkai Impact 3rd', qualifiers: ['honkai_impact_3rd', 'honkai_impact'] },
  { pattern: /鸣潮|鳴潮|wuthering\s*waves|\bwuwa\b/i, name: 'Wuthering Waves', qualifiers: ['wuthering_waves'] },
  { pattern: /蔚蓝档案|碧蓝档案|ブルーアーカイブ|blue\s*archive/i, name: 'Blue Archive', qualifiers: ['blue_archive'] },
  { pattern: /碧蓝航线|アズールレーン|azur\s*lane/i, name: 'Azur Lane', qualifiers: ['azur_lane'] },
  { pattern: /胜利女神(?:\s*[:：]?\s*(?:新的希望|妮姬))?|妮姬|\bnikke\b/i, name: 'Goddess of Victory: Nikke', qualifiers: ['nikke'] },
  { pattern: /少女前线\s*2?(?:\s*[:：]?\s*追放)?|少前\s*2?|girls'?\s*frontline(?:\s*2)?/i, name: "Girls' Frontline", qualifiers: ["girls'_frontline", 'girls_frontline'] },
  { pattern: /尘白禁区|snowbreak(?:\s*:?\s*containment\s*zone)?/i, name: 'Snowbreak: Containment Zone', qualifiers: ['snowbreak'] },
  { pattern: /战双帕弥什|战双|punishing\s*:?\s*gray\s*raven/i, name: 'Punishing: Gray Raven', qualifiers: ['punishing:_gray_raven'] },
  { pattern: /命运\s*[-/:：]?\s*冠位指定|\bfgo\b|fate\s*\/\s*grand\s*order/i, name: 'Fate/Grand Order', qualifiers: ['fate/grand_order', 'fate'] },
  { pattern: /赛马娘|ウマ娘|umamusume/i, name: 'Umamusume', qualifiers: ['umamusume'] },
  { pattern: /重返未来\s*[:：]?\s*1999|reverse\s*:?\s*1999/i, name: 'Reverse: 1999', qualifiers: ['reverse:1999'] },
  { pattern: /无期迷途|path\s*to\s*nowhere/i, name: 'Path to Nowhere', qualifiers: ['path_to_nowhere'] },
  { pattern: /碧蓝幻想|granblue\s*fantasy/i, name: 'Granblue Fantasy', qualifiers: ['granblue_fantasy'] },
  { pattern: /世界计划|プロセカ|project\s*sekai/i, name: 'Project Sekai', qualifiers: ['project_sekai'] },
  { pattern: /葬送的芙莉莲|フリーレン|sousou\s*no\s*frieren/i, name: 'Sousou no Frieren', qualifiers: ['sousou_no_frieren', 'frieren'] },
  { pattern: /孤独摇滚|ぼっち・ざ・ろっく|bocchi\s*the\s*rock!?/i, name: 'Bocchi the Rock!', qualifiers: ['bocchi_the_rock'] },
  { pattern: /莉可丽丝|リコリス・リコイル|lycoris\s*recoil/i, name: 'Lycoris Recoil', qualifiers: ['lycoris_recoil'] },
  { pattern: /电锯人|链锯人|チェンソーマン|chainsaw\s*man/i, name: 'Chainsaw Man', qualifiers: ['chainsaw_man'] },
  { pattern: /间谍过家家|spy\s*[x×]\s*family/i, name: 'Spy x Family', qualifiers: ['spy_x_family'] },
  { pattern: /赛博朋克\s*[:：]?\s*边缘行者|边缘行者|edgerunners/i, name: 'Cyberpunk: Edgerunners', qualifiers: ['cyberpunk'] },
  { pattern: /尼尔\s*[:：]?\s*机械纪元|机械纪元|nier\s*:?\s*automata/i, name: 'NieR:Automata', qualifiers: ['nier:automata', 'nier'] },
  { pattern: /新世纪福音战士|\beva\b|evangelion/i, name: 'Neon Genesis Evangelion', qualifiers: ['evangelion'] },
  { pattern: /东方\s*project|東方Project|\btouhou\b/i, name: 'Touhou', qualifiers: ['touhou'] },
  { pattern: /\bvocaloid\b|初音家族/i, name: 'Vocaloid', qualifiers: ['vocaloid'] },
];
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const endfield = KNOWN_WORKS[0].pattern;
const arcane = { title: 'arcane_(arknights)', other_names: ['诀', '李织烟', 'li_zhiyan', 'オクギ'] };
const rawText = (value, max = 180) => typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, max) : '';
const unique = items => [...new Set(items.filter(Boolean))];
export const toTag = value => rawText(value, 100).toLowerCase().replace(/\\([()])/g, '$1').replace(/\s+/g, '_');
const isTag = value => /^[a-z0-9_][a-z0-9_.'()+-]{0,95}$/i.test(value);
const baseTag = value => value.replace(/_\([^)]*\)$/, '');
const qualifierOf = value => /_\(([^)]+)\)$/.exec(value)?.[1] || '';
const phrase = value => baseTag(value).replaceAll('_', ' ');
const identityKey = value => rawText(value).toLowerCase().replace(/[\s_\p{P}]/gu, '');
const inputsOf = value => rawText(value, 95).split(/[,，、]/).map(part => part.trim()).filter(Boolean);

function matchKnownWork(text) {
  if (!text) return null;
  for (const entry of KNOWN_WORKS) {
    const matched = entry.pattern.exec(text);
    if (matched) return { entry, matched: matched[0] };
  }
  return null;
}

export function workQualifiers(work = '', englishWork = '', extraText = '') {
  const keys = [];
  for (const text of [work, englishWork]) {
    const key = identityKey(text);
    if (key) keys.push(key);
  }
  const combined = [work, englishWork, extraText].filter(Boolean).join(' ');
  for (const entry of KNOWN_WORKS) {
    if (entry.pattern.test(combined)) {
      keys.push(identityKey(entry.name), ...entry.qualifiers.map(identityKey));
    }
  }
  return unique(keys);
}

function matchesWorkQualifier(context, workKeys) {
  const qual = identityKey(context);
  if (!qual || !workKeys.length) return false;
  return workKeys.some(key => key.includes(qual) || qual.includes(key));
}

function aliasVariants(name) {
  const value = rawText(name, 95);
  if (!value) return [];
  const out = [];
  if (/[·・•･]/.test(value)) {
    out.push(value.replace(/[·•･]/g, '・'));
    out.push(value.replace(/[・•･]/g, '·'));
    const head = value.split(/[·・•･]/)[0].trim();
    if (head.length >= 2) out.push(head);
  } else {
    out.push(value);
  }
  return unique(out);
}

function cleanWords(text, work, matchedWork, wanted) {
  let clean = text.replace(/《[^》]+》/g, ' ');
  for (const { words } of wanted) clean = clean.replace(words, ' ');
  clean = clean.replace(/(?:环境|场景|背景|地点|位置|氛围|气氛|情绪|色调|配色|光线|光影|灯光|光照|构图|镜头|机位|视角|角度|画幅|比例|姿势|姿态|动作|体态|表情|神态|着装|服装|衣着|穿搭|细节|画面要求)(?:是|要在|在|为|偏|带|用|呈|采用|改为)?[^,，。；;！!？?\n]*/gi, ' ');
  if (matchedWork) clean = clean.replace(new RegExp(matchedWork.entry.pattern.source, 'gi'), ' ');
  if (work) clean = clean.replace(new RegExp(work.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ');
  return rawText(clean.replace(/(?:(?:这款|这部|这个)?(?:游戏|作品|动画|动漫|漫画|番剧|小说)?(?:中|里)的|这个角色|这位角色|角色(?:的)?|干员|代理人|女武神|舰娘|开拓者|旅行者|漂泊者|指挥官|提督|博士|绳匠|执行官|令使|英灵|从者|想给|想画|想要|(?:请|帮我)?(?:生成|绘制|画|创作)(?:一|几)?张?|搜(?:索|一下)?|查找|参考图片?|图片?|插画|立绘|二次元|设定图|原版|同款|\b(?:r-?18g?|nsfw|sfw|explicit|nude|naked|hentai|ecchi|erotic|lewd|find|draw|generate|character reference|reference images?|bedroom|indoors?|outdoors?|kneeling|sitting|standing|top[- ]down|high[- ]angle|low[- ]angle|pov)\b|卧室(?:内|里)?|房间(?:内|里)?|室内|室外|床上|浴室内?|温泉|海边|夜景|夜晚|夕阳|黄昏|雨夜|俯视|仰视|平视|特写|半身|跪姿|跪坐|坐姿|趴着|躺着|趴卧|侧卧|看向镜头|直视镜头|上身裸露|全裸|裸露|半裸|色气|涩图|暧昧|温馨|挑逗|诱惑|质感|画风|风格)/gi, ' ')
    .replace(/[“”「」【】《》,，、:：;；|。！？!?]/g, ' ')
    .replace(/(?:^|\s)(?:[中里内]的|的|在|一张|一幅|几张)(?=\s|$)/g, ' ')
    .replace(/^\s*(?:[中里内]的|的)\s*/, '')
    .replace(/\s*的\s*$/, ''));
}

function extract(input) {
  const query = rawText(input.query), detail = rawText(input.description), context = rawText(input.context);
  const quoted = /《([^》]+)》/.exec(query);
  const explicitWork = rawText(input.work || quoted?.[1] || /^(\S{2,20}?)(?=(?:中的|里的)\p{Script=Han})/u.exec(query)?.[1], 95);
  const endfieldMatch = endfield.test(query + ' ' + rawText(input.work) + ' ' + rawText(input.englishWork) + (input.automatic === true ? ' ' + detail : ''));
  const workInQuery = matchKnownWork(query + ' ' + rawText(input.work) + ' ' + rawText(input.englishWork));
  const workInContext = !workInQuery && !explicitWork ? matchKnownWork((input.automatic === true ? detail : '') + ' ' + context) : null;
  const matchedWork = workInQuery || workInContext;
  const work = endfieldMatch ? 'Arknights: Endfield'
    : explicitWork || (workInQuery ? (cjk.test(workInQuery.matched) ? rawText(workInQuery.matched, 95) : workInQuery.entry.name) : workInContext ? workInContext.entry.name : '');
  const englishWork = rawText(input.englishWork, 95) || matchedWork?.entry.name || (endfieldMatch ? 'Arknights: Endfield' : '');
  const workKeys = workQualifiers(work, englishWork, [query, input.automatic === true ? detail : '', context].filter(Boolean).join(' '));
  const wanted = intent.filter(({ words }) => (query + ' ' + detail).match(words));
  const clean = cleanWords(query, work, workInQuery, wanted);
  const chineseWords = text => text.split(' ').filter(term => cjk.test(term) && term.length <= 18);
  const englishWords = text => text.split(' ').filter(term => !cjk.test(term) && /^[a-z0-9_'-]{2,40}$/i.test(term));
  const originalNames = detail ? chineseWords(cleanWords(detail, work, matchedWork, wanted)) : [];
  const aliasList = Array.isArray(input.aliases) ? input.aliases.map(item => rawText(item, 95)).filter(Boolean) : [];
  const terms = unique([
    rawText(input.japaneseName, 95),
    rawText(input.subject, 95),
    rawText(input.englishName, 95),
    ...aliasList,
    ...inputsOf(input.character),
    clean,
    ...chineseWords(clean),
    ...originalNames,
  ]).slice(0, 12);
  const englishCandidates = unique([
    rawText(input.englishName, 95),
    ...aliasList.filter(item => !cjk.test(item)),
    ...terms.filter(item => !cjk.test(item)),
    ...(englishWords(clean).length >= 2 && englishWords(clean).length <= 3 ? [englishWords(clean).join(' ')] : []),
  ]).filter(term => term && !cjk.test(term) && isTag(toTag(term)));
  return { query, work, englishWork, workKeys, wanted, terms, clean, englishCandidates };
}

function identityMatches(rows, name, workKeys) {
  const tags = rows.filter(row => !row.is_deleted && isTag(row.title) &&
    row.other_names?.some(alias => identityKey(alias) === identityKey(name)));
  if (tags.length === 1) return tags[0];
  const scoped = tags.filter(row => matchesWorkQualifier(qualifierOf(row.title), workKeys));
  if (scoped.length === 1) return scoped[0];
}

export async function planReferenceQuery(input, { aliases, characterTags } = {}, signal) {
  const { query, work, englishWork, workKeys, wanted, terms, clean, englishCandidates } = extract(input);
  const maybeAlias = unique(terms.filter(term => cjk.test(term)).flatMap(aliasVariants)).slice(0, 8);
  const exact = terms.find(term => !cjk.test(term) && isTag(toTag(term)) && /_\([^)]*\)$/.test(toTag(term)));
  let match, matchedName, character, lookupIssue = '';
  const searchPool = query + ' ' + rawText(input.subject, 95) + (input.description ? ' ' + rawText(input.description) : '');
  const known = (!exact || toTag(exact) === arcane.title || input.automatic === true) &&
    (!work || workKeys.includes('endfield') || identityKey(work).includes('endfield')) &&
    (maybeAlias.find(name => arcane.other_names.includes(name)) ||
      (workKeys.includes('endfield') && arcane.other_names.find(name => searchPool.includes(name))));
  if (known) { match = arcane; matchedName = known; }
  else if (maybeAlias.length && typeof aliases === 'function') {
    const lists = await Promise.allSettled(maybeAlias.map(aliases));
    for (const [index, list] of lists.entries()) {
      if (list.status === 'rejected') { lookupIssue = '角色别名服务暂时不可用。'; continue; }
      const found = identityMatches(list.value, maybeAlias[index], workKeys);
      if (found && (!exact || found.title === toTag(exact) || input.automatic === true)) {
        match = found; matchedName = maybeAlias[index]; break;
      }
    }
  }
  character = match?.title || (exact && toTag(exact));
  if (!character && typeof characterTags === 'function' && englishCandidates.length) {
    for (const candidate of englishCandidates.slice(0, 3)) {
      const key = toTag(candidate);
      if (!key || (workKeys.length && workKeys.includes(identityKey(candidate)))) continue;
      try {
        const variants = (await characterTags(key)).filter(name => baseTag(name) === key);
        if (!variants.length) continue;
        character = (workKeys.length && variants.find(name => matchesWorkQualifier(qualifierOf(name), workKeys))) ||
          variants.find(name => name === key) ||
          (!workKeys.length && variants.length === 1 ? variants[0] : '');
        if (character) { matchedName ||= candidate; break; }
      } catch { lookupIssue = '站点词条服务暂时不可用。'; }
    }
  }
  signal?.throwIfAborted();
  const supplied = toTag(inputsOf(input.character)[0]);
  character ||= isTag(supplied) ? supplied : '';

  const invalid = [], filters = [];
  for (const [field, label] of Object.entries(fieldLabels)) {
    for (const [index, value] of inputsOf(input[field]).entries()) {
      const tag = toTag(value);
      const knownTag = field === 'character' && !index && character ? character : translated[tag] || tag;
      if (isTag(knownTag)) filters.push(knownTag);
      else invalid.push(label + '「' + value + '」');
    }
  }
  const stripped = toTag(clean || terms[0] || query);
  const subject = character || (isTag(stripped) && !work && clean.split(' ').length <= 2 ? stripped : '');
  const booruTags = unique([subject, ...filters]).slice(0, 8);

  const aliasesOfCharacter = match?.other_names || [];
  const nativeTag = rawText(input.japaneseName, 95) || aliasesOfCharacter.find(alias => japanese.test(alias)) ||
    matchedName || rawText(input.subject, 95) || (character ? phrase(character) : terms[0] || query);
  const display = character ? phrase(character) : rawText(input.englishName, 95) || rawText(input.subject, 95) || clean || query;
  const tagWork = qualifierOf(character || '').replaceAll('_', ' ');
  const artWork = (!work || cjk.test(work)) && (tagWork || englishWork) ? (tagWork || englishWork) : work;
  const identity = clean || character || input.subject || input.englishName ? [display, artWork] : [artWork];
  const artTerms = unique([rawText([...identity, ...wanted.slice(0, 2).map(({ art }) => art)].filter(Boolean).join(' ')),
    rawText(identity.filter(Boolean).join(' ')), query]).slice(0, 2);
  return { query, clean, tags: booruTags, filters: unique(filters), invalid, character, work, englishWork, workKeys,
    pixiv: nativeTag, artTerms, lookupIssue, unresolved: Boolean(clean || work) && !booruTags.length,
    preferred: unique(wanted.map(({ tag }) => tag)),
    names: unique([matchedName, rawText(input.englishName, 95), rawText(input.japaneseName, 95), rawText(input.subject, 95), ...aliasesOfCharacter.slice(0, 4), display]) };
}

export function rankReferenceTags(rows, plan) {
  const designBonus = ['official_art', 'character_sheet', 'reference_sheet'];
  const cleanBonus = ['full_body', 'standing', 'simple_background', 'white_background'];
  const noiseTags = ['comic', '4koma', 'monochrome', 'sketch', 'chibi', 'meme', 'parody'];
  const score = row =>
    (plan.character && row.tags.includes('solo') ? 4 : 0) +
    (plan.character && row.characters?.length === 1 ? 3 : 0) +
    plan.preferred.reduce((value, tag) => value + (row.tags.includes(tag) ? 7 : 0), 0) +
    (designBonus.some(tag => row.tags.includes(tag)) ? 5 : 0) +
    (cleanBonus.some(tag => row.tags.includes(tag)) ? 2 : 0) -
    (plan.character && row.tags.includes('alternate_costume') && !plan.filters.includes('alternate_costume') ? 8 : 0) -
    (noiseTags.some(tag => row.tags.includes(tag) && !plan.filters.includes(tag)) ? 5 : 0);
  return rows.map(row => ({ row, score: score(row) }))
    .sort((a, b) => b.score - a.score)
    .map(({ row }) => row);
}

export function matchesArtworkTitle(title, plan) {
  if (!plan.character) return true;
  const text = identityKey(title);
  const scopes = unique([...(plan.workKeys || []), identityKey(plan.work), identityKey(qualifierOf(plan.character)), /endfield/i.test(plan.work) ? 'endfield' : '']);
  return plan.names.some(name => {
    const key = identityKey(name);
    if (!key || !text.includes(key)) return false;
    return cjk.test(name) && name.length > 1 || !scopes.length || scopes.some(scope => text.includes(scope));
  });
}
