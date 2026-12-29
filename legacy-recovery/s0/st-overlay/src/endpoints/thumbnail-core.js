import fs from 'node:fs';
import path from 'node:path';
import { imageSize as sizeOf } from 'image-size';

export const MAIN_THREAD_FAST_MAX_PIXELS = 1_200_000;
export const MAIN_THREAD_FAST_MAX_DECODE_BYTES = Math.ceil(MAIN_THREAD_FAST_MAX_PIXELS * 4 * 3);

// Keep the common thumbnail path independent of the full editing plugin set.
let thumbnailCodec;
export function loadJimp() {
    return thumbnailCodec ??= Promise.all([
        import('@jimp/core'), import('@jimp/wasm-png'), import('@jimp/wasm-jpeg'),
        import('@jimp/plugin-cover'), import('@jimp/plugin-resize'),
    ]).then(([{ createJimp }, { default: png }, { default: jpeg }, cover, resize]) => ({
        Jimp: createJimp({ formats: [png, jpeg], plugins: [cover.methods, resize.methods] }),
        JimpMime: { png: png().mime, jpeg: jpeg().mime },
        ResizeStrategy: resize.ResizeStrategy,
    }));
}

export function parseThumbnailWorkers(value = process.env.TAVERN_THUMBNAIL_WORKERS, { env = process.env, allowBenchmark4 } = {}) {
    if (value === undefined || value === null || value === '') return 2;
    if (value === 'off' || value === '0') return 0;
    const n = Number(value);
    if (n === 1 || n === 2) return n;
    if (n === 4) {
        const benchmarkAllowed = allowBenchmark4 ?? (env?.TAVERN_BENCHMARK_ALLOW_4 === '1');
        const otherPoolDisabled = env?.TAVERN_WORKSPACE_INDEX_WORKERS === '0' || env?.TAVERN_WORKSPACE_INDEX_WORKERS === 'off';
        return (benchmarkAllowed && otherPoolDisabled) ? 4 : 2;
    }
    return 0;
}

export function thumbnailVersionFromStat(stat) {
    return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
}

/**
 * Conservative budget for decoding, resizing and encoding in bytes.
 */
export function estimateDecodeBytes(width, height, fileSizeBytes = 0) {
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        // Allow room for resize intermediates and encoder scratch.
        return Math.ceil(width * height * 4 * 3);
    }
    return Math.max(4 * 1024 * 1024, Math.ceil(Number(fileSizeBytes || 0) * 6));
}

const JPEG_SOF_MARKERS = new Set([
    0xC0, 0xC1, 0xC2, 0xC3,
    0xC5, 0xC6, 0xC7,
    0xC9, 0xCA, 0xCB,
    0xCD, 0xCE, 0xCF,
]);

async function readJpegDimensionsFromHandle(handle, fileSize) {
    let offset = 2;
    const tiny = Buffer.allocUnsafe(8);
    for (let steps = 0; steps < 512 && offset + 4 <= fileSize; steps++) {
        let { bytesRead } = await handle.read(tiny, 0, 2, offset);
        if (bytesRead < 2) return null;
        if (tiny[0] !== 0xFF) return null;
        let marker = tiny[1];
        offset += 2;
        while (marker === 0xFF && offset < fileSize) {
            ({ bytesRead } = await handle.read(tiny, 0, 1, offset));
            if (bytesRead < 1) return null;
            marker = tiny[0];
            offset += 1;
        }
        if (marker === 0xD9 || marker === 0xDA) return null; // EOI or SOS
        if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
        ({ bytesRead } = await handle.read(tiny, 0, 2, offset));
        if (bytesRead < 2) return null;
        const segLen = tiny.readUInt16BE(0);
        if (segLen < 2) return null;
        if (JPEG_SOF_MARKERS.has(marker)) {
            if (segLen < 7) return null;
            ({ bytesRead } = await handle.read(tiny, 0, 5, offset + 2));
            if (bytesRead < 5) return null;
            const height = tiny.readUInt16BE(1);
            const width = tiny.readUInt16BE(3);
            if (width > 0 && height > 0) return { width, height, type: 'jpg' };
            return null;
        }
        offset += segLen;
    }
    return null;
}

/**
 * Reads image header bytes and extracts dimensions before decode/queue admission.
 * Supports PNG, WebP, BMP, GIF, TIFF, and JPEG (including JPEGs with large EXIF/ICC APP segments).
 */
export async function readImageDimensions(filePath, fileSize = 0) {
    const handle = await fs.promises.open(filePath, 'r');
    try {
        const size = fileSize > 0 ? fileSize : (await handle.stat()).size;
        const initialLen = Math.min(Math.max(size, 0), 4096);
        if (initialLen <= 0) return { dims: null, header: Buffer.alloc(0) };

        const header = Buffer.allocUnsafe(initialLen);
        const { bytesRead } = await handle.read(header, 0, initialLen, 0);
        const slice = header.subarray(0, bytesRead);

        try {
            const dims = sizeOf(slice);
            if (dims?.width > 0 && dims?.height > 0) {
                return { dims, header: slice };
            }
        } catch {
            // Fall through for JPEGs with large EXIF/APP segments or formats needing >4 KiB header.
        }

        if (slice.length >= 2 && slice[0] === 0xFF && slice[1] === 0xD8) {
            const jpegDims = await readJpegDimensionsFromHandle(handle, size);
            if (jpegDims) return { dims: jpegDims, header: slice };
        }

        if (size > initialLen) {
            const expandedLen = Math.min(size, 65536);
            const expanded = Buffer.allocUnsafe(expandedLen);
            const res = await handle.read(expanded, 0, expandedLen, 0);
            const expandedSlice = expanded.subarray(0, res.bytesRead);
            try {
                const dims = sizeOf(expandedSlice);
                if (dims?.width > 0 && dims?.height > 0) {
                    return { dims, header: slice };
                }
            } catch {
                // Unrecognized or corrupt image header; fall back to file-size estimate.
            }
        }

        return { dims: null, header: slice };
    } finally {
        await handle.close();
    }
}

/**
 * Pure thumbnail processing helper (reads source file, decodes/resizes/encodes via Jimp, returns buffer).
 * Does NOT write to disk; controller verifies source version and publishes atomically.
 */
export async function processThumbnailJob({ file, originalFolder, type, targetDims, quality, pngFormat, resolution }) {
    const resolvedFolder = path.resolve(originalFolder);
    const pathToOriginalFile = path.resolve(originalFolder, file);
    if (!pathToOriginalFile.startsWith(resolvedFolder + path.sep)) {
        return { success: false, filename: file, error: 'Invalid thumbnail source path' };
    }
    try {
        const [fileBuffer, { Jimp, JimpMime, ResizeStrategy }] = await Promise.all([
            fs.promises.readFile(pathToOriginalFile),
            loadJimp(),
        ]);
        const signature = fileBuffer.readUInt16BE(0);
        const decoder = signature === 0x8950 || signature === 0xffd8 ? Jimp : (await import('../jimp.js')).Jimp;
        const image = await decoder.read(fileBuffer);

        const originalWidth = image.bitmap.width;
        const originalHeight = image.bitmap.height;
        const aspectRatio = (originalHeight > 0) ? (originalWidth / originalHeight) : 1.0;

        // The decoded bitmap belongs to this job, so resize it in place.
        const [configWidth, configHeight] = targetDims;

        if (type === 'bg') {
            const targetPixelArea = configWidth * configHeight;
            const thumbWidth = Math.round(Math.sqrt(targetPixelArea * aspectRatio));
            const thumbHeight = Math.round(Math.sqrt(targetPixelArea / aspectRatio));
            image.resize({ w: thumbWidth, h: thumbHeight, mode: ResizeStrategy.BILINEAR });
        } else if (type === 'avatar' || type === 'persona') {
            image.cover({ w: configWidth, h: configHeight });
        }

        const buffer = pngFormat
            ? await image.getBuffer(JimpMime.png)
            : await image.getBuffer(JimpMime.jpeg, { quality, jpegColorSpace: 'ycbcr' });

        return {
            success: true,
            buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer),
            aspectRatio,
            resolution,
        };
    } catch (error) {
        return { success: false, filename: file, error: error?.message || String(error) };
    }
}
