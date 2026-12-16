import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const kitDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(kitDir, '..');
const extDir = path.join(root, 'SillyTavern', 'data', 'default-user', 'extensions', 'courtyard-workspace');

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

step('1/5 Rebuild UI CSS bundle', () => {
  execFileSync(process.execPath, [path.join(kitDir, 'build-ui.mjs')], { stdio: 'inherit', cwd: kitDir });
});

step('2/5 Syntax check all backend .mjs and frontend .js files', () => {
  const files = [
    ...collectFiles(kitDir, ['.mjs']),
    ...collectFiles(extDir, ['.js']),
  ];
  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  }
  console.log(`Checked ${files.length} JS/MJS files cleanly.`);
});

step('3/5 PowerShell AST syntax check (Start/Stop-Services.ps1)', () => {
  if (process.platform !== 'win32') return;
  const psScript = `
    foreach ($f in @('Start-Services.ps1', 'Stop-Services.ps1', 'tavern-kit/Run-Desktop.ps1', 'Repair-TavernIcon.ps1')) {
      $p = Join-Path '${root.replace(/'/g, "''")}' $f
      $t = $null; $e = $null
      [System.Management.Automation.Language.Parser]::ParseFile($p, [ref]$t, [ref]$e) | Out-Null
      if ($e.Count -gt 0) { throw "$f syntax error: $($e[0].Message)" }
    }
    Write-Output 'PowerShell scripts AST OK.'
  `;
  execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { stdio: 'inherit' });
});

step('4/5 Compatibility check (maintenance.mjs check)', () => {
  execFileSync(process.execPath, [path.join(kitDir, 'maintenance.mjs'), 'check'], { stdio: 'inherit', cwd: kitDir });
});

step('5/5 Run full unit test suite', () => {
  const tests = collectFiles(path.join(kitDir, 'qq', 'tests'), ['.mjs']).filter(f => f.endsWith('.test.mjs'));
  execFileSync(process.execPath, ['--test', '--test-reporter=dot', ...tests], { stdio: 'inherit', cwd: kitDir });
});

console.log('\n[verify] ALL CHECKS PASSED.');
