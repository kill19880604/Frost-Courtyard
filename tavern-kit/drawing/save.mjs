import { mkdir, writeFile, link, stat, readFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolveTavernPaths } from '../config/paths.mjs';
import path from 'node:path';
import { DRAWING_ENGINES, pngSize } from './workflow.mjs';

// Publish complete bytes without replacing another process' different artifact.
// TEMP and final live in one filesystem. Existing identical bytes make recovery idempotent.
async function writePng(file, bytes) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, bytes, { flag:'wx', flush:true });
    try { await link(temporary,file); return true; }
    catch (err) {
      if (err.code!=='EEXIST') throw err;
      const st=await stat(file);
      if (!st.isFile() || st.size!==bytes.length || !(await readFile(file)).equals(bytes)) throw Error('相同绘图编号已有不同内容，未覆盖原件。');
      return false;
    }
  } finally { await unlink(temporary).catch(()=>{}); }
}
export async function saveDrawingImage({ root, source, id, png, origin, recipe, addMedia, resolvedPaths = null }) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw Error('绘图任务编号无效。');
  const size = pngSize(png);
  if (recipe.hiresFix) {
    const scale = Number(recipe.hiresScale) || 1.35;
    const expW = Math.round(recipe.width * scale), expH = Math.round(recipe.height * scale);
    if (Math.abs(size.width - expW) > 32 || Math.abs(size.height - expH) > 32) {
      throw Error('待保存精修图的尺寸与预期放大倍率不符。');
    }
  } else if (size.width !== recipe.width || size.height !== recipe.height) {
    throw Error('待保存图片的尺寸与生成参数不符。');
  }
  const filename = 'drawing-' + id + '.png';
  const mediaUrl = '/user/images/' + filename;
  const localOutput = { filename, subfolder: 'Drawing' };
  const parameters = { ...recipe, comfyOutput: localOutput };
  const target = path.join((resolvedPaths||resolveTavernPaths({root})).drawingOutputDir, localOutput.subfolder, filename);
  const attachment = path.join(source, 'user', 'images', filename);
  const family = DRAWING_ENGINES[recipe.engine]?.family;
  const title = family === 'moss' ? 'MossYume 配图' : family === 'anima-3.8b' ? 'Anima 3.8B 配图' : family === 'krea2' ? 'Krea 2 配图' : 'Anima 配图';

  let wroteTarget = false, wroteAttachment = false;
  try {
    wroteTarget = await writePng(target, png);
    wroteAttachment = await writePng(attachment, png);
    const linked = await addMedia({
      channel: 'web', type: 'image', url: mediaUrl, title,
      origin: origin?.chatId ? origin : { name: '绘图' }, recipe: parameters, created: Date.now(),
    });
    if (linked === null) throw Error('该素材已被明确移除，不能自动恢复或重复认领。');
  } catch (error) {
    if (wroteAttachment) await unlink(attachment).catch(() => {});
    if (wroteTarget) await unlink(target).catch(() => {});
    throw error;
  }
  return { ...size, mediaUrl, recipe: parameters, comfyOutput: localOutput, file: 'Drawing/' + filename, saved: true };
}
