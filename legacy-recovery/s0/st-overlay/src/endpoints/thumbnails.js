import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import express from 'express';
import sanitize from 'sanitize-filename';
import { imageSize as sizeOf } from 'image-size';

import { getConfigValue, invalidateFirefoxCache } from '../util.js';
import { getThumbnailResolution, isAnimatedWebP, isAnimatedApng, thumbnailDimensions as dimensions } from './image-metadata.js';
import {
    MAIN_THREAD_FAST_MAX_DECODE_BYTES,
    MAIN_THREAD_FAST_MAX_PIXELS,
    estimateDecodeBytes,
    parseThumbnailWorkers,
    processThumbnailJob,
    readImageDimensions,
    thumbnailVersionFromStat,
} from './thumbnail-core.js';

export const publicRouter = express.Router();
export const apiRouter = express.Router();

export const SKIPPED_EXTENSIONS = new Set(['.apng', '.mp4', '.webm', '.avi', '.mkv', '.flv', '.gif']);
export const ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.apng']);

const thumbnailsEnabled = !!getConfigValue('thumbnails.enabled', true, 'boolean');
const quality = Math.min(100, Math.max(1, parseInt(getConfigValue('thumbnails.quality', 95, 'number'))));
const pngFormat = String(getConfigValue('thumbnails.format', 'jpg')).toLowerCase().trim() === 'png';

const THUMB_WORKER_SCRIPT = new URL('./thumbnail-worker.js', import.meta.url);
const DEFAULT_SECONDARY_IDLE_MS = 15000;
const DEFAULT_PRIMARY_IDLE_MS = 90000;
const THUMB_TIMEOUT_MS = 20000;
const DEFAULT_DECODE_BUDGET_BYTES = 128 * 1024 * 1024;
const BURST_WINDOW_MS = 5000;

let configuredWorkers = parseThumbnailWorkers();
let secondaryIdleMs = DEFAULT_SECONDARY_IDLE_MS;
let primaryIdleMs = DEFAULT_PRIMARY_IDLE_MS;
let maxDecodeBudgetBytes = DEFAULT_DECODE_BUDGET_BYTES;
let maxWaitOverride = null;
let poolClosed = false;
let poolGeneration = 1;
let nextJobId = 1;
let tmpFileSeq = 0;
let secondaryIdleTimer = null;
let primaryIdleTimer = null;
let spawnedTotal = 0;
let fallbackCount = 0;
let dedupHits = 0;
let staleDrops = 0;
let queuePeak = 0;
let waitQueuePeak = 0;
let queueRejections = 0;
let activeDecodeBytes = 0;
let peakDecodeBytes = 0;
let prefetchEvictions = 0;
let beforeCommitHook = null;

const workerPool = [];
const jobQueue = [];
const waitQueue = [];
const pendingWorkerJobs = new Map();
const inFlightThumbnails = new Map();
const targetEpoch = new Map();
const activeGenerations = new Set();
const recentMissTimes = [];

function normalizeTargetKey(filePath) {
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function bumpTargetEpoch(filePath) {
    const key = normalizeTargetKey(filePath);
    const next = (targetEpoch.get(key) || 0) + 1;
    targetEpoch.set(key, next);
    return next;
}

function getTargetEpoch(filePath) {
    return targetEpoch.get(normalizeTargetKey(filePath)) || 0;
}

function maxQueueCapacity() {
    return Math.max(2, configuredWorkers * 2);
}

function maxWaitCapacity() {
    if (maxWaitOverride !== null) return maxWaitOverride;
    return Math.max(4, configuredWorkers * 6);
}

function clearIdleTimers() {
    if (secondaryIdleTimer) { clearTimeout(secondaryIdleTimer); secondaryIdleTimer = null; }
    if (primaryIdleTimer) { clearTimeout(primaryIdleTimer); primaryIdleTimer = null; }
}

function recordMissAndCheckBurst() {
    const now = Date.now();
    recentMissTimes.push(now);
    while (recentMissTimes.length && now - recentMissTimes[0] > BURST_WINDOW_MS) {
        recentMissTimes.shift();
    }
    return recentMissTimes.length >= 2;
}

function scheduleIdleReclaim() {
    clearIdleTimers();
    if (!workerPool.length || jobQueue.length > 0 || waitQueue.length > 0 || pendingWorkerJobs.size > 0 || poolClosed) return;
    for (const slot of workerPool) {
        if (!slot.busy) slot.worker.unref();
    }
    if (workerPool.some(s => s.warming)) return;

    if (workerPool.length > 1) {
        secondaryIdleTimer = setTimeout(() => {
            secondaryIdleTimer = null;
            if (poolClosed || jobQueue.length > 0 || waitQueue.length > 0 || pendingWorkerJobs.size > 0 || workerPool.some(s => s.warming)) return;
            void reclaimIdleThumbnailWorkers({ keepOne: true });
        }, secondaryIdleMs);
        secondaryIdleTimer.unref?.();
    }

    primaryIdleTimer = setTimeout(() => {
        primaryIdleTimer = null;
        if (poolClosed || jobQueue.length > 0 || waitQueue.length > 0 || pendingWorkerJobs.size > 0 || workerPool.some(s => s.warming)) return;
        void reclaimIdleThumbnailWorkers({ keepOne: false });
    }, primaryIdleMs);
    primaryIdleTimer.unref?.();
}

function releaseDecodeBytes(bytes) {
    if (bytes > 0) {
        activeDecodeBytes = Math.max(0, activeDecodeBytes - bytes);
    }
}

function rejectSlotJobs(slot, error) {
    for (const [jobId, entry] of pendingWorkerJobs) {
        if (entry.slot !== slot) continue;
        clearTimeout(entry.timer);
        pendingWorkerJobs.delete(jobId);
        releaseDecodeBytes(entry.decodeBytes);
        slot.busy = false;
        entry.reject(error);
    }
}

function createWorkerSlot({ warmup = false } = {}) {
    if (poolClosed) throw Object.assign(new Error('Thumbnail worker pool closed'), { name: 'AbortError' });
    const worker = new Worker(THUMB_WORKER_SCRIPT);
    spawnedTotal += 1;
    const slot = {
        worker,
        state: 'starting',
        busy: false,
        dead: false,
        warmed: false,
        warming: Boolean(warmup),
    };
    worker.on('message', msg => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.kind === 'warmed') {
            slot.warming = false;
            if (msg.ok && !slot.dead) {
                slot.warmed = true;
                slot.state = 'ready';
                promoteWaitersAndDrain();
                scheduleIdleReclaim();
            } else if (!msg.ok && !slot.dead) {
                slot.dead = true;
                slot.state = 'dead';
                slot.warmed = false;
                const idx = workerPool.indexOf(slot);
                if (idx !== -1) workerPool.splice(idx, 1);
                void slot.worker.terminate();
                promoteWaitersAndDrain();
            }
            return;
        }
        if (msg.kind !== 'thumb-result' && msg.jobId === undefined) return;
        const entry = pendingWorkerJobs.get(msg.jobId);
        if (!entry) return;
        clearTimeout(entry.timer);
        pendingWorkerJobs.delete(msg.jobId);
        releaseDecodeBytes(entry.decodeBytes);
        slot.busy = false;
        slot.warming = false;
        if (!slot.dead) {
            slot.warmed = true;
            slot.state = 'ready';
        }
        if (poolClosed || msg.generation !== entry.generation || entry.generation !== poolGeneration) {
            entry.reject(Object.assign(new Error('Thumbnail job cancelled'), { name: 'AbortError' }));
        } else if (!msg.ok) {
            entry.reject(new Error(msg.error || 'Thumbnail worker failed'));
        } else {
            entry.resolve(msg.result);
        }
        promoteWaitersAndDrain();
    });
    worker.on('error', err => {
        slot.dead = true;
        slot.busy = false;
        slot.warming = false;
        slot.warmed = false;
        slot.state = 'dead';
        const idx = workerPool.indexOf(slot);
        if (idx !== -1) workerPool.splice(idx, 1);
        rejectSlotJobs(slot, err);
        promoteWaitersAndDrain();
    });
    worker.on('exit', code => {
        slot.dead = true;
        slot.busy = false;
        slot.warming = false;
        slot.warmed = false;
        slot.state = 'dead';
        const idx = workerPool.indexOf(slot);
        if (idx !== -1) workerPool.splice(idx, 1);
        const err = code === 0
            ? Object.assign(new Error('Thumbnail worker stopped'), { name: 'AbortError' })
            : new Error(`Thumbnail worker exited with code ${code}`);
        rejectSlotJobs(slot, err);
        promoteWaitersAndDrain();
    });
    workerPool.push(slot);
    if (warmup) {
        worker.unref();
        try { worker.postMessage({ kind: 'warmup' }); } catch {}
    }
    return slot;
}

function warmOneWorkerInBackground() {
    if (poolClosed || configuredWorkers <= 0 || workerPool.length > 0) return;
    try {
        createWorkerSlot({ warmup: true });
    } catch {
        // Best-effort background warmup; ignore if pool closed mid-call.
    }
}

function evictFromQueue(queue) {
    const staleIdx = queue.findIndex(item => item.cancelled || item.generation !== poolGeneration);
    if (staleIdx !== -1) {
        const [stale] = queue.splice(staleIdx, 1);
        stale.reject(Object.assign(new Error('Thumbnail job cancelled'), { name: 'AbortError' }));
        return true;
    }
    const prefetchIdx = queue.findIndex(item => item.prefetch);
    if (prefetchIdx !== -1) {
        const [evicted] = queue.splice(prefetchIdx, 1);
        prefetchEvictions += 1;
        evicted.reject(Object.assign(new Error('Thumbnail prefetch evicted'), { name: 'AbortError' }));
        return true;
    }
    return false;
}

function promoteWaitersAndDrain() {
    if (poolClosed || configuredWorkers <= 0) {
        const abortErr = Object.assign(new Error('Thumbnail worker pool closed'), { name: 'AbortError' });
        while (waitQueue.length > 0) waitQueue.shift().reject(abortErr);
        while (jobQueue.length > 0) jobQueue.shift().reject(abortErr);
        return;
    }
    const cap = maxQueueCapacity();
    while (jobQueue.length < cap && waitQueue.length > 0) {
        const waiter = waitQueue.shift();
        if (waiter.cancelled || waiter.generation !== poolGeneration) {
            waiter.reject(Object.assign(new Error('Thumbnail job cancelled'), { name: 'AbortError' }));
            continue;
        }
        jobQueue.push(waiter);
        if (jobQueue.length > queuePeak) queuePeak = jobQueue.length;
    }
    drainQueue();
}

function drainQueue() {
    if (poolClosed || configuredWorkers <= 0) {
        const abortErr = Object.assign(new Error('Thumbnail worker pool closed'), { name: 'AbortError' });
        while (jobQueue.length > 0) jobQueue.shift().reject(abortErr);
        return;
    }
    while (jobQueue.length > 0) {
        // Purge cancelled/stale head entries first.
        if (jobQueue[0].cancelled || jobQueue[0].generation !== poolGeneration) {
            const stale = jobQueue.shift();
            stale.reject(Object.assign(new Error('Thumbnail job stale'), { name: 'AbortError' }));
            continue;
        }
        const nextBytes = jobQueue[0].decodeBytes || 0;
        // Enforce decoded pixel memory budget while allowing a single oversized image to proceed when idle.
        if (activeDecodeBytes > 0 && activeDecodeBytes + nextBytes > maxDecodeBudgetBytes) {
            break;
        }
        let slot = workerPool.find(s => !s.busy && !s.dead && s.state === 'ready');
        if (!slot) slot = workerPool.find(s => !s.busy && !s.dead);
        if (!slot && workerPool.length < configuredWorkers) {
            slot = createWorkerSlot();
        }
        if (!slot) break;
        clearIdleTimers();
        const item = jobQueue.shift();
        if (item.cancelled || item.generation !== poolGeneration) {
            item.reject(Object.assign(new Error('Thumbnail job stale'), { name: 'AbortError' }));
            continue;
        }
        const jobId = nextJobId++;
        slot.worker.ref();
        slot.busy = true;
        activeDecodeBytes += nextBytes;
        if (activeDecodeBytes > peakDecodeBytes) peakDecodeBytes = activeDecodeBytes;
        const timer = setTimeout(() => {
            if (!pendingWorkerJobs.has(jobId)) return;
            pendingWorkerJobs.delete(jobId);
            releaseDecodeBytes(nextBytes);
            slot.dead = true;
            slot.busy = false;
            slot.warming = false;
            slot.warmed = false;
            slot.state = 'dead';
            const idx = workerPool.indexOf(slot);
            if (idx !== -1) workerPool.splice(idx, 1);
            void slot.worker.terminate();
            item.reject(new Error('Thumbnail worker timed out'));
            promoteWaitersAndDrain();
        }, THUMB_TIMEOUT_MS);
        timer.unref?.();
        pendingWorkerJobs.set(jobId, {
            slot,
            generation: item.generation,
            decodeBytes: nextBytes,
            timer,
            resolve: item.resolve,
            reject: item.reject,
        });
        slot.worker.postMessage({ kind: 'thumb', jobId, generation: item.generation, task: item.task });
    }
    if (jobQueue.length < maxQueueCapacity() && waitQueue.length > 0 && !poolClosed) {
        // Refill bounded queue as jobs move onto workers.
        const cap = maxQueueCapacity();
        while (jobQueue.length < cap && waitQueue.length > 0) {
            const waiter = waitQueue.shift();
            if (waiter.cancelled || waiter.generation !== poolGeneration) {
                waiter.reject(Object.assign(new Error('Thumbnail job cancelled'), { name: 'AbortError' }));
                continue;
            }
            jobQueue.push(waiter);
            if (jobQueue.length > queuePeak) queuePeak = jobQueue.length;
        }
    }
    scheduleIdleReclaim();
}

function runThumbnailTask(task, { startGen, decodeBytes = 0, pixels = 0, prefetch = false, cancelRef = null } = {}) {
    if (poolClosed || startGen !== poolGeneration || cancelRef?.aborted) {
        return Promise.reject(Object.assign(new Error('Thumbnail worker pool closed'), { name: 'AbortError' }));
    }
    if (configuredWorkers <= 0) {
        return processThumbnailJob(task);
    }

    const isBurst = recordMissAndCheckBurst();
    const hasReadyWorker = workerPool.some(s => !s.dead && s.state === 'ready');
    const smallEnoughForMainThread = pixels > 0
        ? pixels <= MAIN_THREAD_FAST_MAX_PIXELS
        : decodeBytes <= MAIN_THREAD_FAST_MAX_DECODE_BYTES;
    const solitaryCold = !hasReadyWorker
        && smallEnoughForMainThread
        && activeGenerations.size <= 1
        && inFlightThumbnails.size <= 1
        && pendingWorkerJobs.size === 0
        && jobQueue.length === 0
        && waitQueue.length === 0;

    // Avoid cold Worker Jimp-WASM startup latency for an isolated normal-sized thumbnail
    // even while a background worker is still in 'starting' state; large images and bursts
    // always offload to Workers so the main event loop never stalls.
    if (solitaryCold && !prefetch) {
        if (isBurst && workerPool.length === 0) {
            return processThumbnailJob(task).finally(() => {
                if (!poolClosed && startGen === poolGeneration && workerPool.length === 0) {
                    setImmediate(() => warmOneWorkerInBackground());
                }
            });
        }
        return processThumbnailJob(task);
    }

    return new Promise((resolve, reject) => {
        if (poolClosed || startGen !== poolGeneration || cancelRef?.aborted) {
            reject(Object.assign(new Error('Thumbnail worker pool closed'), { name: 'AbortError' }));
            return;
        }
        const entry = {
            generation: startGen,
            task,
            decodeBytes,
            prefetch,
            cancelled: false,
            resolve,
            reject,
        };
        if (cancelRef) {
            cancelRef.cancel = () => {
                entry.cancelled = true;
                const jIdx = jobQueue.indexOf(entry);
                if (jIdx !== -1) {
                    jobQueue.splice(jIdx, 1);
                    reject(Object.assign(new Error('Thumbnail job cancelled'), { name: 'AbortError' }));
                    promoteWaitersAndDrain();
                    return;
                }
                const wIdx = waitQueue.indexOf(entry);
                if (wIdx !== -1) {
                    waitQueue.splice(wIdx, 1);
                    reject(Object.assign(new Error('Thumbnail job cancelled'), { name: 'AbortError' }));
                }
            };
        }
        const cap = maxQueueCapacity();
        if (jobQueue.length < cap || evictFromQueue(jobQueue)) {
            jobQueue.push(entry);
            if (jobQueue.length > queuePeak) queuePeak = jobQueue.length;
            drainQueue();
        } else if (prefetch) {
            prefetchEvictions += 1;
            reject(Object.assign(new Error('Thumbnail queue busy, prefetch skipped'), { name: 'AbortError' }));
        } else if (waitQueue.length < maxWaitCapacity() || evictFromQueue(waitQueue)) {
            waitQueue.push(entry);
            if (waitQueue.length > waitQueuePeak) waitQueuePeak = waitQueue.length;
            drainQueue();
        } else {
            queueRejections += 1;
            reject(Object.assign(new Error('Thumbnail wait queue full'), { name: 'AbortError', code: 'THUMBNAIL_QUEUE_FULL' }));
        }
    }).catch(async err => {
        if (poolClosed || startGen !== poolGeneration || err?.name === 'AbortError' || cancelRef?.aborted) throw err;
        fallbackCount += 1;
        return processThumbnailJob(task);
    });
}

/**
 * Idle worker contraction: terminates excess or all idle workers while keeping the pool open for future wake-ups.
 */
export async function reclaimIdleThumbnailWorkers({ keepOne = false } = {}) {
    clearIdleTimers();
    if (pendingWorkerJobs.size > 0 || jobQueue.length > 0 || waitQueue.length > 0) return;
    const targetRemaining = keepOne ? 1 : 0;
    if (workerPool.length <= targetRemaining) {
        if (workerPool.length > 0 && !poolClosed) scheduleIdleReclaim();
        return;
    }
    const toStop = workerPool.splice(targetRemaining);
    await Promise.allSettled(toStop.map(slot => {
        slot.dead = true;
        slot.busy = false;
        slot.warming = false;
        slot.warmed = false;
        slot.state = 'dead';
        return slot.worker.terminate();
    }));
    if (workerPool.length > 0 && !poolClosed) scheduleIdleReclaim();
}

/**
 * Permanent shutdown: stops accepting new tasks, invalidates active generations,
 * terminates workers, and awaits all in-flight operations before returning.
 */
export async function closeThumbnailWorkers() {
    poolClosed = true;
    clearIdleTimers();
    poolGeneration += 1;
    const abortErr = Object.assign(new Error('Thumbnail worker pool closed'), { name: 'AbortError' });
    while (waitQueue.length > 0) waitQueue.shift().reject(abortErr);
    while (jobQueue.length > 0) jobQueue.shift().reject(abortErr);
    const terminateAll = async () => {
        const slots = workerPool.splice(0);
        await Promise.allSettled(slots.map(slot => {
            slot.dead = true;
            slot.busy = false;
            slot.warming = false;
            slot.warmed = false;
            slot.state = 'dead';
            rejectSlotJobs(slot, abortErr);
            return slot.worker.terminate();
        }));
    };
    await terminateAll();
    await Promise.allSettled([...activeGenerations]);
    await terminateAll();
    activeDecodeBytes = 0;
}

export function setThumbnailWorkersForTest(count, { allowBenchmark4 = false, secondaryIdle, primaryIdle, decodeBudgetBytes, maxWaitSize, beforeCommit } = {}) {
    configuredWorkers = parseThumbnailWorkers(String(count), { allowBenchmark4 });
    poolClosed = false;
    poolGeneration += 1;
    if (secondaryIdle !== undefined) secondaryIdleMs = Math.max(10, Number(secondaryIdle));
    if (primaryIdle !== undefined) primaryIdleMs = Math.max(10, Number(primaryIdle));
    if (decodeBudgetBytes !== undefined) maxDecodeBudgetBytes = Math.max(1024 * 1024, Number(decodeBudgetBytes));
    if (maxWaitSize !== undefined) maxWaitOverride = maxWaitSize === null ? null : Math.max(0, Number(maxWaitSize));
    if (beforeCommit !== undefined) beforeCommitHook = beforeCommit;
    return configuredWorkers;
}

export function resetThumbnailStatsForTest() {
    queuePeak = 0;
    waitQueuePeak = 0;
    queueRejections = 0;
    peakDecodeBytes = 0;
    prefetchEvictions = 0;
    dedupHits = 0;
    staleDrops = 0;
    fallbackCount = 0;
    recentMissTimes.length = 0;
}

export function thumbnailWorkerStats() {
    return {
        configuredWorkers,
        activeWorkers: workerPool.length,
        startingWorkers: workerPool.filter(s => !s.dead && s.state === 'starting').length,
        readyWorkers: workerPool.filter(s => !s.dead && s.state === 'ready').length,
        queuedJobs: jobQueue.length,
        waitingProducers: waitQueue.length,
        maxQueueSize: maxQueueCapacity(),
        maxWaitSize: maxWaitCapacity(),
        queuePeak,
        waitQueuePeak,
        queueRejections,
        activeDecodeBytes,
        peakDecodeBytes,
        maxDecodeBytes: maxDecodeBudgetBytes,
        prefetchEvictions,
        inFlightCount: inFlightThumbnails.size,
        spawnedTotal,
        fallbackCount,
        dedupHits,
        staleDrops,
        poolClosed,
    };
}

globalThis.__stCloseThumbnailWorkers = closeThumbnailWorkers;

function getThumbnailFolder(directories, type) {
    switch (type) {
        case 'bg': return directories.thumbnailsBg;
        case 'avatar': return directories.thumbnailsAvatar;
        case 'persona': return directories.thumbnailsPersona;
    }
    return undefined;
}

function getOriginalFolder(directories, type) {
    switch (type) {
        case 'bg': return directories.backgrounds;
        case 'avatar': return directories.characters;
        case 'persona': return directories.avatars;
    }
    return undefined;
}

// The source and encoding settings must match the exact cached image.
// An interrupted two-file publish leaves a different inode, hence a miss.
function versionFile(cache) {
    return path.join(path.dirname(cache), '.versions', path.basename(cache));
}

function cacheRecord(source, type, image) {
    return [source, dimensions[type], pngFormat, quality, image.ino, image.size, image.mtimeMs].join('|');
}

async function cacheMatches(cache, source, type) {
    try {
        const [image, record] = await Promise.all([
            fs.promises.stat(cache),
            fs.promises.readFile(versionFile(cache), 'utf8'),
        ]);
        return record === cacheRecord(source, type, image);
    } catch {
        return false;
    }
}

export function invalidateThumbnail(directories, type, file) {
    const folder = getThumbnailFolder(directories, type);
    if (folder === undefined) throw new Error('Invalid thumbnail type');

    const pathToThumbnail = path.join(folder, sanitize(file));
    bumpTargetEpoch(pathToThumbnail);

    for (const target of [pathToThumbnail, versionFile(pathToThumbnail)]) {
        try {
            fs.unlinkSync(target);
        } catch (err) {
            if (err?.code !== 'ENOENT') throw err;
        }
    }
}

function invalidateThumbnailSafe(directories, type, file) {
    try {
        invalidateThumbnail(directories, type, file);
    } catch {
        // Best-effort cache cleanup on missing source.
    }
}

async function statOriginal(filePath) {
    try {
        return { stat: await fs.promises.stat(filePath), missing: false, error: null };
    } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
            return { stat: null, missing: true, error };
        }
        return { stat: null, missing: false, error };
    }
}

function subscribeToFlight(flightKey, entry, signal) {
    if (!signal) return entry.promise;
    if (signal.aborted) {
        entry.subscribers -= 1;
        if (entry.subscribers <= 0) {
            entry.cancelRef.aborted = true;
            if (inFlightThumbnails.get(flightKey) === entry) inFlightThumbnails.delete(flightKey);
            entry.cancelRef.cancel?.();
        }
        return Promise.resolve({ path: null, aspectRatio: null, resolution: null, cancelled: true });
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
            if (settled) return;
            settled = true;
            entry.subscribers -= 1;
            if (entry.subscribers <= 0) {
                entry.cancelRef.aborted = true;
                if (inFlightThumbnails.get(flightKey) === entry) inFlightThumbnails.delete(flightKey);
                entry.cancelRef.cancel?.();
            }
            resolve({ path: null, aspectRatio: null, resolution: null, cancelled: true });
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.promise.then(
            value => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            err => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                reject(err);
            },
        );
    });
}

export async function generateThumbnail(directories, type, file, forceGenerate = false, isKnownAnimated = null, options = {}) {
    if (isKnownAnimated || poolClosed) {
        return { path: null, aspectRatio: null, resolution: null };
    }

    const thumbnailFolder = getThumbnailFolder(directories, type);
    const originalFolder = getOriginalFolder(directories, type);
    if (thumbnailFolder === undefined || originalFolder === undefined) throw new Error('Invalid thumbnail type');

    const pathToCachedFile = path.join(thumbnailFolder, file);
    const targetKey = normalizeTargetKey(pathToCachedFile);
    const startEpoch = getTargetEpoch(pathToCachedFile);
    const startGen = poolGeneration;
    const { signal = null, prefetch = false } = options || {};

    if (signal?.aborted) {
        return { path: null, aspectRatio: null, resolution: null, cancelled: true };
    }

    let opPromise;
    opPromise = (async () => {
        try {
            const pathToOriginalFile = path.join(originalFolder, file);
            const orig = await statOriginal(pathToOriginalFile);
            if (poolClosed || startGen !== poolGeneration || signal?.aborted) {
                return { path: null, aspectRatio: null, resolution: null, cancelled: Boolean(signal?.aborted) };
            }
            if (orig.missing) {
                invalidateThumbnailSafe(directories, type, file);
                console.error(`[generateThumbnail] Cannot generate thumbnail, original file not found: ${pathToOriginalFile}`);
                return { path: null, aspectRatio: null, resolution: null, missingOriginal: true };
            }
            if (orig.error) {
                console.error(`[generateThumbnail] Temporary access error stating original file ${pathToOriginalFile}:`, orig.error);
                return { path: null, aspectRatio: null, resolution: null, error: orig.error };
            }
            const originalStat = orig.stat;

            const srcVersion = thumbnailVersionFromStat(originalStat);
            if (!forceGenerate && await cacheMatches(pathToCachedFile, srcVersion, type)) {
                if (poolClosed || startGen !== poolGeneration || signal?.aborted || getTargetEpoch(pathToCachedFile) !== startEpoch) {
                    return { path: null, aspectRatio: null, resolution: null, cancelled: Boolean(signal?.aborted) };
                }
                const hit = { path: pathToCachedFile, resolution: getThumbnailResolution(type) };
                if (options?.pathOnly) return { ...hit, srcVersion };
                try {
                    const { width, height } = sizeOf(await fs.promises.readFile(pathToCachedFile));
                    return { ...hit, aspectRatio: height > 0 ? width / height : 1 };
                } catch {
                    // Regenerate a missing or damaged cached image below.
                }
            }

            const fileExtension = path.extname(file).toLowerCase();
            if (SKIPPED_EXTENSIONS.has(fileExtension)) {
                return { path: null, aspectRatio: null, resolution: null };
            }

            // Always read header dimensions before decode/queue admission (including JPEG and isKnownAnimated === false).
            let estDims = null;
            let header = null;
            try {
                const probe = await readImageDimensions(pathToOriginalFile, originalStat.size);
                estDims = probe.dims;
                header = probe.header;
            } catch (err) {
                if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
                    invalidateThumbnailSafe(directories, type, file);
                    return { path: null, aspectRatio: null, resolution: null, missingOriginal: true };
                }
                if (err?.code) {
                    return { path: null, aspectRatio: null, resolution: null, error: err };
                }
            }
            if (poolClosed || startGen !== poolGeneration || signal?.aborted) {
                return { path: null, aspectRatio: null, resolution: null, cancelled: Boolean(signal?.aborted) };
            }

            if (isKnownAnimated !== false && header) {
                if (fileExtension === '.webp' && isAnimatedWebP(header)) {
                    return { path: null, aspectRatio: null, resolution: null };
                }
                if (fileExtension === '.png' && isAnimatedApng(header)) {
                    return { path: null, aspectRatio: null, resolution: null };
                }
            }

            if (getTargetEpoch(pathToCachedFile) !== startEpoch) {
                staleDrops += 1;
                return { path: null, aspectRatio: null, resolution: null };
            }

            const estPixels = (estDims?.width > 0 && estDims?.height > 0) ? (estDims.width * estDims.height) : 0;
            const decodeBytes = estimateDecodeBytes(estDims?.width, estDims?.height, originalStat.size);

            const resolution = getThumbnailResolution(type);
            // Coalesce by normalized target path, invalidation epoch, source version, and output parameters.
            const flightKey = `${targetKey}\0${startEpoch}\0${srcVersion}\0${pngFormat ? 'png' : 'jpg'}\0${quality}\0${resolution}\0${forceGenerate ? 1 : 0}`;
            const existing = inFlightThumbnails.get(flightKey);
            if (existing && !existing.cancelRef.aborted) {
                dedupHits += 1;
                existing.subscribers += 1;
                return await subscribeToFlight(flightKey, existing, signal);
            }

            const cancelRef = { aborted: false, cancel: null };
            const entry = { subscribers: 1, cancelRef, promise: null };
            entry.promise = (async () => {
                const result = await processSingleImage(file, originalFolder, thumbnailFolder, type, {
                    expectedVersion: srcVersion,
                    startEpoch,
                    startGen,
                    resolution,
                    decodeBytes,
                    pixels: estPixels,
                    prefetch,
                    cancelRef,
                });
                if (result.success) {
                    return { path: pathToCachedFile, aspectRatio: result.aspectRatio ?? null, resolution: result.resolution ?? null, srcVersion };
                }
                if (result.overload) {
                    return { path: null, aspectRatio: null, resolution: null, overload: true };
                }
                if (result.stale || result.cancelled) {
                    return { path: null, aspectRatio: null, resolution: null, cancelled: Boolean(result.cancelled) };
                }
                console.error(`[generateThumbnail] Failed to process image ${file}:`, result.error);
                return { path: null, aspectRatio: null, resolution: null };
            })().finally(() => {
                if (inFlightThumbnails.get(flightKey) === entry) {
                    inFlightThumbnails.delete(flightKey);
                }
            });
            inFlightThumbnails.set(flightKey, entry);

            return await subscribeToFlight(flightKey, entry, signal);
        } catch (error) {
            if (error?.code === 'THUMBNAIL_QUEUE_FULL') {
                return { path: null, aspectRatio: null, resolution: null, overload: true };
            }
            if (error?.name === 'AbortError') {
                return { path: null, aspectRatio: null, resolution: null, cancelled: true };
            }
            console.error(`[generateThumbnail] Unexpected error processing ${file}:`, error);
            return { path: null, aspectRatio: null, resolution: null };
        }
    })();

    activeGenerations.add(opPromise);
    try {
        const result = await opPromise;
        if (options?.pathOnly || !result.srcVersion) return result;
        return { path: result.path, aspectRatio: result.aspectRatio, resolution: result.resolution };
    } finally {
        activeGenerations.delete(opPromise);
    }
}

async function processSingleImage(file, originalFolder, thumbnailFolder, type, { expectedVersion, startEpoch, startGen, resolution, decodeBytes = 0, pixels = 0, prefetch = false, cancelRef = null } = {}) {
    const pathToOriginalFile = path.join(originalFolder, file);
    const pathToCachedFile = path.join(thumbnailFolder, file);
    let tmpFile = null;

    try {
        const targetDims = dimensions[type];
        const res = resolution ?? getThumbnailResolution(type);
        const result = await runThumbnailTask({
            file,
            originalFolder,
            type,
            targetDims,
            quality,
            pngFormat,
            resolution: res,
        }, { startGen, decodeBytes, pixels, prefetch, cancelRef });
        if (!result.success) {
            console.warn(`[Thumbnails] Failed to process image ${file}:`, result.error);
            return { success: false, filename: file, error: result.error };
        }

        if (cancelRef?.aborted) {
            return { success: false, cancelled: true, filename: file, error: 'Thumbnail request cancelled' };
        }
        if (poolClosed || startGen !== poolGeneration || getTargetEpoch(pathToCachedFile) !== startEpoch) {
            staleDrops += 1;
            return { success: false, stale: true, filename: file, error: 'Thumbnail invalidated or pool closed' };
        }

        const rawBytes = result.buffer || result.bytes;
        const outBuffer = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
        const recordFile = versionFile(pathToCachedFile);
        await fs.promises.mkdir(path.dirname(recordFile), { recursive: true });
        tmpFile = `${pathToCachedFile}.${process.pid}.${++tmpFileSeq}.tmp`;
        await fs.promises.writeFile(tmpFile, outBuffer);
        const record = cacheRecord(expectedVersion, type, await fs.promises.stat(tmpFile));
        await fs.promises.writeFile(tmpFile + '.version', record);

        if (typeof beforeCommitHook === 'function') {
            await beforeCommitHook({ file, pathToCachedFile, pathToOriginalFile, startEpoch });
        }

        // Single synchronous commit step: checks cancellation, pool status, invalidation epoch, and source version right before atomic rename.
        if (cancelRef?.aborted) {
            return { success: false, cancelled: true, filename: file, error: 'Thumbnail request cancelled before publish' };
        }
        let canPublish = !poolClosed && startGen === poolGeneration && getTargetEpoch(pathToCachedFile) === startEpoch;
        if (canPublish && expectedVersion !== undefined) {
            try {
                const currentStat = fs.statSync(pathToOriginalFile);
                if (thumbnailVersionFromStat(currentStat) !== expectedVersion) {
                    canPublish = false;
                }
            } catch {
                canPublish = false;
            }
        }
        if (!canPublish) {
            staleDrops += 1;
            return { success: false, stale: true, filename: file, error: 'Source image updated or invalidated before publish' };
        }

        fs.renameSync(tmpFile, pathToCachedFile);
        fs.renameSync(tmpFile + '.version', recordFile);
        tmpFile = null;
        return { success: true, aspectRatio: result.aspectRatio, resolution: result.resolution };
    } catch (error) {
        if (error?.code === 'THUMBNAIL_QUEUE_FULL') {
            return { success: false, overload: true, filename: file, error: error.message };
        }
        if (error?.name === 'AbortError') {
            return { success: false, cancelled: true, filename: file, error: error.message };
        }
        console.warn(`[Thumbnails] Failed to process image ${file}:`, error);
        return { success: false, filename: file, error: error.message };
    } finally {
        if (tmpFile) {
            await Promise.all([tmpFile, tmpFile + '.version'].map(p => fs.promises.unlink(p).catch(() => {})));
        }
    }
}

publicRouter.get('/', async function (request, response) {
    const abortController = new AbortController();
    const abortIfIncomplete = () => {
        if (!response.writableEnded && !abortController.signal.aborted) {
            abortController.abort();
        }
    };
    request.once('aborted', abortIfIncomplete);
    response.once('close', abortIfIncomplete);

    try {
        const { file: rawFile, type, animated } = request.query;
        if (typeof rawFile !== 'string' || typeof type !== 'string') return response.sendStatus(400);
        if (!(type === 'bg' || type === 'avatar' || type === 'persona')) {
            return response.sendStatus(400);
        }

        const file = sanitize(rawFile);
        if (file !== rawFile) return response.sendStatus(403);

        const serveOriginal = () => {
            if (abortController.signal.aborted || response.destroyed || response.writableEnded) return;
            const folder = getOriginalFolder(request.user.directories, type);
            const pathToOriginalFile = path.resolve(path.join(folder, file));
            if (!fs.existsSync(pathToOriginalFile)) return response.sendStatus(404);
            invalidateFirefoxCache(pathToOriginalFile, request, response);
            return response.sendFile(pathToOriginalFile);
        };

        if (!thumbnailsEnabled) {
            return serveOriginal();
        }

        const animatedEnabled = animated === 'true';
        const fileExtension = path.extname(file).toLowerCase();
        const isAnimatedFormat = SKIPPED_EXTENSIONS.has(fileExtension);

        if (animatedEnabled && isAnimatedFormat) {
            return serveOriginal();
        }

        if (fileExtension === '.gif') {
            return serveOriginal();
        }

        const thumbnailFolder = getThumbnailFolder(request.user.directories, type);
        const originalFolder = getOriginalFolder(request.user.directories, type);
        const pathToCachedFile = path.join(thumbnailFolder, file);
        const pathToOriginalFile = path.join(originalFolder, file);

        const result = await generateThumbnail(request.user.directories, type, file, false, null, {
            signal: abortController.signal, pathOnly: true,
        });
        if (abortController.signal.aborted || response.destroyed || response.writableEnded) return;
        if (result.missingOriginal) return response.sendStatus(404);
        if (result.overload || result.cancelled) {
            return response.status(503).set('Retry-After', '1').end();
        }
        if (result.error) {
            return response.sendStatus(['EACCES', 'EPERM'].includes(result.error.code) ? 403 : 503);
        }
        if (!result.path) return serveOriginal();

        const origCheck = await statOriginal(pathToOriginalFile);
        if (abortController.signal.aborted || response.destroyed || response.writableEnded) return;
        if (origCheck.missing) {
            invalidateThumbnailSafe(request.user.directories, type, file);
            return response.sendStatus(404);
        }
        if (origCheck.error) {
            const status = (origCheck.error.code === 'EACCES' || origCheck.error.code === 'EPERM') ? 403 : 503;
            return response.sendStatus(status);
        }

        if (thumbnailVersionFromStat(origCheck.stat) !== result.srcVersion) return serveOriginal();
        if (fs.existsSync(pathToCachedFile)) {
            invalidateFirefoxCache(pathToCachedFile, request, response);
            return response.sendFile(file, { root: thumbnailFolder, dotfiles: 'allow' });
        }

        return response.sendStatus(404);
    } catch (error) {
        if (abortController.signal.aborted || response.destroyed || response.writableEnded) return;
        console.error('Failed getting thumbnail', error);
        return response.sendStatus(500);
    } finally {
        request.off('aborted', abortIfIncomplete);
        response.off('close', abortIfIncomplete);
    }
});

export const router = express.Router();
router.use(publicRouter);
router.use(apiRouter);
