import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { recallFacts } from './bm25.mjs';

const MAX_DOC_BYTES = 2 * 1024 * 1024;
const ALLOWED_EXT = /\.(?:txt|md|markdown)$/i;

export function chunkText(content, { maxChunkChars = 420 } = {}) {
  const normalized = String(content || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  const paragraphs = normalized.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const chunks = [];
  let buffer = '';
  for (const para of paragraphs) {
    if (para.length > maxChunkChars) {
      if (buffer) { chunks.push(buffer); buffer = ''; }
      for (let i = 0; i < para.length; i += maxChunkChars) {
        chunks.push(para.slice(i, i + maxChunkChars));
      }
      continue;
    }
    if (buffer && buffer.length + para.length + 2 > maxChunkChars) {
      chunks.push(buffer);
      buffer = para;
    } else {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks.map((text, chunkIndex) => ({ chunkIndex, text }));
}

export function createLocalDocsStore({ file }) {
  let state = { version: 1, collections: [], documents: [] };
  if (file && fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        state = {
          version: 1,
          collections: Array.isArray(parsed.collections) ? parsed.collections : [],
          documents: Array.isArray(parsed.documents) ? parsed.documents : [],
        };
      }
    } catch {}
  }

  let seq = 0;
  function saveSync() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${++seq}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch (err) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  function listCollections() {
    return state.collections.map(col => ({
      ...col,
      documents: state.documents
        .filter(d => d.collectionId === col.id)
        .map(({ id, collectionId, filename, updatedAt, chunks }) => ({
          id,
          collectionId,
          filename,
          updatedAt,
          chunkCount: Array.isArray(chunks) ? chunks.length : 0,
        })),
    }));
  }

  function upsertCollection({ id, name, allowedCharacters = [] } = {}) {
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) throw Error('请填写资料集合名称。');
    const cleanChars = [...new Set((Array.isArray(allowedCharacters) ? allowedCharacters : []).map(c => String(c || '').trim().slice(0, 200)).filter(Boolean))];
    const nowTs = Date.now();
    const existing = id ? state.collections.find(c => c.id === id) : null;
    if (existing) {
      existing.name = cleanName;
      existing.allowedCharacters = cleanChars;
      existing.allowQQ = false; // Default strictly closed to QQ (F7).
      existing.updatedAt = nowTs;
      saveSync();
      return existing;
    }
    const created = {
      id: id || 'col-' + randomUUID().slice(0, 8),
      name: cleanName,
      allowedCharacters: cleanChars,
      allowQQ: false,
      createdAt: nowTs,
      updatedAt: nowTs,
    };
    state.collections.push(created);
    saveSync();
    return created;
  }

  function removeCollection(id) {
    const idx = state.collections.findIndex(c => c.id === id);
    if (idx < 0) throw Error('找不到该资料集合。');
    state.collections.splice(idx, 1);
    state.documents = state.documents.filter(d => d.collectionId !== id);
    saveSync();
    return { ok: true };
  }

  function upsertDocument({ id, collectionId, filename, content } = {}) {
    const col = state.collections.find(c => c.id === collectionId);
    if (!col) throw Error('请先选择有效的资料集合。');
    const safeName = path.basename(String(filename || '').trim()).slice(0, 140);
    if (!safeName || !ALLOWED_EXT.test(safeName)) {
      throw Error('首版本地资料仅支持 .txt 或 .md 文本文件。');
    }
    const text = String(content ?? '');
    if (Buffer.byteLength(text, 'utf8') > MAX_DOC_BYTES) {
      throw Error('单个资料文件大小不能超过 2 MB。');
    }
    const chunks = chunkText(text);
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 16);
    const nowTs = Date.now();
    const existing = id ? state.documents.find(d => d.id === id && d.collectionId === collectionId) : null;
    if (existing) {
      existing.filename = safeName;
      existing.content = text;
      existing.chunks = chunks;
      existing.hash = hash;
      existing.updatedAt = nowTs;
      saveSync();
      return { id: existing.id, collectionId, filename: existing.filename, chunkCount: chunks.length, updatedAt: nowTs };
    }
    const doc = {
      id: 'doc-' + randomUUID().slice(0, 8),
      collectionId,
      filename: safeName,
      content: text,
      chunks,
      hash,
      updatedAt: nowTs,
    };
    state.documents.push(doc);
    saveSync();
    return { id: doc.id, collectionId, filename: doc.filename, chunkCount: chunks.length, updatedAt: nowTs };
  }

  function removeDocument(id) {
    const idx = state.documents.findIndex(d => d.id === id);
    if (idx < 0) throw Error('找不到该本地资料文件。');
    const [removed] = state.documents.splice(idx, 1);
    saveSync();
    return { ok: true, removed: { id: removed.id, collectionId: removed.collectionId, filename: removed.filename, content: removed.content } };
  }

  function getDocument(id) {
    const doc = state.documents.find(d => d.id === id);
    if (!doc) throw Error('找不到该资料原文。');
    return { id: doc.id, collectionId: doc.collectionId, filename: doc.filename, content: doc.content, updatedAt: doc.updatedAt };
  }

  function query({ collectionId, characterId = '', channel = 'web', q = '', limit = 5 } = {}) {
    const col = state.collections.find(c => c.id === collectionId);
    if (!col) throw Error('找不到指定的资料集合。');
    if (channel === 'qq' && col.allowQQ !== true) {
      return { collectionId, query: q, hits: [], blockedReason: '本地资料集合默认不向 QQ 会话开放。' };
    }
    if (Array.isArray(col.allowedCharacters) && col.allowedCharacters.length > 0) {
      if (!characterId || !col.allowedCharacters.includes(characterId)) {
        return { collectionId, query: q, hits: [], blockedReason: '当前角色未获准读取此资料集合。' };
      }
    }
    const cleanQ = String(q || '').trim();
    if (!cleanQ) return { collectionId, query: '', hits: [] };

    const docs = state.documents.filter(d => d.collectionId === collectionId);
    const pool = [];
    for (const doc of docs) {
      for (const ch of doc.chunks || []) {
        pool.push({
          id: `${doc.id}#${ch.chunkIndex}`,
          docId: doc.id,
          filename: doc.filename,
          chunkIndex: ch.chunkIndex,
          text: ch.text,
        });
      }
    }
    const hits = recallFacts(pool, cleanQ, { limit: Math.max(1, Math.min(12, Number(limit) || 5)) }).map(hit => ({
      docId: hit.docId,
      filename: hit.filename,
      chunkIndex: hit.chunkIndex,
      snippet: hit.text,
      score: hit.score,
    }));
    return { collectionId, collectionName: col.name, query: cleanQ, hits };
  }

  return {
    listCollections,
    upsertCollection,
    removeCollection,
    upsertDocument,
    removeDocument,
    getDocument,
    query,
  };
}
