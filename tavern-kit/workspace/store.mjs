import { voiceName } from '../voice/profile.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function mediaKey(channel, url) {
  let decoded;
  try { decoded = decodeURIComponent(url); } catch { decoded = url; }
  return channel + ':' + (process.platform === 'win32' ? decoded.toLowerCase() : decoded);
}

export function validateScope(scope) {
  const parts = JSON.parse(scope);
  const expectedLen = parts?.[0] === 'web' ? 4 : 3;
  if (!Array.isArray(parts) || !['web', 'qq', 'owner'].includes(parts[0]) || parts.length !== expectedLen || parts.some(p => typeof p !== 'string') || scope.length > 1000 || !parts.at(-1)) throw Error('请选择有效的会话。');
  return scope;
}
export function normalizePreset(input) {
  if (!String(input.name || '').trim() || !input.character) throw Error('请填写预设名称并选择角色。');
  if (!['inherit', 'custom', 'deepseek', 'agy'].includes(input.source)) throw Error('预设模型连接无效。');
  if (!['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(input.effort || 'auto')) throw Error('预设思考强度无效。');
  return { id: input.id || randomUUID(), name: String(input.name).trim().slice(0, 80), character: String(input.character).slice(0, 200), source: input.source, model: String(input.model || '').slice(0, 120), effort: String(input.effort || 'auto').slice(0, 16), imageMode: input.imageMode === 'quality' ? 'quality' : 'preview', voiceMode: input.voiceMode === 'quality' ? 'quality' : 'preview', voiceName, voiceSpeed: Math.max(.5, Math.min(2, Number(input.voiceSpeed) || 1)), webSearch: input.webSearch === true, contextK: Math.max(8, Math.min(2048, Number(input.contextK) || 256)) };
}
export class WorkspaceStore {
  constructor(file) {
    this.file = file;
    this.data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { version: 1, memories: {}, presets: [], media: [] };
    this.data.removedMedia ??= {};
    this.mediaById = new Map(this.data.media.map(item => [item.id, item]));
    this.writes = Promise.resolve();
  }
  findMedia(id) {
    const cached = this.mediaById.get(id);
    if (cached) return cached;
    const found = this.data.media.find(item => item.id === id);
    if (found) this.mediaById.set(id, found);
    return found;
  }
  upsertMedia(record) {
    const existing = this.findMedia(record.id);
    if (existing) Object.assign(existing, record);
    else { this.data.media.push(record); this.mediaById.set(record.id, record); }
    return existing || record;
  }
  removeMediaByKey(key) {
    this.data.media = this.data.media.filter(media => {
      if (mediaKey(media.channel, media.url) !== key) return true;
      this.mediaById.delete(media.id);
      return false;
    });
  }
  save(snapshot = this.data) {
    const text = JSON.stringify(snapshot);
    const next = this.writes.catch(() => {}).then(async () => {
      await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
      await fs.promises.writeFile(this.file + '.tmp', text);
      await fs.promises.rename(this.file + '.tmp', this.file);
    });
    this.writes = next; return next;
  }
  memory(scope) { validateScope(scope); return this.data.memories[scope] || { revision: 0, facts: [] }; }
  async setMemory(scope, input) {
    const previous = this.memory(scope);
    if (input.revision !== previous.revision) throw Error('这份记忆已在其他页面修改，请重新载入后保存。');
    if (!Array.isArray(input.facts) || input.facts.length > 40) throw Error('每个会话最多保留 40 条固定记忆。');
    const facts = input.facts.map(f => ({ id: String(f.id || randomUUID()), text: String(f.text || '').trim().slice(0, 2000), source: { index: Number.isInteger(f.source?.index) && f.source.index >= 0 ? f.source.index : null, quote: String(f.source?.quote || '').slice(0, 500) } })).filter(f => f.text);
    if (facts.reduce((n, f) => n + f.text.length, 0) > 12000) throw Error('固定记忆总长度最多 12000 字，请精简后保存。');
    const memory = { revision: previous.revision + 1, updated: Date.now(), facts };
    const nextData = { ...this.data, memories: { ...this.data.memories, [scope]: memory } };
    await this.save(nextData);
    this.data.memories[scope] = memory;
    return memory;
  }
  async preset(input) {
    const item = normalizePreset(input), list = this.data.presets;
    if (list.length >= 40 && !list.some(p => p.id === item.id)) throw Error('最多保存 40 个预设。');
    const nextPresets = [...list.filter(p => p.id !== item.id), item];
    const nextData = { ...this.data, presets: nextPresets };
    await this.save(nextData);
    this.data.presets = nextPresets;
    return item;
  }
  async removePreset(id) {
    const nextPresets = this.data.presets.filter(p => p.id !== id);
    await this.save({ ...this.data, presets: nextPresets });
    this.data.presets = nextPresets;
  }
  isMediaRemoved(channel, url) { return this.data.removedMedia[mediaKey(channel, url)] === true; }
  async addMedia(input) {
    if (!['image', 'audio'].includes(input.type) || !/^\/user\/(images|files)\//.test(input.url) || input.url.includes('..')) throw Error('素材路径无效。');
    const channel = input.channel === 'qq' ? 'qq' : 'web';
    if (this.isMediaRemoved(channel, input.url)) return null;
    const id = channel + ':' + input.url;
    const item = { id, channel, url: input.url, type: input.type, source: 'generated', title: String(input.title || '').slice(0, 3000), created: Number(input.created) || Date.now(), origin: input.origin, recipe: input.recipe || null, messageIndex: Number.isInteger(input.messageIndex) ? input.messageIndex : null };
    const existing = this.findMedia(id);
    const nextMedia = existing
      ? this.data.media.map(row => row.id === id ? { ...row, ...item } : row)
      : [...this.data.media, item];
    await this.save({ ...this.data, media: nextMedia });
    const stored = this.upsertMedia(item);
    return stored;
  }
}
