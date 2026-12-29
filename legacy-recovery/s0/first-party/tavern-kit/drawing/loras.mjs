import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const GENERIC_TAGS = new Set([
  '1girl', '1boy', 'solo', 'looking at viewer', 'highres', 'absurdres', 'masterpiece', 'best quality',
  'simple background', 'white background', 'upper body', 'full body', 'portrait', 'smile', 'blush',
  'open mouth', 'closed mouth', 'standing', 'sitting', 'outdoors', 'indoors', 'safe', 'sensitive', 'nsfw',
]);

const PREVIEW_EXTS = ['.webp', '.png', '.jpg', '.jpeg', '.preview.webp', '.preview.png', '.preview.jpg'];
const MIME_BY_EXT = { '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
const clean = (value, max = 240) => typeof value === 'string'
  ? value.normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, max)
  : '';

export function readSafetensorsHeader(filePath, { verifyData = false } = {}) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const fileSize = fs.fstatSync(fd).size;
    if (fileSize < 10) return null;
    const lenBuf = Buffer.alloc(8);
    if (fs.readSync(fd, lenBuf, 0, 8, 0) < 8) return null;
    const headerLen = Number(lenBuf.readBigUInt64LE(0));
    if (!Number.isFinite(headerLen) || headerLen <= 2 || headerLen > 4 * 1024 * 1024 || 8 + headerLen > fileSize) return null;
    const jsonBuf = Buffer.alloc(headerLen);
    const bytesRead = fs.readSync(fd, jsonBuf, 0, headerLen, 8);
    if (bytesRead < headerLen) return null;
    const parsed = JSON.parse(jsonBuf.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const metadata = parsed.__metadata__ && typeof parsed.__metadata__ === 'object' ? parsed.__metadata__ : {};
    const allKeys = Object.keys(parsed).filter(k => k !== '__metadata__');
    if (verifyData) {
      if (!allKeys.length) return null;
      const dataBytes = fileSize - 8 - headerLen;
      let maxEnd = 0;
      for (const k of allKeys) {
        const entry = parsed[k];
        const offsets = entry?.data_offsets;
        if (!Array.isArray(offsets) || offsets.length !== 2) return null;
        const [start, end] = offsets;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > dataBytes) return null;
        if (end > maxEnd) maxEnd = end;
      }
      if (maxEnd === 0) return null;
    }
    const keys = allKeys.slice(0, 60);
    return { metadata, keys };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

function readSidecarMeta(filePath) {
  const stem = filePath.slice(0, -'.safetensors'.length);
  for (const suffix of ['.civitai.info', '.json']) {
    const candidate = stem + suffix;
    if (!fs.existsSync(candidate)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      const triggers = [];
      if (Array.isArray(data.trainedWords)) triggers.push(...data.trainedWords);
      if (Array.isArray(data.triggerWords)) triggers.push(...data.triggerWords);
      if (typeof data.trigger === 'string') triggers.push(data.trigger);
      if (typeof data.activation_text === 'string') triggers.push(data.activation_text);
      return {
        baseModel: clean(data.baseModel || data.base_model || '', 80),
        triggers: triggers.map(t => clean(t, 120)).filter(Boolean),
        note: clean(data.description || data.notes || '', 240),
      };
    } catch {}
  }
  return null;
}

const KREA2_OFFICIAL_LORA_TRIGGERS = {
  krea2_darkbrush: 'monochrome ink wash style',
  krea2_dotmatrix: 'monochrome stippling style',
  krea2_kidsdrawing: 'naive expressive sketch style',
  krea2_neondrip: 'textured abstract style',
  krea2_rainywindow: 'rainy window style',
  krea2_retroanime: 'purple retro anime style',
  krea2_softwatercolor: 'art deco watercolor style',
  krea2_sunsetblur: 'ethereal motion blur style',
  krea2_vintagetarot: 'vintage tarot style',
};

function detectFamily(relativeName, header, sidecar) {
  const rel = relativeName.replaceAll('\\', '/').toLowerCase();
  const metaBlob = [
    rel,
    sidecar?.baseModel || '',
    header?.metadata?.ss_base_model_version || '',
    header?.metadata?.ss_sd_model_name || '',
    header?.metadata?.['modelspec.architecture'] || '',
    header?.metadata?.['modelspec.title'] || '',
  ].join(' ').toLowerCase();
  const keyBlob = (header?.keys || []).join(' ').toLowerCase();

  if (rel.startsWith('krea2/') || /\bkrea[_ -]?2\b/.test(metaBlob)) return 'krea2';
  if (rel.startsWith('moss/') || /\bmoss[_ -]?image\b|\bmossyume\b/.test(metaBlob)) return 'moss';
  if (rel.startsWith('anima/') || /\banima\b|\bcosmos\b/.test(metaBlob)) return 'anima';
  if (/layerwise_blocks|txtfusion|\.qknorm\.|single_stream_dit/.test(keyBlob)) return 'krea2';
  if (/shared_block_modulation|ffn_up_gate|text_embedder/.test(keyBlob)) return 'moss';
  if (/net\.blocks\.\d+\.cross_attn|adaln_modulation_cross/.test(keyBlob)) return 'anima';
  return 'unknown';
}

function extractTriggerWords(header, sidecar, relativeName = '') {
  const candidates = [];
  const stem = path.basename(String(relativeName || ''), '.safetensors').toLowerCase();
  if (Object.hasOwn(KREA2_OFFICIAL_LORA_TRIGGERS, stem)) {
    candidates.push(KREA2_OFFICIAL_LORA_TRIGGERS[stem]);
  }
  if (sidecar?.triggers?.length) candidates.push(...sidecar.triggers);
  const specTrigger = clean(header?.metadata?.['modelspec.trigger_phrase'] || '', 160);
  if (specTrigger) candidates.push(specTrigger);

  const freqRaw = header?.metadata?.ss_tag_frequency;
  if (typeof freqRaw === 'string' && freqRaw.startsWith('{')) {
    try {
      const freq = JSON.parse(freqRaw);
      const totals = new Map();
      for (const bucket of Object.values(freq)) {
        if (!bucket || typeof bucket !== 'object') continue;
        for (const [tag, count] of Object.entries(bucket)) {
          const norm = clean(tag, 80).toLowerCase();
          if (!norm || GENERIC_TAGS.has(norm)) continue;
          totals.set(norm, (totals.get(norm) || 0) + (Number(count) || 0));
        }
      }
      const top = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([tag]) => tag);
      candidates.push(...top);
    } catch {}
  }
  return [...new Set(candidates.filter(Boolean))].slice(0, 4).join(', ');
}

function findPreviewFile(filePath) {
  const stem = filePath.slice(0, -'.safetensors'.length);
  for (const ext of PREVIEW_EXTS) {
    const candidate = stem + ext;
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

function normalizeModelScopeUrl(rawUrl) {
  let parsed;
  try { parsed = new URL(String(rawUrl || '').trim()); }
  catch { throw Error('请输入有效的魔搭（modelscope.cn）HTTPS 下载链接。'); }
  if (parsed.protocol !== 'https:' || !/^(?:www\.)?modelscope\.cn$/i.test(parsed.hostname) || parsed.username || parsed.password) {
    throw Error('仅允许从国内直连源 modelscope.cn 导入 LoRA，避免消耗代理流量。');
  }
  // Support both /models/<owner>/<repo>/resolve/master/<file>.safetensors and /file/view/master?fileName=<file>.safetensors
  let downloadUrl = parsed.href;
  let filePath = '';
  const resolveMatch = /^\/models\/([^/]+\/[^/]+)\/resolve\/([^/]+)\/(.+\.safetensors)$/i.exec(parsed.pathname);
  if (resolveMatch) {
    filePath = decodeURIComponent(resolveMatch[3]);
  } else {
    const viewMatch = /^\/models\/([^/]+\/[^/]+)\/file\/view\/([^/]+)/i.exec(parsed.pathname);
    const fileParam = parsed.searchParams.get('fileName') || '';
    if (viewMatch && /\.safetensors$/i.test(fileParam)) {
      filePath = fileParam;
      downloadUrl = `https://modelscope.cn/models/${viewMatch[1]}/resolve/${viewMatch[2]}/${fileParam.split('/').map(encodeURIComponent).join('/')}`;
    } else {
      throw Error('请粘贴魔搭仓库里 .safetensors 文件的直链（/resolve/master/... 或 /file/view/...）。');
    }
  }
  const filename = path.basename(filePath).replace(/[^a-zA-Z0-9._\u4e00-\u9fa5 -]/g, '_');
  if (!filename.toLowerCase().endsWith('.safetensors') || filename.startsWith('.')) {
    throw Error('LoRA 文件名无效。');
  }
  return { downloadUrl, filename };
}

export function createLoraCatalog({ root, storeFile }) {
  const loraRoot = path.join(root, 'ComfyUI_windows_portable', 'ComfyUI', 'models', 'loras');
  const dbFile = storeFile || path.join(root, 'tavern-kit', 'data', 'drawing-loras.json');
  const headerCache = new Map();

  let store = { version: 1, overrides: {}, chatBindings: {} };
  if (fs.existsSync(dbFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
      store = {
        version: 1,
        overrides: parsed?.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
        chatBindings: parsed?.chatBindings && typeof parsed.chatBindings === 'object' ? parsed.chatBindings : {},
      };
    } catch {}
  }

  function persist() {
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    fs.writeFileSync(dbFile + '.tmp', JSON.stringify(store, null, 2));
    fs.renameSync(dbFile + '.tmp', dbFile);
  }

  function ensureFolders() {
    for (const sub of ['moss', 'anima', 'krea2']) {
      fs.mkdirSync(path.join(loraRoot, sub), { recursive: true });
    }
  }

  function walkLoras(dir, prefix = '', out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) walkLoras(full, rel, out);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.safetensors')) {
        out.push({ full, rel });
      }
    }
    return out;
  }

  function inspectFile(full, rel) {
    const stat = fs.statSync(full);
    const cacheKey = `${rel}|${stat.mtimeMs}|${stat.size}`;
    let parsed = headerCache.get(cacheKey);
    if (!parsed) {
      const header = readSafetensorsHeader(full);
      const sidecar = readSidecarMeta(full);
      parsed = {
        detectedFamily: detectFamily(rel, header, sidecar),
        autoTrigger: extractTriggerWords(header, sidecar, rel),
        previewPath: findPreviewFile(full),
        sizeMB: Number((stat.size / (1024 * 1024)).toFixed(1)),
      };
      if (headerCache.size > 300) headerCache.clear();
      headerCache.set(cacheKey, parsed);
    }
    const comfyName = rel.replaceAll('/', path.sep);
    const override = store.overrides[rel] || store.overrides[comfyName] || {};
    const stem = path.basename(rel, '.safetensors').toLowerCase();
    const isOfficialKrea2Style = Object.hasOwn(KREA2_OFFICIAL_LORA_TRIGGERS, stem);
    const family = ['moss', 'anima', 'krea2', 'unknown'].includes(override.family)
      ? override.family
      : parsed.detectedFamily;
    const kind = ['character', 'style', 'concept'].includes(override.kind)
      ? override.kind
      : (isOfficialKrea2Style ? 'style' : 'character');
    const defaultStrength = Number.isFinite(Number(override.defaultStrength))
      ? Number(override.defaultStrength)
      : (isOfficialKrea2Style ? 1.0 : (kind === 'style' ? 0.55 : 0.85));
    return {
      name: comfyName,
      key: rel,
      alias: clean(override.alias, 80) || path.basename(rel, '.safetensors'),
      family,
      detectedFamily: parsed.detectedFamily,
      kind,
      trigger: clean(override.trigger ?? parsed.autoTrigger, 200),
      autoTrigger: parsed.autoTrigger,
      defaultStrength,
      sizeMB: parsed.sizeMB,
      hasThumb: Boolean(parsed.previewPath),
    };
  }

  function list() {
    ensureFolders();
    const files = walkLoras(loraRoot);
    return {
      loras: files.map(({ full, rel }) => inspectFile(full, rel)).sort((a, b) => a.alias.localeCompare(b.alias, 'zh-CN')),
      chatBindings: store.chatBindings,
      folders: { moss: path.join(loraRoot, 'moss'), anima: path.join(loraRoot, 'anima'), krea2: path.join(loraRoot, 'krea2') },
    };
  }

  function resolveKey(name) {
    const normalized = String(name || '').trim().replaceAll('\\', '/');
    if (!normalized || normalized.includes('..') || !normalized.toLowerCase().endsWith('.safetensors')) {
      throw Error('LoRA 路径无效。');
    }
    const baseDir = path.resolve(loraRoot);
    const full = path.resolve(baseDir, normalized);
    const relCheck = path.relative(baseDir, full);
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck) || !fs.existsSync(full)) {
      throw Error('找不到该 LoRA 文件。');
    }
    const realBase = fs.realpathSync(baseDir);
    const realFull = fs.realpathSync(full);
    const realRel = path.relative(realBase, realFull);
    if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw Error('LoRA 路径超出允许目录范围。');
    }
    return { full: realFull, rel: normalized };
  }

  function updateMeta(body = {}) {
    const { full, rel } = resolveKey(body.key || body.name);
    const current = store.overrides[rel] || {};
    const next = {
      ...current,
      ...(body.alias !== undefined && { alias: clean(body.alias, 80) }),
      ...(body.kind !== undefined && ['character', 'style', 'concept'].includes(body.kind) && { kind: body.kind }),
      ...(body.family !== undefined && ['moss', 'anima', 'krea2', 'unknown'].includes(body.family) && { family: body.family }),
      ...(body.trigger !== undefined && { trigger: clean(body.trigger, 200) }),
      ...(body.defaultStrength !== undefined && Number.isFinite(Number(body.defaultStrength)) && {
        defaultStrength: Math.max(0.05, Math.min(2, Number(body.defaultStrength))),
      }),
    };
    store.overrides[rel] = next;
    persist();
    return inspectFile(full, rel);
  }

  function bindChatCharacter({ avatar, name, strength = 0.85, trigger = '' } = {}) {
    const key = clean(avatar, 160);
    if (!key || key.includes('/') || key.includes('\\') || key.includes('..')) throw Error('角色头像标识无效。');
    if (!name) {
      delete store.chatBindings[key];
      persist();
      return { avatar: key, binding: null };
    }
    const { full, rel } = resolveKey(name);
    const info = inspectFile(full, rel);
    if (info.family !== 'anima' && info.family !== 'unknown') {
      throw Error('聊天与 QQ 配图固定使用 Anima 2B 引擎，请只绑定兼容 Anima 的 LoRA。');
    }
    const bound = {
      name: info.name,
      key: rel,
      alias: info.alias,
      strength: Math.max(0.05, Math.min(1.5, Number(strength) || info.defaultStrength || 0.85)),
      trigger: clean(trigger || info.trigger, 200),
    };
    store.chatBindings[key] = bound;
    persist();
    return { avatar: key, binding: bound };
  }

  function getChatBinding(avatar) {
    if (!avatar || !store.chatBindings[avatar]) return null;
    const binding = store.chatBindings[avatar];
    try {
      const { full } = resolveKey(binding.key || binding.name);
      if (!fs.existsSync(full)) return null;
      return binding;
    } catch {
      return null;
    }
  }

  function thumbFile(name) {
    try {
      const { full } = resolveKey(name);
      const preview = findPreviewFile(full);
      if (!preview) return null;
      const ext = path.extname(preview).toLowerCase();
      return { file: preview, mime: MIME_BY_EXT[ext] || 'image/png' };
    } catch {
      return null;
    }
  }

  async function importFromModelScope({ url, family = 'moss', alias = '', kind = 'character', trigger = '', overwrite = false } = {}, signal) {
    ensureFolders();
    const { downloadUrl, filename } = normalizeModelScopeUrl(url);
    const subfolder = family === 'anima' ? 'anima' : (family === 'krea2' ? 'krea2' : 'moss');
    const rel = `${subfolder}/${filename}`;
    const dest = path.resolve(loraRoot, rel);
    if (!dest.startsWith(path.resolve(loraRoot) + path.sep)) throw Error('目标路径无效。');
    if (fs.existsSync(dest) && !overwrite) {
      throw Object.assign(Error(`同目录已存在同名 LoRA（${rel}），为保护旧配方不会自动覆盖；请先更名或明确勾选覆盖后再导入。`), { statusCode: 409 });
    }
    const part = dest + '.' + randomUUID() + '.part';

    const env = { ...process.env };
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[key];

    await new Promise((resolve, reject) => {
      const proc = spawn('curl.exe', [
        '-fL', '--proto', '=https', '--proto-redir', '=https', '--max-redirs', '5',
        '--noproxy', '*', '--connect-timeout', '20', '--retry', '3', '--retry-delay', '2',
        '--max-filesize', String(1024 * 1024 * 1024),
        '-o', part, '--', downloadUrl,
      ], { env, windowsHide: true });
      let stderr = '';
      proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
      const onAbort = () => { try { proc.kill(); } catch {} reject(Error('已取消下载 LoRA。')); };
      signal?.addEventListener('abort', onAbort, { once: true });
      proc.on('error', err => { signal?.removeEventListener('abort', onAbort); reject(err); });
      proc.on('close', code => {
        signal?.removeEventListener('abort', onAbort);
        if (code === 0) resolve();
        else reject(Error('魔搭直连下载失败：' + (stderr.trim().split(/\r?\n/).at(-1) || `退出码 ${code}`)));
      });
    }).catch(err => {
      try { fs.unlinkSync(part); } catch {}
      throw err;
    });

    const header = readSafetensorsHeader(part, { verifyData: true });
    if (!header) {
      try { fs.unlinkSync(part); } catch {}
      throw Error('下载的文件不是完整有效的 .safetensors LoRA 权重（张量数据校验失败），原文件未改动。');
    }
    const detected = detectFamily(filename, header, null);
    if (detected !== 'unknown' && detected !== subfolder) {
      try { fs.unlinkSync(part); } catch {}
      throw Error(`权重底模不匹配：检测为 ${detected}，与所选目标目录 ${subfolder} 冲突，已中止导入。`);
    }
    if (fs.existsSync(dest) && !overwrite) {
      try { fs.unlinkSync(part); } catch {}
      throw Object.assign(Error(`同目录已存在同名 LoRA（${rel}），已取消覆盖。`), { statusCode: 409 });
    }
    fs.renameSync(part, dest);
    return updateMeta({
      key: rel,
      ...(alias && { alias }),
      ...(kind && { kind }),
      ...(trigger && { trigger }),
      ...(family && { family }),
    });
  }

  return { list, updateMeta, bindChatCharacter, getChatBinding, thumbFile, importFromModelScope };
}
