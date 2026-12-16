import { access, mkdir, writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { DRAWING_ENGINES, pngSize } from './workflow.mjs';

const fileExists = file => access(file).then(() => true, () => false);

async function writePng(file, bytes) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp';
  try { await writeFile(temporary, bytes); await rename(temporary, file); }
  finally { await unlink(temporary).catch(() => {}); }
}

export async function saveDrawingImage({ root, source, id, png, origin, recipe, addMedia }) {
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
  const target = path.join(root, 'ComfyUI_windows_portable', 'ComfyUI', 'output', localOutput.subfolder, filename);
  const attachment = path.join(source, 'user', 'images', filename);
  const family = DRAWING_ENGINES[recipe.engine]?.family;
  const title = family === 'moss' ? 'MossYume 配图' : family === 'anima-3.8b' ? 'Anima 3.8B 配图' : family === 'krea2' ? 'Krea 2 配图' : 'Anima 配图';

  const hadTarget = await fileExists(target);
  const hadAttachment = await fileExists(attachment);
  let wroteTarget = false, wroteAttachment = false;
  try {
    await writePng(target, png);
    wroteTarget = true;
    await writePng(attachment, png);
    wroteAttachment = true;
    await addMedia({
      channel: 'web', type: 'image', url: mediaUrl, title,
      origin: origin?.chatId ? origin : { name: '绘图' }, recipe: parameters, created: Date.now(),
    });
  } catch (error) {
    if (wroteAttachment && !hadAttachment) await unlink(attachment).catch(() => {});
    if (wroteTarget && !hadTarget) await unlink(target).catch(() => {});
    throw error;
  }
  return { ...size, mediaUrl, recipe: parameters, comfyOutput: localOutput, file: 'Drawing/' + filename, saved: true };
}
