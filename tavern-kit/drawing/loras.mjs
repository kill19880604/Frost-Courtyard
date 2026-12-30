import fs from 'node:fs';
import path from 'node:path';
import { randomUUID,createHash } from 'node:crypto';
import {downloadModelScope,permittedModelURL} from './model-transfer.mjs';
import {managedInstallation,requireManagedEngine,managedEngineStatus} from '../config/managed-execution.mjs';
import {resolveTavernPaths} from '../config/paths.mjs';

const GENERIC_TAGS = new Set([
  '1girl', '1boy', 'solo', 'looking at viewer', 'highres', 'absurdres', 'masterpiece', 'best quality',
  'simple background', 'white background', 'upper body', 'full body', 'portrait', 'smile', 'blush',
  'open mouth', 'closed mouth', 'standing', 'sitting', 'outdoors', 'indoors', 'safe', 'sensitive', 'nsfw',
]);

const PREVIEW_EXTS = ['.webp', '.png', '.jpg', '.jpeg', '.preview.webp', '.preview.png', '.preview.jpg'];
const MIME_BY_EXT = { '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
const BITS = Object.freeze({BOOL:8,I8:8,U8:8,I16:16,U16:16,I32:32,U32:32,I64:64,U64:64,F16:16,BF16:16,F32:32,F64:64,C64:64,F8_E4M3:8,F8_E4M3FNUZ:8,F8_E5M2:8,F8_E5M2FNUZ:8,F8_E8M0:8,E8M0:8,UE8:8,F4:4,FP4:4,F6_E3M2:6,F6_E2M3:6});
const clean = (value, max = 240) => typeof value === 'string'
  ? value.normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, max)
  : '';

export function readSafetensorsHeader(filePath, { verifyData = false, expectedFileIdentity = null } = {}) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const identity=()=>{const s=fs.fstatSync(fd,{bigint:true});return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink].join(':');};
    if(expectedFileIdentity!==null&&identity()!==expectedFileIdentity)return null;
    const fileSize = fs.fstatSync(fd).size;
    if (fileSize < 10) return null;
    const lenBuf = Buffer.alloc(8);
    if (fs.readSync(fd, lenBuf, 0, 8, 0) < 8) return null;
    const headerLen = Number(lenBuf.readBigUInt64LE(0));
    if (!Number.isFinite(headerLen) || headerLen <= 2 || headerLen > 4 * 1024 * 1024 || 8 + headerLen > fileSize) return null;
    const jsonBuf = Buffer.alloc(headerLen);
    const bytesRead = fs.readSync(fd, jsonBuf, 0, headerLen, 8);
    if (bytesRead < headerLen) return null;
    if(verifyData && jsonBuf[0]!==0x7b)return null;
    const parsed = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(jsonBuf));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const metadata = parsed.__metadata__ && typeof parsed.__metadata__ === 'object' ? parsed.__metadata__ : {};
    const allKeys = Object.keys(parsed).filter(k => k !== '__metadata__');
    if (verifyData) {
      if (!allKeys.length) return null;
      const dataBytes = fileSize - 8 - headerLen;
      if(!Number.isSafeInteger(dataBytes) || dataBytes<=0)return null;
      if('__metadata__' in parsed && (parsed.__metadata__===null || typeof parsed.__metadata__!=='object' || Array.isArray(parsed.__metadata__) || Object.values(parsed.__metadata__).some(v=>typeof v!=='string')))return null;
      const intervals = [];
      for (const k of allKeys) {
        const entry = parsed[k];
        const offsets = entry?.data_offsets;
        if (!Array.isArray(offsets) || offsets.length !== 2) return null;
        const [start, end] = offsets;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > dataBytes) return null;
        if(!Object.hasOwn(BITS,entry.dtype) || !Array.isArray(entry.shape) || entry.shape.length>64 || entry.shape.some(v=>!Number.isSafeInteger(v)||v<0))return null;
        let bitLength=entry.shape.includes(0)?0n:BigInt(BITS[entry.dtype]);
        const wanted=BigInt(end-start)*8n;
        for(const n of entry.shape){
          bitLength*=BigInt(n);
          if(bitLength>wanted && bitLength!==0n)return null;
        }
        if(bitLength!==wanted)return null;
        intervals.push([start,end]);
      }
      intervals.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);let cursor=0;
      for(const [start,end] of intervals){if(start!==cursor)return null;cursor=end;}
      if(cursor!==dataBytes)return null;
    }
    const keys = allKeys.slice(0, 60);
    if(expectedFileIdentity!==null&&identity()!==expectedFileIdentity)return null;
    return { metadata, keys };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

// Original sidecar text interpretation, also used by the native ordinary-file reader.
export function parseLoraSidecarMeta(data) {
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
}

function readSidecarMeta(filePath) {
  const stem = filePath.slice(0, -'.safetensors'.length);
  for (const suffix of ['.civitai.info', '.json']) {
    const candidate = stem + suffix;
    if (!fs.existsSync(candidate)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      return parseLoraSidecarMeta(data);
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
// Native catalog shares the original architecture/tag interpretation but never
// consults a mutable sidecar or writes overrides when only browsing data.
export {detectFamily as detectLoraFamily,extractTriggerWords as extractLoraTriggers};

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
  permittedModelURL(parsed,true);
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
  if (!filename.toLowerCase().endsWith('.safetensors') || filename.startsWith('.') || /^(con|aux|prn|nul|com[0-9]|lpt[0-9])\./i.test(filename) || filename.length>180) {
    throw Error('LoRA 文件名无效。');
  }
  return { downloadUrl, filename };
}

// Writable model data is never a code root. Create/check one directory at a time instead
// of letting a junction silently choose a different account, model repository or installation.
function physicalDirs(base,target) {
  const rel=path.relative(base,target);
  if(path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep))throw Error('托管资料目录越界。');
  let dir=base;
  for(const part of ['',...rel.split(path.sep).filter(Boolean)]){
    if(part)dir=path.join(dir,part);
    if(!fs.lstatSync(dir,{throwIfNoEntry:false})){
      try{fs.mkdirSync(dir);}catch(e){if(e.code!=='EEXIST')throw e;}
    }
    const s=fs.lstatSync(dir),real=fs.realpathSync.native(dir);
    if(!s.isDirectory()||s.isSymbolicLink()||path.relative(path.resolve(dir),real)!=='')throw Error('托管资料目录不是原位的实际目录。');
  }
}
function fileIdentity(p) {
  const s=fs.lstatSync(p,{bigint:true,throwIfNoEntry:false});
  if(!s)return null;
  if(!s.isFile()||s.isSymbolicLink()||path.relative(path.resolve(p),fs.realpathSync.native(p))!=='')throw Error('目标不是原位普通文件，原件未改动。');
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
}

export function createLoraCatalog({ root, storeFile, transfer=downloadModelScope }) {
  const managed=managedInstallation(root),paths=resolveTavernPaths({root});
  const loraRoot = managed ? paths.lorasDir || path.join(paths.dataDir,'managed-loras-unavailable') : path.join(root, 'ComfyUI_windows_portable', 'ComfyUI', 'models', 'loras');
  const dbFile = storeFile || paths.lorasFile;
  if(managed && (transfer!==downloadModelScope || path.resolve(dbFile)!==path.resolve(paths.lorasFile)))throw Error('托管导入只使用批准的下载器和资料目录。');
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
    const temp=dbFile+'.'+randomUUID()+'.tmp';
    try{fs.writeFileSync(temp, JSON.stringify(store, null, 2),{flag:'wx'});fs.renameSync(temp,dbFile);}
    finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
  }

  function ensureFolders() {
    if(managed)physicalDirs(paths.storageRoot,loraRoot);
    for (const sub of ['moss', 'anima', 'krea2']) {
      if(managed)physicalDirs(paths.storageRoot,path.join(loraRoot,sub));else fs.mkdirSync(path.join(loraRoot, sub), { recursive: true });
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

  function updateMeta(body = {},{native=false}={}) {
    const { full, rel } = resolveKey(body.key || body.name);
    const current = store.overrides[rel] || {};
    const next = {
      ...current,
      ...(body.alias !== undefined && { alias: clean(body.alias, 80) }),
      ...(body.kind !== undefined && ['character', 'style', 'concept'].includes(body.kind) && { kind: body.kind }),
      ...(body.family !== undefined && ['moss', 'anima', 'krea2', 'unknown'].includes(body.family) && { family: body.family }),
      ...(body.trigger !== undefined && { trigger: clean(body.trigger, 200) }),
      ...(body.defaultStrength !== undefined && Number.isFinite(Number(body.defaultStrength)) && {
        defaultStrength: Math.max(native?0:0.05, Math.min(2, Number(body.defaultStrength))),
      }),
    };
    const had=Object.hasOwn(store.overrides,rel);store.overrides[rel] = next;
    try{const row=native?{key:rel,name:rel.replaceAll('/',path.sep)}:inspectFile(full,rel);persist();return row;}
    catch(e){if(had)store.overrides[rel]=current;else delete store.overrides[rel];throw e;}
  }

  function bindChatCharacter({ avatar, name, strength = 0.85, trigger = '' } = {},{verifiedInfo=null}={}) {
    const key = clean(avatar, 160);
    if (!key || key.includes('/') || key.includes('\\') || key.includes('..')) throw Error('角色头像标识无效。');
    if (!name) {
      delete store.chatBindings[key];
      persist();
      return { avatar: key, binding: null };
    }
    const { full, rel } = resolveKey(name);
    const info = verifiedInfo??inspectFile(full, rel);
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

  async function importFromModelScope({ url, family = 'moss', alias = '', kind = 'character', trigger = '', overwrite = false, sha256 } = {}, signal,{native=false}={}) {
    const approved=managed?requireManagedEngine('lora-download',{root,requestedExe:process.execPath,requestedCwd:root,expected:[]}):null;
    const { downloadUrl, filename } = normalizeModelScopeUrl(url);
    if(sha256!=null && !/^[a-f0-9]{64}$/i.test(sha256))throw Error('期望的 SHA-256 必须为 64 位十六进制。');
    ensureFolders();
    const subfolder = family === 'anima' ? 'anima' : (family === 'krea2' ? 'krea2' : 'moss');
    const rel=subfolder+'/'+filename, dest=path.join(loraRoot,subfolder,filename);
    const conflict=()=>Object.assign(Error('已有同名 LoRA 或原文件已在下载时变化（'+rel+'），没有覆盖。'),{statusCode:409});
    if(managed)physicalDirs(paths.storageRoot,path.dirname(dest));
    const previous=fileIdentity(dest);
    if(previous!==null && overwrite!==true)throw conflict();
    const nonce=randomUUID(),part=dest+'.'+nonce+'.part',reserved=dest+'.'+nonce+'.previous';
    let backup=false, replaced=false, result, recovered=true;
    try{
      const receipt=await transfer(downloadUrl,part,{signal,expectedSha256:sha256,systemApproval:approved?.systemTool});
      signal?.throwIfAborted();
      if(managed)physicalDirs(paths.storageRoot,path.dirname(dest));
      const header=readSafetensorsHeader(part,{verifyData:true});
      if(!header)throw Error('文件不是完整有效的 .safetensors LoRA 权重（张量数据校验失败），原文件未改动。');
      const detected=detectFamily(filename,header,null);
      if(detected!=='unknown' && detected!==subfolder)throw Error('权重底模不匹配：检测为 '+detected+'，与所选目标目录 '+subfolder+' 冲突，未覆盖。');
      if(fileIdentity(dest)!==previous)throw conflict();
      if(previous!==null){
        // A same-volume hard link retains the old bytes without copying a second model.
        fs.linkSync(dest,reserved);backup=true;
        fs.renameSync(part,dest);
      }else{
        // No-clobber commit: another import that won between the check and link is never overwritten.
        try{fs.linkSync(part,dest);}catch(e){if(e.code==='EEXIST')throw conflict();throw e;}
        fs.unlinkSync(part);
      }
      replaced=true;headerCache.clear();
      if(managed)physicalDirs(paths.storageRoot,path.dirname(dbFile));
      if(native)refreshNativeStore();result=updateMeta({key:rel,...(alias&&{alias}),...(kind&&{kind}),...(trigger&&{trigger}),...(family&&{family})},{native});
      return {...result,importReceipt:{bytes:receipt.bytes,sha256:receipt.sha256,source:'modelscope'}};
    }catch(e){
      if(replaced){
        try{if(backup){fs.renameSync(reserved,dest);backup=false;}else{fs.unlinkSync(dest);}headerCache.clear();}
        catch{recovered=false;throw Error('写入元数据失败，自动恢复也失败。请保留同目录 .previous 恢复文件，勿重试覆盖。',{cause:e});}
      }
      throw e;
    }finally{
      if(fs.existsSync(part))fs.unlinkSync(part);
      if(backup && recovered && fs.existsSync(reserved))fs.unlinkSync(reserved);
    }
  }


  // Native operations use the same canonical Bridge store, never a second store
  // or a caller-selected directory. Read-only browse does not create folders.
  function refreshNativeStore() {
    if(!managed||!paths.managed||path.relative(path.resolve(paths.lorasFile),path.resolve(dbFile))!=='')throw Object.assign(Error('LoRA 原位管理尚未取得当前安装合同。'),{statusCode:503});
    let dir=path.resolve(paths.storageRoot);
    for(const part of ['', 'Data','Settings','Bridge']){
      if(part)dir=path.join(dir,part);
      const st=fs.lstatSync(dir,{throwIfNoEntry:false});
      if(!st||!st.isDirectory()||st.isSymbolicLink()||path.relative(path.resolve(dir),fs.realpathSync.native(dir))!=='')throw Object.assign(Error('原 LoRA 配置目录不可核对。'),{statusCode:409});
    }
    const st=fs.lstatSync(dbFile,{bigint:true,throwIfNoEntry:false});
    if(!st){store={version:1,overrides:{},chatBindings:{}};return 'missing';}
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>4n*1024n*1024n||path.relative(path.resolve(dbFile),fs.realpathSync.native(dbFile))!=='')throw Object.assign(Error('原 LoRA 配置不是可核对的普通文件。'),{statusCode:409});
    const raw=fs.readFileSync(dbFile);let d;try{d=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw),(_,v)=>{if(typeof v==='number'&&(!Number.isFinite(v)||Number.isInteger(v)&&!Number.isSafeInteger(v)))throw Error();return v;});}catch{throw Object.assign(Error('原 LoRA 配置格式不能无损更新。'),{statusCode:422});}
    const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
    if(!plain(d)||d.overrides!==undefined&&!plain(d.overrides)||d.chatBindings!==undefined&&!plain(d.chatBindings))throw Object.assign(Error('原 LoRA 配置结构不能无损更新。'),{statusCode:422});
    store={...d,version:1,overrides:d.overrides||{},chatBindings:d.chatBindings||{}};
    return createHash('sha256').update(raw).digest('hex');
  }
  let nativeManager=null,nativeProfile=null;
  async function nativeManagement(op,b,{synthetic,signal}={}){
    if(!nativeManager){
      const {createNativeLoraManagement}=await import('./native-lora-management.mjs');
      nativeProfile=synthetic;
      nativeManager=createNativeLoraManagement({paths,synthetic,canImport:()=>!synthetic&&managedEngineStatus('lora-download',{root,verifyClosure:false}).state==='enabled',domain:{
       readNativeState(roleId){const revision=refreshNativeStore();return {revision,overrides:structuredClone(store.overrides),binding:roleId&&Object.hasOwn(store.chatBindings,roleId)?structuredClone(store.chatBindings[roleId]):null};},
       nativeMeta(input){refreshNativeStore();return updateMeta(input,{native:true});},
       nativeBind(input,item){refreshNativeStore();return bindChatCharacter(input,{verifiedInfo:item?{...item,name:item.name.replaceAll('/',path.sep)}:null});},
       nativeImport(input,s){return importFromModelScope(input,s,{native:true});}
      }});
    }
    if(nativeProfile!==synthetic)throw Object.assign(Error('LoRA 后台资料身份已变化。'),{statusCode:409});
    return nativeManager(op,b,signal);
  }

  return { list, updateMeta, bindChatCharacter, getChatBinding, thumbFile, importFromModelScope,nativeManagement };
}
