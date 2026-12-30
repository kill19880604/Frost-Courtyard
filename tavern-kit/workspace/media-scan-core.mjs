import fs from 'node:fs';
import path from 'node:path';
import {StringDecoder} from 'node:string_decoder';

export const ALLOWED_MEDIA_URL = /^\/user\/(images|files)\//;
const STREAM_THRESHOLD_BYTES = 16 * 1024 * 1024;
const CANCEL_CHECK_INTERVAL = 512;

export function parseWorkspaceWorkers(value = process.env.TAVERN_WORKSPACE_INDEX_WORKERS, { env = process.env, allowBenchmark4 } = {}) {
  if (value === undefined || value === null || value === '') return 2;
  if (value === 'off' || value === '0') return 0;
  const n = Number(value);
  if (n === 1 || n === 2) return n;
  if (n === 4) {
    const benchmarkAllowed = allowBenchmark4 ?? (env?.TAVERN_BENCHMARK_ALLOW_4 === '1');
    const otherPoolDisabled = env?.TAVERN_THUMBNAIL_WORKERS === '0' || env?.TAVERN_THUMBNAIL_WORKERS === 'off';
    return (benchmarkAllowed && otherPoolDisabled) ? 4 : 2;
  }
  return 0;
}

export function fileVersionFromStat(stat) {
  return `${stat.mtimeMs}:${stat.size}:${Number(stat.ino || 0)}`;
}

function isInsideRoot(root, file) {
  if (!root) return true;
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return Boolean(rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function makeCancelledError() {
  const err = new Error('素材扫描已取消。');
  err.name = 'AbortError';
  err.code = 'CANCELLED';
  return err;
}

function processLine(line, state) {
  state.index += 1;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (!message || typeof message !== 'object') return;
  if (message.name && !message.is_user) state.origin.name = message.name;
  const extra = message.extra || {};
  const hasSwipes = Array.isArray(extra.image_swipes) && extra.image_swipes.length > 0;
  const hasImage = Boolean(extra.image);
  const hasMedia = Array.isArray(extra.media) && extra.media.length > 0;
  if (!hasSwipes && !hasImage && !hasMedia) return;

  const isUser = Boolean(message.is_user);
  let created = state.mtimeMs;
  if (message.send_date) {
    if (message.send_date === state.lastDateRaw) {
      created = state.lastDateVal;
    } else {
      const parsed = Date.parse(message.send_date);
      state.lastDateRaw = message.send_date;
      state.lastDateVal = parsed || state.mtimeMs;
      created = state.lastDateVal;
    }
  }
  const fallbackTitle = extra.title || message.mes || '';
  const recipe = extra.cw_recipe || null;
  const originSnapshot = { ...state.origin };

  const pushItem = (item, legacySource = null) => {
    if (!item || item.vision_input) return;
    if (item.type !== 'image' && item.type !== 'audio') return;
    const url = item.url || '';
    if (!ALLOWED_MEDIA_URL.test(url)) return;
    const id = state.channel + ':' + url;
    const explicitSource = item.source || legacySource || null;
    const fallbackSource = isUser ? 'upload' : 'generated';
    const prev = state.byId.get(id);
    if (prev) {
      prev.type = item.type;
      prev.url = url;
      prev.title = item.title || fallbackTitle;
      prev.origin = originSnapshot;
      prev.messageIndex = state.index;
      prev.created = created;
      if (recipe !== null) prev.recipe = recipe;
      if (explicitSource) prev.explicitSource = explicitSource;
      return;
    }
    state.byId.set(id, {
      id,
      channel: state.channel,
      type: item.type,
      url,
      title: item.title || fallbackTitle,
      origin: originSnapshot,
      messageIndex: state.index,
      created,
      recipe,
      explicitSource,
      fallbackSource,
    });
  };

  if (hasMedia) {
    for (const item of extra.media) pushItem(item, null);
  }
  if (hasSwipes) {
    const legacySrc = isUser ? 'upload' : 'generated';
    for (const url of extra.image_swipes) {
      if (url) pushItem({ type: 'image', url, source: legacySrc }, legacySrc);
    }
  }
  if (hasImage) {
    const legacySrc = isUser ? 'upload' : 'generated';
    pushItem({ type: 'image', url: extra.image, source: legacySrc }, legacySrc);
  }
}

export async function scanChatFile(task, { isCancelled = () => false, yieldEveryLines = 0 } = {}) {
  if (isCancelled()) throw makeCancelledError();
  if (task.allowedRoot && !isInsideRoot(task.allowedRoot, task.file)) {
    throw new Error('素材扫描路径越界。');
  }
  const state = {
    channel: task.channel,
    origin: { ...task.origin },
    mtimeMs: task.mtimeMs,
    index: -2,
    byId: new Map(),
    lastDateRaw: undefined,
    lastDateVal: task.mtimeMs,
  };

  const size = Number(task.size || 0);
  if (size <= STREAM_THRESHOLD_BYTES) {
    const content = await fs.promises.readFile(task.file, 'utf8');
    if (isCancelled()) throw makeCancelledError();
    const len = content.length;
    let start = 0;
    let lines = 0;
    while (start < len) {
      if ((lines & (CANCEL_CHECK_INTERVAL - 1)) === 0) {
        if (isCancelled()) throw makeCancelledError();
        if (yieldEveryLines > 0 && lines > 0 && lines % yieldEveryLines === 0) {
          await new Promise(resolve => setImmediate(resolve));
          if (isCancelled()) throw makeCancelledError();
        }
      }
      const nl = content.indexOf('\n', start);
      let end = nl === -1 ? len : nl;
      if (end > start && content.charCodeAt(end - 1) === 13) end--;
      const line = content.slice(start, end);
      processLine(line, state);
      lines++;
      start = nl === -1 ? len : nl + 1;
    }
  } else {
    const stream = fs.createReadStream(task.file, { encoding: 'utf8', highWaterMark: 256 * 1024 });
    let carry = '';
    let lines = 0;
    try {
      for await (const chunk of stream) {
        if (isCancelled()) throw makeCancelledError();
        const text = carry + chunk;
        let start = 0;
        while (true) {
          const nl = text.indexOf('\n', start);
          if (nl === -1) break;
          if ((lines & (CANCEL_CHECK_INTERVAL - 1)) === 0 && isCancelled()) throw makeCancelledError();
          let end = nl;
          if (end > start && text.charCodeAt(end - 1) === 13) end--;
          processLine(text.slice(start, end), state);
          lines++;
          start = nl + 1;
        }
        carry = text.slice(start);
      }
      if (carry.length > 0) {
        if (isCancelled()) throw makeCancelledError();
        const end = carry.charCodeAt(carry.length - 1) === 13 ? carry.length - 1 : carry.length;
        processLine(carry.slice(0, end), state);
      }
    } finally {
      stream.destroy();
    }
  }

  return {
    fileIndex: task.fileIndex,
    file: task.file,
    version: task.version,
    candidates: [...state.byId.values()],
  };
}

// Native B uses a handle already opened and verified against fixed physical roots.
// Parse exact same legacy message semantics without reopening a path that can be switched.
export async function scanChatHandle(task,handle,{isCancelled=()=>false}={}){
 if(isCancelled())throw makeCancelledError();
 const state={channel:task.channel,origin:{...task.origin},mtimeMs:task.mtimeMs,index:-2,byId:new Map(),lastDateRaw:undefined,lastDateVal:task.mtimeMs};
 const decoder=new StringDecoder('utf8'),buf=Buffer.alloc(256*1024);let carry='',lines=0,position=0;
 function accept(chunk){
  const text=carry+chunk;let start=0;
  while(true){const nl=text.indexOf('\n',start);if(nl===-1)break;
   if((lines&(CANCEL_CHECK_INTERVAL-1))===0&&isCancelled())throw makeCancelledError();
   processLine(text.slice(start,nl>start&&text.charCodeAt(nl-1)===13?nl-1:nl),state);lines++;start=nl+1;
  }
  carry=text.slice(start);if(carry.length>64*1024*1024)throw Error('单行历史过长，未同步该条资料。');
 }
 while(true){if(isCancelled())throw makeCancelledError();const {bytesRead}=await handle.read(buf,0,buf.length,position);if(!bytesRead)break;position+=bytesRead;accept(decoder.write(buf.subarray(0,bytesRead)));}
 accept(decoder.end());if(carry.length)processLine(carry.endsWith('\r')?carry.slice(0,-1):carry,state);
 return [...state.byId.values()];
}
