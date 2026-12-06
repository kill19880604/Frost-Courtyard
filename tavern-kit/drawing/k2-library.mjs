import fs from 'node:fs';
import path from 'node:path';

const LEG_SHOE_RE = /\b(?:stockings?|thighhighs?|pantyhose|socks?|tights|leggings|garter|boots?|shoes?|heels?|loafers?|sneakers?|sandals?|slippers?|footwear|barefoot|legwear|anklet)\b/i;
const LOWER_RE = /\b(?:skirt|miniskirt|pleated skirt|shorts|short shorts|dolphin shorts|pants|trousers|jeans|culottes|hakama|bottoms|bikini bottom|pelvic curtain|hotpants)\b/i;
const HAIR_EYE_RE = /\b(?:hair|bangs|twintails?|ponytail|braids?|bun|ahoge|sidelocks|drill hair|bob cut|hime cut|eyes?|pupils?|eyelashes|heterochromia|eyebrows|mole under eye)\b/i;
const IDENTITY_RE = /\b(?:1girl|1boy|1other|breasts?|chest|petite|slender|tall|muscular|mature female|loli|flat chest|curvy|plump|dark skin|pale skin|tan|elf|android|demon|angel|kemonomimi)\b/i;
const ACCESSORY_RE = /\b(?:horns?|ears?|tail|halo|wings?|glasses|eyepatch|hat|cap|beret|crown|tiara|ribbon|bow|hairpin|ornament|headband|headpiece|veil|earrings?|choker|necklace|scarf|gloves?|sleeves|cape|cloak|collar|mask|wings|sword|katana|staff|gun|weapon|flower|rose)\b/i;

const clean = (value, max = 420) => typeof value === 'string'
  ? value.normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, max)
  : '';
const normKey = value => clean(value, 140).toLowerCase().replace(/[\s_\p{P}]/gu, '');

function titleCase(text) {
  return String(text || '').replace(/\b[a-z]/g, ch => ch.toUpperCase());
}

function splitCanonOutfit(tags = []) {
  const upper = [], lower = [], legsShoes = [];
  for (const raw of tags) {
    const tag = clean(raw, 120);
    if (!tag) continue;
    if (LEG_SHOE_RE.test(tag)) legsShoes.push(tag);
    else if (LOWER_RE.test(tag)) lower.push(tag);
    else upper.push(tag);
  }
  return {
    upper: upper.join(', '),
    lower: lower.join(', '),
    legsShoes: legsShoes.join(', '),
  };
}

function buildCharacterSlots(row, outfitEntry) {
  const tags = Array.isArray(row.tags) ? row.tags : [];
  const identity = [], hairEyes = [], accessories = [], extra = [];
  for (const raw of tags) {
    const tag = clean(raw, 100);
    if (!tag) continue;
    if (HAIR_EYE_RE.test(tag)) hairEyes.push(tag);
    else if (IDENTITY_RE.test(tag)) identity.push(tag);
    else if (ACCESSORY_RE.test(tag)) accessories.push(tag);
    else extra.push(tag);
  }
  if (!hairEyes.some(t => /\bhair\b/i.test(t)) && row.hair) hairEyes.push(row.hair + ' hair');
  if (!hairEyes.some(t => /\beyes?\b/i.test(t)) && row.eyes) hairEyes.push(row.eyes + ' eyes');
  if (!identity.length) identity.push('1girl');

  const outfitList = Array.isArray(outfitEntry?.list) ? outfitEntry.list : [];
  const defaultOutfit = outfitList.find(item => item.id === outfitEntry?.enabled) || outfitList[0] || null;
  const outfitSlots = defaultOutfit
    ? splitCanonOutfit(defaultOutfit.tags)
    : splitCanonOutfit(extra);

  return {
    slots: {
      identity: identity.join(', '),
      hairEyes: hairEyes.join(', '),
      upper: outfitSlots.upper,
      lower: outfitSlots.lower,
      legsShoes: outfitSlots.legsShoes,
      accessories: accessories.join(', '),
    },
    outfits: outfitList.map(item => ({
      id: clean(item.id, 60),
      zh: clean(item.zh, 120),
      tags: Array.isArray(item.tags) ? item.tags.map(t => clean(t, 100)).filter(Boolean) : [],
    })),
  };
}

const SKIP_MOTIF_PARA_RE = /^(?:Preserve (?:her|his|the subject'?s) (?:unmistakable|recognizable)|Hatsune Miku is fixed as|Dress (?:Miku|the subject|her|him) in\b|Let (?:Miku|the subject)'?s (?:extremely long )?(?:twin tails|hair)|Exclude every failure mode|No additional readable text|At a phone-message thumbnail size|Print the text as physical matter|Set the exact readable|Integrate a strict typography|Place the exact Japanese title|Render [^\n]{1,40} in warm white against|Use only one typographic interruption|Do not include birds|Do not add random crosses|Add only a few luxury details)/i;

const MOTIF_STYLE_OVERRIDE_RE = /\b(?:flat graphic design poster|flat spot-colou?r graphic|editorial design plate|screen ?print|risograph|silkscreen|halftone|vector contours|blueprint|technical drawing|schematic plate|pixel art|8-bit|monochrome ink wash|sumi-e|woodblock print|ukiyo-e|stained glass|photorealistic photograph|35mm film photograph|polaroid photo|cel-shaded 90s anime)\b/i;

const MOTIF_PALETTE_OVERRIDE_RE = /\b(?:obsidian black|mirror-black|midnight indigo|acid chartreuse|signal orange|neon cyan|electric magenta|vivid neon|fluorescent|monochrome|three-ink|smoked-silver|pure white chamber|stark white|pastel candy|cyberpunk neon|holographic)\b/i;

function clipSentences(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '), cut.lastIndexOf('。'));
  return (lastStop > max * 0.55 ? cut.slice(0, lastStop + 1) : cut).trim();
}

function scrubPlaceholderCharacter(text, characterName, { stripTitle = true } = {}) {
  let out = String(text || '');
  // Strip placeholder character identity & canon-outfit sentences before replacing names
  out = out
    .replace(/Preserve (?:her|his|the subject'?s) (?:unmistakable |recognizable )?(?:canonical )?(?:identity|aqua eyes|turquoise)[^.]*\./gi, ' ')
    .replace(/Hatsune Miku is fixed as the one and only humanoid character\./gi, ' ')
    .replace(/preserve (?:her|his) recognizable [^,.\n]+(?:, [^,.\n]+){0,3}/gi, ' ')
    .replace(/(?:her|his) iconic futuristic stage outfit/gi, 'the specified outfit')
    .replace(/(?:her|his) recognizable virtual-singer design language/gi, 'the character design')
    .replace(/extremely long (?:aqua|turquoise) twin tails/gi, 'hair')
    .replace(/(?:aqua|turquoise) twin tails/gi, 'hair')
    .replace(/black-and-magenta (?:square )?hair ornaments/gi, 'hair accessories')
    .replace(/luminous aqua eyes,?\s*/gi, '')
    .replace(/straight aqua bangs,?\s*/gi, '');
  if (stripTitle) {
    out = out.replace(/\s*titled\s+[“"][^”"\n]{1,80}[”"]\s*,?/gi, ',');
  }
  if (characterName) {
    const escaped = characterName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp('\\b' + escaped + '\\b', 'gi'), 'the subject');
  }
  return out
    .replace(/\bHatsune Miku's\b/gi, "the subject's")
    .replace(/\bHatsune Miku\b/gi, 'the subject')
    .replace(/\bMiku's\b/gi, "the subject's")
    .replace(/\bMiku\b/gi, 'the subject')
    .replace(/\s*,\s*,+/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectMotifStyleMode(meta, { concept, medium, palette, environment }) {
  const isPoster = meta?.series === 'poster' || meta?.branch === 'poster';
  // Check core concept (or explicit non-scene medium) so generic K2 boilerplate ("reads like a screen print")
  // in normal scenic motifs (v6 / indus / clsc / scene_misc) never overrides D-image painterly style.
  const styleBlob = meta?.branch === 'scene' ? String(concept || '') : [concept, medium].filter(Boolean).join(' ');
  if (isPoster || MOTIF_STYLE_OVERRIDE_RE.test(styleBlob)) {
    return { styleMode: 'override', styleModeZh: '沿用母题原生画风（非 D 图）' };
  }
  const paletteBlob = [palette, concept, environment].filter(Boolean).join(' ');
  if (meta?.series === 'hy' || meta?.series === 'cx' || MOTIF_PALETTE_OVERRIDE_RE.test(paletteBlob)) {
    return { styleMode: 'palette-override', styleModeZh: '保留 D 图笔触 · 随母题配色' };
  }
  return { styleMode: 'd-compatible', styleModeZh: '兼容 D 图半厚涂画风' };
}

function buildMotifDigest(meta, seed) {
  const sections = seed?.sections && typeof seed.sections === 'object' ? seed.sections : {};
  const charName = seed?.character || meta?.character || '';
  const isPoster = meta?.series === 'poster' || meta?.branch === 'poster';
  const scrub = v => scrubPlaceholderCharacter(v, charName, { stripTitle: !isPoster });

  if (Object.keys(sections).length) {
    const pick = (...keys) => keys.map(k => sections[k]).filter(Boolean).map(scrub).filter(Boolean).join(' ');
    const concept = clipSentences(pick('s01_concept'), 320);
    const camera = clipSentences(pick('s02_camera', 's14_graphics'), 380);
    const action = clipSentences(pick('s03_action'), 300);
    const environment = clipSentences(pick('s04_motif', 's12_env', 's22_layers'), 680);
    const materials = clipSentences(pick('s05_material'), 340);
    const palette = clipSentences(pick('s13_palette'), 320);
    const lighting = clipSentences(pick('s21_light'), 380);
    const medium = clipSentences(pick('s23_medium'), 260);
    const closing = clipSentences(pick('s25_closing'), 280);
    const { styleMode, styleModeZh } = detectMotifStyleMode(meta, { concept, medium, palette, environment });
    return {
      concept, camera, action, environment, materials, palette, lighting, medium, closing,
      styleMode, styleModeZh,
      digest: [concept, camera, action, environment, lighting, palette, materials, closing].filter(Boolean).join('\n').slice(0, 1800),
    };
  }

  const rawText = String(seed?.raw || '').trim();
  const paras = rawText.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const buckets = { concept: [], camera: [], action: [], environment: [], lighting: [], palette: [], materials: [], medium: [], closing: [] };

  paras.forEach((rawPara, idx) => {
    if (SKIP_MOTIF_PARA_RE.test(rawPara)) return;
    const para = scrub(rawPara);
    if (!para || para.length < 18) return;
    if (idx === 0) {
      buckets.concept.push(para);
      if (/\b(?:camera|angle|cropped|three-quarter|full-body|portrait|left third|right third|lower-right|overhead|profile)\b/i.test(para)) {
        buckets.camera.push(para);
      }
      return;
    }
    if (/^(?:Final quality:|Close on |The final image should feel)/i.test(rawPara)) {
      buckets.closing.push(para);
      return;
    }
    if (/^(?:Use a .*camera|Place (?:the subject|one adult|her|him)|Make (?:the subject|her|him) the dominant|Subject positioned)/i.test(para) ||
        /\b(?:camera at|level camera|low angle|high angle|cropped at|thirds? of the composition|percent of the canvas)\b/i.test(para)) {
      buckets.camera.push(para);
    } else if (/^(?:Give the subject|Her (?:raised|right|left)|She (?:stands|sits|leans|bends|holds|grips))/i.test(para) ||
        /\b(?:core action|pose|two contacts)\b/i.test(para)) {
      buckets.action.push(para);
    } else if (/^(?:Assign materials|Translate every material|Render the .*materials|Increase material|Material)/i.test(para)) {
      buckets.materials.push(para);
    } else if (/^(?:Use a .*palette|Use (?:obsidian|smoked|pale|cool|warm|muted|disciplined)|Color palette|Palette)/i.test(para) ||
        /\b(?:palette|color system|colour system|area control)\b/i.test(para)) {
      buckets.palette.push(para);
    } else if (/^(?:Light the |Lighting\b|The sky remains)/i.test(para) ||
        /\b(?:key light|rim light|caustic|backlit|casts? (?:a |warm |cool )?light)\b/i.test(para) && !/\b(?:foreground|middle ground|background)\b/i.test(para)) {
      buckets.lighting.push(para);
    } else if (/^(?:Render the result|Finish with |Build the poster with|Refined painterly)/i.test(para)) {
      buckets.medium.push(para);
    } else {
      buckets.environment.push(para);
    }
  });

  const concept = clipSentences(buckets.concept.join(' '), 340);
  const camera = clipSentences(buckets.camera.join(' '), 380);
  const action = clipSentences(buckets.action.join(' '), 300);
  const environment = clipSentences(buckets.environment.join(' '), 680);
  const lighting = clipSentences(buckets.lighting.join(' '), 380);
  const palette = clipSentences(buckets.palette.join(' '), 320);
  const materials = clipSentences(buckets.materials.join(' '), 320);
  const medium = clipSentences(buckets.medium.join(' '), 280);
  const closing = clipSentences(buckets.closing.join(' '), 280);
  const { styleMode, styleModeZh } = detectMotifStyleMode(meta, { concept, medium, palette, environment });

  return {
    concept, camera, action, environment, materials, palette, lighting, medium, closing,
    styleMode, styleModeZh,
    digest: [concept, camera, action, environment, lighting, palette, materials, closing].filter(Boolean).join('\n').slice(0, 1800)
      || clipSentences(scrub(rawText), 1200),
  };
}

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function createK2Library({ dir }) {
  let loaded = false;
  let available = false;
  let genres = [];
  let series = [];
  let motifs = [];
  let motifById = new Map();
  let seedById = new Map();
  let characters = [];
  let characterById = new Map();
  let outfits = [];
  let workAliasIndex = new Map();

  function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    const presetsDir = path.join(dir, 'presets');
    if (!fs.existsSync(presetsDir)) return;

    const manifest = readJson(path.join(presetsDir, 'manifest.json'));
    const seedsMotifs = readJson(path.join(presetsDir, 'seeds_motifs.json'))?.seeds || [];
    const seedsExtra = readJson(path.join(presetsDir, 'seeds_extra.json'))?.seeds || [];
    for (const row of [...seedsMotifs, ...seedsExtra]) {
      if (row?.id) seedById.set(row.id, row);
    }

    if (manifest && Array.isArray(manifest.motifs)) {
      genres = Array.isArray(manifest.genres) ? manifest.genres : [];
      series = Array.isArray(manifest.series) ? manifest.series : [];
      motifs = manifest.motifs.map(item => {
        const thumbName = item.thumb ? path.basename(item.thumb) : '';
        const record = {
          id: item.id,
          title: clean(item.title, 120),
          zh: clean(item.zh || item.title_zh || item.title, 120),
          titleZh: clean(item.title_zh, 120),
          branch: clean(item.branch, 40),
          branchZh: clean(item.branch_zh, 40),
          genre: clean(item.genre, 40),
          series: clean(item.series, 40),
          aspect: clean(item.aspect, 20),
          aspectZh: clean(item.aspect_zh, 20),
          ratio: clean(item.ratio, 20),
          shot: clean(item.shot, 40),
          tags: Array.isArray(item.tags) ? item.tags.map(t => clean(t, 40)).filter(Boolean) : [],
          thumb: thumbName,
          character: clean(item.character, 80),
          searchBlob: [item.id, item.title, item.zh, item.title_zh, item.branch_zh, item.genre, item.series, item.shot, ...(item.tags || [])]
            .filter(Boolean).join(' ').toLowerCase(),
        };
        motifById.set(record.id, record);
        return record;
      });
    }

    const animaDir = path.join(presetsDir, 'anima');
    const charData = readJson(path.join(animaDir, 'anima_v4_characters.json'));
    const charOutfits = readJson(path.join(animaDir, 'character_outfits.json'))?.outfits || {};
    const outfitLib = readJson(path.join(animaDir, 'outfit_library.json'))?.outfits || [];

    const workZhByKey = new Map();
    for (const work of Array.isArray(charData?.works) ? charData.works : []) {
      const zh = clean(work.zh, 100);
      const en = clean(work.en, 100);
      const id = clean(work.id, 100);
      for (const k of [id, en, normKey(id), normKey(en)]) if (k) workZhByKey.set(k, zh || en);
      if (zh) workAliasIndex.set(normKey(zh), normKey(en || id));
    }

    const rawChars = Array.isArray(charData?.characters) ? charData.characters : [];
    characters = rawChars.map(row => {
      const tag = clean(row.tag, 120).toLowerCase();
      const englishWork = clean(row.work, 100);
      const workZh = workZhByKey.get(englishWork.toLowerCase()) || workZhByKey.get(normKey(englishWork)) || englishWork;
      const baseEn = clean(String(row.name || tag).replace(/\s*\([^)]*\)\s*$/, '').replaceAll('_', ' '), 100);
      const englishName = titleCase(baseEn);
      const zh = clean(row.zh, 100);
      const { slots, outfits: canonOutfits } = buildCharacterSlots(row, charOutfits[tag]);
      const id = 'k2:' + tag;
      const thumb = clean(row.thumb, 140);
      const record = {
        id,
        source: 'k2-editorial',
        name: zh || englishName,
        englishName,
        japaneseName: '',
        work: workZh,
        englishWork: titleCase(englishWork),
        booruTag: tag,
        trigger: clean(row.trigger, 140),
        pop: Number(row.pop) || 0,
        thumb: thumb ? thumb + '.webp' : '',
        slots,
        outfits: canonOutfits,
        worldHint: workZh ? `${workZh} (${titleCase(englishWork)})` : '',
        _zhKey: normKey(zh),
        _enKey: baseEn.toLowerCase(),
        _workKeys: [normKey(workZh), normKey(englishWork)].filter(Boolean),
        _searchBlob: [zh, baseEn, row.name, tag, row.trigger, workZh, englishWork].filter(Boolean).join(' ').toLowerCase(),
      };
      characterById.set(id, record);
      characterById.set(tag, record);
      return record;
    }).sort((a, b) => b.pop - a.pop);

    outfits = (Array.isArray(outfitLib) ? outfitLib : []).map(item => ({
      id: clean(item.id, 60),
      zh: clean(item.zh, 120),
      cat: clean(item.cat, 40),
      tags: Array.isArray(item.tags) ? item.tags.map(t => clean(t, 100)).filter(Boolean) : [],
      fields: item.fields && typeof item.fields === 'object'
        ? Object.fromEntries(Object.entries(item.fields).map(([k, v]) => [clean(k, 40), clean(String(v || ''), 120)]).filter(([, v]) => v))
        : {},
      note: clean(item.note, 200),
      _searchBlob: [item.id, item.zh, item.cat, item.note, ...(item.tags || [])].filter(Boolean).join(' ').toLowerCase(),
    }));

    available = motifs.length > 0 || characters.length > 0;
  }

  function meta() {
    ensureLoaded();
    return {
      available,
      motifs: motifs.length,
      characters: characters.length,
      outfits: outfits.length,
      genres,
      series,
      attribution: 'Comfyui-K2-Editorial (灵冻不冻 / PolyForm Strict 1.0.0 个人非商业本地使用)',
    };
  }

  function publicMotif(row) {
    return {
      id: row.id,
      title: row.title,
      zh: row.zh,
      branch: row.branch,
      branchZh: row.branchZh,
      genre: row.genre,
      series: row.series,
      aspect: row.aspect,
      aspectZh: row.aspectZh,
      ratio: row.ratio,
      shot: row.shot,
      tags: row.tags,
      hasThumb: Boolean(row.thumb),
    };
  }

  function searchMotifs({ q = '', genre = '', series: seriesFilter = '', aspect = '', limit = 18, offset = 0 } = {}) {
    ensureLoaded();
    const terms = clean(q, 120).toLowerCase().split(/\s+/).filter(Boolean);
    const safeLimit = Math.max(1, Math.min(60, Number(limit) || 18));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const filtered = motifs.filter(row => {
      if (genre && row.genre !== genre) return false;
      if (seriesFilter && row.series !== seriesFilter) return false;
      if (aspect && row.aspect !== aspect) return false;
      if (terms.length && !terms.every(term => row.searchBlob.includes(term))) return false;
      return true;
    });
    return {
      total: filtered.length,
      offset: safeOffset,
      limit: safeLimit,
      items: filtered.slice(safeOffset, safeOffset + safeLimit).map(publicMotif),
    };
  }

  function getMotif(id) {
    ensureLoaded();
    const row = motifById.get(String(id || ''));
    if (!row) return null;
    const seed = seedById.get(row.id);
    return {
      ...publicMotif(row),
      ...buildMotifDigest(row, seed),
    };
  }

  function publicCharacter(row) {
    return {
      id: row.id,
      source: row.source,
      name: row.name,
      englishName: row.englishName,
      japaneseName: row.japaneseName,
      work: row.work,
      englishWork: row.englishWork,
      booruTag: row.booruTag,
      trigger: row.trigger,
      pop: row.pop,
      thumb: row.thumb,
      slots: row.slots,
      outfits: row.outfits,
      worldHint: row.worldHint,
    };
  }

  function searchCharacters({ q = '', work = '', limit = 24, offset = 0 } = {}) {
    ensureLoaded();
    const terms = clean(q, 120).toLowerCase().split(/\s+/).filter(Boolean);
    const workTerm = clean(work, 80).toLowerCase();
    const safeLimit = Math.max(1, Math.min(60, Number(limit) || 24));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const filtered = characters.filter(row => {
      if (workTerm && !row.work.toLowerCase().includes(workTerm) && !row.englishWork.toLowerCase().includes(workTerm)) return false;
      if (terms.length && !terms.every(term => row._searchBlob.includes(term))) return false;
      return true;
    });
    return {
      total: filtered.length,
      offset: safeOffset,
      limit: safeLimit,
      items: filtered.slice(safeOffset, safeOffset + safeLimit).map(publicCharacter),
    };
  }

  function getCharacter(id) {
    ensureLoaded();
    const row = characterById.get(String(id || ''));
    return row ? publicCharacter(row) : null;
  }

  function matchText(text, limit = 4) {
    ensureLoaded();
    const raw = clean(text, 600);
    const key = normKey(raw);
    const lower = raw.toLowerCase();
    if (!key) return [];
    const scored = [];
    for (const row of characters) {
      let score = 0;
      const workHit = row._workKeys.some(wk => wk.length >= 2 && key.includes(wk));
      if (row.booruTag && lower.includes(row.booruTag)) {
        score = 120;
      } else if (row._zhKey && row._zhKey.length >= 2 && key.includes(row._zhKey)) {
        score = 60 + Math.min(24, row._zhKey.length * 6) + (workHit ? 40 : 0);
      } else if (row._zhKey && row._zhKey.length === 1 && workHit && key.includes(row._zhKey)) {
        score = 80;
      } else if (row._enKey && row._enKey.length >= 4) {
        const escaped = row._enKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(lower)) {
          score = 50 + Math.min(20, row._enKey.length * 2) + (workHit ? 40 : 0);
        }
      }
      if (score > 0) scored.push({ row, score: score + Math.log10(row.pop + 10) });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map(({ row }) => publicCharacter(row));
  }

  function searchOutfits({ q = '', cat = '', limit = 30 } = {}) {
    ensureLoaded();
    const terms = clean(q, 100).toLowerCase().split(/\s+/).filter(Boolean);
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));
    const filtered = outfits.filter(row => {
      if (cat && row.cat !== cat) return false;
      if (terms.length && !terms.every(term => row._searchBlob.includes(term))) return false;
      return true;
    });
    return {
      total: filtered.length,
      items: filtered.slice(0, safeLimit).map(({ _searchBlob, ...item }) => item),
    };
  }

  function thumbFile(kind, id) {
    ensureLoaded();
    if (!available) return null;
    if (kind === 'motif') {
      const row = motifById.get(String(id || ''));
      if (!row?.thumb) return null;
      const folder = path.resolve(dir, 'thumbs', 'motifs');
      const file = path.resolve(folder, row.thumb);
      if (!file.startsWith(folder + path.sep) || !fs.existsSync(file)) return null;
      return { file, mime: 'image/webp' };
    }
    if (kind === 'char') {
      const row = characterById.get(String(id || ''));
      const filename = row?.thumb || (typeof id === 'string' && /^[a-z0-9_()-]+\.webp$/i.test(id) ? id : '');
      if (!filename) return null;
      const folder = path.resolve(dir, 'thumbs', 'anima');
      const file = path.resolve(folder, filename);
      if (!file.startsWith(folder + path.sep) || !fs.existsSync(file)) return null;
      return { file, mime: 'image/webp' };
    }
    return null;
  }

  return { meta, searchMotifs, getMotif, searchCharacters, getCharacter, matchText, searchOutfits, thumbFile };
}
