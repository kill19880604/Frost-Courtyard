import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const SLOT_KEYS = ['identity', 'hairEyes', 'upper', 'lower', 'legsShoes', 'accessories'];
const clean = (value, max = 400) => typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, max) : '';
const normKey = value => clean(value, 120).toLowerCase().replace(/[\s_\p{P}]/gu, '');

function normalizeEntry(raw, existing) {
  const name = clean(raw?.name, 80);
  const englishName = clean(raw?.englishName, 100);
  if (!name && !englishName) throw Error('角色档案至少需要中文名或英文名。');
  const slotsInput = raw?.slots && typeof raw.slots === 'object' ? raw.slots : {};
  const slots = Object.fromEntries(SLOT_KEYS.map(key => [key, clean(slotsInput[key] ?? existing?.slots?.[key] ?? '', 420)]));
  const sources = Array.isArray(raw?.sources)
    ? raw.sources.slice(0, 6).flatMap(row => {
      try {
        const url = new URL(row?.url);
        if (url.protocol !== 'https:' || url.username || url.password) return [];
        return [{ title: clean(row.title || url.hostname, 140), url: url.href }];
      } catch { return []; }
    })
    : (existing?.sources || []);
  return {
    id: existing?.id || (typeof raw?.id === 'string' && /^[a-z0-9-]{8,64}$/i.test(raw.id) ? raw.id : randomUUID()),
    name: name || englishName,
    englishName: englishName || existing?.englishName || '',
    japaneseName: clean(raw?.japaneseName ?? existing?.japaneseName ?? '', 100),
    work: clean(raw?.work ?? existing?.work ?? '', 100),
    englishWork: clean(raw?.englishWork ?? existing?.englishWork ?? '', 100),
    booruTag: clean(raw?.booruTag ?? existing?.booruTag ?? '', 100).toLowerCase(),
    slots,
    worldHint: clean(raw?.worldHint ?? existing?.worldHint ?? '', 360),
    sources,
    updatedAt: Date.now(),
  };
}

export function createCharacterArchive({ file, maxRecords = 300 }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let records = [];
  let corruptBackup = null;
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!parsed || !Array.isArray(parsed.characters)) throw Error('档案格式无效。');
      records = parsed.characters;
    } catch {
      const backup = `${file}.corrupt-${Date.now()}.bak`;
      try { fs.copyFileSync(file, backup); corruptBackup = backup; } catch {}
      records = [];
    }
  }

  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify({ version: 1, characters: records }, null, 2));
    fs.renameSync(file + '.tmp', file);
  }

  function findDuplicate(raw) {
    if (raw?.id) {
      const byId = records.find(item => item.id === raw.id);
      if (byId) return byId;
    }
    const tag = clean(raw?.booruTag, 100).toLowerCase();
    if (tag) {
      const byTag = records.find(item => item.booruTag && item.booruTag === tag);
      if (byTag) return byTag;
    }
    const nameKey = normKey(raw?.englishName || raw?.name);
    const workKey = normKey(raw?.englishWork || raw?.work);
    if (!nameKey) return null;
    return records.find(item => {
      const itemNames = [normKey(item.name), normKey(item.englishName), normKey(item.japaneseName)].filter(Boolean);
      if (!itemNames.includes(nameKey)) return false;
      const itemWorks = [normKey(item.work), normKey(item.englishWork)].filter(Boolean);
      return !workKey || !itemWorks.length || itemWorks.includes(workKey);
    }) || null;
  }

  function list() {
    return [...records].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function upsert(raw) {
    const existing = findDuplicate(raw);
    if (!existing && records.length >= maxRecords) {
      throw Error(`自定义角色档案已达上限（${maxRecords} 位），请先删除不常用的自定义角色后再新增。`);
    }
    const next = normalizeEntry(raw, existing);
    records = [next, ...records.filter(item => item.id !== next.id)];
    persist();
    return next;
  }

  function remove(id) {
    const before = records.length;
    records = records.filter(item => item.id !== id);
    if (records.length !== before) persist();
    return { removed: before - records.length };
  }

  function matchText(text) {
    const key = normKey(text);
    if (!key) return [];
    return list().filter(item => {
      const names = [item.name, item.englishName, item.japaneseName].map(normKey).filter(n => n.length >= 2);
      const works = [item.work, item.englishWork].map(normKey).filter(Boolean);
      if (names.some(n => key.includes(n))) return true;
      const shortName = normKey(item.name);
      if (shortName.length === 1 && works.some(w => key.includes(w)) && key.includes(shortName)) return true;
      return false;
    }).slice(0, 4);
  }

  return { list, upsert, remove, matchText, get corruptBackup() { return corruptBackup; } };
}
