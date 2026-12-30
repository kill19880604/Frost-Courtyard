import { voiceName } from '../voice/profile.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {isNativeBridgeStorageBinding} from './native-bridge-storage.mjs';

export function mediaKey(channel, url) {
  let decoded;
  try { decoded = decodeURIComponent(url); } catch { decoded = url; }
  return channel + ':' + (process.platform === 'win32' ? decoded.toLowerCase() : decoded);
}

export function validateScope(scope) {
  const parts = JSON.parse(scope);
  const expectedLen = parts?.[0] === 'web' ? 4 : 3;
  if (!Array.isArray(parts) || !['web', 'qq', 'owner', 'character'].includes(parts[0]) || parts.length !== expectedLen || parts.some(p => typeof p !== 'string') || scope.length > 1000 || !parts.at(-1)) throw Error('请选择有效的会话。');
  return scope;
}

export function normalizePreset(input) {
  if (!String(input.name || '').trim() || !input.character) throw Error('请填写预设名称并选择角色。');
  if (!['inherit', 'custom', 'deepseek', 'agy', 'work'].includes(input.source)) throw Error('预设模型连接无效。');
  if (!['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(input.effort || 'auto')) throw Error('预设思考强度无效。');
  const overrides = input.overrides && typeof input.overrides === 'object'
    ? Object.fromEntries(Object.entries(input.overrides).filter(([k, v]) => typeof k === 'string' && typeof v === 'boolean'))
    : undefined;
  return {
    id: input.id || randomUUID(),
    name: String(input.name).trim().slice(0, 80),
    character: String(input.character).slice(0, 200),
    source: input.source,
    model: String(input.model || '').slice(0, 120),
    effort: String(input.effort || 'auto').slice(0, 16),
    imageMode: input.imageMode === 'off' ? 'off' : input.imageMode === 'quality' ? 'quality' : 'preview',
    voiceMode: input.voiceMode === 'off' ? 'off' : input.voiceMode === 'quality' ? 'quality' : 'preview',
    voiceName,
    voiceSpeed: Math.max(.5, Math.min(2, Number(input.voiceSpeed) || 1)),
    webSearch: input.webSearch === true,
    contextK: Math.max(8, Math.min(2048, Number(input.contextK) || 256)),
    ...(input.isCharacterDefault === true ? { isCharacterDefault: true } : {}),
    ...(input.voiceProfileId ? { voiceProfileId: String(input.voiceProfileId).slice(0, 80) } : {}),
    ...(input.drawingEngine ? { drawingEngine: String(input.drawingEngine).slice(0, 48) } : {}),
    ...(input.drawingMotif ? { drawingMotif: String(input.drawingMotif).slice(0, 80) } : {}),
    ...(overrides ? { overrides } : {}),
  };
}

export class WorkspaceStore {
  constructor(file, {nativeBinding} = {}) {
    this.file = file;
    if(nativeBinding!==undefined&&!isNativeBridgeStorageBinding(nativeBinding))throw Error('Invalid native Bridge storage binding.');
    Object.defineProperty(this,'nativeBinding',{value:nativeBinding,enumerable:false});
    const initial=nativeBinding?.observe('workspace',file);
    this.data = (nativeBinding?initial!=='missing':fs.existsSync(file)) ? JSON.parse(nativeBinding?nativeBinding.read('workspace',file,initial):fs.readFileSync(file,'utf8')) : { version: 1, memories: {}, presets: [], media: [] };
    if(nativeBinding&&nativeBinding.observe('workspace',file)!==initial)throw Object.assign(Error('Bridge 原位记忆文件在初始化时变化。'),{status:403,code:'native-memory-docs'});
    this._nativeStorageStamp=initial;
    this.data.memories ??= {};
    this.data.memoryHistory ??= {};
    this.data.presets ??= [];
    this.data.media ??= [];
    this.data.removedMedia ??= {};
    this.mediaById = new Map();
    this._rebuildMediaIndex();
    this.writes = Promise.resolve();
    this._txSeq = 0;
  }

  _rebuildMediaIndex() {
    this.mediaById = new Map();
    for (const item of this.data.media) {
      if (item?.id) this.mediaById.set(item.id, item);
    }
  }

  assertNativeFile() {
    if(!this.nativeBinding||this.nativeBinding.observe('workspace',this.file)!==this._nativeStorageStamp)throw Object.assign(Error('Bridge 原位记忆文件身份已变化，请重新启动核对。'),{status:403,statusCode:403,code:'native-memory-docs'});
    return true;
  }

  findMedia(id) {
    if (this.mediaById.size !== this.data.media.length) this._rebuildMediaIndex();
    return this.mediaById.get(id);
  }

  upsertMedia(record) {
    const existing = this.findMedia(record.id);
    if (existing) Object.assign(existing, record);
    else {
      this.data.media.push(record);
      this.mediaById.set(record.id, record);
    }
    return existing || record;
  }

  removeMediaByKey(key) {
    this.data.media = this.data.media.filter(media => {
      if (mediaKey(media.channel, media.url) !== key) return true;
      this.mediaById.delete(media.id);
      return false;
    });
  }

  async _writeAtomic(snapshot, assertCurrent) {
    if(this.nativeBinding){const scopeGuard=assertCurrent;assertCurrent=()=>{this.assertNativeFile();scopeGuard?.();};}
    const text = JSON.stringify(snapshot);
    const dir = path.dirname(this.file);
    // A guarded native write already requires a canonical ordinary Bridge
    // directory. Do not create a replacement or follow a changed parent.
    let ownedDir=null;const sameDirectory=()=>{try{const s=fs.lstatSync(dir,{bigint:true});return !!ownedDir&&s.isDirectory()&&!s.isSymbolicLink()&&s.dev===ownedDir.dev&&s.ino===ownedDir.ino&&fs.realpathSync.native(dir)===ownedDir.real;}catch{return false;}};
    if(assertCurrent){assertCurrent();const s=fs.lstatSync(dir,{bigint:true});ownedDir={dev:s.dev,ino:s.ino,real:fs.realpathSync.native(dir)};}
    else await fs.promises.mkdir(dir, { recursive: true });
    const tmpFile = `${this.file}.${process.pid}.${++this._txSeq}.tmp`;
    let ownedTemp=null;const isOwnedTemp=()=>{const s=fs.lstatSync(tmpFile,{throwIfNoEntry:false,bigint:true});return !!ownedTemp&&s?.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.dev===ownedTemp.dev&&s.ino===ownedTemp.ino;};
    try {
      if(assertCurrent){assertCurrent();if(!sameDirectory())throw Error('本机记忆数据目录已变化。');const fd=fs.openSync(tmpFile,'wx');try{ownedTemp=fs.fstatSync(fd,{bigint:true});fs.writeFileSync(fd,text,'utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
      else await fs.promises.writeFile(tmpFile, text, 'utf8');
      for (let attempt = 0; ; attempt++) {
        try {
          // Owned native scopes must still belong to the selected account and
          // binding at publication, not merely before the serialized queue.
          // No in-process account switch can interleave guard + atomic rename.
          if (assertCurrent) { assertCurrent(); if(!sameDirectory()||!isOwnedTemp())throw Error('本机记忆数据目录已变化。');fs.renameSync(tmpFile, this.file);if(this.nativeBinding)this._nativeStorageStamp=this.nativeBinding.observe('workspace',this.file); }
          else await fs.promises.rename(tmpFile, this.file);
          return;
        } catch (err) {
          if (attempt < 3 && (err?.code === 'EPERM' || err?.code === 'EBUSY')) {
            await new Promise(resolve => setTimeout(resolve, 15 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      if(!assertCurrent)await fs.promises.unlink(tmpFile).catch(() => {});
      else if(sameDirectory()){try{if(isOwnedTemp())fs.unlinkSync(tmpFile);}catch{/* preserve uncertain staged data */}}
      throw err;
    }
  }

  /**
   * Serialized transactional commit:
   * reads latest committed state -> validates & stages changes -> atomically writes to disk
   * -> swaps in-memory state and index -> resolves result.
   * On failure (validation or disk error), previous valid state remains intact and queue continues.
   */
  commit(mutator) {
    const next = this.writes.catch(() => {}).then(async () => {
      if (this.mediaById.size !== this.data.media.length) this._rebuildMediaIndex();
      const current = this.data;
      const outcome = await mutator(current, this.mediaById);
      if (!outcome || outcome.skip) return outcome?.result;
      const nextData = outcome.nextData ?? current;
      await this._writeAtomic(nextData, outcome.assertCurrent);
      this.data = nextData;
      if (outcome.nextMediaById) {
        this.mediaById = outcome.nextMediaById;
      } else if (nextData.media !== current.media || this.mediaById.size !== nextData.media.length) {
        this._rebuildMediaIndex();
      }
      return outcome.result;
    });
    this.writes = next;
    return next;
  }

  save(snapshot = undefined) {
    return this.commit(current => ({
      nextData: snapshot === undefined ? current : snapshot,
    }));
  }

  memory(scope) {
    validateScope(scope);
    const saved = this.data.memories[scope];
    if (!saved) return { revision: 0, facts: [] };
    return {
      ...saved,
      facts: (saved.facts || []).map(f => ({
        id: String(f.id || ''),
        text: String(f.text || ''),
        locked: f.locked === true,
        ...(f.updatedAt ? { updatedAt: Number(f.updatedAt) } : {}),
        ...(f.speaker ? { speaker: f.speaker } : {}),
        source: f.source && typeof f.source === 'object'
          ? { index: Number.isInteger(f.source.index) && f.source.index >= 0 ? f.source.index : null, quote: String(f.source.quote || '') }
          : { index: null, quote: '' },
      })),
    };
  }

  memoryHistory(scope) {
    validateScope(scope);
    return [...(this.data.memoryHistory?.[scope] || [])].reverse();
  }

  listMemoryScopes() {
    return Object.entries(this.data.memories || {}).map(([scope, entry]) => {
      let parts = [];
      try { parts = JSON.parse(scope); } catch {}
      const facts = Array.isArray(entry?.facts) ? entry.facts : [];
      return {
        scope,
        kind: parts[0] || 'unknown',
        parts,
        revision: Number(entry?.revision) || 0,
        updated: Number(entry?.updated) || 0,
        count: facts.length,
        lockedCount: facts.filter(f => f?.locked === true).length,
      };
    });
  }

  async setMemory(scope, input, { assertScope } = {}) {
    validateScope(scope);
    if (!Array.isArray(input?.facts) || input.facts.length > 40) {
      throw Error('每个会话最多保留 40 条固定记忆。');
    }
    const nowTs = Date.now();
    const isAutoWrite = input?.writeMode === 'auto';
    const normalizeFact = f => ({
      id: String(f.id || randomUUID()),
      text: String(f.text || '').trim().slice(0, 2000),
      locked: f.locked === true,
      updatedAt: Number(f.updatedAt) || nowTs,
      ...(f.speaker && typeof f.speaker === 'object' && (f.speaker.id || f.speaker.name)
        ? { speaker: { id: String(f.speaker.id || '').slice(0, 64), name: String(f.speaker.name || '').slice(0, 64) } }
        : {}),
      source: {
        index: Number.isInteger(f.source?.index) && f.source.index >= 0 ? f.source.index : null,
        quote: String(f.source?.quote || '').slice(0, 500),
      },
    });
    const incomingFacts = input.facts.map(normalizeFact).filter(f => f.text);
    return this.commit(current => {
      assertScope?.();
      const previous = current.memories[scope] || { revision: 0, facts: [] };
      if (input.revision !== previous.revision) {
        throw Error('这份记忆已在其他页面修改，请重新载入后保存。');
      }
      let finalFacts = incomingFacts;
      if (isAutoWrite) {
        // Locked facts MUST survive automated compaction / memory extraction intact (F1).
        const prevLocked = (previous.facts || []).filter(f => f?.locked === true);
        const lockedById = new Map(prevLocked.map(f => [f.id, f]));
        const merged = [];
        const seen = new Set();
        for (const f of prevLocked) {
          merged.push({ ...f, locked: true });
          seen.add(f.id);
        }
        for (const f of incomingFacts) {
          if (seen.has(f.id) || lockedById.has(f.id)) continue;
          if (merged.length >= 40) break;
          merged.push(f);
          seen.add(f.id);
        }
        finalFacts = merged;
      }
      if (finalFacts.reduce((n, f) => n + f.text.length, 0) > 12000) {
        throw Error('固定记忆总长度最多 12000 字，请精简后保存。');
      }
      const historyMap = { ...(current.memoryHistory || {}) };
      if (previous.revision > 0) {
        const list = [...(historyMap[scope] || [])];
        list.push({
          revision: previous.revision,
          updated: previous.updated || nowTs,
          facts: previous.facts || [],
        });
        historyMap[scope] = list.slice(-15);
      }
      const memory = { revision: previous.revision + 1, updated: nowTs, facts: finalFacts };
      const nextData = {
        ...current,
        memories: { ...current.memories, [scope]: memory },
        memoryHistory: historyMap,
      };
      return { nextData, result: memory, assertCurrent: assertScope };
    });
  }

  async restoreMemoryVersion(scope, targetRevision, expectedRevision, { assertScope } = {}) {
    validateScope(scope);
    const targetRev = Number(targetRevision);
    return this.commit(current => {
      assertScope?.();
      const previous = current.memories[scope] || { revision: 0, facts: [] };
      if (expectedRevision !== undefined && expectedRevision !== previous.revision) {
        throw Error('这份记忆已在其他页面修改，请重新载入后再恢复历史版本。');
      }
      const versions = current.memoryHistory?.[scope] || [];
      const found = versions.find(v => Number(v.revision) === targetRev);
      if (!found) throw Error('找不到指定的历史记忆版本。');
      const nowTs = Date.now();
      const nextHistory = [...versions];
      if (previous.revision > 0) {
        nextHistory.push({ revision: previous.revision, updated: previous.updated || nowTs, facts: previous.facts || [] });
      }
      const memory = {
        revision: previous.revision + 1,
        updated: nowTs,
        restoredFrom: found.revision,
        facts: (found.facts || []).map(f => ({ ...f })),
      };
      return {
        nextData: {
          ...current,
          memories: { ...current.memories, [scope]: memory },
          memoryHistory: { ...(current.memoryHistory || {}), [scope]: nextHistory.slice(-15) },
        },
        result: memory,
        assertCurrent: assertScope,
      };
    });
  }

  async setMediaTags(id, tags) {
    const cleanTags = [...new Set(
      (Array.isArray(tags) ? tags : String(tags || '').split(/[,，\n]/))
        .map(t => String(t || '').trim().slice(0, 32))
        .filter(Boolean)
    )].slice(0, 12);
    return this.commit((current, currentIndex) => {
      const existing = currentIndex.get(id);
      if (!existing) throw Error('找不到该素材记录。');
      const updated = { ...existing, tags: cleanTags };
      const nextMedia = current.media.map(row => row.id === id ? updated : row);
      const nextIndex = new Map(currentIndex);
      nextIndex.set(id, updated);
      return {
        nextData: { ...current, media: nextMedia },
        nextMediaById: nextIndex,
        result: updated,
      };
    });
  }

  async preset(input) {
    const item = normalizePreset(input);
    return this.commit(current => {
      const list = current.presets;
      if (list.length >= 40 && !list.some(p => p.id === item.id)) {
        throw Error('最多保存 40 个预设。');
      }
      const nextPresets = [...list.filter(p => p.id !== item.id), item];
      return {
        nextData: { ...current, presets: nextPresets },
        result: item,
      };
    });
  }

  removePreset(id) {
    return this.commit(current => {
      const nextPresets = current.presets.filter(p => p.id !== id);
      return { nextData: { ...current, presets: nextPresets } };
    });
  }

  isMediaRemoved(channel, url) {
    return this.data.removedMedia[mediaKey(channel, url)] === true;
  }

  async addMedia(input) {
    if (!['image', 'audio'].includes(input?.type) || !/^\/user\/(images|files)\//.test(input?.url || '') || String(input.url).includes('..')) {
      throw Error('素材路径无效。');
    }
    const channel = input.channel === 'qq' ? 'qq' : 'web';
    const id = channel + ':' + input.url;
    const key = mediaKey(channel, input.url);
    const item = {
      id,
      channel,
      url: input.url,
      type: input.type,
      source: 'generated',
      title: String(input.title || '').slice(0, 3000),
      created: Number(input.created) || Date.now(),
      origin: input.origin,
      recipe: input.recipe || null,
      messageIndex: Number.isInteger(input.messageIndex) ? input.messageIndex : null,
    };
    return this.commit((current, currentIndex) => {
      if (current.removedMedia[key] === true) return { skip: true, result: null };
      const existing = currentIndex.get(id);
      const nextMedia = current.media.slice();
      const nextIndex = new Map(currentIndex);
      let stored;
      if (existing) {
        stored = { ...existing, ...item };
        const pos = nextMedia.indexOf(existing);
        if (pos !== -1) nextMedia[pos] = stored;
        else nextMedia.push(stored);
      } else {
        stored = item;
        nextMedia.push(stored);
      }
      nextIndex.set(id, stored);
      return {
        nextData: { ...current, media: nextMedia },
        nextMediaById: nextIndex,
        result: stored,
      };
    });
  }

  removeMediaByIds(ids) {
    const idSet = new Set(ids);
    if (!idSet.size) return Promise.resolve();
    return this.commit((current, currentIndex) => {
      let changed = false;
      const nextMedia = [];
      const nextIndex = new Map(currentIndex);
      for (const row of current.media) {
        if (idSet.has(row.id)) {
          nextIndex.delete(row.id);
          changed = true;
        } else {
          nextMedia.push(row);
        }
      }
      if (!changed) return { skip: true };
      return {
        nextData: { ...current, media: nextMedia },
        nextMediaById: nextIndex,
      };
    });
  }

  setRemovalIntent(key, intent) {
    return this.commit(current => ({
      nextData: {
        ...current,
        removedMedia: { ...current.removedMedia, [key]: intent },
      },
    }));
  }

  clearRemovalIntent(key) {
    return this.commit(current => {
      if (!(key in current.removedMedia)) return { skip: true };
      const nextRemoved = { ...current.removedMedia };
      delete nextRemoved[key];
      return { nextData: { ...current, removedMedia: nextRemoved } };
    });
  }

  completeRemoval(key) {
    return this.commit((current, currentIndex) => {
      const nextRemoved = { ...current.removedMedia, [key]: true };
      const nextMedia = [];
      const nextIndex = new Map(currentIndex);
      for (const row of current.media) {
        if (mediaKey(row.channel, row.url) === key) {
          nextIndex.delete(row.id);
        } else {
          nextMedia.push(row);
        }
      }
      return {
        nextData: { ...current, removedMedia: nextRemoved, media: nextMedia },
        nextMediaById: nextIndex,
      };
    });
  }
}
