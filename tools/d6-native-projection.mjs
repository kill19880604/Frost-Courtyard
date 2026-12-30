// Build ONLY the first-party native runtime closure. No ST source tree is used as an input,
// even if an unrelated development checkout happens to contain ST. No personal data or
// engine installation is scanned. This tool never installs/launches/promotes any program.
import fs from 'node:fs';import path from 'node:path';import vm from 'node:vm';
import {isBuiltin} from 'node:module';import {createHash} from 'node:crypto';import {fileURLToPath} from 'node:url';
const rootDefault=fileURLToPath(new URL('../',import.meta.url));
const h=bytes=>createHash('sha256').update(bytes).digest('hex');
const must=(v,m)=>{if(!v)throw Error(m);};
const cmp=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const slash=s=>s.split(path.sep).join('/');
const kit='tavern-kit/',ui='extensions/courtyard-workspace/',native=kit+'native-workspace/server.mjs';
// The native Rust supervisor invokes the fixed admission helper as its own
// Node command before launching an approved engine. It must be in the same
// frozen closure even though no JavaScript module imports the entrypoint.
const entries=[native,kit+'qq/server.mjs',kit+'gateway/server.mjs',kit+'agy/tavern-mcp.mjs',kit+'config/managed-engine-launch.mjs'];
const explicit=[
 kit+'package.json',kit+'package-lock.json',kit+'voice/requirements.lock.txt',
 // The optional managed voice service may be admitted only with its own independently
 // approved component receipt. These two first-party Python files are frozen inputs;
 // no interpreter, private reference, model weights or profile is included here.
 kit+'voice/managed_voice_entry.py',kit+'voice/managed_voice_backend.py',kit+'drawing/managed_comfy_entry.py',
 ...['tavern-image','tavern-search','tavern-speech'].map(s=>kit+'agent/skills/'+s+'/SKILL.md'),
 ...['frozen-lore-1_19','frozen-vision-1_19','frozen-prompt-relative-1_19','frozen-world-import-1_19','frozen-role-search-1_19'].flatMap(s=>['LICENSE','NOTICE.md'].map(n=>kit+'adapters/'+s+'/'+n)),
 ...['background.js','google-reader.js','manifest.json','popup.css','popup.html','popup.js','reference-reader.js','site-grants.js'].map(n=>kit+'search/chrome-extension/'+n),
 ui+'neko-emblem.png',ui+'LICENSE-LUCIDE.txt',
 // Exact original Frost presentation bundle and its reviewed local visual
 // dependencies, plus the fixed, separately licensed historical Markdown
 // renderer/sanitizer distributions. No ST service or application entry.
 ...['bundle.css','glass-backdrop.svg','role-vault.css',
   'native-workspace/vendor/showdown.min.js','native-workspace/vendor/purify.es.mjs',
   'native-workspace/vendor/showdown.LICENSE','native-workspace/vendor/dompurify.LICENSE',
   'native-workspace/vendor/NOTICE.md','native-workspace/notification-message.mp3','native-workspace/LEGACY-UI-NOTICE.md'].map(n=>ui+n),
 // Fixed original optical assets, only these reviewed names; no broad legacy
 // extension tree. Preserve the MIT attribution with the vendor implementation.
 ...['liquid-controls.js','provider-emblem.js','emblem-motion.js','emblem-optics.webp','vendor/liquid-glass.js','vendor/LICENSE-LIQUID-GLASS.txt','command-palette.js','command-filter.js','layers.js','motion.js','glass-optics.js','glass-optics-worker.js'].map(n=>ui+n),
 ...['speech-input.js','voice-requests.js','request-intent.js','task-runtime-panel.js','model-manager-panel.js','space-cleanup-panel.js','diagnostics-render.js','list-rows.js'].map(n=>ui+n),
 ...['anima-preview','anima-quality'].map(x=>'deployment/release-inputs/seeds/'+x+'.json')
];
// Existing pure shared utilities imported by the coordinator. These are not UI entrypoints
// and do not serve ST. Shrink/re-home them as their independent slices migrate.
const shared=new Set(['modal','character-config','bridge-client','compaction-core','drawing-catalog','drawing-conflicts','drawing-model','drawing-motifs','drawing-prompts','drawing-provider','drawing-references','endpoints','media-profiles','model-catalog','qq-provider','search-core','worldbook-keywords','first-run','drawing-k2-view','conversation-commands','native-conversation-command','drawing-lora-panel-core','drawing-read-state','native-chat-drawing-command','image-requests','drawing-migration','drawing-preferences','drawing-discussion-contract','drawing-reference-manual'].map(n=>ui+n+'.js'));
const nativeTrees=/^tavern-kit\/(?:adapters|agent|agy|characters|config|core|drawing|gateway|native-workspace|qq|search|tasks|voice|workspace)\/[\w./-]+$/;
const ban=/(?:^|\/)(?:SillyTavern|data|store|cache|logs|models|node_modules|dist-local|target|test|tests|llbot-local-fork|browser-profile|runtime|references|media-tools|\.git)(?:\/|$)|(?:^|\/)(?:backend|runtime|secrets|credentials|reference|settings)\.json$|\.(?:wav|mp4|ps1|bat|cmd|exe|dll|pyc|pem|key|ckpt|pth|safetensors)$/i;
function allowed(n){
 return typeof n==='string'&&!n.includes('\\')&&!n.includes(':')&&n.split('/').every(x=>x&&x!=='.'&&x!=='..')&&!ban.test(n)
  &&(explicit.includes(n)||shared.has(n)||nativeTrees.test(n)||/^extensions\/courtyard-workspace\/(?:native-workspace\/[\w.-]+\.(?:js|css|html)|portraits\/(?:claude|gemini|deepseek|openai)\.webp|icons\.js|desktop-shell\.js|provider-theme\.css)$/.test(n));
}
function input(root,rel){
 must(allowed(rel),'Non-native or private runtime input forbidden: '+rel);
 const full=path.resolve(root,rel);must(fs.lstatSync(full).isFile()&&cmp(fs.realpathSync.native(full),full),'Missing/linked native input: '+rel);
 return fs.readFileSync(full);
}
function routeTable(s){
 const table=s.match(/const\s+assets\s*=\s*new Map\(\[([\s\S]*?)\]\);/);must(table,'Native static routing contract missing');
 const routes=new Map();
 for(const m of table[1].matchAll(/\[\s*['"](\/native\/[^'"]*)['"]\s*,\s*\[\s*['"]([^'"]+)['"]\s*,\s*['"][^'"]+['"]\s*\]\s*\]/g)){
  const [,url,rel]=m;must(!routes.has(url)&&allowed(ui+rel),'Unreviewed/duplicate native asset route '+url);routes.set(url,ui+rel);
 }
 for(const req of ['/native/','/native/main.js','/native/style.css','/native/icons.js','/native/desktop-shell.js','/native/provider-theme.css','/native/portraits/openai.webp'])must(routes.has(req),'Missing native asset '+req);
 return routes;
}
export function nativeAssetRoutes(source=rootDefault){return routeTable(input(fs.realpathSync.native(source),native).toString('utf8'));}
export function planNative(source=rootDefault){
 must(typeof vm.SourceTextModule==='function','Use node --experimental-vm-modules for build-time parsing (no source execution).');
 const root=fs.realpathSync.native(source),files=new Map(),bare=new Set(),routes=nativeAssetRoutes(root);
 const lookup=new Map([...routes].map(([url,n])=>[n,url]));
 const pkg=JSON.parse(input(root,kit+'package.json')),lock=JSON.parse(input(root,kit+'package-lock.json'));
 must(lock.lockfileVersion===3&&JSON.stringify(lock.packages[''].dependencies)===JSON.stringify(pkg.dependencies),'Unpaired native Bridge package and lock');
 for(const [name,v] of Object.entries(pkg.dependencies)){const e=lock.packages['node_modules/'+name];
  must(e?.version===v&&/^sha512-/.test(e.integrity)&&e.resolved?.startsWith('https://registry.npmjs.org/'),'Unpinned or unidentified direct library '+name);}
 const refs=(parent,ref)=>{
  if(ref.startsWith('node:')||isBuiltin(ref))return;
  if(ref.startsWith('.')||ref.startsWith('/')){
   let n;
   if(lookup.has(parent)){
    const url=new URL(ref,'https://frost.invalid'+lookup.get(parent));n=routes.get(url.pathname);
    must(url.origin==='https://frost.invalid'&&!url.search&&!url.hash&&n,'Native UI requests an unmapped asset: '+parent+' -> '+ref);
   }else{must(ref.startsWith('.'),'Absolute runtime input '+ref);n=path.posix.normalize(path.posix.join(path.posix.dirname(parent),ref));}
   visit(n);
  }else{
   const name=ref.startsWith('@')?ref.split('/').slice(0,2).join('/'):ref.split('/')[0];
   must(!ref.includes(':')&&Object.hasOwn(pkg.dependencies,name),'Undeclared external runtime library '+parent+' -> '+ref);bare.add(name);
  }
 };
 function visit(n){
  if(files.has(n))return;const bytes=input(root,n);files.set(n,h(bytes));
  if(/\.(?:mjs|js)$/.test(n)){
   const s=bytes.toString('utf8'),esm=new vm.SourceTextModule(s,{identifier:n});
   for(const r of esm.moduleRequests)refs(n,r.specifier);
   for(const m of s.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g))refs(n,m[1]);
   for(const m of s.matchAll(/\bnew URL\s*\(\s*['"](\.\.?\/[^'"]+\.[A-Za-z0-9]+)['"]\s*,\s*import\.meta\.url\s*\)/g))refs(n,m[1]);
  }else if(lookup.has(n)&&/\.(?:css|html)$/.test(n)){
   const re=n.endsWith('.css')?/url\(\s*['"]?([^)'"\s]+)['"]?\s*\)/g:/\b(?:src|href)\s*=\s*['"]([^'"]+)['"]/g;
   for(const m of bytes.toString('utf8').matchAll(re)){const ref=m[1];if(!ref.startsWith('data:')&&!ref.startsWith('#'))refs(n,ref);}
  }
 }
 for(const n of [...entries,...explicit,...routes.values()])visit(n);
 const rows=Object.fromEntries([...files].sort(([a],[b])=>a<b?-1:a>b?1:0));
 return {schema:1,desktopTopology:'native-no-st',scope:'first-party+reviewed-assets; lockfile deps, host and Node checked separately',sourceDigest:h(JSON.stringify(rows)),files:rows,directImports:[...bare].sort(),servedRoutes:Object.fromEntries(routes)};
}
export function shippedName(sourceName){return sourceName.startsWith('deployment/release-inputs/seeds/')?'tavern-kit/drawing/seeds/'+path.posix.basename(sourceName):sourceName;}
export function stageNative(source,target){
 const root=fs.realpathSync.native(source),dst=path.resolve(target),parent=path.dirname(dst);
 must(!fs.existsSync(dst)&&!cmp(root,dst)&&!slash(dst).toLowerCase().startsWith(slash(root).toLowerCase()+'/')&&cmp(fs.realpathSync.native(parent),parent),'New independent output in an ordinary parent directory is required');
 const manifest=planNative(root);fs.mkdirSync(dst);
 for(const [rel,digest] of Object.entries(manifest.files)){
  const bytes=input(root,rel);must(h(bytes)===digest,'First-party inputs changed while staging: '+rel);
  const to=path.join(dst,shippedName(rel));fs.mkdirSync(path.dirname(to),{recursive:true});fs.writeFileSync(to,bytes,{flag:'wx'});
 }
 fs.writeFileSync(path.join(dst,'tavern-kit/native-workspace/source-inventory.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});return manifest;
}
if(import.meta.main){const [action,dst]=process.argv.slice(2);must(['inspect','manifest'].includes(action)||action==='stage'&&dst,'inspect | stage <new non-production dir>');
 const m=action==='stage'?stageNative(rootDefault,dst):planNative();if(action==='manifest')console.log(JSON.stringify(m));else console.log(JSON.stringify({desktopTopology:m.desktopTopology,files:Object.keys(m.files).length,digest:m.sourceDigest,modules:m.directImports,routes:Object.keys(m.servedRoutes).length}));}
