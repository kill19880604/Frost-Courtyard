import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PREBUILT_FORMAT_VERSION = 1;
const STATIC_RELATIVE_IMPORT_RE = /(?:import|export)\s+(?:[^'"]+\s+from\s+)?['"](\.[^'"]+)['"]/g;

export function prebuiltRootDir(serverDir) {
    return path.join(serverDir, 'dist', 'prebuilt');
}

export function prebuiltSlotDir(serverDir, slot = 'current') {
    return path.join(prebuiltRootDir(serverDir), slot);
}

export function sha256File(filePath) {
    const data = fs.readFileSync(filePath);
    return {
        bytes: data.length,
        sha256: crypto.createHash('sha256').update(data).digest('hex'),
    };
}

/**
 * Computes a fast, deterministic fingerprint of SillyTavern's frontend bundle inputs.
 * Never scans node_modules or model directories; finishes in a few milliseconds.
 */
export function computePrebuiltInputFingerprint(serverDir) {
    const hash = crypto.createHash('sha256');
    hash.update(`format:${PREBUILT_FORMAT_VERSION}\n`);

    const pkgPath = path.join(serverDir, 'package.json');
    const pkgRaw = fs.readFileSync(pkgPath, 'utf8');
    const pkg = JSON.parse(pkgRaw);
    hash.update(`pkgVersion:${pkg.version || ''}\n`);
    hash.update(`dependencies:${JSON.stringify(pkg.dependencies || {})}\n`);
    hash.update(`overrides:${JSON.stringify(pkg.overrides || {})}\n`);

    const lockPath = path.join(serverDir, 'package-lock.json');
    if (fs.existsSync(lockPath)) {
        const lockStat = fs.statSync(lockPath);
        hash.update(`lock:${lockStat.size}:${crypto.createHash('sha256').update(fs.readFileSync(lockPath)).digest('hex')}\n`);
    } else {
        hash.update('lock:absent\n');
    }

    const webpackCfgPath = path.join(serverDir, 'webpack.config.js');
    if (fs.existsSync(webpackCfgPath)) {
        hash.update(`webpackConfig:${crypto.createHash('sha256').update(fs.readFileSync(webpackCfgPath)).digest('hex')}\n`);
    }

    const entryPath = path.join(serverDir, 'public', 'lib.js');
    const visited = new Set();
    const visitLocal = (targetPath) => {
        const resolved = path.resolve(targetPath);
        if (visited.has(resolved) || !fs.existsSync(resolved)) return;
        visited.add(resolved);
        const content = fs.readFileSync(resolved, 'utf8');
        const rel = path.relative(serverDir, resolved).replace(/\\/g, '/');
        hash.update(`entry:${rel}:${crypto.createHash('sha256').update(content).digest('hex')}\n`);
        STATIC_RELATIVE_IMPORT_RE.lastIndex = 0;
        let match;
        while ((match = STATIC_RELATIVE_IMPORT_RE.exec(content)) !== null) {
            const candidate = path.resolve(path.dirname(resolved), match[1]);
            for (const probe of [candidate, `${candidate}.js`, `${candidate}.mjs`, path.join(candidate, 'index.js')]) {
                if (fs.existsSync(probe) && fs.statSync(probe).isFile()) {
                    visitLocal(probe);
                    break;
                }
            }
        }
    };
    visitLocal(entryPath);

    return {
        pkgVersion: String(pkg.version || 'UNKNOWN'),
        license: String(pkg.license || 'AGPL-3.0'),
        inputFingerprint: hash.digest('hex'),
    };
}

export function readVerifiedVersionMetadata(serverDir, { slot = 'current' } = {}) {
    try {
        const pkgPath = path.join(serverDir, 'package.json');
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const manifestPath = path.join(prebuiltSlotDir(serverDir, slot), 'manifest.json');
        if (!fs.existsSync(manifestPath)) return null;
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (manifest?.formatVersion !== PREBUILT_FORMAT_VERSION) return null;
        if (manifest.pkgVersion !== pkg.version) return null;
        return {
            agent: manifest.agent || `SillyTavern:${pkg.version}:Cohee#1207`,
            pkgVersion: manifest.pkgVersion,
            gitRevision: manifest.gitRevision ?? null,
            gitBranch: manifest.gitBranch ?? null,
            commitDate: manifest.commitDate ?? null,
            isLatest: manifest.isLatest !== false,
            fromPrebuilt: true,
        };
    } catch {
        return null;
    }
}

export function verifyPrebuiltSlot(slotDir, { expectedPkgVersion, expectedFingerprint = null } = {}) {
    const manifestPath = path.join(slotDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
        return { ok: false, reason: 'manifest_missing' };
    }
    let manifest;
    try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
        return { ok: false, reason: 'manifest_corrupt' };
    }
    if (manifest?.formatVersion !== PREBUILT_FORMAT_VERSION) {
        return { ok: false, reason: 'format_mismatch' };
    }
    if (expectedPkgVersion && manifest.pkgVersion !== expectedPkgVersion) {
        return { ok: false, reason: 'version_mismatch' };
    }
    if (expectedFingerprint && manifest.inputFingerprint !== expectedFingerprint) {
        return { ok: false, reason: 'fingerprint_mismatch' };
    }
    const jsSpec = manifest.files?.['lib.js'];
    const gzSpec = manifest.files?.['lib.js.gz'];
    if (!jsSpec?.sha256 || !jsSpec?.bytes || !gzSpec?.sha256 || !gzSpec?.bytes) {
        return { ok: false, reason: 'manifest_incomplete' };
    }
    const jsPath = path.join(slotDir, 'lib.js');
    const gzPath = path.join(slotDir, 'lib.js.gz');
    if (!fs.existsSync(jsPath)) {
        return { ok: false, reason: 'js_missing' };
    }
    const jsActual = sha256File(jsPath);
    if (jsActual.bytes !== jsSpec.bytes || jsActual.sha256 !== jsSpec.sha256) {
        return { ok: false, reason: 'js_corrupt' };
    }
    if (!fs.existsSync(gzPath)) {
        return { ok: false, reason: 'gzip_missing' };
    }
    const gzActual = sha256File(gzPath);
    if (gzActual.bytes !== gzSpec.bytes || gzActual.sha256 !== gzSpec.sha256) {
        return { ok: false, reason: 'gzip_corrupt' };
    }
    return {
        ok: true,
        gzipOk: true,
        outputPath: slotDir,
        outputFile: 'lib.js',
        manifest,
        reason: 'verified',
    };
}

/**
 * Resolves a verified prebuilt bundle from current -> previous slots.
 */
export function resolveVerifiedPrebuiltBundle(serverDir) {
    const input = computePrebuiltInputFingerprint(serverDir);
    const currentDir = prebuiltSlotDir(serverDir, 'current');
    const currentCheck = verifyPrebuiltSlot(currentDir, {
        expectedPkgVersion: input.pkgVersion,
        expectedFingerprint: input.inputFingerprint,
    });
    if (currentCheck.ok) {
        return { ...currentCheck, slot: 'current', input };
    }

    const previousDir = prebuiltSlotDir(serverDir, 'previous');
    const previousCheck = verifyPrebuiltSlot(previousDir, {
        expectedPkgVersion: input.pkgVersion,
        expectedFingerprint: input.inputFingerprint,
    });
    if (previousCheck.ok) {
        return { ...previousCheck, slot: 'previous', fallbackFrom: currentCheck.reason, input };
    }

    return {
        ok: false,
        slot: null,
        reason: currentCheck.reason,
        previousReason: previousCheck.reason,
        input,
    };
}
