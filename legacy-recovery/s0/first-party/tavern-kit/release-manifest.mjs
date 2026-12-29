import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONTRACT_API_MAJOR } from './core/contracts.mjs';
import { DEFAULT_MODEL_REGISTRY } from './core/model-registry.mjs';

const kitDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(kitDir, '..');
const gitBin = fs.existsSync('C:\\Program Files\\Git\\cmd\\git.exe') ? 'C:\\Program Files\\Git\\cmd\\git.exe' : 'git';

const EPHEMERAL_BASENAMES = new Set(['runtime.json', 'profile.json']);
const SKIP_SCAN_DIRS = new Set(['node_modules', 'llbot-local-fork', 'browser-profile', 'runtime', 'data', 'store', '.git', 'target']);

const JS_RUNTIME_ENTRYPOINTS = [
  'extensions/courtyard-workspace/index.js',
  'extensions/courtyard-workspace/qq-worker.js',
  'tavern-kit/qq/server.mjs',
  'tavern-kit/gateway/server.mjs',
  'tavern-kit/agy/tavern-mcp.mjs',
  'tavern-kit/maintenance.mjs',
  'tavern-kit/check-onebot.mjs',
  'tavern-kit/check-agent.mjs',
];

const CSS_ENTRYPOINTS = [
  'extensions/courtyard-workspace/style.css',
  'extensions/courtyard-workspace/workbench.css',
  'extensions/courtyard-workspace/motion.css',
  'extensions/courtyard-workspace/desktop.css',
  'extensions/courtyard-workspace/liquid-controls.css',
  'extensions/courtyard-workspace/bundle.css',
];

// Explicit Frost-owned runtime additions within the pinned ST checkout.
// Do not discover every untracked ST file (that tree also contains local data).
const ST_LOCAL_RUNTIME_FILES = new Set(['SillyTavern/src/courtyard-first-run.js']);

const STATIC_RUNTIME_ASSETS = [
  'extensions/courtyard-workspace/manifest.json',
  'extensions/courtyard-workspace/emblem-optics.webp',
  'extensions/courtyard-workspace/glass-backdrop.svg',
  'extensions/courtyard-workspace/neko-emblem.png',
  'extensions/courtyard-workspace/portraits/claude.webp',
  'extensions/courtyard-workspace/portraits/deepseek.webp',
  'extensions/courtyard-workspace/portraits/gemini.webp',
  'extensions/courtyard-workspace/portraits/openai.webp',
  'tavern-kit/package.json',
  'tavern-kit/package-lock.json',
  'tavern-kit/voice/server.py',
  'tavern-kit/voice/gpt_sovits.py',
  'tavern-kit/voice/download_models.py',
  'tavern-kit/voice/profile.json',
  'tavern-kit/agent/skills/tavern-image/SKILL.md',
  'tavern-kit/agent/skills/tavern-search/SKILL.md',
  'tavern-kit/agent/skills/tavern-speech/SKILL.md',
];

const REQUIRED_WORKFLOW_TEMPLATES = [
  'SillyTavern/data/default-user/user/workflows/anima-preview.json',
  'SillyTavern/data/default-user/user/workflows/anima-quality.json',
];

const BUILD_TOOL_FILES = [
  'tavern-kit/build-ui.mjs',
  'tavern-kit/build-st-assets.mjs',
  'tavern-kit/build-emblem-optics.mjs',
  'tavern-kit/verify.mjs',
  'tavern-kit/release-manifest.mjs',
  'tavern-kit/stage-release.mjs',
  'tavern-kit/drawing/install-models.ps1',
  'Repair-TavernIcon.ps1',
  'desktop-app/package.json',
  'desktop-app/splash/index.html',
  'desktop-app/src-tauri/Cargo.toml',
  'desktop-app/src-tauri/Cargo.lock',
  'desktop-app/src-tauri/tauri.conf.json',
  'desktop-app/src-tauri/build.rs',
  'desktop-app/src-tauri/capabilities/default.json',
];

const OPTIONAL_AUTHORING_TOOLS = new Set([
  'tavern-kit/build-emblem-optics.mjs',
]);

const REGENERABLE_ARTIFACTS = new Set([
  'extensions/courtyard-workspace/bundle.css',
]);

function normRel(baseRoot, fullPath) {
  return path.relative(baseRoot, fullPath).replace(/\\/g, '/');
}

function gitOut(cwd, args) {
  try {
    return execFileSync(gitBin, args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function sha256File(baseRoot, relPath) {
  const full = path.join(baseRoot, relPath);
  const st = fs.statSync(full, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return { path: relPath, exists: false, bytes: 0, sha256: null };
  const hash = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
  return { path: relPath, exists: true, bytes: st.size, sha256: hash };
}

function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_SCAN_DIRS.has(entry.name)) walkFiles(full, predicate, out);
    } else if (entry.isFile() && predicate(full, entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function extractJsRefs(source) {
  const refs = [];
  const patterns = [
    /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.\.?\/[^'"]+)['"]/g,
    /\bimport\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g,
    /\bnew\s+URL\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g,
    /\b(?:join|resolve)\s*\([^)]*?,\s*['"](\.?\/?[a-zA-Z0-9._/-]+\.(?:mjs|js))['"]\s*\)/g,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(source))) {
      const clean = match[1].split(/[?#]/)[0];
      if (clean && !clean.endsWith('/')) refs.push(clean);
    }
  }
  return refs;
}

function extractCssRefs(source) {
  const refs = [];
  const patterns = [
    /@import\s+(?:url\s*\(\s*)?['"](\.\.?\/[^'"]+)['"]\s*\)?/g,
    /\burl\s*\(\s*['"]?(\.\.?\/[^'")\s]+)['"]?\s*\)/g,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(source))) {
      const clean = match[1].split(/[?#]/)[0];
      if (clean && !clean.startsWith('data:') && !clean.startsWith('http')) refs.push(clean);
    }
  }
  return refs;
}

/**
 * Dependency-driven runtime & engineering asset analyzer (D6).
 * Walks static/dynamic ES imports, import.meta.url workers/assets, CSS @import/url(),
 * chrome-extension scripts, skills, workflows, build tools, and tests.
 */
export function analyzeProjectDependencies(baseRoot = defaultRoot) {
  const runtimeMap = new Map(); // relPath -> category
  const missingDependencies = [];
  const visitedJs = new Set();
  const visitedCss = new Set();

  const addRuntime = (rel, category) => {
    const clean = rel.replace(/\\/g, '/');
    if (clean.startsWith('..') || clean.startsWith('SillyTavern/')) return;
    if (!runtimeMap.has(clean)) runtimeMap.set(clean, category);
  };

  function visitJs(relPath, importer = '<entrypoint>') {
    const clean = relPath.replace(/\\/g, '/');
    if (visitedJs.has(clean)) return;
    const full = path.resolve(baseRoot, clean);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      missingDependencies.push({ from: importer, specifier: clean, resolved: clean });
      return;
    }
    visitedJs.add(clean);
    if (!clean.startsWith('SillyTavern/')) {
      addRuntime(clean, clean.startsWith('extensions/') ? 'frontend-js' : 'backend-js');
    }
    const ext = path.extname(clean).toLowerCase();
    if (!['.js', '.mjs'].includes(ext)) return;
    const src = fs.readFileSync(full, 'utf8');
    const dir = path.dirname(full);
    for (const spec of extractJsRefs(src)) {
      const targetFull = path.resolve(dir, spec);
      const targetRel = normRel(baseRoot, targetFull);
      const baseName = path.basename(targetFull);
      if (EPHEMERAL_BASENAMES.has(baseName)) continue;
      // Ignore path.join() matches that do not point to local repo JS/MJS unless relative ./ or ../
      const isRelativeSpec = spec.startsWith('./') || spec.startsWith('../');
      if (!isRelativeSpec && !fs.existsSync(targetFull)) continue;
      if (!fs.existsSync(targetFull)) {
        missingDependencies.push({ from: clean, specifier: spec, resolved: targetRel });
        continue;
      }
      if (fs.statSync(targetFull).isDirectory()) continue;
      const targetExt = path.extname(targetFull).toLowerCase();
      if (['.js', '.mjs'].includes(targetExt)) {
        if (!targetRel.startsWith('SillyTavern/')) visitJs(targetRel, clean);
      } else if (!targetRel.startsWith('SillyTavern/')) {
        addRuntime(targetRel, 'runtime-asset');
      }
    }
  }

  function visitCss(relPath, importer = '<entrypoint>') {
    const clean = relPath.replace(/\\/g, '/');
    if (visitedCss.has(clean)) return;
    const full = path.resolve(baseRoot, clean);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      missingDependencies.push({ from: importer, specifier: clean, resolved: clean });
      return;
    }
    visitedCss.add(clean);
    addRuntime(clean, clean.endsWith('bundle.css') ? 'frontend-css-bundle' : 'frontend-css');
    const src = fs.readFileSync(full, 'utf8');
    const dir = path.dirname(full);
    for (const spec of extractCssRefs(src)) {
      const targetFull = path.resolve(dir, spec);
      const targetRel = normRel(baseRoot, targetFull);
      if (!fs.existsSync(targetFull)) {
        missingDependencies.push({ from: clean, specifier: spec, resolved: targetRel });
        continue;
      }
      if (path.extname(targetFull).toLowerCase() === '.css') {
        visitCss(targetRel, clean);
      } else {
        addRuntime(targetRel, 'frontend-asset');
      }
    }
  }

  for (const ep of JS_RUNTIME_ENTRYPOINTS) visitJs(ep, '<entrypoint>');
  for (const css of CSS_ENTRYPOINTS) visitCss(css, '<entrypoint>');
  for (const asset of STATIC_RUNTIME_ASSETS) {
    const full = path.resolve(baseRoot, asset);
    if (!fs.existsSync(full)) {
      missingDependencies.push({ from: '<static-runtime>', specifier: asset, resolved: asset });
    } else {
      addRuntime(asset, asset.startsWith('extensions/') ? 'frontend-asset' : 'runtime-asset');
    }
  }

  for (const rel of ST_LOCAL_RUNTIME_FILES) {
    if (!fs.statSync(path.resolve(baseRoot, rel), { throwIfNoEntry: false })?.isFile()) {
      missingDependencies.push({ from: '<st-local-runtime>', specifier: rel, resolved: rel });
    } else {
      runtimeMap.set(rel, 'st-local-backend-js');
    }
  }

  // Chrome search companion extension files (excluding ephemeral runtime.json)
  const chromeExtDir = path.join(baseRoot, 'tavern-kit', 'search', 'chrome-extension');
  for (const full of walkFiles(chromeExtDir, (_f, name) => !EPHEMERAL_BASENAMES.has(name))) {
    addRuntime(normRel(baseRoot, full), 'chrome-extension');
  }

  // Build tools (including desktop-app/src-tauri/src/**/*.rs, splash/, capabilities/, icons/)
  const buildSet = new Set();
  for (const rel of BUILD_TOOL_FILES) {
    if (fs.existsSync(path.resolve(baseRoot, rel))) buildSet.add(rel);
  }
  const desktopAssetDirs = [
    [path.join(baseRoot, 'desktop-app', 'src-tauri', 'src'), (_f, name) => name.endsWith('.rs')],
    [path.join(baseRoot, 'desktop-app', 'src-tauri', 'icons'), (_f, name) => /\.(?:png|ico)$/i.test(name)],
    [path.join(baseRoot, 'desktop-app', 'src-tauri', 'capabilities'), (_f, name) => name.endsWith('.json')],
    [path.join(baseRoot, 'desktop-app', 'splash'), (_f, name) => /\.(?:html|css|js|svg|png|webp)$/i.test(name)],
  ];
  for (const [dir, pred] of desktopAssetDirs) {
    for (const full of walkFiles(dir, pred)) buildSet.add(normRel(baseRoot, full));
  }

  // Test files
  const testsDir = path.join(baseRoot, 'tavern-kit', 'qq', 'tests');
  const testFiles = walkFiles(testsDir, (_f, name) => name.endsWith('.mjs'))
    .map(full => normRel(baseRoot, full))
    .sort();
  const testSet = new Set(testFiles);

  // Detect any non-test JS/MJS source in extensions/courtyard-workspace or tavern-kit not classified as runtime or build tool
  const allNonTestSources = [
    ...walkFiles(path.join(baseRoot, 'extensions', 'courtyard-workspace'), (_f, name) => name.endsWith('.js')),
    ...walkFiles(path.join(baseRoot, 'tavern-kit'), (full, name) => (name.endsWith('.mjs') || name.endsWith('.js')) && !full.includes(`${path.sep}qq${path.sep}tests${path.sep}`)),
  ].map(full => normRel(baseRoot, full)).sort();
  const orphanNonTestSources = allNonTestSources.filter(rel => !runtimeMap.has(rel) && !buildSet.has(rel) && !testSet.has(rel));

  // Verify non-personal required chat workflow templates (only if SillyTavern directory is present)
  const workflowTemplates = REQUIRED_WORKFLOW_TEMPLATES.map(rel => ({
    ...sha256File(baseRoot, rel),
    category: 'chat-workflow-template',
  }));

  return {
    runtimeEntries: [...runtimeMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([rel, category]) => ({ path: rel, category })),
    buildToolPaths: [...buildSet].sort(),
    testPaths: testFiles,
    workflowTemplates,
    missingDependencies,
    orphanNonTestSources,
  };
}

function readDesktopVersion(baseRoot) {
  try {
    const cargo = fs.readFileSync(path.join(baseRoot, 'desktop-app', 'src-tauri', 'Cargo.toml'), 'utf8');
    const m = /^version\s*=\s*"([^"]+)"/m.exec(cargo);
    return m ? m[1] : 'unknown';
  } catch {
    return 'unknown';
  }
}

function readDrawingPipelineRev(baseRoot) {
  try {
    const src = fs.readFileSync(path.join(baseRoot, 'extensions', 'courtyard-workspace', 'drawing-migration.js'), 'utf8');
    const m = /PIPELINE_REV\s*=\s*(\d+)/.exec(src) || /pipelineRev\s*[:=]\s*(\d+)/.exec(src);
    return m ? Number(m[1]) : 7;
  } catch {
    return 7;
  }
}

// Avoid copying a previously hash-checked local ST source a second time when it becomes tracked.
export function trackedStSourcesToStage(tracked, stagedPaths) {
  const alreadyCopied = new Set(stagedPaths);
  const omit = new Set(['Start.bat', 'start.sh', 'Remote-Link.cmd', 'UpdateAndStart.bat', 'UpdateForkAndStart.bat']);
  return tracked
    .filter(rel => !omit.has(rel) && !/^(?:data\/|config\.yaml$|\.env(?:\.|$)|node_modules\/)/i.test(rel))
    .map(rel => 'SillyTavern/' + rel)
    .filter(rel => !alreadyCopied.has(rel));
}

export function buildReleaseManifest(baseRoot = defaultRoot) {
  const mainHead = gitOut(baseRoot, ['rev-parse', '--short', 'HEAD']);
  const mainStatus = gitOut(baseRoot, ['status', '--short']).split(/\r?\n/).filter(Boolean);
  const stDir = path.join(baseRoot, 'SillyTavern');
  const stHead = gitOut(stDir, ['rev-parse', '--short', 'HEAD']);
  const stStatus = gitOut(stDir, ['status', '--short']).split(/\r?\n/).filter(Boolean);
  const trackedSet = new Set(gitOut(baseRoot, ['ls-files']).split(/\r?\n/).filter(Boolean));
  const modifiedSet = new Set(gitOut(baseRoot, ['diff', '--name-only', 'HEAD']).split(/\r?\n/).filter(Boolean));
  const stTrackedSet = new Set(gitOut(stDir, ['ls-files', '--', 'src/courtyard-first-run.js']).split(/\r?\n/).filter(Boolean).map(rel => 'SillyTavern/' + rel));
  const stModifiedSet = new Set(gitOut(stDir, ['diff', '--name-only', 'HEAD', '--', 'src/courtyard-first-run.js']).split(/\r?\n/).filter(Boolean).map(rel => 'SillyTavern/' + rel));
  const isTracked = rel => ST_LOCAL_RUNTIME_FILES.has(rel) ? stTrackedSet.has(rel) : trackedSet.has(rel);
  const gitStateOf = rel => (!isTracked(rel) ? 'untracked' : (ST_LOCAL_RUNTIME_FILES.has(rel) ? stModifiedSet : modifiedSet).has(rel) ? 'modified' : 'baseline');

  const deps = analyzeProjectDependencies(baseRoot);
  const runtimeRequired = deps.runtimeEntries.map(({ path: rel, category }) => ({
    ...sha256File(baseRoot, rel),
    category,
    gitTracked: isTracked(rel),
    gitState: gitStateOf(rel),
    regenerable: REGENERABLE_ARTIFACTS.has(rel),
  }));
  const buildTools = deps.buildToolPaths.map(rel => ({
    ...sha256File(baseRoot, rel),
    gitTracked: trackedSet.has(rel),
    gitState: gitStateOf(rel),
    ...(OPTIONAL_AUTHORING_TOOLS.has(rel) ? { optionalAuthoringTool: true } : {}),
  }));
  const testFiles = deps.testPaths.map(rel => ({
    ...sha256File(baseRoot, rel),
    gitTracked: trackedSet.has(rel),
    gitState: gitStateOf(rel),
  }));

  const desktopExe = sha256File(baseRoot, 'Frost Courtyard.exe');
  const stPrebuilt = sha256File(baseRoot, 'SillyTavern/dist/prebuilt/current/manifest.json');
  const allInventoried = [...runtimeRequired, ...buildTools, ...testFiles];
  const modifiedTrackedFiles = [...new Map(
    allInventoried
      .filter(item => item.gitState === 'modified' && !item.regenerable)
      .map(item => [item.path, { path: item.path, bytes: item.bytes, sha256: item.sha256 }]),
  ).values()].sort((a, b) => a.path.localeCompare(b.path));
  const baselineTrackedCount = new Set(allInventoried.filter(item => item.gitState === 'baseline').map(item => item.path)).size;

  return {
    schemaVersion: 3,
    generatedAt: new Date().toISOString(),
    repositories: {
      main: {
        commit: mainHead,
        hasUncommittedChanges: mainStatus.length > 0,
        modifiedCount: mainStatus.filter(l => !l.startsWith('??')).length,
        untrackedCount: mainStatus.filter(l => l.startsWith('??')).length,
      },
      sillyTavern: {
        commit: stHead,
        hasUncommittedChanges: stStatus.length > 0,
        dirtyCount: stStatus.length,
      },
    },
    desktop: {
      version: readDesktopVersion(baseRoot),
      executable: desktopExe,
      cargoReleaseCommand: 'cargo.exe build --release --offline --locked --manifest-path desktop-app/src-tauri/Cargo.toml',
      installerBuildCommand: 'npm.cmd --prefix desktop-app install && npm.cmd --prefix desktop-app run build',
      desktopLockfilePresent: fs.existsSync(path.join(baseRoot, 'desktop-app', 'package-lock.json')),
      notes: 'Frost Courtyard.exe can be rebuilt directly with Cargo (using Cargo.lock + splash/ + icons/ without desktop-app/node_modules), or packaged as an NSIS installer via @tauri-apps/cli.',
    },
    contracts: {
      adapterApiMajor: CONTRACT_API_MAJOR,
      drawingPipelineRev: readDrawingPipelineRev(baseRoot),
      modelProfileIds: DEFAULT_MODEL_REGISTRY.listProfiles().map(p => p.profileId || p.id),
      dataFormats: {
        sillyTavernChat: 'jsonl-no-trailing-newline',
        qqState: 'state.json (single-chain atomic)',
        workspaceStore: 'workspace.json (serial commit + revision)',
        agySummaries: 'agy-summaries/v1',
      },
    },
    summary: {
      runtimeRequiredCount: runtimeRequired.length,
      untrackedRuntimeCount: runtimeRequired.filter(item => !item.gitTracked).length,
      modifiedTrackedCount: modifiedTrackedFiles.length,
      baselineTrackedCount,
      buildToolCount: buildTools.length,
      testFileCount: testFiles.length,
      missingDependencyCount: deps.missingDependencies.length,
      orphanNonTestSourceCount: deps.orphanNonTestSources.length,
    },
    runtimeRequired,
    buildTools,
    testFiles,
    workflowTemplates: deps.workflowTemplates,
    missingDependencies: deps.missingDependencies,
    orphanNonTestSources: deps.orphanNonTestSources,
    // Backward-compatible alias for earlier consumers
    frontendAssets: runtimeRequired.filter(item => item.path.startsWith('extensions/')),
    sillyTavernPrebuilt: stPrebuilt,
    modifiedTrackedFiles,
    untrackedRequiredRuntimeFiles: runtimeRequired.filter(item => !item.gitTracked).map(item => item.path),
    untrackedBuildAndTestFiles: [...buildTools, ...testFiles].filter(item => !item.gitTracked).map(item => item.path),
    recoveryClassification: {
      gitBaselineFiles: {
        count: baselineTrackedCount,
        restoreMethod: `git checkout ${mainHead || 'HEAD'} (plus SillyTavern checkout ${stHead || 'HEAD'})`,
      },
      localSourceDiffs: {
        count: modifiedTrackedFiles.length,
        note: 'Tracked runtime/build/test files modified relative to main repo HEAD; preserve via git diff patch or git commit before clean checkout.',
        snapshotCommand: 'git diff HEAD -- extensions tavern-kit desktop-app Repair-TavernIcon.ps1 > local-source.patch',
      },
      untrackedNewDeliverables: {
        runtimeCount: runtimeRequired.filter(item => !item.gitTracked).length,
        buildAndTestCount: [...buildTools, ...testFiles].filter(item => !item.gitTracked).length,
        note: 'Required new source, build, and test files not yet tracked by Git; copy alongside the repository or commit before clean restore.',
      },
      regenerableArtifacts: [
        { path: 'extensions/courtyard-workspace/bundle.css', command: 'npm.cmd --prefix tavern-kit run build:ui' },
        { path: 'SillyTavern/dist/prebuilt/current/**', command: 'npm.cmd --prefix tavern-kit run build:st' },
        { path: 'Frost Courtyard.exe', command: 'cargo.exe build --release --offline --locked --manifest-path desktop-app/src-tauri/Cargo.toml (copy target/release/frost-courtyard.exe to repo root)' },
      ],
      reinstallableDependencies: [
        { path: 'tavern-kit/node_modules', lockfile: 'tavern-kit/package-lock.json', command: 'npm.cmd --prefix tavern-kit ci' },
        { path: 'SillyTavern/node_modules', lockfile: 'SillyTavern/package-lock.json', command: 'npm.cmd --prefix SillyTavern ci' },
        { path: 'desktop-app/src-tauri/target', lockfile: 'desktop-app/src-tauri/Cargo.lock', command: 'cargo.exe test --offline --locked --manifest-path desktop-app/src-tauri/Cargo.toml' },
        { path: 'desktop-app/node_modules', lockfile: null, optional: true, note: 'Only needed for NSIS installer packaging (npm.cmd --prefix desktop-app install && npm.cmd --prefix desktop-app run build); direct EXE build uses Cargo.' },
      ],
      privateUserDataRef: 'excludedPersonalData',
      localWeightsAndRuntimesRef: 'optionalAssets',
    },
    optionalAssets: [
      { id: 'comfyui-portable', path: 'ComfyUI_windows_portable/', restore: 'Install local ComfyUI portable or point existing checkout.' },
      { id: 'drawing-weights', path: 'ComfyUI_windows_portable/ComfyUI/models/', restore: 'pwsh -NoProfile -ExecutionPolicy Bypass -File ./tavern-kit/drawing/install-models.ps1 -Asset <asset> (Mainland China direct, no proxy)' },
      { id: 'voice-runtime', path: 'GPT-SoVITS/', restore: 'Local GPT-SoVITS portable environment + TTS weights mounted outside Git.' },
      { id: 'k2-pack', path: 'ComfyUI_windows_portable/ComfyUI/custom_nodes/ComfyUI-Krea2/', restore: 'Optional local K2 motif/character/outfit pack (zero network at runtime).' },
    ],
    excludedPersonalData: [
      'SillyTavern/data/default-user/secrets.json',
      'SillyTavern/data/default-user/settings.json',
      'SillyTavern/data/default-user/chats/**',
      'SillyTavern/data/default-user/characters/**',
      'tavern-kit/qq/backend.json',
      'tavern-kit/qq/store/**',
      'tavern-kit/data/**',
      'tavern-kit/voice/references/**',
      'extensions/courtyard-workspace/runtime.json',
      'tavern-kit/search/chrome-extension/runtime.json',
    ],
    restoreInstructions: {
      normalRestore: {
        description: 'Standard deployment & clean-directory recovery using shipped prebuilt optics texture (no reference video or ffmpeg required).',
        stage: 'node.exe tavern-kit/stage-release.mjs <new-directory> (local source snapshot with matching host, without accounts, dependencies or weights)',
        desktopOnly: 'Omit upstream Start.bat, start.sh, Remote-Link.cmd, UpdateAndStart.bat and UpdateForkAndStart.bat. Keep QQ worker and shared server.',
        nodeDeps: 'npm.cmd --prefix tavern-kit ci && npm.cmd --prefix SillyTavern ci',
        uiBundle: 'npm.cmd --prefix tavern-kit run build:ui',
        sillyTavernPrebuilt: 'npm.cmd --prefix tavern-kit run build:st',
        emblemOptics: 'Use shipped extensions/courtyard-workspace/emblem-optics.webp directly (verified via SHA-256 in runtimeRequired; do NOT run build-emblem-optics.mjs during normal restore).',
        extensionJunction: 'SillyTavern/data/default-user/extensions/courtyard-workspace -> extensions/courtyard-workspace',
        verify: 'npm.cmd --prefix tavern-kit run verify',
      },
      desktopRebuild: {
        description: 'Only required when modifying desktop-app/src-tauri Rust host or splash/icon assets.',
        rustTest: 'cargo.exe test --offline --locked --manifest-path desktop-app/src-tauri/Cargo.toml',
        releaseExe: 'cargo.exe build --release --offline --locked --manifest-path desktop-app/src-tauri/Cargo.toml (copy desktop-app/src-tauri/target/release/frost-courtyard.exe to Frost Courtyard.exe)',
        installerBuild: 'npm.cmd --prefix desktop-app install && npm.cmd --prefix desktop-app run build',
      },
      optionalAssetRebuild: {
        description: 'Offline authoring tools NOT required for normal restore or runtime.',
        emblemOpticsFromVideo: 'node.exe tavern-kit/build-emblem-optics.mjs "<local-reference-clip.mp4>" (requires offline reference video and ffmpeg)',
      },
      manifestRegen: 'node.exe tavern-kit/release-manifest.mjs --write=docs/RELEASE_MANIFEST.json',
      models: 'pwsh -NoProfile -ExecutionPolicy Bypass -File ./tavern-kit/drawing/install-models.ps1 -Asset <asset> (Mainland China direct, no proxy)',
      personalData: 'User chat logs, secrets, QQ store, voice references and backend.json live outside Git under ignored data directories or TAVERN_DATA_DIR.',
    },
  };
}

if (import.meta.main) {
  const manifest = buildReleaseManifest();
  const outArg = process.argv.find(arg => arg.startsWith('--write='));
  if (outArg) {
    const relOut = outArg.slice('--write='.length);
    const fullOut = path.resolve(defaultRoot, relOut);
    fs.writeFileSync(fullOut, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(
      `Wrote release manifest v${manifest.schemaVersion} to ${path.relative(defaultRoot, fullOut)} `
      + `(runtimeRequired=${manifest.summary.runtimeRequiredCount}, untrackedRuntime=${manifest.summary.untrackedRuntimeCount}, missing=${manifest.summary.missingDependencyCount}).`,
    );
  } else {
    console.log(JSON.stringify(manifest, null, 2));
  }
}
