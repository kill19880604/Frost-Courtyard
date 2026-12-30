import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const F=fileURLToPath(new URL('../../', import.meta.url)),B=path.dirname(path.resolve(F));
const mapping={
 'SillyTavern/backups':'Data/Settings/WebBackups',
 'SillyTavern/data':'Data/Settings/Web',
 'SillyTavern/config.yaml':'Data/Settings/WebConfig/config.yaml',
 'SillyTavern/node_modules':'Runtime/Dependencies/Web/node_modules',
 'tavern-kit/node_modules':'Runtime/Dependencies/Bridge/node_modules',
 'tavern-kit/qq/store':'Data/QQ/Store',
 'tavern-kit/qq/browser-profile':'Data/QQ/Browser',
 'tavern-kit/qq/runtime':'Data/QQ/Runtime',
 'tavern-kit/qq/media-tools':'Runtime/Media',
 'tavern-kit/qq/worker-browser.log':'Logs/worker-browser.log',
 'tavern-kit/qq/worker-server.log':'Logs/worker-server.log',
 'tavern-kit/data':'Data/Settings/Bridge',
 'tavern-kit/voice/models':'Models/Voice/Speakers',
 'tavern-kit/voice/reference.json':'Data/Settings/VoiceFallback/reference.json',
 'tavern-kit/voice/reference.wav':'Data/Settings/VoiceFallback/reference.wav',
 '默认头像.png':'Data/Characters/默认头像.png',
 'voice-env':'Runtime/Environments/Voice',
 'voice-python':'Runtime/Python/Voice',
 'ComfyUI_windows_portable':'Engines/ComfyUI',
 'GPT-SoVITS':'Engines/GPT-SoVITS',
 'cache/webview2':'Data/Settings/WebView2',
 'logs':'Logs'
};
const allowed=['tavern-kit/qq/backend.json','tavern-kit/voice/inference.yaml','SillyTavern/src/fetch-patch.js','voice-env/pyvenv.cfg','extensions/courtyard-workspace/runtime.json','tavern-kit/search/chrome-extension/runtime.json','.git/index','SillyTavern/.git/index','README.md','AGENTS.md','docs/PROJECT_LOG.md','docs/ARCHITECTURE.md','docs/USER_GUIDE.md','docs/STORAGE_MIGRATION.md','docs/RELEASE_MANIFEST.json'];
const hashes=new Map(JSON.parse(fs.readFileSync(path.join(F,'Data/Settings/Migration/inventory.json'))).map(f=>[f.name.replaceAll('\\','/'),f]));
const stats={hashed:0,inventory:0,changed:0,buildOrCache:0,links:0,mismatch:0,bytes:0};
const misses=[];
function check(dir,rel='',dest=''){
 for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  const name=rel?rel+'/'+e.name:e.name,src=path.join(dir,e.name);
  if(e.isSymbolicLink()){stats.links++;continue}
  if(!dest&&/^(desktop-app\/src-tauri\/target|cache\/(?!webview2)|ComfyUI_windows_portable\/ComfyUI\/torchinductor_[^/]+(?:\/|$)|tavern-kit\/cache\/)/.test(name)){stats.buildOrCache++;continue}
  if(e.isDirectory()){check(src,name,dest);continue}
  const size=fs.statSync(src).size;
  stats.bytes+=size;
  if(dest==='Engines/OneBot' && name==='bin/llbot/data/instances/default/settings.json'){stats.changed++;continue}
  if(!dest&&(allowed.includes(name)||/^voice-env\/Scripts\/[^/]+$/.test(name))){stats.changed++;continue}
  let target=path.join(F,dest||'Source',name);
  if(!dest) {
   const base=Object.keys(mapping).find(k=>name===k||name.startsWith(k+'/'));
   if(base) target=path.join(F,mapping[base],name.slice(base.length));
   if(/^tavern-kit\/data\/(agy-config\.json|credentials\.json|codex-config\.json|codex-quota-cache\.json|qq-onebot\.token|agy-sandbox)/.test(name))target=path.join(F,'Data/Accounts',name.slice(16));
  }
  const fail=reason=>{stats.mismatch++;if(misses.length<12)misses.push([name,reason])};
  const other=fs.statSync(target,{throwIfNoEntry:false});
  if(!other||other.size!==size){fail(other?'size':'missing');continue}
  if(!dest&&hashes.has(name)){stats.inventory++;continue}
  if(size>100*1024**2){if(fs.statSync(src).mtimeMs!==other.mtimeMs)fail('time');else stats.large=(stats.large||0)+1;continue}
  if(!fs.readFileSync(src).equals(fs.readFileSync(target)))fail('content');else stats.hashed++;
 }
}
// Historical audit of the original copy. Safe to run after old paths are gone;
// neither this inventory summary nor mtime authorizes removing any source file.
const legacy=path.join(B,'AI-Tavern'), preserved=path.join(F,'Data/Settings/Migration/PreservedWorktree-20261227');
if(fs.existsSync(legacy)) check(legacy);
else console.log('Original working path retired; preserved snapshot exists:',fs.existsSync(preserved));
for(const [a,b] of [['Tools/LuckyLilliaBot','Engines/OneBot'],['Tools/QQ-Local','Runtime/QQ-Local'],['2026-10-14/gai','Docs/Archive/Design']]){
  if(fs.existsSync(path.join(B,a)))check(path.join(B,a),'',b);
}
console.log(stats,misses.map(([n,r])=>[n.includes('default-user')?'private file':n,r]));if(stats.mismatch)process.exitCode=1;
