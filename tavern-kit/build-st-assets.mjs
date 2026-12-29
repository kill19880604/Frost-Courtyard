import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';

const kitDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(kitDir, '..');
const stDir = path.join(rootDir, 'SillyTavern');

function tryGit(args) {
  try {
    return execFileSync('git', args, { cwd: stDir, stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }).toString('utf8').trim() || null;
  } catch {
    return null;
  }
}

export async function buildPrebuiltStAssets({ serverDir = stDir } = {}) {
  const manifestMod = await import(pathToFileURL(path.join(serverDir, 'src', 'prebuilt-manifest.js')).href);
  const {
    PREBUILT_FORMAT_VERSION,
    computePrebuiltInputFingerprint,
    prebuiltRootDir,
    prebuiltSlotDir,
    sha256File,
    verifyPrebuiltSlot,
  } = manifestMod;

  const { default: webpack } = await import(pathToFileURL(path.join(serverDir, 'node_modules', 'webpack', 'lib', 'index.js')).href);
  const input = computePrebuiltInputFingerprint(serverDir);
  const prebuiltRoot = prebuiltRootDir(serverDir);
  fs.mkdirSync(prebuiltRoot, { recursive: true });

  const stagingDir = path.join(prebuiltRoot, `.staging-${process.pid}-${Date.now()}`);
  fs.mkdirSync(stagingDir, { recursive: true });

  try {
    const compiler = webpack({
      mode: 'production',
      entry: path.join(serverDir, 'public', 'lib.js'),
      context: serverDir,
      // Physical installs and supported NTFS-junction dependencies use the same module identities.
      resolve: { symlinks: false },
      devtool: false,
      watch: false,
      cache: false,
      experiments: { outputModule: true },
      performance: { hints: false },
      output: {
        path: stagingDir,
        filename: 'lib.js',
        libraryTarget: 'module',
      },
    });

    await new Promise((resolve, reject) => {
      compiler.run((err, stats) => {
        if (err) {
          compiler.close(() => reject(err));
          return;
        }
        if (stats?.hasErrors()) {
          const msg = stats.toString({ preset: 'errors-only', colors: false });
          compiler.close(() => reject(new Error(msg || 'Webpack compilation failed')));
          return;
        }
        compiler.close(closeErr => (closeErr ? reject(closeErr) : resolve()));
      });
    });

    const jsPath = path.join(stagingDir, 'lib.js');
    const gzPath = path.join(stagingDir, 'lib.js.gz');
    const jsBuf = fs.readFileSync(jsPath);
    fs.writeFileSync(gzPath, gzipSync(jsBuf, { level: 9 }));

    const jsDigest = sha256File(jsPath);
    const gzDigest = sha256File(gzPath);

    const gitRevision = tryGit(['rev-parse', '--short', 'HEAD']);
    const gitBranch = tryGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    const commitDate = gitRevision ? tryGit(['show', '-s', '--format=%ci', gitRevision]) : null;

    const manifest = {
      formatVersion: PREBUILT_FORMAT_VERSION,
      pkgVersion: input.pkgVersion,
      agent: `SillyTavern:${input.pkgVersion}:Cohee#1207`,
      gitRevision,
      gitBranch,
      commitDate,
      isLatest: true,
      webpackVersion: webpack.version,
      license: input.license,
      inputFingerprint: input.inputFingerprint,
      builtAt: /^\d{1,12}$/.test(process.env.SOURCE_DATE_EPOCH || '') ? new Date(Number(process.env.SOURCE_DATE_EPOCH)*1000).toISOString() : new Date().toISOString(),
      files: {
        'lib.js': jsDigest,
        'lib.js.gz': gzDigest,
      },
    };
    fs.writeFileSync(path.join(stagingDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

    const check = verifyPrebuiltSlot(stagingDir, {
      expectedPkgVersion: input.pkgVersion,
      expectedFingerprint: input.inputFingerprint,
    });
    if (!check.ok) {
      throw new Error(`Staging prebuilt verification failed: ${check.reason}`);
    }

    // Atomic slot rotation: keep previous verified build for corruption rollback.
    const currentDir = prebuiltSlotDir(serverDir, 'current');
    const previousDir = prebuiltSlotDir(serverDir, 'previous');
    const backupDir = path.join(prebuiltRoot, `.old-prev-${process.pid}-${Date.now()}`);
    if (fs.existsSync(currentDir)) {
      const currentOk = verifyPrebuiltSlot(currentDir, { expectedPkgVersion: input.pkgVersion }).ok;
      if (currentOk) {
        if (fs.existsSync(previousDir)) fs.renameSync(previousDir, backupDir);
        fs.renameSync(currentDir, previousDir);
        if (fs.existsSync(backupDir)) fs.rmSync(backupDir, { recursive: true, force: true });
      } else {
        fs.rmSync(currentDir, { recursive: true, force: true });
      }
    }
    fs.renameSync(stagingDir, currentDir);
    return manifest;
  } catch (error) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const t0 = Date.now();
  const manifest = await buildPrebuiltStAssets();
  console.log(`[build:st] SillyTavern ${manifest.pkgVersion} prebuilt bundle ready in ${Date.now() - t0}ms`);
  console.log(`  lib.js:    ${manifest.files['lib.js'].bytes} B  sha256=${manifest.files['lib.js'].sha256}`);
  console.log(`  lib.js.gz: ${manifest.files['lib.js.gz'].bytes} B  sha256=${manifest.files['lib.js.gz'].sha256}`);
  console.log(`  fingerprint: ${manifest.inputFingerprint}`);
}
