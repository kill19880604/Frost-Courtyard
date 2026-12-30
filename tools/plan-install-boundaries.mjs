// Read only the checked-in layout schema. Never follow a junction, open a profile or change Windows trust.
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const fixed=[
 ['development-only','Source/SillyTavern/data/default-user/extensions/courtyard-workspace','Source/extensions/courtyard-workspace'],
 ['development-only','Source/SillyTavern/node_modules','Cache/DevelopmentDependencies/Web/node_modules'],
 ['development-only','Source/tavern-kit/node_modules','Cache/DevelopmentDependencies/Bridge/node_modules'],
 ['development-only','Source/tavern-kit/data/k2-editorial','Cache/DevelopmentDependencies/PrivateTestMedia/k2-editorial'],
 ['development-only','Docs/Development','Source/docs'],
 ['verified-runtime','App/tavern-kit/qq/media-tools','Runtime/Media'],
 ['verified-runtime','App/ComfyUI_windows_portable','Engines/ComfyUI'],
 ['verified-runtime','Engines/ComfyUI/python_embeded','Runtime/Python/ComfyUI'],
 ['verified-runtime','App/GPT-SoVITS','Engines/GPT-SoVITS'],
 ['verified-runtime','App/voice-python','Runtime/Python/Voice'],
 ['verified-runtime','App/voice-env','Runtime/Environments/Voice'],
 ['verified-runtime','App/node','Runtime/QQ-Local/node-v24.20.0-win-x64'],
 ['verified-runtime','App/tavern-kit/node_modules','Runtime/Dependencies/Bridge/node_modules'],
 ['verified-runtime','App/SillyTavern/node_modules','Runtime/Dependencies/Web/node_modules'],
 ['verified-runtime','App/tavern-kit/search/chrome-extension','Extensions/Search/chrome-extension'],
 ['private-mixed','App/tavern-kit/data','Data/Settings/Bridge'],
 ['private-mixed','App/SillyTavern/data','Data/Settings/Web'],
 ['private-mixed','App/tavern-kit/qq/runtime','Data/QQ/Runtime'],
 ['private-mixed','Engines/OneBot/bin/llbot/data','Data/QQ/OneBot'],
 ['private-mixed','Engines/ComfyUI/ComfyUI/user','Data/Settings/ComfyUI'],
 ['cache-mixed','App/cache','Cache'],
 ['cache-mixed','App/tavern-kit/cache','Cache/Bridge'],
 ['cache-mixed','Cache/webview2','Data/Settings/WebView2'],
 ['cache-mixed','App/tavern-kit/qq/browser-profile','Data/QQ/Browser'],
 ['safe-model-loader','Engines/ComfyUI/ComfyUI/models','Models/Image'],
 ['safe-model-loader','Models/Image/loras','Models/LoRA'],
 ['safe-model-loader','Engines/GPT-SoVITS/GPT_SoVITS/pretrained_models','Models/Voice/Base'],
 ['safe-model-loader','App/tavern-kit/voice/models','Models/Voice/Speakers'],
 ['nonexecuting-data','App/logs','Logs'],['nonexecuting-data','App/SillyTavern/backups','Data/Settings/WebBackups'],
 ['nonexecuting-data','Data/Settings/Bridge/drawing-drafts','Data/Drafts/Drawing'],
 ['nonexecuting-data','Data/Settings/Bridge/drawing-references','Library/References/Drawing'],
 ['nonexecuting-data','Data/Settings/Bridge/voice','Library/References/Voice'],
 ['nonexecuting-data','App/tavern-kit/qq/store','Data/QQ/Store'],
 ['nonexecuting-data','Engines/ComfyUI/ComfyUI/output','Library/Images/ComfyUI'],
 ['nonexecuting-data','Engines/ComfyUI/ComfyUI/input','Library/References/ComfyUI'],
];
for(const [base,scope] of [['Data/Settings/Web/default-user','Web'],['Data/QQ/Runtime/default-user','QQ']]){
 fixed.push(['packaged-extension',base+'/extensions/courtyard-workspace','App/extensions/courtyard-workspace']);
 for(const [suffix,target] of [['group chats','Data/Conversations/'+scope+'/group chats'],['chats','Data/Conversations/'+scope+'/chats'],['vectors','Data/Memories/'+scope+'/vectors'],['User Avatars','Data/Characters/'+scope+'/User Avatars'],['worlds','Data/Memories/'+scope+'/worlds'],['groups','Data/Conversations/'+scope+'/groups'],['characters','Data/Characters/'+scope+'/characters'],['user/images','Library/Images/'+scope],['user/files','Library/Audio/'+scope]]){
  fixed.push(['nonexecuting-data',base+'/'+suffix,target]);
 }
}
const fixedFiles=[
 ['typed-configuration','App/SillyTavern/config.yaml','Data/Settings/WebConfig/config.yaml'],
 ['typed-configuration','App/tavern-kit/qq/backend.json','Data/Settings/OneBot/backend.json'],
 ['typed-configuration','App/tavern-kit/voice/inference.yaml','Data/Settings/VoiceFallback/inference.yaml'],
 ['typed-configuration','App/tavern-kit/voice/reference.json','Data/Settings/VoiceFallback/reference.json'],
 ['nonexecuting-data','App/tavern-kit/voice/reference.wav','Data/Settings/VoiceFallback/reference.wav'],
];
const policy={
 'development-only':'Excluded from the installed launch graph; never fall back to the source checkout.',
 'verified-runtime':'Rebuild or verify against an independently pinned distribution; install with the versioned code. An absolute link into the existing low integrity tree is not enough.',
 'packaged-extension':'Load the reviewed immutable program extension, not executable copies in user profiles. Preserve other extensions without auto-loading unknown code.',
 'private-mixed':'Do not copy or enumerate private assets. Preserve them in place and allowlist nonexecuting application reads; split off all executable plugins and custom-node code.',
 'cache-mixed':'Keep disposable per-process/session data separate from code. A browser profile, runtime loader search path or code cache is not a trusted extension install.',
 'safe-model-loader':'Treat model bytes as input only with a format-aware nonexecuting loader. Old serialized checkpoints or remote/custom Python cannot silently be granted execution.',
 'typed-configuration':'Use the canonical typed settings with the established writer; validate fields that select scripts, plugin locations or executable paths against reviewed code roots.',
 'nonexecuting-data':'Read/write through the data API only. No executable/module lookup through this path; keep new records on rollback.'
};
export function planBoundaries(contract){
 if(contract?.version!==1)throw Error('Unsupported layout contract version');
 const rows=[],drift=[];
 for(const [key,ref] of [['directories',fixed],['files',fixedFiles]]){
  const bindings=contract[key];if(!bindings||Array.isArray(bindings)||typeof bindings!=='object')throw Error('Missing bindings: '+key);
  const expected=new Map(ref.map(([role,alias,target])=>[alias,{role,target}]));
  for(const [alias,target] of Object.entries(bindings).sort(([a],[b])=>a.localeCompare(b,'en'))){
   const item=expected.get(alias);let state='matched';
   if(!item)state='unreviewed-alias';else if(target!==item.target)state='remapped-target';
   if(state!=='matched')drift.push({kind:key,alias,state});
   rows.push({kind:key,alias,declared:target,role:state==='matched'?item.role:null,state});
   expected.delete(alias);
  }
  for(const alias of expected.keys())drift.push({kind:key,alias,state:'missing-declared-alias'});
 }
 const tally=Object.fromEntries(Object.keys(policy).map(role=>[role,rows.filter(x=>x.role===role).length]));
 return {schema:1,mode:'read-only architecture preflight',tally,rows,policy,drift,allMappingsReviewed:!drift.length,authorizedToInstall:false,trustEstablished:false,otherRequiredChecks:['root and ancestor permissions, Windows trust and rollback pair','all dynamic code loaders, DLLs, engines, plugins and their selected runtime closure','authenticated manifest, immutable version and complete verified executable payload','synthetic-data launch through normal operating system UI before production switching']};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const contract=JSON.parse(fs.readFileSync(fileURLToPath(new URL('../deployment/Operations/layout-v1.contract.json',import.meta.url)),'utf8'));
 const result=planBoundaries(contract);console.log(JSON.stringify(result,null,2));if(!result.allMappingsReviewed)process.exitCode=2;
}