import { parentPort } from 'node:worker_threads';
import { scanChatFile } from './media-scan-core.mjs';

if (!parentPort) {
  throw new Error('media-scan-worker must run inside worker_threads');
}

const STREAM_CHUNK_SIZE = 512;
const cancelledJobs = new Set();

parentPort.on('message', async msg => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.kind === 'cancel') {
    if (msg.jobId !== undefined) cancelledJobs.add(msg.jobId);
    return;
  }
  if (msg.kind !== 'scan-batch') return;

  const { jobId, generation, tasks, cancelBuffer } = msg;
  const cancelView = cancelBuffer instanceof SharedArrayBuffer ? new Int32Array(cancelBuffer) : null;
  const isCancelled = () => cancelledJobs.has(jobId) || (cancelView !== null && Atomics.load(cancelView, 0) !== 0);

  const startedAt = performance.now();
  try {
    const filesMeta = [];
    for (const task of tasks) {
      if (isCancelled()) {
        const err = new Error('素材扫描已取消。');
        err.name = 'AbortError';
        err.code = 'CANCELLED';
        throw err;
      }
      const scanned = await scanChatFile(task, { isCancelled });
      filesMeta.push({ fileIndex: scanned.fileIndex, file: scanned.file, version: scanned.version });
      const list = scanned.candidates;
      for (let offset = 0; offset < list.length; offset += STREAM_CHUNK_SIZE) {
        if (isCancelled()) {
          const err = new Error('素材扫描已取消。');
          err.name = 'AbortError';
          err.code = 'CANCELLED';
          throw err;
        }
        parentPort.postMessage({
          kind: 'scan-chunk',
          jobId,
          generation,
          fileIndex: scanned.fileIndex,
          candidates: list.slice(offset, offset + STREAM_CHUNK_SIZE),
        });
      }
    }
    parentPort.postMessage({
      kind: 'scan-done',
      jobId,
      generation,
      ok: true,
      elapsedMs: Number((performance.now() - startedAt).toFixed(3)),
      filesMeta,
    });
  } catch (error) {
    parentPort.postMessage({
      kind: 'scan-done',
      jobId,
      generation,
      ok: false,
      cancelled: error?.name === 'AbortError' || error?.code === 'CANCELLED',
      error: error?.message || String(error),
    });
  } finally {
    cancelledJobs.delete(jobId);
  }
});
