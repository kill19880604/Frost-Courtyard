// Build a local, clean source tree from the working release, including untracked dependencies.
import {coldST} from '../tools/programs-b-cold-import.mjs';import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { buildReleaseManifest, trackedStSourcesToStage } from './release-manifest.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
if (!process.argv[2]) throw Error('请指定全新的交付目录');
const dest = path.resolve(process.argv[2]);
const relDest = path.relative(root, dest);
if (!relDest.startsWith('..' + path.sep) && !path.isAbsolute(relDest)) throw Error('请使用项目以外的新目录');
const hostArg = process.argv.find(a => a.startsWith('--host='));
const hostFile = hostArg ? path.resolve(hostArg.slice(7)) : path.join(root,'Frost Courtyard.exe');
if (!fs.lstatSync(hostFile).isFile() || fs.realpathSync.native(hostFile).toLowerCase() !== hostFile.toLowerCase()) throw Error('Expected an ordinary reviewed host executable');
const manifest = buildReleaseManifest(root, { hostFile });
const files = [...manifest.runtimeRequired, ...manifest.buildTools, ...manifest.testFiles,
  ...manifest.workflowTemplates, manifest.desktop.executable];
if (manifest.missingDependencies.length || files.some(file => !file.sha256)) throw Error('交付清单有缺失项');
const st = path.join(root, 'SillyTavern');
const git = fs.existsSync('C:/Program Files/Git/cmd/git.exe') ? 'C:/Program Files/Git/cmd/git.exe' : 'git';
const upstream = execFileSync(git, ['ls-files', '-z'], {cwd:st, encoding:'utf8', windowsHide:true}).split('\0').filter(Boolean);
fs.mkdirSync(dest); // Never merge with a prior build or an existing user's installation.
function copy(rel, hash) {
  const src = rel === 'Frost Courtyard.exe' ? hostFile : path.join(root, rel);
  const out = path.join(dest, rel);
  if (path.relative(dest, out).startsWith('..') || !fs.lstatSync(src).isFile()) throw Error('无法交付 ' + rel);
  fs.mkdirSync(path.dirname(out), {recursive:true});
  fs.copyFileSync(src, out, fs.constants.COPYFILE_EXCL);
  if (hash && createHash('sha256').update(fs.readFileSync(out)).digest('hex') !== hash) throw Error('文件校验失败 ' + rel);
}
for (const file of files) {
  if (/^tavern-kit\/(?:data|qq\/(?:store\/|runtime\/|browser-profile\/|backend\.json)|voice\/reference\.)|\/(?:runtime|credentials)\.json$/i.test(file.path)) throw Error('禁止导出本地数据 ' + file.path);
  copy(file.path, file.sha256);
}
for (const rel of trackedStSourcesToStage(upstream, files.map(file => file.path))) copy(rel);
for (const rel of ['AGENTS.md', 'README.md', 'tavern-neko.ico', 'tavern-kit/compatibility.json',
  'extensions/courtyard-workspace/LICENSE-LUCIDE.txt','extensions/courtyard-workspace/vendor/LICENSE-LIQUID-GLASS.txt',
  'extensions/courtyard-workspace/qq-gpu.js', 'docs/USER_GUIDE.md', 'docs/ARCHITECTURE.md']) copy(rel);
fs.writeFileSync(path.join(dest,'docs','RELEASE_MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
coldST(dest,false);console.log('Verified', files.length, 'release files including', manifest.untrackedRequiredRuntimeFiles.length, 'untracked runtime files.');