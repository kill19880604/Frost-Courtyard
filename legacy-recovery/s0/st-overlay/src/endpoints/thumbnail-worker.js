import { parentPort } from 'node:worker_threads';
// Required so @jsquash/jpeg and other WASM codecs can fetch local file:// modules inside Node worker_threads.
import '../fetch-patch.js';
import { loadJimp, processThumbnailJob } from './thumbnail-core.js';

if (!parentPort) {
    throw new Error('thumbnail-worker must run inside worker_threads');
}

parentPort.on('message', async msg => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.kind === 'warmup') {
        try {
            const { Jimp, JimpMime } = await loadJimp();
            // Trigger lazy PNG/JPEG codec init inside the background worker before marking
            // the worker 'ready', so subsequent user requests pay zero codec startup cost.
            const tiny = new Jimp({ width: 2, height: 2, color: 0x000000ff });
            const tinyPng = await tiny.getBuffer(JimpMime.png);
            const decoded = await Jimp.read(tinyPng);
            decoded.cover({ w: 2, h: 2 });
            await decoded.getBuffer(JimpMime.jpeg, { quality: 80, jpegColorSpace: 'ycbcr' });
            parentPort.postMessage({ kind: 'warmed', ok: true });
        } catch (error) {
            parentPort.postMessage({ kind: 'warmed', ok: false, error: error?.message || String(error) });
        }
        return;
    }
    if (msg.kind !== 'thumb') return;
    const { jobId, generation, task } = msg;
    try {
        const result = await processThumbnailJob(task);
        if (result.success && result.buffer) {
            const out = new Uint8Array(result.buffer.buffer, result.buffer.byteOffset, result.buffer.byteLength);
            const owned = out.byteOffset === 0 && out.byteLength === out.buffer.byteLength ? out : out.slice();
            parentPort.postMessage(
                { kind: 'thumb-result', jobId, generation, ok: true, result: { success: true, aspectRatio: result.aspectRatio, resolution: result.resolution, bytes: owned } },
                [owned.buffer],
            );
        } else {
            parentPort.postMessage({ kind: 'thumb-result', jobId, generation, ok: true, result });
        }
    } catch (error) {
        parentPort.postMessage({
            kind: 'thumb-result',
            jobId,
            generation,
            ok: false,
            error: error?.message || String(error),
        });
    }
});
