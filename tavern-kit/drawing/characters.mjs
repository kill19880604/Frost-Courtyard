import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const CHARACTER_ARCHIVE_SLOTS = Object.freeze(['identity', 'hairEyes', 'upper', 'lower', 'legsShoes', 'accessories']);
const SLOT_KEYS = CHARACTER_ARCHIVE_SLOTS;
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

function duplicate(records,raw) {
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
const sorted=records=>[...records].sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0));
export function matchCharacterArchive(records,text,{fullText=false}={}){
 const key=fullText?clean(text,12000).toLowerCase().replace(/[\s_\p{P}]/gu,''):normKey(text);
 if(!key)return[];
 return sorted(records).filter(item=>{
  const names=[item.name,item.englishName,item.japaneseName].map(normKey).filter(n=>n.length>=2);
  const works=[item.work,item.englishWork].map(normKey).filter(Boolean);
  if(names.some(n=>key.includes(n)))return true;
  const shortName=normKey(item.name);return shortName.length===1&&works.some(w=>key.includes(w))&&key.includes(shortName);
 }).slice(0,4);
}
const archiveError=(status,message)=>Object.assign(Error(message),{status,statusCode:status,code:'native-drawing-archive'});
function managedArchive(storage,maxRecords){
 if(typeof storage.read!=='function'||typeof storage.mutate!=='function')throw Error('Bad managed character archive storage.');
 const view=typeof storage.view==='function'?storage.view:v=>v;
 const list=()=>sorted(storage.read().document.characters).map(view);
 return Object.freeze({
  read(){const data=storage.read();return {revision:data.revision,characters:sorted(data.document.characters).map(view)};},
  list,matchText:text=>matchCharacterArchive(list(),text,{fullText:true}),get corruptBackup(){return null;},
  // Legacy HTTP write operations are not accepted on the managed origin.
  upsert(){throw archiveError(409,'受管角色档案必须带本次原位版本并明确新建或编辑。');},remove(){throw archiveError(409,'受管角色档案必须明确确认与原位版本。');},
  saveExplicit(mode,raw,expected){return storage.mutate(expected,doc=>{
   if(!['create','edit'].includes(mode))throw archiveError(400,'请明确新建或编辑角色档案。');
   const records=doc.characters,existing=mode==='edit'?records.find(item=>item.id===raw.id):null;
   if(mode==='edit'&&!existing)throw archiveError(409,'需编辑的角色档案已不存在，请重新读取。');
   if(mode==='create'&&records.length>=maxRecords)throw archiveError(409,'自建角色档案已达上限。');
   const mergedInput=existing?{...existing,...raw,slots:{...existing.slots,...raw.slots}}:raw;
   if(!clean(mergedInput.name,80)&&!clean(mergedInput.englishName,100))throw archiveError(400,'角色档案至少需要中文名或英文名。');
   const collision=duplicate(records.filter(item=>item.id!==existing?.id),mergedInput);
   if(collision)throw archiveError(409,'已有同名／同作品或相同标签角色档案，请选择原档编辑，不会隐式覆盖。');
   const normalized=normalizeEntry(mergedInput,existing);
   if(Object.hasOwn(raw,'englishName'))normalized.englishName=clean(raw.englishName,100);
   const next=existing?{...existing,...normalized,slots:{...existing.slots,...normalized.slots},...(!Object.hasOwn(raw,'sources')?{sources:existing.sources??[]}: {})}:normalized;
   doc.characters=[next,...records.filter(item=>item.id!==next.id)];return view(next);
  });},
  deleteExplicit(id,expected){return storage.mutate(expected,doc=>{
   const removed=doc.characters.find(item=>item.id===id);if(!removed)throw archiveError(409,'该角色档案已不存在，请重新读取。');
   doc.characters=doc.characters.filter(item=>item.id!==id);return {removed:1,record:removed};
  });},
  restoreExplicit(record,expected){return storage.mutate(expected,doc=>{
   if(doc.characters.length>=maxRecords||duplicate(doc.characters,record))throw archiveError(409,'原角色档案与现在档案冲突或已达上限，未覆盖任何条目。');
   doc.characters=[record,...doc.characters];return view(record);
  });},
 });
}

export function createCharacterArchive({ file, maxRecords = 300, managedStorage = null }) {
  if(managedStorage)return managedArchive(managedStorage,maxRecords);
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

  function list() {
    return sorted(records);
  }

  function upsert(raw) {
    const existing = duplicate(records,raw);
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
    return matchCharacterArchive(records,text);
  }

  return { list, upsert, remove, matchText, get corruptBackup() { return corruptBackup; } };
}
