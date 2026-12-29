import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CHAT_IMAGE_BYTES, CHAT_IMAGE_FORMATS, CHAT_IMAGE_TOTAL, chatImageMime } from '../adapters/frozen-vision-1_19/vision-input.mjs';

const qqCdn = new Set(['gchat.qpic.cn', 'c2cpicdw.qpic.cn', 'multimedia.nt.qq.com.cn', 'p.qpic.cn', 'r.photo.store.qq.com']);
const filenamePattern = /^[a-f0-9-]{36}\.(jpeg|png|webp|gif)$/;
const scopedFolder = (account, binding) => `qq-incoming/${account}/${binding}`;

function qqImageUrl(value) {
  const url = URL.parse(value);
  if (!url || !qqCdn.has(url.hostname) || !['https:', 'http:'].includes(url.protocol) || url.port || url.username || url.password) return null;
  url.protocol = 'https:';
  return url;
}

async function downloadUrl(value, fetcher, signal) {
  const url = qqImageUrl(value);
  if (!url) return null;
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > CHAT_IMAGE_BYTES) {
    await response.body?.cancel();
    throw Error('QQ 图片下载失败或文件过大。');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > CHAT_IMAGE_BYTES) throw Error('QQ 图片超过 6 MiB。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

async function readIncomingImage(image, bot, fetcher, signal) {
  const bytes = await downloadUrl(image.url, fetcher, signal).catch(() => null);
  if (bytes && chatImageMime(bytes)) return bytes;
  if (!image.file) throw Error('QQ 消息中没有可用的图片引用。');
  const media = await bot.call('get_image', { file: image.file });
  signal.throwIfAborted();
  const payload = media?.data && typeof media.data === 'object' ? media.data : media;
  if (typeof payload?.base64 === 'string') {
    const clean = payload.base64.replace(/^base64:\/\//i, '');
    if (clean.length > Math.ceil(CHAT_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) throw Error('QQ 图片数据无效。');
    return Buffer.from(clean, 'base64');
  }
  // A file path supplied by an adapter is never opened on the Tavern host.
  return downloadUrl(payload?.url, fetcher, signal);
}

export async function saveQQImages({ data, job, images, bot, signal, fetcher = fetch, report = null }) {
  const files = await Promise.allSettled(images.map(image => readIncomingImage(image, bot, fetcher, signal)));
  const relative = scopedFolder(job.account, job.binding.id);
  const folder = path.join(data, 'user/images', relative);
  const input = [];
  let total = 0;
  const reasons = [];
  for (const [index, file] of files.entries()) {
    if (file.status !== 'fulfilled' || !file.value) { reasons.push({ index, code: 'UNAVAILABLE' }); continue; }
    const bytes = file.value, mime = chatImageMime(bytes);
    if (!mime || bytes.length > CHAT_IMAGE_BYTES || total + bytes.length > CHAT_IMAGE_TOTAL) { reasons.push({ index, code: 'TYPE_OR_SIZE' }); continue; }
    const name = randomUUID() + '.' + mime.split('/')[1];
    try {
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, name), bytes, { flag: 'wx' });
    } catch { reasons.push({ index, code: 'STORAGE_ERROR' }); continue; }
    total += bytes.length;
    input.push({ type: 'image', url: `/user/images/${relative}/${name}`, title: 'QQ 收到的图片', source: 'upload', vision_input: true });
  }
  if (report) { report.reasons = reasons; if (images.length < (job.imageCount || 0)) reasons.push({ code: 'ATTACHMENT_LIMIT', count: job.imageCount - images.length }); }
  return input;
}

export async function readQQHistoryImage(data, account, binding, name) {
  if (!/^[1-9]\d{4,12}$/.test(account) || !/^[a-f0-9]{20}$/.test(binding) || !filenamePattern.test(name)) return null;
  try {
    const image = await readFile(path.join(data, 'user/images', scopedFolder(account, binding), name));
    return { image, mime: CHAT_IMAGE_FORMATS[name.split('.').at(-1)] };
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
