import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { imageSize } from 'image-size';
import path from 'node:path';
import { CHAT_IMAGE_BYTES, chatImageMime } from '../adapters/frozen-vision-1_19/vision-input.mjs';
import { createReferenceSources, referenceAsset } from './reference-sources.mjs';
import { referenceId } from './workflow.mjs';

const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const previewBytes = 32 * 1024 * 1024;
const batchLimit = 6;
export const DRAWING_REFERENCE_DIR = path.join('tavern-kit', 'data', 'drawing-references');
export const referenceBodyLimit = Math.ceil(CHAT_IMAGE_BYTES * 4 / 3) + 4096;

function imageInfo(bytes) {
  const mime = chatImageMime(bytes.subarray(0, 12));
  if (!extensions[mime] || bytes.length > CHAT_IMAGE_BYTES) throw Error('参考图须为 PNG、JPEG 或 WebP，单张最多 6 MiB。');
  const { width, height } = imageSize(bytes);
  if (!width || !height || Math.min(width, height) < 32 || width * height > 32000000 || Math.max(width, height) / Math.min(width, height) > 24) {
    throw Error('图片尺寸不适合做参考。请裁取角色、衣装或设定部分再试。');
  }
  return { bytes, mime, width, height };
}

function decodeImage(data) {
  const match = typeof data === 'string' && /^data:image\/(?:png|jpeg|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(data);
  if (!match || match[1].length > referenceBodyLimit || match[1].length % 4) throw Error('参考图文件格式有误。');
  return imageInfo(Buffer.from(match[1], 'base64'));
}

export function createReferenceLibrary({ root, search, directory = path.join(root, DRAWING_REFERENCE_DIR), fetcher = fetch, strictPublic = false, nativeStore = null, sources = createReferenceSources({ search, fetcher, strictPublic }) }) {
  const candidates = new Map(), previews = new Map(), recentlyUsed = new Map();
  let cachedSize = 0, browserTail = Promise.resolve();
  function markUsed(id) { recentlyUsed.set(id, Date.now() + 3600000); }
  const lookup = key => {
    const row = candidates.get(key);
    if (!row || row.expires < Date.now()) throw Error('这批参考结果已过期，请重新搜索。');
    return row;
  };
  function removePreview(key) {
    const image = previews.get(key);
    if (image) { cachedSize -= image.bytes.length; previews.delete(key); }
  }
  function remember(key, image) {
    removePreview(key);
    while (cachedSize + image.bytes.length > previewBytes) removePreview(previews.keys().next().value);
    previews.set(key, image);
    cachedSize += image.bytes.length;
  }
  const mediaUrls = row => [...new Set([...(row.variants || []), row.preview, row.file]
    .map(url => referenceAsset(row.site, url)).filter(Boolean))];

  async function fetchImage(url, row, signal) {
    const options = { redirect: 'manual', ...(strictPublic && { credentials: 'omit' }), signal, headers: { Accept: 'image/png,image/jpeg,image/webp', Referer: row.url } };
    let response = await fetcher(url, options);
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location')) {
      const target = referenceAsset(row.site, new URL(response.headers.get('location'), url).href);
      await response.body?.cancel();
      if (!target) throw Error('图片重定向到未识别的来源。');
      response = await fetcher(target, options);
    }
    if (!response.ok || Number(response.headers.get('content-length')) > CHAT_IMAGE_BYTES) {
      await response.body?.cancel();
      throw Error(response.ok ? '图片超过 6 MiB。' : '图片站点返回 HTTP ' + response.status);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > CHAT_IMAGE_BYTES) throw Error('图片超过 6 MiB。');
      chunks.push(chunk);
    }
    return { ...imageInfo(Buffer.concat(chunks)), via: '公开图片', assetUrl: url };
  }
  async function readPublic(row, signal) {
    const urls = mediaUrls(row).slice(0, 2);
    if (!urls.length) throw Error('这张图的来源地址无效。');
    let lastError;
    for (const url of urls) {
      try { return await fetchImage(url, row, AbortSignal.any([signal, AbortSignal.timeout(5500)])); }
      catch (error) { signal.throwIfAborted(); lastError = error; }
    }
    throw lastError;
  }

  function readChrome(row, signal) {
    const next = browserTail.then(async () => {
      signal.throwIfAborted();
      const choices = mediaUrls(row);
      const smaller = row.site === 'danbooru' && choices.find(url => new URL(url).pathname.startsWith('/360x360/'));
      const urls = [...new Set([...choices.slice(0, 2), smaller, choices.at(-1)])].filter(Boolean);
      if (!urls.length) throw Error('这张图的来源地址无效。');
      let lastError;
      for (const url of urls) {
        try {
          const response = await search.chrome.search('读取参考图', AbortSignal.any([signal, AbortSignal.timeout(4300)]),
            { url, referenceSite: row.site, asset: true });
          return { ...decodeImage(response.image), via: 'Chrome', assetUrl: url };
        } catch (error) {
          signal.throwIfAborted();
          lastError = !signal.aborted && /取消/.test(error.message) ? Error('Chrome 读图超时。') : error;
          if (/需要允许 Chrome|Chrome 搜索尚未连接/.test(error.message)) break;
        }
      }
      throw lastError;
    });
    browserTail = next.catch(() => {});
    return next;
  }

  async function preview(key, signal, useChrome = true) {
    if (strictPublic) useChrome = false;
    const row = lookup(key), prior = previews.get(key);
    if (prior && (useChrome || prior.via !== 'Chrome')) return prior;
    let image;
    try { image = await readPublic(row, signal); }
    catch (error) {
      if (!useChrome || !search.chrome?.connected) throw error;
      image = await readChrome(row, signal);
    }
    remember(key, image);
    return image;
  }

  async function verifyGroup({ results, ...group }, signal, allowChrome) {
    const publicTime = AbortSignal.any([signal, AbortSignal.timeout(11500)]);
    let issue = '';
    const images = new Map(), missed = [];
    for (let offset = 0; offset < results.length && images.size < batchLimit && !publicTime.aborted; offset += 5) {
      const rows = results.slice(offset, offset + 5);
      const batch = await Promise.allSettled(rows.map(row => readPublic(row, publicTime)));
      signal.throwIfAborted();
      for (const [i, result] of batch.entries()) {
        if (result.status === 'fulfilled') images.set(rows[i], result.value);
        else { missed.push(rows[i]); issue ||= result.reason.message; }
      }
    }
    if (images.size < batchLimit && allowChrome && search.chrome?.connected && search.chrome.access?.[group.site]) {
      const browserTime = AbortSignal.any([signal, AbortSignal.timeout(22000)]);
      for (const row of missed.slice(0, 5)) {
        if (images.size >= batchLimit || browserTime.aborted) break;
        try { images.set(row, await readChrome(row, browserTime)); }
        catch (error) {
          signal.throwIfAborted();
          issue = error.message;
          if (/需要允许 Chrome|Chrome 搜索尚未连接/.test(issue)) break;
        }
      }
      if (browserTime.aborted) issue = 'Chrome 读图超时。';
    } else if (publicTime.aborted) issue = '公开图片读取超时。';
    const usable = results.filter(row => images.has(row)).slice(0, batchLimit).map(row => {
      const image = images.get(row);
      const key = randomUUID();
      candidates.set(key, { ...row, variants: [image.assetUrl, ...mediaUrls(row)], expires: Date.now() + 30 * 60000 });
      remember(key, image);
      return { key, title: row.title, artist: row.artist, site: row.site, url: row.url, tags: row.tags,
        width: image.width, height: image.height, via: image.via, thumbnailOnly: row.thumbnailOnly === true };
    });
    return {
      ...group, results: usable, found: results.length,
      issue: group.issue || (results.length && !usable.length ? '找到作品，图片未能读取。' + issue : ''),
    };
  }

  async function find(input, signal) {
    const groups = await sources.find(input, signal);
    const verified = await Promise.all(groups.map(group => verifyGroup(group, signal, !strictPublic && input.chrome !== false)));
    for (const [key, row] of candidates) if (row.expires < Date.now()) { candidates.delete(key); removePreview(key); }
    while (candidates.size > 240) {
      const key = candidates.keys().next().value;
      candidates.delete(key); removePreview(key);
    }
    return verified;
  }
  async function cache({ bytes, mime, width, height }, { title, site, url }) {
    const id = createHash('sha256').update(bytes).digest('hex') + '.' + extensions[mime];
    if (nativeStore) {
      await nativeStore.write(id, bytes);
      markUsed(id);
      return { id, width, height, title, site, url };
    }
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, id), temporary = file + '.' + randomUUID() + '.tmp';
    try {
      await access(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      try { await writeFile(temporary, bytes); await rename(temporary, file); }
      finally { await unlink(temporary).catch(() => {}); }
    }
    markUsed(id);
    return { id, width, height, title, site, url };
  }
  async function local({ data, title }) {
    return cache(decodeImage(data), { title: String(title || '本地参考图').slice(0, 180), site: 'local' });
  }
  async function select(key, signal, useChrome = true, expectedSha256) {
    const row = lookup(key);
    const image = await preview(key, signal, useChrome);
    signal.throwIfAborted();
    if (expectedSha256 !== undefined && createHash('sha256').update(image.bytes).digest('hex') !== expectedSha256)
      throw Object.assign(Error('参考图已变化，请重新预览再选择。'),{status:409});
    return cache(image, row);
  }
  async function verify(ids) {
    for (const id of ids) {
      if (!referenceId(id)) throw Error('参考图编号无效。');
      if (nativeStore) { await nativeStore.read(id); continue; }
      try { await access(path.join(directory, id)); }
      catch { throw Error('有参考图已移除，请重新添加。'); }
    }
  }
  async function file(id) {
    if (nativeStore) {
      if (!referenceId(id)) throw Error('参考图编号无效。');
      const value = imageInfo(await nativeStore.read(id));
      markUsed(id);
      return value;
    }
    await verify([id]);
    const bytes = await readFile(path.join(directory, id));
    markUsed(id);
    return { bytes, mime: chatImageMime(bytes.subarray(0, 12)) };
  }
  function activeIds() {
    for (const [id, expiration] of recentlyUsed) if (expiration < Date.now()) recentlyUsed.delete(id);
    return recentlyUsed.keys();
  }
  return { find, local, select, verify, file, activeIds, preview };
}
