import { voiceName } from '../voice/profile.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { mediaKey, WorkspaceStore } from './store.mjs';
import { OWNER_MEMORY_SCOPE, recallFacts } from './bm25.mjs';
import { fileVersionFromStat, parseWorkspaceWorkers, scanChatFile } from './media-scan-core.mjs';
import { resolveCharacterConfig } from './character-presets.mjs';

const WORKER_SCRIPT = new URL('./media-scan-worker.mjs', import.meta.url);
const WORKER_IDLE_MS = 15000;
const WORKER_TASK_TIMEOUT_MS = 15000;
const COMMIT_YIELD_CHUNK = 512;

function makeCancelledError(message = '素材扫描已取消。') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'CANCELLED';
  return err;
}

function mediaFile(directory, url) {
  const match = /^\/user\/(images|files)\/(.+)$/.exec(decodeURIComponent(url));
  if (!match || match[2].split('/').some(part => !part || /[\\:\x00-\x1f]|[. ]$/.test(part))) throw Error('素材路径无效。');
  const folder = path.resolve(directory, 'user', match[1]), file = path.resolve(folder, match[2]);
  if (!file.startsWith(folder + path.sep) || !/\.(png|jpe?g|webp|wav|mp3|ogg|flac|m4a)$/i.test(file)) throw Error('素材路径无效。');
  return { folder, file };
}

function isInside(folder, file) {
  const relative = path.relative(folder, file);
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export function createWorkspaceService({
  root, json, publish, assertMediaIdle = () => {}, storeFile = path.join(root, 'tavern-kit/data/workspace.json'),
  webData = path.join(root, 'SillyTavern/data/default-user'), qqData = path.join(root, 'tavern-kit/qq/runtime/default-user'),
  getQQScopes = null,
  indexWorkers = parseWorkspaceWorkers(),
  allowBenchmark4 = false,
  workerIdleMs = WORKER_IDLE_MS,
  workerTimeoutMs = WORKER_TASK_TIMEOUT_MS,
}) {
  const configuredWorkers = parseWorkspaceWorkers(String(indexWorkers), {
    allowBenchmark4: allowBenchmark4 || process.env.TAVERN_BENCHMARK_ALLOW_4 === '1',
  });
  const store = new WorkspaceStore(storeFile);
  const scanned = new Map();
  let indexing, indexed = false;
  const groupsByChat = new Map();
  const removals = new Map();
  const directoryFor = channel => channel === 'qq' ? qqData : webData;
  const removedKeys = () => Object.keys(store.data.removedMedia).filter(key => store.data.removedMedia[key] === true);

  let closed = false;
  let scanGeneration = 0;
  let nextJobId = 1;
  let workerPool = [];
  let idleTimer = null;
  let spawnedTotal = 0;
  let fallbackCount = 0;
  let chunksReceived = 0;
  const pendingJobs = new Map();
  const activeCancelViews = new Set();
  const activeScans = new Set();
  const slotWaiters = [];

  function clearIdleTimer() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  }
  function scheduleIdleReclaim() {
    clearIdleTimer();
    if (!workerPool.length || pendingJobs.size > 0 || slotWaiters.length > 0 || closed) return;
    for (const slot of workerPool) slot.worker.unref();
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (pendingJobs.size === 0 && slotWaiters.length === 0) void terminateWorkers();
    }, workerIdleMs);
    idleTimer.unref?.();
  }
  function notifySlotWaiter() {
    while (slotWaiters.length > 0) {
      const waiter = slotWaiters.shift();
      if (waiter.settled) continue;
      waiter.settled = true;
      waiter.resolve();
      return;
    }
  }
  function rejectAllSlotWaiters(err) {
    while (slotWaiters.length > 0) {
      const waiter = slotWaiters.shift();
      if (waiter.settled) continue;
      waiter.settled = true;
      waiter.reject(err);
    }
  }
  function rejectWorkerJobs(slot, err) {
    for (const [jobId, entry] of pendingJobs) {
      if (entry.slot !== slot) continue;
      clearTimeout(entry.timer);
      pendingJobs.delete(jobId);
      activeCancelViews.delete(entry.cancelView);
      entry.reject(err);
    }
  }
  function createWorkerSlot() {
    if (closed) throw makeCancelledError('素材服务已关闭。');
    const worker = new Worker(WORKER_SCRIPT);
    spawnedTotal += 1;
    const slot = { worker, busy: false, dead: false };
    worker.on('message', msg => {
      if (!msg || typeof msg !== 'object') return;
      const entry = pendingJobs.get(msg.jobId);
      if (msg.kind === 'scan-chunk') {
        if (!entry || entry.generation !== msg.generation) return;
        chunksReceived += 1;
        const arr = entry.chunksByFile.get(msg.fileIndex);
        if (arr) arr.push(...msg.candidates);
        else entry.chunksByFile.set(msg.fileIndex, [...msg.candidates]);
        return;
      }
      if (msg.kind !== 'scan-done') return;
      slot.busy = false;
      if (entry) {
        clearTimeout(entry.timer);
        pendingJobs.delete(msg.jobId);
        activeCancelViews.delete(entry.cancelView);
        if (closed || msg.generation !== entry.generation || entry.generation !== scanGeneration || msg.cancelled) {
          entry.reject(makeCancelledError(msg.error || '素材扫描已取消。'));
        } else if (!msg.ok) {
          entry.reject(new Error(msg.error || '素材扫描工作线程失败。'));
        } else {
          const results = (msg.filesMeta || []).map(meta => ({
            fileIndex: meta.fileIndex,
            file: meta.file,
            version: meta.version,
            candidates: entry.chunksByFile.get(meta.fileIndex) || [],
          }));
          entry.resolve(results);
        }
      }
      notifySlotWaiter();
      scheduleIdleReclaim();
    });
    worker.on('error', err => {
      slot.dead = true;
      slot.busy = false;
      workerPool = workerPool.filter(w => w !== slot);
      rejectWorkerJobs(slot, err);
      notifySlotWaiter();
    });
    worker.on('exit', code => {
      slot.dead = true;
      slot.busy = false;
      workerPool = workerPool.filter(w => w !== slot);
      if (code !== 0) rejectWorkerJobs(slot, new Error(`素材扫描工作线程异常退出（code=${code}）`));
      else rejectWorkerJobs(slot, makeCancelledError('素材扫描工作线程已停止。'));
      notifySlotWaiter();
    });
    workerPool.push(slot);
    return slot;
  }
  async function terminateWorkers() {
    clearIdleTimer();
    const slots = workerPool.splice(0);
    await Promise.allSettled(slots.map(slot => {
      slot.dead = true;
      slot.busy = false;
      rejectWorkerJobs(slot, makeCancelledError('素材扫描工作线程已停止。'));
      return slot.worker.terminate();
    }));
  }
  async function acquireSlot(generation) {
    while (true) {
      if (closed || generation !== scanGeneration) throw makeCancelledError();
      const free = workerPool.find(s => !s.busy && !s.dead);
      if (free) {
        free.busy = true;
        return free;
      }
      if (workerPool.length < configuredWorkers) {
        const created = createWorkerSlot();
        created.busy = true;
        return created;
      }
      await new Promise((resolve, reject) => {
        slotWaiters.push({ generation, settled: false, resolve, reject });
      });
    }
  }
  function dispatchBatch(slot, tasks, generation) {
    if (closed || generation !== scanGeneration) {
      slot.busy = false;
      notifySlotWaiter();
      return Promise.reject(makeCancelledError());
    }
    clearIdleTimer();
    slot.worker.ref();
    const jobId = nextJobId++;
    const hasSAB = typeof SharedArrayBuffer === 'function';
    const cancelBuffer = hasSAB ? new SharedArrayBuffer(4) : null;
    const cancelView = cancelBuffer ? new Int32Array(cancelBuffer) : null;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pendingJobs.has(jobId)) return;
        pendingJobs.delete(jobId);
        activeCancelViews.delete(cancelView);
        if (cancelView) Atomics.store(cancelView, 0, 1);
        slot.dead = true;
        slot.busy = false;
        workerPool = workerPool.filter(w => w !== slot);
        void slot.worker.terminate();
        reject(new Error('素材扫描工作线程超时。'));
        notifySlotWaiter();
      }, workerTimeoutMs);
      timer.unref?.();
      if (cancelView) activeCancelViews.add(cancelView);
      pendingJobs.set(jobId, {
        slot,
        generation,
        cancelView,
        timer,
        chunksByFile: new Map(),
        resolve,
        reject,
      });
      slot.worker.postMessage({ kind: 'scan-batch', jobId, generation, tasks, cancelBuffer });
    });
  }
  async function runTasksInPool(tasks, generation) {
    if (closed || generation !== scanGeneration) throw makeCancelledError();
    const activeCount = Math.min(configuredWorkers, tasks.length);
    if (activeCount <= 0) return [];
    const buckets = Array.from({ length: activeCount }, () => []);
    const orderedBySize = [...tasks].sort((a, b) => b.size - a.size);
    const bucketBytes = new Array(activeCount).fill(0);
    for (const task of orderedBySize) {
      let best = 0;
      for (let i = 1; i < activeCount; i++) if (bucketBytes[i] < bucketBytes[best]) best = i;
      buckets[best].push(task);
      bucketBytes[best] += task.size + 1;
    }
    const batchPromises = buckets.map(async bucket => {
      if (!bucket.length) return [];
      bucket.sort((a, b) => a.fileIndex - b.fileIndex);
      if (closed || generation !== scanGeneration) throw makeCancelledError();
      const slot = await acquireSlot(generation);
      return dispatchBatch(slot, bucket, generation).catch(async err => {
        if (closed || generation !== scanGeneration || err?.code === 'CANCELLED' || err?.name === 'AbortError') throw err;
        fallbackCount += bucket.length;
        const recovered = [];
        for (const task of bucket) {
          if (closed || generation !== scanGeneration) throw makeCancelledError();
          recovered.push(await scanChatFile(task, {
            isCancelled: () => closed || generation !== scanGeneration,
            yieldEveryLines: 512,
          }));
        }
        return recovered;
      });
    });
    const settled = await Promise.all(batchPromises);
    if (closed || generation !== scanGeneration) throw makeCancelledError();
    return settled.flat().sort((a, b) => a.fileIndex - b.fileIndex);
  }
  async function collectDirectory(directory, channel, group, tasks, allowedRoot, generation) {
    if (closed || generation !== scanGeneration) throw makeCancelledError();
    if (!fs.existsSync(directory)) return;
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    if (closed || generation !== scanGeneration) throw makeCancelledError();
    for (const entry of entries) {
      if (closed || generation !== scanGeneration) throw makeCancelledError();
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await collectDirectory(file, channel, group, tasks, allowedRoot, generation);
        continue;
      }
      if (!entry.name.endsWith('.jsonl')) continue;
      let stat;
      try { stat = await fs.promises.stat(file); } catch { continue; }
      if (closed || generation !== scanGeneration) throw makeCancelledError();
      const version = fileVersionFromStat(stat);
      if (scanned.get(file) === version) continue;
      const chatId = entry.name.slice(0, -6), folder = path.basename(directory);
      const owner = group ? groupsByChat.get(chatId) : null;
      const origin = { chatId, avatar: group ? null : folder.replace(/\.png$/, '') + '.png', groupId: owner?.id ?? null, name: owner?.name || folder, ...(group && !owner ? { unavailable: true } : {}) };
      if (channel === 'qq') {
        const match = /^QQ-(\d+)-([a-f0-9]+)$/.exec(chatId);
        if (!match) continue;
        origin.account = match[1]; origin.bindingId = match[2];
      }
      tasks.push({
        fileIndex: tasks.length,
        file,
        channel,
        origin,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        version,
        allowedRoot,
      });
    }
  }

  async function indexMedia() {
    if (closed) return;
    if (indexing) return indexing;
    const generation = ++scanGeneration;
    let currentPromise;
    currentPromise = (async () => {
      const checkAlive = () => {
        if (closed || generation !== scanGeneration) throw makeCancelledError();
      };
      const groupDir = path.join(webData, 'groups');
      const localGroups = new Map();
      if (fs.existsSync(groupDir)) {
        const names = await fs.promises.readdir(groupDir);
        checkAlive();
        for (const name of names) {
          if (!name.endsWith('.json')) continue;
          const group = JSON.parse(await fs.promises.readFile(path.join(groupDir, name), 'utf8'));
          checkAlive();
          for (const chat of new Set([group.chat_id, ...(group.chats || [])])) {
            if (chat) localGroups.set(String(chat), { id: group.id, name: group.name });
          }
        }
      }
      groupsByChat.clear();
      for (const [k, v] of localGroups) groupsByChat.set(k, v);

      const tasks = [];
      for (const [directory, channel, group, allowedRoot] of [
        [path.join(webData, 'chats'), 'web', false, path.join(webData, 'chats')],
        [path.join(webData, 'group chats'), 'web', true, path.join(webData, 'group chats')],
        [path.join(qqData, 'chats'), 'qq', false, path.join(qqData, 'chats')],
      ]) {
        await collectDirectory(directory, channel, group, tasks, allowedRoot, generation);
      }
      checkAlive();

      if (!tasks.length) {
        if (!indexed) {
          await store.commit(current => {
            if (closed || generation !== scanGeneration) return { skip: true };
            return { nextData: current };
          });
        }
        checkAlive();
        indexed = true;
        return;
      }

      const totalBytes = tasks.reduce((sum, task) => sum + task.size, 0);
      const useWorkers = configuredWorkers > 0 && tasks.length >= 2 && totalBytes >= 1024 * 1024;
      let results;
      if (useWorkers) {
        results = await runTasksInPool(tasks, generation);
      } else {
        results = [];
        for (const task of tasks) {
          checkAlive();
          results.push(await scanChatFile(task, {
            isCancelled: () => closed || generation !== scanGeneration,
            yieldEveryLines: 512,
          }));
        }
      }
      checkAlive();

      // Re-verify source file versions outside the commit queue.
      const statChecks = await Promise.all(results.map(async result => {
        try {
          const st = await fs.promises.stat(result.file);
          return fileVersionFromStat(st) === result.version;
        } catch {
          return false;
        }
      }));
      checkAlive();

      const verifiedResults = [];
      const verifiedVersions = [];
      for (let i = 0; i < results.length; i++) {
        if (!statChecks[i]) continue;
        verifiedResults.push(results[i]);
        verifiedVersions.push([results[i].file, results[i].version]);
      }

      // Single transactional commit against latest store state; yields between chunks so large unique libraries do not stall timers.
      await store.commit(async (current, currentIndex) => {
        if (closed || generation !== scanGeneration) return { skip: true };
        const nextMedia = current.media.slice();
        const nextIndex = new Map(currentIndex);
        const posById = new Map();
        for (let idx = 0; idx < nextMedia.length; idx++) {
          posById.set(nextMedia[idx].id, idx);
        }
        const blockedCache = new Map();
        const removedMap = current.removedMedia;
        let dirty = false;
        let processed = 0;

        for (const result of verifiedResults) {
          for (const item of result.candidates) {
            if (closed || generation !== scanGeneration) return { skip: true };
            const cacheKey = item.channel + '\0' + item.url;
            let blocked = blockedCache.get(cacheKey);
            if (blocked === undefined) {
              blocked = mediaKey(item.channel, item.url) in removedMap;
              blockedCache.set(cacheKey, blocked);
            }
            if (blocked) continue;

            const existing = nextIndex.get(item.id);
            const record = {
              id: item.id,
              channel: item.channel,
              type: item.type,
              url: item.url,
              title: item.title,
              origin: { ...item.origin },
              messageIndex: item.messageIndex,
              created: item.created,
              recipe: item.recipe ?? existing?.recipe ?? null,
              source: item.explicitSource || existing?.source || item.fallbackSource,
            };
            if (existing) {
              const pos = posById.get(item.id);
              if (pos !== undefined) nextMedia[pos] = record;
              else {
                posById.set(item.id, nextMedia.length);
                nextMedia.push(record);
              }
            } else {
              posById.set(item.id, nextMedia.length);
              nextMedia.push(record);
            }
            nextIndex.set(item.id, record);
            dirty = true;

            processed += 1;
            if ((processed & (COMMIT_YIELD_CHUNK - 1)) === 0) {
              await new Promise(resolve => setImmediate(resolve));
            }
          }
        }
        if (closed || generation !== scanGeneration) return { skip: true };
        if (!dirty && indexed) return { skip: true };
        return {
          nextData: { ...current, media: nextMedia },
          nextMediaById: nextIndex,
        };
      });

      checkAlive();
      for (const [file, version] of verifiedVersions) scanned.set(file, version);
      indexed = true;
    })().finally(() => {
      activeScans.delete(currentPromise);
      if (indexing === currentPromise) indexing = undefined;
    });
    activeScans.add(currentPromise);
    indexing = currentPromise;
    return currentPromise;
  }

  async function finishRemoval(key, item) {
    try {
      assertMediaIdle(item);
      const directory = directoryFor(item.channel), { file, folder } = mediaFile(directory, item.url);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat) {
        const realDirectory = fs.realpathSync(directory), realFolder = fs.realpathSync(folder);
        if (!stat.isFile() || !isInside(realDirectory, realFolder) || !isInside(realFolder, fs.realpathSync(file))) throw Error('素材路径无效。');
        fs.unlinkSync(file);
      }
    } catch (error) {
      await store.clearRemovalIntent(key);
      if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw Error('素材文件正在使用或无权删除，请关闭播放器后重试。');
      throw error;
    }
    // If the final save is interrupted, the intent on disk retries the same unlink on startup.
    await store.completeRemoval(key);
    publish('media', { keys: [key] });
    return { key };
  }

  const ready = Promise.allSettled(Object.entries(store.data.removedMedia).filter(([, item]) => item !== true)
    .map(([key, item]) => Promise.resolve().then(() => finishRemoval(key, item))));

  async function removeMedia(id) {
    const match = /^(web|qq):(\/user\/(?:images|files)\/.+)$/.exec(id);
    if (!match) throw Error('素材记录无效。');
    const key = mediaKey(match[1], match[2]);
    if (removals.has(key)) return removals.get(key);
    const removal = (async () => {
      await ready;
      const alreadyRemoved = await store.commit((current, currentIndex) => {
        if (current.removedMedia[key] !== true) return { skip: true, result: false };
        const hasLingering = current.media.some(row => mediaKey(row.channel, row.url) === key);
        if (!hasLingering) return { skip: true, result: true };
        const nextMedia = [];
        const nextIndex = new Map(currentIndex);
        for (const row of current.media) {
          if (mediaKey(row.channel, row.url) === key) nextIndex.delete(row.id);
          else nextMedia.push(row);
        }
        return {
          nextData: { ...current, media: nextMedia },
          nextMediaById: nextIndex,
          result: true,
        };
      });
      if (alreadyRemoved) {
        publish('media', { keys: [key] });
        return { key };
      }
      const find = () => store.findMedia(id) || store.data.media.find(item => mediaKey(item.channel, item.url) === key);
      const indexedItem = find();
      if (!indexedItem || (indexedItem.channel === 'web' && !indexedItem.source)) await indexMedia();
      const item = find();
      if (!item || item.origin?.diagnostic || (item.source && item.source !== 'generated')) throw Error('没有找到可删除的生成素材。');
      mediaFile(directoryFor(item.channel), item.url);
      assertMediaIdle(item);
      const intent = { channel: item.channel, url: item.url };
      await store.setRemovalIntent(key, intent);
      return finishRemoval(key, intent);
    })().finally(() => removals.delete(key));
    removals.set(key, removal);
    return removal;
  }

  return {
    store, ready, removedKeys,
    indexMedia,
    cancelIndex() {
      scanGeneration += 1;
      indexing = undefined;
      for (const view of activeCancelViews) Atomics.store(view, 0, 1);
      for (const [jobId, entry] of [...pendingJobs.entries()]) {
        clearTimeout(entry.timer);
        pendingJobs.delete(jobId);
        activeCancelViews.delete(entry.cancelView);
        try { entry.slot.worker.postMessage({ kind: 'cancel', jobId }); } catch {}
        entry.reject(makeCancelledError());
      }
      rejectAllSlotWaiters(makeCancelledError());
    },
    workerStats() {
      return {
        configuredWorkers,
        activeWorkers: workerPool.length,
        spawnedTotal,
        fallbackCount,
        pendingJobs: pendingJobs.size,
        chunksReceived,
      };
    },
    async close() {
      closed = true;
      scanGeneration += 1;
      indexing = undefined;
      for (const view of activeCancelViews) Atomics.store(view, 0, 1);
      rejectAllSlotWaiters(makeCancelledError('素材服务已关闭。'));
      await terminateWorkers();
      await Promise.allSettled([...activeScans, ready, store.writes]);
      await terminateWorkers();
    },
    visibleHistory(messages) {
      return messages.map(message => message.output ? { ...message, output: message.output.filter(item => !store.isMediaRemoved('qq', item.url)) } : message);
    },
    async registerHistory(binding, account, messages, start) {
      const additions = [];
      for (const [offset, message] of messages.entries()) {
        for (const media of message.output || []) {
          if (!['image', 'audio'].includes(media.type) || !/^\/user\/(images|files)\//.test(media.url || '')) continue;
          additions.push({
            id: 'qq:' + media.url,
            channel: 'qq',
            type: media.type,
            url: media.url,
            title: media.title || '',
            created: Date.parse(message.time) || Date.now(),
            origin: { name: binding.label, account, bindingId: binding.id, avatar: binding.id + '.png', chatId: 'QQ-' + account + '-' + binding.id },
            recipe: null,
            messageIndex: start + offset,
          });
        }
      }
      if (!additions.length) return;
      await store.commit((current, currentIndex) => {
        const nextMedia = current.media.slice();
        const nextIndex = new Map(currentIndex);
        let changed = false;
        for (const rec of additions) {
          if (current.removedMedia[mediaKey('qq', rec.url)] === true) continue;
          if (nextIndex.has(rec.id)) continue;
          nextMedia.push(rec);
          nextIndex.set(rec.id, rec);
          changed = true;
        }
        if (!changed) return { skip: true };
        return {
          nextData: { ...current, media: nextMedia },
          nextMediaById: nextIndex,
        };
      });
    },
    async media(req, res, url) {
      const id = url.searchParams.get('id'), item = store.findMedia(id);
      const match = /^(web|qq):(.+)$/.exec(id);
      if (match && store.isMediaRemoved(match[1], match[2])) { res.writeHead(404); res.end('素材已删除。'); return; }
      if (!item) throw Error('素材记录不存在。');
      const directory = directoryFor(item.channel);
      const { file, folder } = mediaFile(directory, item.url);
      let stat;
      try { stat = await fs.promises.lstat(file); } catch { res.writeHead(404); res.end('素材文件已不存在。'); return; }
      if (!stat.isFile()) { res.writeHead(403); res.end('素材路径无效。'); return; }
      let realFile;
      try {
        const [realDirectory, realFolder, rf] = await Promise.all([
          fs.promises.realpath(directory),
          fs.promises.realpath(folder),
          fs.promises.realpath(file),
        ]);
        if (!isInside(realDirectory, realFolder) || !isInside(realFolder, rf)) {
          res.writeHead(403); res.end('素材路径无效。'); return;
        }
        realFile = rf;
      } catch {
        res.writeHead(404); res.end('素材文件已不存在。'); return;
      }
      const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg' };
      const headers = { 'Content-Type': types[path.extname(realFile).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' };
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      const start = range ? Number(range[1]) : 0, end = range && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      if (start > end || start >= stat.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size }); res.end(); return; }
      if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + stat.size;
      headers['Content-Length'] = end - start + 1; res.writeHead(range ? 206 : 200, headers);
      const stream = fs.createReadStream(realFile, { start, end }); stream.on('error', () => res.destroy()); res.on('close', () => stream.destroy()); stream.pipe(res);
    },
    async handle(req, res, url, body) {
      const route = url.pathname;
      if (route === '/api/library/delete' && req.method === 'POST') { json(res, 200, await removeMedia(body.id)); return true; }
      if (route === '/api/library/tags' && req.method === 'POST') {
        const updated = await store.setMediaTags(body.id, body.tags);
        json(res, 200, { ok: true, item: updated });
        return true;
      }
      if (route === '/api/memory' && req.method === 'GET') { json(res, 200, store.memory(url.searchParams.get('scope'))); return true; }
      if (route === '/api/memory' && req.method === 'POST') { const memory = await store.setMemory(body.scope, body); publish('memory', { scope: body.scope, revision: memory.revision }); json(res, 200, memory); return true; }
      if (route === '/api/memory/scopes' && req.method === 'GET') {
        const stored = store.listMemoryScopes();
        const qqScopes = typeof getQQScopes === 'function' ? getQQScopes() : [];
        json(res, 200, { ownerScope: OWNER_MEMORY_SCOPE, stored, qqScopes });
        return true;
      }
      if (route === '/api/memory/history' && req.method === 'GET') {
        const scope = url.searchParams.get('scope');
        const current = store.memory(scope);
        json(res, 200, { scope, currentRevision: current.revision, versions: store.memoryHistory(scope) });
        return true;
      }
      if (route === '/api/memory/restore' && req.method === 'POST') {
        const memory = await store.restoreMemoryVersion(body.scope, body.targetRevision, body.revision);
        publish('memory', { scope: body.scope, revision: memory.revision });
        json(res, 200, memory);
        return true;
      }
      if (route === '/api/memory/owner' && req.method === 'GET') { json(res, 200, { scope: OWNER_MEMORY_SCOPE, ...store.memory(OWNER_MEMORY_SCOPE) }); return true; }
      if (route === '/api/memory/owner' && req.method === 'POST') {
        const memory = await store.setMemory(OWNER_MEMORY_SCOPE, body);
        publish('memory', { scope: OWNER_MEMORY_SCOPE, revision: memory.revision });
        json(res, 200, { scope: OWNER_MEMORY_SCOPE, ...memory });
        return true;
      }
      if (route === '/api/memory/recall' && req.method === 'GET') {
        const scope = url.searchParams.get('scope') || OWNER_MEMORY_SCOPE;
        const query = url.searchParams.get('q') || '';
        const limit = Number(url.searchParams.get('limit')) || 8;
        let isQQScope = false;
        try { isQQScope = JSON.parse(scope)?.[0] === 'qq'; } catch {}
        // Never allow QQ scopes to pull owner global memory (F1 strict channel isolation).
        const includeOwner = !isQQScope && url.searchParams.get('includeOwner') === '1' && scope !== OWNER_MEMORY_SCOPE;
        const primary = store.memory(scope).facts.map(f => ({ ...f, scope }));
        const combined = includeOwner
          ? [...primary, ...store.memory(OWNER_MEMORY_SCOPE).facts.map(f => ({ ...f, scope: OWNER_MEMORY_SCOPE }))]
          : primary;
        const items = recallFacts(combined, query, { limit });
        json(res, 200, { scope, query, total: combined.length, items });
        return true;
      }
      if (route === '/api/presets' && req.method === 'GET') { json(res, 200, { presets: store.data.presets, voiceName }); return true; }
      if (route === '/api/presets' && req.method === 'POST') { json(res, 200, await store.preset(body)); return true; }
      if (route === '/api/presets/delete' && req.method === 'POST') { await store.removePreset(body.id); json(res, 200, { ok: true }); return true; }
      if (route === '/api/presets/resolve' && req.method === 'POST') {
        const avatar = String(body?.character || '').trim();
        const characterPreset = body?.characterPreset
          || (avatar ? store.data.presets.find(p => p.character === avatar && p.isCharacterDefault === true) || null : null);
        json(res, 200, resolveCharacterConfig({
          appDefaults: body?.appDefaults || {},
          characterPreset,
          sessionSettings: body?.sessionSettings || null,
          turnOverride: body?.turnOverride || null,
          channelPolicy: body?.channelPolicy || null,
        }));
        return true;
      }
      if (route === '/api/library' && req.method === 'GET') {
        if (!indexed || url.searchParams.get('refresh') === '1') await indexMedia();
        const query = (url.searchParams.get('q') || '').toLocaleLowerCase();
        const type = url.searchParams.get('type');
        const channel = url.searchParams.get('channel');
        const character = (url.searchParams.get('character') || '').toLocaleLowerCase();
        const model = (url.searchParams.get('model') || '').toLocaleLowerCase();
        const tag = (url.searchParams.get('tag') || '').toLocaleLowerCase();
        const from = Date.parse((url.searchParams.get('from') || '') + 'T00:00:00') || 0;
        const to = Date.parse((url.searchParams.get('to') || '') + 'T23:59:59.999') || Infinity;
        const allVisible = store.data.media.filter(m => !m.origin?.diagnostic);
        const facets = {
          characters: [...new Set(allVisible.map(m => m.origin?.name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
          models: [...new Set(allVisible.map(m => String(m.recipe?.engine || m.recipe?.workflow || m.recipe?.voice || '')).filter(Boolean))].sort(),
          tags: [...new Set(allVisible.flatMap(m => Array.isArray(m.tags) ? m.tags : []))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
        };
        const items = allVisible.filter(m => {
          if (m.created < from || m.created > to) return false;
          if (type && m.type !== type) return false;
          if (channel && m.channel !== channel) return false;
          if (character && String(m.origin?.name || '').toLocaleLowerCase() !== character) return false;
          if (model && String(m.recipe?.engine || m.recipe?.workflow || m.recipe?.voice || '').toLocaleLowerCase() !== model) return false;
          if (tag && !(Array.isArray(m.tags) && m.tags.some(t => t.toLocaleLowerCase() === tag))) return false;
          if (query && ![m.title, m.origin?.name, m.origin?.chatId, ...(m.tags || [])].join(' ').toLocaleLowerCase().includes(query)) return false;
          return true;
        }).sort((a, b) => b.created - a.created);
        const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
        json(res, 200, { items: items.slice(offset, offset + 40), total: items.length, next: offset + 40 < items.length ? offset + 40 : null, facets }); return true;
      }
      if (route === '/api/library' && req.method === 'POST') { json(res, 200, await store.addMedia(body)); return true; }
      return false;
    },
  };
}
