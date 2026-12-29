// Build the emblem's polar reflectance table from the supplied 864x1920, 30 Hz reference.
// Usage: node tavern-kit/build-emblem-optics.mjs <local-reference.mp4> [output.webp]
// This offline tool is independent of the desktop runtime.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const [source, output = path.join(root, 'extensions/courtyard-workspace/emblem-optics.webp')] = process.argv.slice(2);
if (!source) throw new Error('Expected a local reference clip');
const ffmpeg = path.join(root, 'GPT-SoVITS/runtime/ffmpeg.exe');
const frames = execFileSync(ffmpeg, ['-v', 'error', '-i', path.resolve(source), '-an', '-vf',
    'crop=400:400:232:764', '-frames:v', '718', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
    { maxBuffer: 350e6, windowsHide: true });
const stride = 400 * 400 * 3;
if (frames.length !== 718 * stride) throw new Error('Expected the 718-frame reference');
const width = 2560, height = 2320;
const table = Buffer.alloc(width * height * 3);

// Source coordinates are relative to the optical centre. The glyph is slightly offset.
const offset = (x, y) => (Math.round(199 + y) * 400 + Math.round(199 + x)) * 3;
function inStar(x, y, margin) {
    const a = Math.max(Math.abs(x), Math.abs(y)), b = Math.min(Math.abs(x), Math.abs(y));
    return a > 73 ? Math.hypot(a - 72, b) < 7 + margin : Math.hypot(91 - a, 91 - b) > 86 - margin;
}

// Each ring has two guard columns on both sides of the angular seam.
// Give the narrow prism the same sampling density as the much wider inner lens.
const N = 156, H = 48;
const row = (n, y) => (Math.floor(n / 16) * H + y) * width + (n % 16) * 160 + 2;
for (let y = 0; y < H; y++) {
    const r = y <= 21 ? y * 149 / 21 : 149 + (y - 21);
    for (let i = 0; i < N; i++) {
        const a = i * Math.PI * 2 / N;
        let x = r * Math.cos(a), v = r * Math.sin(a);
        // Continue the optical field through the masked centre for the other three logos.
        let visibility = 1;
        if (inStar(x - 1.5, v, 6)) {
            let edge = r;
            while (inStar(x - 1.5, v, 6)) {
                edge++;
                x = edge * Math.cos(a);
                v = edge * Math.sin(a);
            }
            visibility = Math.pow(r / edge, 1.5);
        }
        const k = offset(x, v);
        for (let n = 0; n <= 716; n++) {
            const p = n * stride + k, q = (row(n, y) + i) * 3;
            for (let c = 0; c < 3; c++) {
                const j = p + c;
                const f = r >= 150 ? frames[j]
                    : (frames[j] * 4 + frames[j - 3] + frames[j + 3] + frames[j - 1200] + frames[j + 1200]) / 8;
                table[q + c] = Math.round((62 + c * 3) * (1 - visibility) + f * visibility);
            }
        }
    }
}

// The last captured frame repeats. Estimate the angular displacement per ring
// and interpolate the three missing instants to close the 24-second cycle.
for (let y = 0; y < H; y++) {
    const at = (n, x, c) => table[3 * (row(n, y) + (x + N) % N) + c];
    let best = Infinity, shift = 0;
    for (let dx = -12; dx <= 12; dx++) {
        let err = dx * dx;
        for (let x = 0; x < N; x++) err += Math.abs(at(716, x, 1) - at(0, x + dx, 1));
        if (err < best) { best = err; shift = dx; }
    }
    const sample = (n, x, c) => {
        const ix = Math.floor(x), f = x - ix;
        return at(n, ix, c) * (1 - f) + at(n, ix + 1, c) * f;
    };
    for (let n = 717; n < 720; n++) {
        const f = (n - 716) / 4;
        for (let x = 0; x < N; x++) for (let c = 0; c < 3; c++) {
            table[(row(n, y) + x) * 3 + c] = Math.round(
                sample(716, x - shift * f, c) * (1 - f) + sample(0, x + shift * (1 - f), c) * f);
        }
    }
    for (let n = 0; n < 720; n++) {
        const p = row(n, y) * 3;
        table.copyWithin(p - 6, p + N * 3 - 6, p + N * 3);
        table.copyWithin(p + N * 3, p, p + 6);
    }
}

// Independent 8-second chromatic wave. Average three repeats and extend the
// gradient beyond the silhouette so the vector mask owns the entire edge.
for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
    let u = (x - 19.5) * 4.25, v = (y - 19.5) * 4.25;
    while (!inStar(u, v, -3.5)) { u *= 0.98; v *= 0.98; }
    const k = offset(u + 1.5, v);
    for (let n = 0; n < 240; n++) {
        const dst = ((2160 + Math.floor(n / 64) * 40 + y) * width + (n % 64) * 40 + x) * 3;
        for (let c = 0; c < 3; c++) {
            const p = n * stride + k + c;
            table[dst + c] = Math.round((frames[p] + frames[p + 240 * stride] + frames[Math.min(n + 480, 717) * stride + k + c]) / 3);
        }
    }
}
execFileSync(ffmpeg, ['-v', 'error', '-f', 'rawvideo', '-s', width + 'x' + height, '-pix_fmt', 'rgb24',
    '-i', '-', '-frames:v', '1', '-c:v', 'libwebp', '-q:v', '94', '-y', output], { input: table, windowsHide: true });
