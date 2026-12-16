import { voiceName } from '../voice/profile.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { mediaKey, WorkspaceStore } from './store.mjs';
import { OWNER_MEMORY_SCOPE, recallFacts } from './bm25.mjs';

function mediaFile(directory, url) {
  const match = /^\/user\/(images|files)\/(.+)$/.exec(decodeURIComponent(url));
  if (!match || match[2].split('/').some(part => !part || /[\\:\x00-\x1f]|[. ]$/.test(part))) throw Error('素材路径无效。');
  const folder = path.resolve(directory, 'user', match[1]), file = path.resolve(folder, match[2]);
  if (!file.startsWith(folder + path.sep) || !/\.(png|jpe?g|webp|wav|mp3|ogg|flac|m4a)$/i.test(file)) throw Error('素材路径无效。');
  return { folder, file };
}

function isInside(folder, file) {
  const relative = path.relative(folder, file);
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export function createWorkspaceService({
  root, json, publish, assertMediaIdle = () => {}, storeFile = path.join(root, 'tavern-kit/data/workspace.json'),
  webData = path.join(root, 'SillyTavern/data/default-user'), qqData = path.join(root, 'tavern-kit/qq/runtime/default-user'),
}) {
  const store = new WorkspaceStore(storeFile);
  const scanned = new Map(); let indexing, indexed = false;
  const groupsByChat = new Map();
  const removals = new Map();
  const directoryFor = channel => channel === 'qq' ? qqData : webData;
  const removedKeys = () => Object.keys(store.data.removedMedia).filter(key => store.data.removedMedia[key] === true);
  async function scanDirectory(directory, channel, group = false) {
    if (!fs.existsSync(directory)) return false;
    let changed = false;
    for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { if (await scanDirectory(file, channel, group)) changed = true; continue; }
      if (!entry.name.endsWith('.jsonl')) continue;
      const stat = await fs.promises.stat(file), version = stat.mtimeMs + ':' + stat.size;
      if (scanned.get(file) === version) continue;
      const chatId = entry.name.slice(0, -6), folder = path.basename(directory);
      const owner = group ? groupsByChat.get(chatId) : null;
      const origin = { chatId, avatar: group ? null : folder.replace(/\.png$/, '') + '.png', groupId: owner?.id ?? null, name: owner?.name || folder, ...(group && !owner ? { unavailable: true } : {}) };
      if (channel === 'qq') {
        const match = /^QQ-(\d+)-([a-f0-9]+)$/.exec(chatId);
        if (!match) continue;
        origin.account = match[1]; origin.bindingId = match[2];
      }
      const reader = createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
      let index = -2;
      for await (const line of reader) {
        index++;
        let message; try { message = JSON.parse(line); } catch { continue; }
        if (message.name && !message.is_user) origin.name = message.name;
        const extra = message.extra || {};
        const legacy = [...(Array.isArray(extra.image_swipes) ? extra.image_swipes : []), extra.image].filter(Boolean).map(url => ({ type: 'image', url, source: message.is_user ? 'upload' : 'generated' }));
        const media = [...(Array.isArray(extra.media) ? extra.media : []), ...legacy];
        for (const item of media) {
          if (item.vision_input || !['image', 'audio'].includes(item.type) || !/^\/user\/(images|files)\//.test(item.url || '') || store.isMediaRemoved(channel, item.url)) continue;
          const id = channel + ':' + item.url;
          const record = { id, channel, type: item.type, url: item.url, title: item.title || extra.title || message.mes || '', origin: { ...origin }, messageIndex: index, created: Date.parse(message.send_date) || stat.mtimeMs, recipe: extra.cw_recipe || null };
          const current = store.findMedia(id);
          record.recipe ??= current?.recipe || null;
          record.source = item.source || current?.source || (message.is_user ? 'upload' : 'generated');
          store.upsertMedia(record);
          changed = true;
        }
      }
      scanned.set(file, version);
    }
    return changed;
  }
  async function indexMedia() {
    if (indexing) return indexing;
    indexing = (async () => {
      const directory = path.join(webData, 'groups'); groupsByChat.clear();
      if (fs.existsSync(directory)) for (const name of await fs.promises.readdir(directory)) if (name.endsWith('.json')) {
        const group = JSON.parse(await fs.promises.readFile(path.join(directory, name), 'utf8'));
        for (const chat of new Set([group.chat_id, ...(group.chats || [])])) if (chat) groupsByChat.set(String(chat), { id: group.id, name: group.name });
      }
      let dirty = false;
      for (const [directory, channel, group] of [
        [path.join(webData, 'chats'), 'web', false],
        [path.join(webData, 'group chats'), 'web', true],
        [path.join(qqData, 'chats'), 'qq', false],
      ]) if (await scanDirectory(directory, channel, group)) dirty = true;
      if (dirty || !indexed) await store.save();
      indexed = true;
    })().finally(() => { indexing = undefined; });
    return indexing;
  }

  async function finishRemoval(key, item) {
    try {
      assertMediaIdle(item);
      const directory = directoryFor(item.channel), { file, folder } = mediaFile(directory, item.url);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat) {
        const realDirectory = fs.realpathSync(directory), realFolder = fs.realpathSync(folder);
        if (!stat.isFile() || !isInside(realDirectory, realFolder) || !isInside(realFolder, fs.realpathSync(file))) throw Error('素材路径无效。');
        fs.unlinkSync(file);
      }
    } catch (error) {
      delete store.data.removedMedia[key];
      await store.save();
      if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw Error('素材文件正在使用或无权删除，请关闭播放器后重试。');
      throw error;
    }
    store.data.removedMedia[key] = true;
    store.removeMediaByKey(key);
    // If the final save is interrupted, the intent on disk retries the same unlink on startup.
    await store.save();
    publish('media', { keys: [key] });
    return { key };
  }

  const ready = Promise.allSettled(Object.entries(store.data.removedMedia).filter(([, item]) => item !== true)
    .map(([key, item]) => Promise.resolve().then(() => finishRemoval(key, item))));

  async function removeMedia(id) {
    const match = /^(web|qq):(\/user\/(?:images|files)\/.+)$/.exec(id);
    if (!match) throw Error('素材记录无效。');
    const key = mediaKey(match[1], match[2]);
    if (removals.has(key)) return removals.get(key);
    const removal = (async () => {
      await ready;
      if (store.data.removedMedia[key] === true) {
        // A retry can finish a save even when the file has already been removed.
        await store.save();
        publish('media', { keys: [key] });
        return { key };
      }
      const find = () => store.findMedia(id) || store.data.media.find(item => mediaKey(item.channel, item.url) === key);
      const indexedItem = find();
      if (!indexedItem || (indexedItem.channel === 'web' && !indexedItem.source)) await indexMedia();
      const item = find();
      if (!item || item.origin?.diagnostic || (item.source && item.source !== 'generated')) throw Error('没有找到可删除的生成素材。');
      mediaFile(directoryFor(item.channel), item.url);
      assertMediaIdle(item);
      const intent = { channel: item.channel, url: item.url };
      store.data.removedMedia[key] = intent;
      try { await store.save(); }
      catch (error) { delete store.data.removedMedia[key]; await store.save(); throw error; }
      return finishRemoval(key, intent);
    })().finally(() => removals.delete(key));
    removals.set(key, removal);
    return removal;
  }

  return {
    store, ready, removedKeys,
    visibleHistory(messages) {
      return messages.map(message => message.output ? { ...message, output: message.output.filter(item => !store.isMediaRemoved('qq', item.url)) } : message);
    },
    async registerHistory(binding, account, messages, start) {
      let changed = false;
      for (const [offset, message] of messages.entries()) for (const media of message.output || []) {
        if (!['image', 'audio'].includes(media.type) || !/^\/user\/(images|files)\//.test(media.url || '') || store.isMediaRemoved('qq', media.url)) continue;
        const id = 'qq:' + media.url; if (store.findMedia(id)) continue;
        store.upsertMedia({ id, channel: 'qq', type: media.type, url: media.url, title: media.title || '', created: Date.parse(message.time) || Date.now(), origin: { name: binding.label, account, bindingId: binding.id, avatar: binding.id + '.png', chatId: 'QQ-' + account + '-' + binding.id }, recipe: null, messageIndex: start + offset }); changed = true;
      }
      if (changed) await store.save();
    },
    async media(req, res, url) {
      const id = url.searchParams.get('id'), item = store.findMedia(id);
      const match = /^(web|qq):(.+)$/.exec(id);
      if (match && store.isMediaRemoved(match[1], match[2])) { res.writeHead(404); res.end('素材已删除。'); return; }
      if (!item) throw Error('素材记录不存在。');
      const { file } = mediaFile(directoryFor(item.channel), item.url);
      let stat; try { stat = await fs.promises.stat(file); } catch { res.writeHead(404); res.end('素材文件已不存在。'); return; }
      const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg' };
      const headers = { 'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' };
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      const start = range ? Number(range[1]) : 0, end = range && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      if (start > end || start >= stat.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size }); res.end(); return; }
      if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + stat.size;
      headers['Content-Length'] = end - start + 1; res.writeHead(range ? 206 : 200, headers);
      const stream = fs.createReadStream(file, { start, end }); stream.on('error', () => res.destroy()); res.on('close', () => stream.destroy()); stream.pipe(res);
    },
    async handle(req, res, url, body) {
      const route = url.pathname;
      if (route === '/api/library/delete' && req.method === 'POST') { json(res, 200, await removeMedia(body.id)); return true; }
      if (route === '/api/memory' && req.method === 'GET') { json(res, 200, store.memory(url.searchParams.get('scope'))); return true; }
      if (route === '/api/memory' && req.method === 'POST') { const memory = await store.setMemory(body.scope, body); publish('memory', { scope: body.scope, revision: memory.revision }); json(res, 200, memory); return true; }
      if (route === '/api/memory/owner' && req.method === 'GET') { json(res, 200, { scope: OWNER_MEMORY_SCOPE, ...store.memory(OWNER_MEMORY_SCOPE) }); return true; }
      if (route === '/api/memory/owner' && req.method === 'POST') {
        const memory = await store.setMemory(OWNER_MEMORY_SCOPE, body);
        publish('memory', { scope: OWNER_MEMORY_SCOPE, revision: memory.revision });
        json(res, 200, { scope: OWNER_MEMORY_SCOPE, ...memory });
        return true;
      }
      if (route === '/api/memory/recall' && req.method === 'GET') {
        const scope = url.searchParams.get('scope') || OWNER_MEMORY_SCOPE;
        const query = url.searchParams.get('q') || '';
        const limit = Number(url.searchParams.get('limit')) || 8;
        const includeOwner = url.searchParams.get('includeOwner') === '1' && scope !== OWNER_MEMORY_SCOPE;
        const primary = store.memory(scope).facts.map(f => ({ ...f, scope }));
        const combined = includeOwner
          ? [...primary, ...store.memory(OWNER_MEMORY_SCOPE).facts.map(f => ({ ...f, scope: OWNER_MEMORY_SCOPE }))]
          : primary;
        const items = recallFacts(combined, query, { limit });
        json(res, 200, { scope, query, total: combined.length, items });
        return true;
      }
      if (route === '/api/presets' && req.method === 'GET') { json(res, 200, { presets: store.data.presets, voiceName }); return true; }
      if (route === '/api/presets' && req.method === 'POST') { json(res, 200, await store.preset(body)); return true; }
      if (route === '/api/presets/delete' && req.method === 'POST') { await store.removePreset(body.id); json(res, 200, { ok: true }); return true; }
      if (route === '/api/library' && req.method === 'GET') {
        if (!indexed || url.searchParams.get('refresh') === '1') await indexMedia();
        const query = (url.searchParams.get('q') || '').toLocaleLowerCase(), type = url.searchParams.get('type'), channel = url.searchParams.get('channel');
        const from = Date.parse((url.searchParams.get('from') || '') + 'T00:00:00') || 0;
        const to = Date.parse((url.searchParams.get('to') || '') + 'T23:59:59.999') || Infinity;
        const items = store.data.media.filter(m => !m.origin?.diagnostic && m.created >= from && m.created <= to && (!type || m.type === type) && (!channel || m.channel === channel) && (!query || [m.title, m.origin?.name, m.origin?.chatId].join(' ').toLocaleLowerCase().includes(query))).sort((a, b) => b.created - a.created);
        const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
        json(res, 200, { items: items.slice(offset, offset + 40), total: items.length, next: offset + 40 < items.length ? offset + 40 : null }); return true;
      }
      if (route === '/api/library' && req.method === 'POST') { json(res, 200, await store.addMedia(body)); return true; }
      return false;
    },
  };
}
