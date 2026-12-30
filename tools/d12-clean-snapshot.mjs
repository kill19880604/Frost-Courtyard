// Local clean-build rehearsal: freeze an explicit set of ordinary, public source
// files from the developer's working tree. Does not commit, copy dependencies,
// read chats/credentials, or confuse an uncommitted snapshot with a remote tag.
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {buildReleaseManifest} from '../tavern-kit/release-manifest.mjs';
import {isPublicVoicePlaceholder} from './recovery-public-eligibility.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));const hash=b=>createHash('sha256').update(b).digest('hex');
const git=process.platform==='win32'&&fs.existsSync('C:/Program Files/Git/cmd/git.exe')?'C:/Program Files/Git/cmd/git.exe':'git';
const gitRead=args=>execFileSync(git,['-c','core.quotepath=false',...args],{cwd:root,encoding:'utf8',windowsHide:true});
const forbid=/(?:^|\/)(?:\.git|node_modules|logs|store|browser-profile|target|llbot-local-fork|data|dist-local|media-tools)(?:\/|$)|(?:^|\/)(?:credentials|backend|reference|runtime)\.(?:json|wav)$|(?:^|\/)(?:\.env(?:\..*)?|.+\.(?:pfx|p12|key|pem|ckpt|safetensors))$/i;
const generated=p=>/(?:^|\/)__pycache__(?:\/|$)|\.py[cod]$/i.test(p);
function selected(p){return !generated(p)&&!forbid.test(p)&&(/^tavern-kit\/|^extensions\/courtyard-workspace\/|^desktop-app\//.test(p)||['.gitignore','AGENTS.md','README.md','Repair-TavernIcon.ps1','tavern-neko.ico','docs/USER_GUIDE.md','docs/ARCHITECTURE.md','docs/D_RUNTIME_MIGRATION.md','.github/workflows/release-desktop.yml','.github/workflows/native-qa.yml'].includes(p));}
function ordinary(rel){const src=path.join(root,rel);if(!fs.lstatSync(src).isFile()||fs.realpathSync.native(src).toLowerCase()!==path.resolve(src).toLowerCase())throw Error('Refused linked source '+rel);return fs.readFileSync(src);}
const publicVoiceProfile='tavern-kit/voice/profile.public.fixture.json',legacyVoiceProfile='tavern-kit/voice/profile.json';
function publicInput(rel){if(rel!==legacyVoiceProfile)return ordinary(rel);const b=ordinary(publicVoiceProfile);if(!isPublicVoicePlaceholder(b))throw Error('Voice public input must be the explicit neutral non-deployable profile');return b;}
function collectTree(dir,out){for(const e of fs.readdirSync(path.join(root,dir),{withFileTypes:true})){const p=dir+'/'+e.name;if(generated(p))continue;if(forbid.test(p))throw Error('Private release input: '+p);if(e.isDirectory())collectTree(p,out);else out.add(p);}}
export function makeSnapshot(dest){
 const target=path.resolve(dest);if(fs.existsSync(target)||target.toLowerCase().startsWith(path.resolve(root).toLowerCase()+path.sep))throw Error('Use a fresh directory outside Source');
 const manifest=buildReleaseManifest(root),track=gitRead(['ls-files','-z']).split('\0').filter(Boolean);const files=new Set(track.filter(selected).filter(n=>fs.existsSync(path.join(root,n))));
 for(const item of [...manifest.runtimeRequired,...manifest.buildTools,...manifest.testFiles])if(!item.path.startsWith('SillyTavern/')&&!generated(item.path))files.add(item.path);
 // Freeze new/untracked native runtime modules and UI assets too. Inventory is positive-listed;
 // this subprocess only parses Frost source and never enumerates application data or ST assets.
 const nativeGraph=JSON.parse(execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','--experimental-vm-modules',path.join(root,'tools/d6-native-projection.mjs'),'manifest'],{cwd:root,windowsHide:true,encoding:'utf8'}));
 for(const n of Object.keys(nativeGraph.files))files.add(n);
 // Pinned public upstream test excerpts and explicitly synthetic, neutral images;
 // never recursively copy a local fixture folder or any user dataset.
 for(const n of ['frozen-memory-source.json','frozen-source.json','neutral-640x480.gif','neutral-640x480.jpeg','neutral-640x480.webp','NOTICE.md','receipt.json'])files.add('tavern-kit/qq/tests/fixtures/tokenizer-1.19/'+n);
 // Explicitly version the generated-by-us, synthetic Edge harnesses so that a
 // later maintainer can reproduce business clicks, not merely inspect screenshots.
 for(const n of ['native-workspace.browser.py','native-workspace-write.browser.py','native-workspace-library.browser.py','native-workspace-turns.browser.py','native-workspace-group-turns.browser.py','native-workspace-history-tools.browser.py','native-workspace-mutations.browser.py','native-workspace-role-cards.browser.py','native-workspace-tools.browser.py','native-workspace-primary-book.browser.py','native-workspace-qq.browser.py','native-connection-admin.browser.py','native-workspace-images.browser.py','native-workspace-drawing-writer.browser.py','native-workspace-lora.browser.py','native-workspace-qq-history.browser.py','native-workspace-lora-fixture.mjs','native-workspace-qq-fixture.mjs'])files.add('tavern-kit/qq/tests/'+n);
 for(const n of ['native-workspace-candidates.browser.py','native-workspace-material.browser.py','native-workspace-legacy-motion.browser.py','native-workspace-world-bindings.browser.py','native-world-advanced.browser.py','native-workspace-voice.browser.py','native-workspace-voice-independent.browser.py','native-workspace-voice-review-fixture.mjs','native-preset-citation.browser.py','native-preset-citation-fixture.mjs','native-memory-docs-ui-fixture.mjs','native-maintenance.browser.py','native-maintenance-fixture.mjs','native-workspace-media-trash-fixture.mjs','native-workspace-media-trash.browser.py','native-workspace-media-catalog-comparison.browser.py'])files.add('tavern-kit/qq/tests/'+n);
 for(const n of ['native-workspace-first-run.browser.py','native-world-global-options.browser.py','native-world-management.browser.py','native-world-management-ui-fixture.mjs','native-new-chat-command.browser.py','native-appearance.browser.py','native-k2.browser.py','native-k2-fixture.mjs','native-drawing-archive.browser.py','native-lora-management.browser.py','native-lora-management-ui-fixture.mjs','native-chat-header.browser.py','native-chat-drawing-command.browser.py','native-chat-drawing-review-fixture.mjs','native-workspace-qq-policy.browser.py','native-workspace-qq-operations.browser.py','native-persona-preset-parity.browser.py','native-persona-preset-parity-fixture.mjs','native-k2-archive-review.browser.py','native-branch-parent.browser.py','native-drawing-preferences.browser.py','native-drawing-preferences-ui-fixture.mjs','native-drawing-review.browser.py','native-workspace-qq-media.browser.py','native-stt.browser.py','native-persona-preferences.browser.py','native-agy-quota-policy.browser.py','native-drawing-reference.browser.py','native-drawing-reference-ui-fixture.mjs','native-model-navigation.browser.py','test-loopback-ports.mjs','test-loopback-ports.test.mjs'])files.add('tavern-kit/qq/tests/'+n);


 files.add(publicVoiceProfile);files.add(legacyVoiceProfile);
 for(const n of ['.github/workflows/release-desktop.yml','.github/workflows/native-qa.yml','tavern-kit/compatibility.json','tavern-kit/verify.mjs','desktop-app/package-lock.json','desktop-app/src-tauri/app.manifest','docs/ARCHITECTURE.md','docs/USER_GUIDE.md','extensions/courtyard-workspace/qq-gpu.js','extensions/courtyard-workspace/LICENSE-LUCIDE.txt','extensions/courtyard-workspace/vendor/LICENSE-LIQUID-GLASS.txt'])files.add(n);
 for(const e of fs.readdirSync(path.join(root,'desktop-app/src-tauri/src'),{withFileTypes:true})){if(!e.isFile()||!e.name.endsWith('.rs'))throw Error('Review unexpected desktop source entry '+e.name);files.add('desktop-app/src-tauri/src/'+e.name);}
 for(const f of ['deployment/release-inputs','deployment/Operations','deployment/Programs-B','tools'])collectTree(f,files);
 // Public Build-B recovery tools only. Machine-local operator pins, source reviews, SDKs and receipts never enter the source snapshot.
 for(const name of ['.gitignore','README.md','qualified-rust.mjs','qualified-web.mjs','upstream-build-sources.lock.json'])files.add('deployment/Build-B/'+name);
 fs.mkdirSync(target);const ledger={};for(const rel of [...files].sort()){if(generated(rel)||forbid.test(rel)||rel.includes('..')||path.isAbsolute(rel))throw Error('Unsafe snapshot input '+rel);const bytes=publicInput(rel),to=path.join(target,rel);fs.mkdirSync(path.dirname(to),{recursive:true});fs.writeFileSync(to,bytes,{flag:'wx'});ledger[rel]=hash(bytes);}
 const receipt={schema:1,source:'working-tree-snapshot',head:gitRead(['rev-parse','HEAD']).trim(),files:ledger,publicReplacements:{[legacyVoiceProfile]:publicVoiceProfile},sourceDigest:hash(JSON.stringify(ledger))};
 fs.writeFileSync(path.join(target,'.frost-source.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
 return {files:Object.keys(ledger).length,sourceDigest:receipt.sourceDigest,head:receipt.head};
}
if(import.meta.main){if(!process.argv[2])throw Error('Provide a fresh, empty output path');console.log(makeSnapshot(process.argv[2]));}
