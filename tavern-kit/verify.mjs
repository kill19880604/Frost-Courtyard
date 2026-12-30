import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { analyzeProjectDependencies } from './release-manifest.mjs';
import { nativeAssetRoutes } from '../tools/d6-native-projection.mjs';

const kitDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(kitDir, '..');
const extSourceDir = path.join(root, 'extensions', 'courtyard-workspace');
const extJunctionDir = path.join(root, 'SillyTavern', 'data', 'default-user', 'extensions', 'courtyard-workspace');

const REQUIRED_EXT_ASSETS = [
  'index.js',
  'app.js',
  'qq.js',
  'provider-emblem.js',
  'emblem-motion.js',
  'emblem-optics.webp',
  'bundle.css',
];

function step(label, fn) {
  process.stdout.write(`\n[verify] ${label}...\n`);
  fn();
}

function collectFiles(dir, exts, skipDirs = new Set(['node_modules', 'llbot-local-fork', 'browser-profile', 'runtime'])) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!skipDirs.has(entry.name)) out.push(...collectFiles(path.join(dir, entry.name), exts, skipDirs));
    } else if (exts.includes(path.extname(entry.name).toLowerCase())) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function verifyRelativeImports(jsFiles) {
  const missing = [];
  // The installed native server maps public URLs to shared source resources. Check
  // actual routes AND physical files; a hidden ST/Node fallback is not a success.
  const publicAssets=nativeAssetRoutes(root),urlOf=new Map([...publicAssets].map(([url,n])=>[path.resolve(root,n),url]));
  const staticRe = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.\.?\/[^'"]+)['"]/g;
  const dynamicRe = /\bimport\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g;
  for (const file of jsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const dir = path.dirname(file);
    for (const re of [staticRe, dynamicRe]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(src))) {
        const rel = m[1].split(/[?#]/)[0];
        const base=urlOf.get(file),served=base?publicAssets.get(new URL(rel,'http://localhost'+base).pathname):null;
        const resolved = base ? (served&&path.resolve(root,served)):path.resolve(dir, rel);
        if (!resolved || !fs.statSync(resolved,{throwIfNoEntry:false})?.isFile()) {
          missing.push(`${path.relative(root, file)} -> ${rel}`);
        }
      }
    }
  }
  if (missing.length) {
    throw Error(`Missing relative JS imports:\n  ${missing.join('\n  ')}`);
  }
}

step('1/6 Rebuild UI CSS bundle', () => {
  execFileSync(process.execPath, [path.join(kitDir, 'build-ui.mjs')], { stdio: 'inherit', cwd: kitDir });
});

step('2/6 Syntax, asset & deployment-junction check (canonical source)', () => {
  if (!fs.existsSync(extSourceDir)) {
    throw Error(`Missing canonical frontend source directory: ${extSourceDir}`);
  }
  for (const asset of REQUIRED_EXT_ASSETS) {
    const full = path.join(extSourceDir, asset);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.size === 0) {
      throw Error(`Missing or empty required frontend asset: extensions/courtyard-workspace/${asset}`);
    }
  }
  if (!fs.existsSync(extJunctionDir)) {
    throw Error(`Missing SillyTavern extension junction: ${path.relative(root, extJunctionDir)}`);
  }
  const canonicalReal = fs.realpathSync.native(extSourceDir);
  const junctionReal = fs.realpathSync.native(extJunctionDir);
  if (canonicalReal.toLowerCase() !== junctionReal.toLowerCase()) {
    throw Error(`SillyTavern extension junction points to wrong target: ${junctionReal} (expected ${canonicalReal})`);
  }

  const backendFiles = collectFiles(kitDir, ['.mjs']);
  const frontendFiles = collectFiles(extSourceDir, ['.js']);
  if (backendFiles.length === 0 || frontendFiles.length === 0) {
    throw Error(`Unexpected empty source enumeration (backend=${backendFiles.length}, frontend=${frontendFiles.length})`);
  }
  verifyRelativeImports(frontendFiles);
  verifyRelativeImports(backendFiles.filter(f => !f.includes(`${path.sep}qq${path.sep}tests${path.sep}`)));
  const depGraph = analyzeProjectDependencies(root);
  if (depGraph.missingDependencies.length) {
    const lines = depGraph.missingDependencies.map(m => `${m.from} -> ${m.specifier} (missing ${m.resolved})`);
    throw Error(`Missing required runtime dependencies:\n  ${lines.join('\n  ')}`);
  }
  const missingWorkflows = depGraph.workflowTemplates.filter(w => !w.exists);
  if (missingWorkflows.length) {
    throw Error(`Missing required chat workflow templates:\n  ${missingWorkflows.map(w => w.path).join('\n  ')}`);
  }
  const files = [...backendFiles, ...frontendFiles];
  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  }
  console.log(`Checked ${files.length} JS/MJS files cleanly (runtime graph=${depGraph.runtimeEntries.length}, assets, imports, workflows & SillyTavern junction OK).`);
});

step('3/6 PowerShell AST syntax check (Repair-TavernIcon & install-models.ps1)', () => {
  if (process.platform !== 'win32') return;
  const psScript = `
    foreach ($f in @('Repair-TavernIcon.ps1', 'tavern-kit/drawing/install-models.ps1')) {
      $p = Join-Path '${root.replace(/'/g, "''")}' $f
      if (!(Test-Path -LiteralPath $p)) { throw "Missing PowerShell script: $f" }
      $t = $null; $e = $null
      [System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$t, [ref]$e) | Out-Null
      if ($e.Count -gt 0) { throw "$f syntax error: $($e[0].Message)" }
    }
    Write-Output 'PowerShell scripts AST OK.'
  `;
  let psBin = 'pwsh';
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { stdio: 'ignore' });
  } catch {
    psBin = 'powershell.exe';
  }
  execFileSync(psBin, ['-NoProfile', '-Command', psScript], { stdio: 'inherit' });
});

step('4/6 Compatibility and pinned release-input locks', () => {
  execFileSync(process.execPath, [path.join(kitDir, 'maintenance.mjs'), 'check'], { stdio: 'inherit', cwd: kitDir });
  // The cloud native gate checks the same exact release lock before npm or tests.
  execFileSync(process.execPath, [path.join(root,'tools','d12-st-inputs.mjs'),'check'], { stdio: 'inherit', cwd: root });
});

step('5/6 Run full unit test suite', () => {
  const tests = collectFiles(path.join(kitDir, 'qq', 'tests'), ['.mjs']).filter(f => f.endsWith('.test.mjs'));
  // Programs-B and local-media CPU contracts live outside the historical QQ test directory.
  tests.push(...['local-media-qualification.test.mjs','programs-b.test.mjs','programs-b-upstream-release.test.mjs','programs-b-locked-package-set.test.mjs'].map(n=>path.join(root,'tools',n)));
  execFileSync(process.execPath, ['--test', '--test-reporter=dot', ...tests], { stdio: 'inherit', cwd: kitDir });
});

step('6/6 Privacy, secret & compliance boundary gate', () => {
  const scanRoots = [
    path.join(root, 'tavern-kit'),
    path.join(root, 'extensions', 'courtyard-workspace'),
    path.join(root, 'desktop-app', 'src-tauri', 'src'),
    path.join(root, 'docs'),
    path.join(root, '.github', 'workflows'),
  ];
  const skipDirs = new Set([
    'node_modules', 'target', 'data', 'logs', 'runtime', 'store', 'browser-profile',
    'media-tools', 'models', 'llbot-local-fork', '__pycache__',
  ]);
  const textExts = new Set(['.js', '.mjs', '.cjs', '.ts', '.rs', '.py', '.json', '.md', '.yml', '.yaml', '.css', '.html', '.ps1']);
  const allowUserPlaceholders = new Set(['alice', 'bob', 'user', 'username', 'yourname', 'example', '<user>', '<username>', '<本机用户名>', 'demo']);
  const findings = [];

  const walk = dir => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) walk(path.join(dir, entry.name));
        continue;
      }
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (
        rel === 'extensions/courtyard-workspace/bundle.css'
        || rel === 'extensions/courtyard-workspace/runtime.json'
        || rel === 'tavern-kit/search/chrome-extension/runtime.json'
        || rel === 'tavern-kit/voice/inference.yaml'
        || rel === 'tavern-kit/voice/reference.json'
        || rel === 'tavern-kit/qq/backend.json'
        || rel === 'tavern-kit/package-lock.json'
      ) continue;
      if (!textExts.has(path.extname(entry.name).toLowerCase())) continue;
      const text = fs.readFileSync(full, 'utf8');

      // 1. Block real Windows user home paths (allow obvious placeholders like alice/bob/user)
      const userPathRe = /[A-Za-z]:\\+Users\\+([A-Za-z0-9._-]+)/gi;
      let m;
      while ((m = userPathRe.exec(text))) {
        const uname = m[1].toLowerCase();
        if (!allowUserPlaceholders.has(uname)) {
          findings.push(`${rel}: hardcoded local user path (${m[0]})`);
          break;
        }
      }
      // 2. Block private key material
      if (/-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/.test(text)) {
        findings.push(`${rel}: private key material detected`);
      }
      // 3. Block compliance violations in runtime code (exclude tests/docs describing them)
      if (!rel.startsWith('docs/') && !rel.includes('/tests/') && rel !== 'tavern-kit/verify.mjs') {
        if (text.includes('chatgpt.com/backend-api/wham/usage') || text.includes('.codex/auth.json') || /['"]User-Agent['"]\s*:\s*['"]codex-cli['"]/.test(text)) {
          findings.push(`${rel}: prohibited external CLI auth / undocumented backend-api reference`);
        }
        if (rel.endsWith('.rs') && text.includes('Command::new("cmd.exe")') && text.includes('"start"')) {
          findings.push(`${rel}: prohibited cmd.exe start shell execution`);
        }
        if (rel.startsWith('extensions/courtyard-workspace/') && rel.endsWith('.js') && /\bwindow\.(?:alert|confirm|prompt)\s*\(/.test(text)) {
          findings.push(`${rel}: native blocking browser dialog (use modal.js cwConfirm/cwPrompt instead)`);
        }
      }
    }
  };
  for (const r of scanRoots) walk(r);
  if (findings.length) {
    throw Error(`Privacy/security gate failed:\n  ${findings.join('\n  ')}`);
  }
  console.log('Privacy, secret & compliance boundary gate passed (0 findings).');
});

console.log('\n[verify] ALL CHECKS PASSED.');
