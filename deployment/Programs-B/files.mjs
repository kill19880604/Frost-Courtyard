// Pure file/manifest helpers for the opt-in Windows managed install. No installation on import.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
export const need=(ok,msg)=>{if(!ok)throw Error(msg)};
export const sha=b=>createHash('sha256').update(b).digest('hex');
export function hfile(p){const fd=fs.openSync(p,'r'),h=createHash('sha256'),b=Buffer.allocUnsafe(1024*1024);try{let n;while((n=fs.readSync(fd,b,0,b.length,null))>0)h.update(b.subarray(0,n));return h.digest('hex');}finally{fs.closeSync(fd);}}
export const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const id=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,78}$/.test(v)&&!v.includes('..')&&!/[. ]$/.test(v)&&!/^(?:CON|AUX|NUL|PRN|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(v);
export const pathsEqual=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
export const within=(a,b)=>{const r=path.relative(path.resolve(a),path.resolve(b));return r===''||(!r.startsWith('..')&&!path.isAbsolute(r));};
export function safeRel(v){need(typeof v==='string'&&v.length>0&&v.length<2048&&!/[\\:\x00-\x1f*?"<>|]/.test(v)&&!path.isAbsolute(v)&&v.split('/').every(s=>s&&s!=='.'&&s!=='..'&&!/[. ]$/.test(s)&&!/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(s)),'Unsafe relative program path');return v;}
export function safeProgram(r){safeRel(r);const dep=/(^|\/)node_modules\//i.test(r);
 if(/(^|\/)(?:\.git|\.env|credentials|secrets)(?:\/|$)|\.(?:p12|pfx|key|safetensors|ckpt|pt|pth\.tar)$/i.test(r))return false;
 if(dep)return true;
 return !/^(?:App|Source|Data|Models|Library|Cache|Logs|Backups|Runtime|Temp|desktop-app|tools|deployment)\/|^tavern-kit\/(?:data|logs|cache|qq\/tests|qq\/store|qq\/runtime|qq\/browser-profile|qq\/llbot-local-fork|voice\/models)(?:\/|$)|^SillyTavern\/(?:data|backups|config\.yaml|tests|dist\/prebuilt\/previous)(?:\/|$)|(?:^|\/)(?:runtime|secrets|credentials|backend|reference)\.json$|^tavern-kit\/voice\/reference\.wav$|^frost-(?:install|execution)-v2\.json$|^\.frost-/i.test(r);
}
export function ordinary(p,dir=false){const st=fs.lstatSync(p,{bigint:true});need((dir?st.isDirectory():st.isFile())&&!st.isSymbolicLink()&&pathsEqual(fs.realpathSync.native(p),p),'Non-physical or inappropriate path: '+path.basename(p));if(!dir)need(st.nlink===1n,'Linked files cannot cross the program trust boundary: '+path.basename(p));return st;}
export function scan(dir,{skip=new Set()}={}){ordinary(dir,true);const files=Object.create(null),dirs=[dir],seen=new Set();function walk(d,base){for(const e of fs.readdirSync(d,{withFileTypes:true})){
 const r=base?base+'/'+e.name:e.name,p=path.join(d,e.name);safeRel(r);const n=r.toLowerCase();need(!seen.has(n),'Case-ambiguous paths: '+r);seen.add(n);
 if(e.isDirectory()){ordinary(p,true);dirs.push(p);walk(p,r)}else{ordinary(p);if(!skip.has(r))files[r]={sha256:hfile(p),bytes:Number(fs.statSync(p).size)}}
 }}walk(dir,'');return {files,dirs};}
export const digestFiles=files=>sha(Buffer.from(JSON.stringify(Object.entries(files).map(([n,v])=>[n,v.sha256,v.bytes,v.component]).sort(([a],[b])=>a.localeCompare(b,'en')))));
export const readJson=p=>{ordinary(p);const b=fs.readFileSync(p);need(!(b[0]===239&&b[1]===187&&b[2]===191),'UTF-8 without BOM required');return JSON.parse(b.toString('utf8'))};
export const writeJson=(p,x)=>fs.writeFileSync(p,JSON.stringify(x,null,2)+'\n',{flag:'wx',flush:true});
export const knownEngines=Object.freeze(['agy-acp','agy-usage','agy-login','qq-external-launcher','qq-worker-server','qq-worker-browser','comfyui','voice','model-download','media-ffmpeg','media-ffprobe','gpu-probe','agy-mcp','lora-download','gateway']);
export function validateExecution(exe,files,components,release){
 need(exe?.schema===2&&exe.releaseId===release&&exe.engines&&exe.plugins,'Missing exact execution closure');
 const approved=r=>{safeRel(r);need(Object.hasOwn(files,r),'Unapproved executable material: '+r);return files[r]};
 const hasDir=r=>{if(r==='.')return;safeRel(r);need(Object.keys(files).some(f=>f.startsWith(r+'/')),'Execution directory absent from closure: '+r)};
 function allowed(k){const ids=new Set();function add(x){if(ids.has(x))return;ids.add(x);for(const d of components[x].dependencies||[])add(d);}add(k);return ids;}
 if(exe.systemTools!==undefined){
  need(exe.systemTools&&typeof exe.systemTools==='object'&&!Array.isArray(exe.systemTools),'Malformed OS tool table');
  for(const [key,r] of Object.entries(exe.systemTools)){
   need(['modelscope-curl','nvidia-smi'].includes(key)&&r&&typeof r==='object'&&!Array.isArray(r),'Only fixed Windows model-transfer and read-only GPU tools are supported');
   if(r.state==='disabled'){need(typeof r.reason==='string'&&r.reason.trim(),'Missing OS tool unavailability reason');continue;}
   const fields=['state','kind','knownFolder','name','version','bytes','sha256','signerThumbprint','reviewSha256'];
   const common=Object.keys(r).every(k=>fields.includes(k))&&r.state==='enabled'&&r.knownFolder==='System'&&/^[0-9]+(?:\.[0-9]+){1,3}$/.test(r.version)&&Number.isSafeInteger(r.bytes)&&r.bytes>0&&r.bytes<32*1024**2&&/^[a-f0-9]{64}$/i.test(r.sha256)&&/^[a-f0-9]{40}$/i.test(r.signerThumbprint)&&/^[a-f0-9]{64}$/i.test(r.reviewSha256);
   if(key==='modelscope-curl')need(common&&r.kind==='windows-inbox-curl-v1'&&r.name==='curl.exe'&&['lora-download','model-download'].some(n=>exe.engines[n]?.state==='enabled'),'Invalid OS curl approval');
   else need(common&&r.kind==='windows-nvidia-smi-v1'&&r.name==='nvidia-smi.exe'&&exe.engines['gpu-probe']?.state==='enabled','Invalid read-only NVIDIA GPU approval');
  }
 }
 for(const [key,row] of Object.entries(exe.engines)){need(knownEngines.includes(key),'Unknown managed engine: '+key);
  if(row.state==='disabled'){need(typeof row.reason==='string'&&row.reason.trim(),'Disabled capability must give a reason: '+key);continue}
  need(row.state==='enabled'&&Object.hasOwn(components,row.component)&&allowed(row.component).has(approved(row.executable).component)&&approved(row.executable).sha256===row.sha256,'Engine file or component mismatch: '+key);hasDir(row.cwd);need(Array.isArray(row.entryFiles)&&Array.isArray(row.fixedArgs),'Incomplete fixed engine command: '+key);
  const componentsAllowed=allowed(row.component);for(const f of row.entryFiles)need(componentsAllowed.has(approved(f).component),'Executable entry is outside the declared component dependency closure');
  need(row.cwd==='.'||Object.keys(files).some(n=>n.startsWith(row.cwd+'/')&&componentsAllowed.has(files[n].component)),'Process directory outside its code closure');
  for(const arg of row.fixedArgs){need(typeof arg==='string'&&!/[\x00-\x1f\\:<>"|&;`$%!]/.test(arg)&&arg.length<=2048&&!path.isAbsolute(arg)&&!/(?:^|=)\//.test(arg)&&!arg.includes('..')&&!/^(?:-e|-p|--eval|--print|--require|--import|--loader|--experimental-loader|--inspect)(?:=|$)/i.test(arg),'Unsafe fixed process argument');}
  if(key==='agy-mcp'){need(row.entryFiles.includes('tavern-kit/agy/tavern-mcp.mjs')&&JSON.stringify(row.fixedArgs)===JSON.stringify(['tavern-kit/agy/tavern-mcp.mjs']),'Unapproved AGY MCP entrypoint');}
  if(key==='gateway'){need(row.executable==='node/node.exe'&&row.cwd==='.'&&row.entryFiles.includes('tavern-kit/gateway/server.mjs')&&JSON.stringify(row.fixedArgs)===JSON.stringify(['tavern-kit/gateway/server.mjs']),'Native Work gateway must be the approved Node and one fixed first-party entry');}
  if(key==='voice'){
   const required=['tavern-kit/voice/managed_voice_entry.py','tavern-kit/voice/managed_voice_backend.py','engines/media/ffmpeg.exe','engines/media/ffprobe.exe','engines/voice/model-receipt.json','engines/voice/source/frost-managed-voice-overlay.json'];
   need(row.dataLoaderVerified===true&&row.executable==='engines/voice/python/python.exe'&&row.cwd==='.'&&JSON.stringify(row.fixedArgs)===JSON.stringify(['-I','-B','-S',required[0]])&&required.every(n=>row.entryFiles.includes(n)),'Native voice requires independent data-loader approval plus one fixed interpreter/entry, local asset receipt, FFmpeg and source overlay');
  }
  if(key==='comfyui'&&Object.hasOwn(files,'tavern-kit/config/managed-engine-launch.mjs')){
    const expected=['-I','-B','-S','tavern-kit/drawing/managed_comfy_entry.py','--listen','127.0.0.1','--port','@FROST_SERVICE_PORT@','--disable-auto-launch','--disable-partner-nodes','--offline'];
    need(row.executable==='engines/comfyui/python/python.exe'&&row.cwd==='.'&&JSON.stringify(row.fixedArgs)===JSON.stringify(expected)&&['tavern-kit/drawing/managed_comfy_entry.py','engines/comfyui/source/main.py'].every(n=>row.entryFiles.includes(n))&&row.pluginRoot==='engines/comfyui/source/custom_nodes'&&row.pluginIds?.length===1&&exe.plugins?.[row.pluginIds[0]]?.state==='enabled'&&exe.plugins[row.pluginIds[0]].root==='engines/comfyui/source/custom_nodes/comfyui-anima-3-8B','Native ComfyUI must use the exact protected bootstrap, host-assigned loopback and approved plugin root');
  }

  if(key==='lora-download'||key==='model-download'){
   const common=['tavern-kit/drawing/checked-os-curl.mjs','tavern-kit/config/model-system-tool.mjs','engines/model-transfer/inbox-curl-review.json'];
   const entry=key==='lora-download'?['tavern-kit/drawing/loras.mjs','tavern-kit/drawing/model-transfer.mjs',...common]:['tavern-kit/workspace/models.mjs','tavern-kit/drawing/fixed-model-assets.mjs','tavern-kit/drawing/fixed-model-download.mjs',...common];
   need(row.cwd==='.'&&/(?:^|\/)node\.exe$/i.test(row.executable)&&row.fixedArgs.length===0&&row.systemTool==='modelscope-curl'&&exe.systemTools?.['modelscope-curl']?.state==='enabled'&&entry.every(n=>row.entryFiles.includes(n))&&approved(entry.at(-1)).sha256===exe.systemTools['modelscope-curl'].reviewSha256,'Missing independently reviewed OS transfer component or dedicated application entry');
  }else if(key==='gpu-probe'){
   const entry=['tavern-kit/config/gpu-system-tool.mjs','tavern-kit/workspace/models.mjs','tavern-kit/qq/resource-probes.mjs','engines/gpu-probe/os-nvidia-smi-review.json'];
   need(row.cwd==='.'&&row.executable==='node/node.exe'&&row.fixedArgs.length===0&&row.systemTool==='nvidia-smi'&&exe.systemTools?.['nvidia-smi']?.state==='enabled'&&entry.every(n=>row.entryFiles.includes(n))&&approved(entry.at(-1)).sha256===exe.systemTools['nvidia-smi'].reviewSha256,'Missing independently reviewed read-only system GPU component or dedicated application entry');
  }else{need(row.systemTool===undefined,'Other engines cannot borrow the desktop OS tools');}
  need(!/(?:^|\/)(?:cmd|powershell|pwsh|wscript|cscript|mshta|regsvr32|rundll32)\.exe$/i.test(row.executable),'General command interpreters are not approved executable entrypoints.');
  if(['agy-acp','agy-usage','agy-login'].includes(key)){const exact={'agy-acp':['acp'],'agy-usage':['usage','--json'],'agy-login':['login']}[key];need(JSON.stringify(exact)===JSON.stringify(row.fixedArgs),'Unapproved AGY operation');}
 }
 for(const [key,row] of Object.entries(exe.plugins)){need(id(key),'Invalid plugin id');
  if(row.state==='disabled'){need(typeof row.reason==='string'&&row.reason.trim(),'Disabled plugin must give a reason');continue}
  need(row.state==='enabled'&&Object.hasOwn(components,row.component)&&Array.isArray(row.entryFiles)&&row.entryFiles.length>0,'Incomplete plugin');hasDir(row.root);for(const n of row.entryFiles)need(n.startsWith(row.root+'/')&&approved(n).component===row.component,'Plugin entry outside its reviewed subtree');
 }
}
