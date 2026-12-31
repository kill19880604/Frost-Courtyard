// Managed Programs slots may execute only independently approved, byte-closed components.
// This is a local runtime integrity boundary; the installer owns publisher/provenance approval.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {looksManagedSlot,managedLayout} from './managed-layout.mjs';
import {validModelSystemTool} from './model-system-tool.mjs';
import {validGpuSystemTool} from './gpu-system-tool.mjs';
const defaultRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const markerName='frost-install-v2.json',executionName='frost-execution-v2.json',ledgerName='.frost-program-v2.json',distributionName='.frost-distribution.json';
const hex=/^[a-f0-9]{64}$/i;
const obj=v=>v && typeof v==='object' && !Array.isArray(v);
const equalPath=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
const deny=(id,reason)=>Object.assign(Error(id+'：'+reason+'；未执行该引擎。请在正式安装管理中核验独立组件。'),{code:'ENGINE_UNVERIFIED',statusCode:503});
const expectedArgs={
 'agy-acp':['acp'],'agy-usage':['usage','--json'],'agy-login':['login'],
 'agy-mcp':['tavern-kit/agy/tavern-mcp.mjs'], 'gateway':['tavern-kit/gateway/server.mjs'], voice:['-I','-B','-S','tavern-kit/voice/managed_voice_entry.py'],
};
const grants=new Map();
export function managedInstallation(root=defaultRoot,env=process.env){
 // A slot marker cannot be disabled by omitting the host environment.
 return env.FROST_MANAGED_INSTALL==='1' || Boolean(env.FROST_MANAGED_STORAGE) || looksManagedSlot(root) || [markerName,executionName,ledgerName].some(name=>fs.lstatSync(path.join(root,name),{throwIfNoEntry:false}));
}
function relative(s,{dot=false}={}){
 if(dot && s==='.')return s;
 if(typeof s!=='string'||!s||/[\\:\x00-\x1f*?"<>|]/.test(s)||path.isAbsolute(s)||s.split('/').some(t=>!t||t==='.'||t==='..'||/[. ]$/.test(t)||/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(t)))throw Error('程序路径不是固定槽内相对路径。');
 if(/^(?:data|models|source|cache|logs|library)(?:\/|$)/i.test(s))throw Error('程序入口不能位于可变资料目录。');
 return s;
}
function ordinary(root,rel,kind){
 relative(rel,{dot:kind==='dir'});
 const target=rel==='.'?root:path.join(root,...rel.split('/'));
 let cursor=root;
 if(!equalPath(fs.realpathSync.native(root),root)||!fs.lstatSync(root).isDirectory())throw Error('程序槽不是独立真实目录。');
 for(const part of rel==='.'?[]:rel.split('/')){
  cursor=path.join(cursor,part);const st=fs.lstatSync(cursor);
  if(st.isSymbolicLink()||!equalPath(fs.realpathSync.native(cursor),cursor))throw Error('程序入口含链接或外部路径。');
 }
 const st=fs.lstatSync(target);
 if(kind==='dir'?!st.isDirectory():!st.isFile())throw Error('核准入口类型不符。');
 return {target,st};
}
function hashFile(name){
 const fd=fs.openSync(name,'r'),h=createHash('sha256'),buf=Buffer.allocUnsafe(1024*1024);
 try{for(;;){const len=fs.readSync(fd,buf,0,buf.length,null);if(!len)break;h.update(buf.subarray(0,len));}return h.digest('hex');}
 finally{fs.closeSync(fd);}
}
const digest=v=>createHash('sha256').update(JSON.stringify(v),'utf8').digest('hex');
const sortedPairs=rows=>rows.sort(([a],[b])=>a.localeCompare(b,'en'));
function readPolicy(root,env){
 if(env.FROST_MANAGED_INSTALL!=='1'||!env.FROST_MANAGED_STORAGE||!path.isAbsolute(env.FROST_MANAGED_STORAGE))throw Error('必须由正式托管宿主启动。');
 const layout=managedLayout(root,env);if(!layout?.managed)throw Error('缺少正规 Programs 托管槽。');
 const read=rel=>{const str=fs.readFileSync(ordinary(root,rel,'file').target,'utf8');if(str.startsWith('\uFEFF'))throw Error('发行清单必须为 UTF-8 无 BOM。');return JSON.parse(str);};
 const marker=read(markerName),ledger=read(ledgerName);
 if(marker.schema!==2||marker.mode!=='managed'||!['production','synthetic'].includes(marker.profile)||typeof marker.storageRoot!=='string'||!path.isAbsolute(marker.storageRoot)||!equalPath(marker.storageRoot,env.FROST_MANAGED_STORAGE))throw Error('托管安装标识和资料根不匹配。');
 if(!marker.releaseId||!hex.test(marker.distributionDigest)||ledger.distributionDigest!==marker.distributionDigest||ledger.schema!==2||ledger.releaseId!==marker.releaseId||ledger.profile!==marker.profile||
    !hex.test(ledger.approvalSha256)||!hex.test(ledger.sourceDigest)||!hex.test(ledger.contentDigest)||!hex.test(ledger.executionSha256)||!hex.test(ledger.distributionLedgerFileSha256)||!hex.test(ledger.installSha256)||!obj(ledger.files)||!obj(ledger.components))throw Error('安装准入账本缺失或版本不一致。');
 if(hashFile(ordinary(root,executionName,'file').target)!==ledger.executionSha256.toLowerCase())throw Error('运行时执行清单哈希不匹配。');
 if(hashFile(ordinary(root,markerName,'file').target)!==ledger.installSha256.toLowerCase())throw Error('托管安装标识字节不匹配。');
 // Programs-B deliberately separates the file-byte hash of its JSON ledger from
 // the semantic digest of the independently approved sorted file map.
 if(hashFile(ordinary(root,distributionName,'file').target)!==ledger.distributionLedgerFileSha256.toLowerCase())throw Error('独立批准的发行字节清单不匹配。');
 const execution=read(executionName),distribution=read(distributionName);
 if(execution.schema!==2||execution.releaseId!==marker.releaseId||!obj(execution.engines)||!obj(execution.plugins))throw Error('固定执行合同与发行版本不一致。');
 if(distribution.schema!==1||!obj(distribution.files))throw Error('发行文件清单格式错误。');
 const pairs=sortedPairs(Object.entries(distribution.files));
 if(pairs.length!==Object.keys(ledger.files).length||pairs.some(([name,h])=>!Object.hasOwn(ledger.files,relative(name))||ledger.files[name]?.sha256!==h||!hex.test(h))||
    digest(pairs)!==marker.distributionDigest||distribution.digest!==marker.distributionDigest)throw Error('发行文件映射与已批准版本不一致。');
 const content=sortedPairs(Object.entries(ledger.files).map(([name,x])=>[name,x.sha256,x.bytes,x.component]));
 if(digest(content)!==ledger.contentDigest)throw Error('组件内容清单与已批准版本不一致。');
 const origins=sortedPairs(Object.entries(ledger.components).map(([name,x])=>[name,x.kind,x.sourceSha256]));
 if(digest(origins)!==ledger.sourceDigest)throw Error('组件来源清单与已批准版本不一致。');
 return {marker,ledger,execution};
}
function pinnedFile(root,ledger,rel,component){
 const item=Object.hasOwn(ledger.files,relative(rel))?ledger.files[rel]:null;
 if(!item||!hex.test(item.sha256)||!Number.isSafeInteger(item.bytes)||item.bytes<0||typeof item.component!=='string'||(component && item.component!==component))throw Error('程序文件不在核准闭包中。');
 // Heavy models are mutable assets in the separate Models root, not code/EXE approval inputs.
 if(/\.(?:safetensors|ckpt|gguf|pth|pt|onnx)$/i.test(rel))throw Error('运行时组件树含未分离的模型权重，需先核准程序与数据边界。');
 const {target,st}=ordinary(root,rel,'file');
 if(st.size!==item.bytes || hashFile(target)!==item.sha256.toLowerCase())throw Error('核准程序字节已变化。');
 return target;
}
const inRoot=(file,root)=>root==='.'||file===root||file.startsWith(root+'/');
function declaredComponents(ledger,id,seen=new Set(),active=new Set()){
 if(active.has(id))throw Error('组件依赖循环。');if(seen.has(id))return seen;
 const c=Object.hasOwn(ledger.components,id)?ledger.components[id]:null;
 if(!obj(c)||!hex.test(c.sourceSha256)||!Array.isArray(c.dependencies))throw Error('组件来源或依赖未独立核准。');
 active.add(id);for(const dep of c.dependencies)declaredComponents(ledger,dep,seen,active);active.delete(id);seen.add(id);return seen;
}
function verifyComponents(root,ledger,ids){
 const visited=new Set(),roots=new Set(),active=new Set();
 function walk(id){
  if(visited.has(id))return;
  if(active.has(id))throw Error('组件依赖循环。');
  const c=Object.hasOwn(ledger.components,id)?ledger.components[id]:null;
  if(!obj(c)||typeof c.kind!=='string'||!hex.test(c.sourceSha256)||!Array.isArray(c.roots)||!c.roots.length||!Array.isArray(c.dependencies))throw Error('组件来源或纯程序根未独立核准。');
  active.add(id);
  for(const r of c.roots){if(r==='.' && !(c.kind==='independently-reviewed-source' && c.productCore===true))throw Error('动态或未独立审查的组件不能使用整个程序槽。');relative(r,{dot:true});ordinary(root,r,'dir');roots.add(r);}
  for(const d of c.dependencies)walk(d);
  active.delete(id);visited.add(id);
 }
 for(const id of ids)walk(id);
 const seen=new Set(),whole=roots.has('.'),metadata=new Set([markerName,executionName,ledgerName,distributionName]);
 function scan(rel){
  const {target}=ordinary(root,rel,'dir');
  for(const entry of fs.readdirSync(target,{withFileTypes:true})){
   const p=rel==='.'?entry.name:rel+'/'+entry.name;
   if(rel==='.' && metadata.has(p)){ordinary(root,p,'file');continue;}
   if(entry.isSymbolicLink())throw Error('程序闭包存在未核验链接。');
   if(entry.isDirectory())scan(p);
   else if(entry.isFile()){
    if(!Object.hasOwn(ledger.files,p)||(!whole&&!visited.has(ledger.files[p]?.component)))throw Error('动态程序目录存在未核准文件。');
    if(!seen.has(p)){pinnedFile(root,ledger,p);seen.add(p);}
   }else throw Error('程序闭包存在非普通文件。');
  }
 }
 for(const r of roots)scan(r);
 for(const [rel,item] of Object.entries(ledger.files)){
  if((whole||visited.has(item?.component)) && (!seen.has(rel) || ![...roots].some(r=>inRoot(rel,r))))throw Error('核准组件文件缺失或越出纯程序根。');
 }
 return visited;
}
function fixedArgs(row){
 const args=row.fixedArgs;
 if(!Array.isArray(args)||args.length>64||args.some(v=>typeof v!=='string'||/[\x00-\x1f\\:<>"|&;`$%!]/.test(v)||v.length>2048||path.isAbsolute(v)||/(?:^|=)\//.test(v)||v.includes('..')||/^(?:-e|-p|--eval|--print|--require|--import|--loader|--experimental-loader|--inspect)(?:=|$)/i.test(v)))throw Error('固定启动参数合同无效。');
 return [...args];
}
export function requireManagedEngine(id,{root=defaultRoot,env=process.env,expected,requestedExe,requestedCwd,verifyClosure=true}={}){
 if(!managedInstallation(root,env))return null;
 try{
  const {marker,ledger,execution}=readPolicy(root,env);
  const engine=Object.hasOwn(execution.engines,id)?execution.engines[id]:null;
  if(engine?.state!=='enabled')throw Error(engine?.reason || '此组件目前未获独立来源批准。');
  if(typeof engine.component!=='string'||!hex.test(engine.sha256)||!Array.isArray(engine.entryFiles))throw Error('引擎执行合同不完整。');
  const args=fixedArgs(engine),contract=expected ?? expectedArgs[id];
  if(contract && (contract.length!==args.length||contract.some((v,i)=>v!==args[i])))throw Error('宿主允许的固定入口参数不一致。');
  const declared=declaredComponents(ledger,engine.component);
  const exe=pinnedFile(root,ledger,engine.executable);
  if(!declared.has(ledger.files[engine.executable].component))throw Error('可执行文件不属于能力组件或已声明依赖。');
  if(/^(?:cmd|powershell|pwsh|wscript|cscript|mshta|regsvr32|rundll32)\.exe$/i.test(path.basename(exe)))throw Error('普通系统命令解释器不能作为业务引擎。');
  if(path.extname(exe).toLowerCase()!=='.exe' || ledger.files[engine.executable].sha256.toLowerCase()!==engine.sha256.toLowerCase())throw Error('可执行文件与批准哈希不一致。');
  if(requestedExe && (!path.isAbsolute(requestedExe)||!equalPath(exe,requestedExe)))throw Error('拒绝自定义或外置可执行程序。');
  const cwd=ordinary(root,engine.cwd || '.','dir').target;
  if(engine.cwd!=='.'&&!Object.entries(ledger.files).some(([n,x])=>n.startsWith(engine.cwd+'/')&&declared.has(x.component)))throw Error('工作目录不属于已声明的代码闭包。');
  if(requestedCwd&&!equalPath(cwd,requestedCwd))throw Error('拒绝自定义工作目录。');
  const components=new Set([engine.component]);
  if(id==='comfyui'){
    if(marker.desktopTopology==='native-no-st'||engine.executable==='engines/comfyui/python/python.exe'){
     const expected=['-I','-B','-S','tavern-kit/drawing/managed_comfy_entry.py','--listen','127.0.0.1','--port','@FROST_SERVICE_PORT@','--disable-auto-launch','--disable-partner-nodes','--offline'];
     if(engine.executable!=='engines/comfyui/python/python.exe'||(engine.cwd||'.')!=='.'||JSON.stringify(args)!==JSON.stringify(expected)||!['tavern-kit/drawing/managed_comfy_entry.py','engines/comfyui/source/main.py'].every(n=>engine.entryFiles.includes(n))||engine.pluginRoot!=='engines/comfyui/source/custom_nodes'||engine.pluginIds?.length!==1)throw Error('原生绘图必须走固定的受管程序和数据路径启动入口。');
     const nativePlugin=execution.plugins[engine.pluginIds[0]];
     if(nativePlugin?.root!=='engines/comfyui/source/custom_nodes/comfyui-anima-3-8B')throw Error('原生绘图动态节点必须固定于独立批准的 Anima 节点目录。');
    }
    if(!Array.isArray(engine.pluginIds)||typeof engine.pluginRoot!=='string')throw Error('ComfyUI 动态节点闭包未独立批准。');
    const pluginRoot=relative(engine.pluginRoot),enabledRoots=new Set();
    const {target}=ordinary(root,pluginRoot,'dir');
    for(const pluginId of engine.pluginIds){
      const plugin=Object.hasOwn(execution.plugins,pluginId)?execution.plugins[pluginId]:null;
      if(plugin?.state!=='enabled'||typeof plugin.component!=='string'||!Array.isArray(plugin.entryFiles))throw Error('ComfyUI 节点未获明确批准。');
      const r=relative(plugin.root);if(!r.startsWith(pluginRoot+'/')||r.slice(pluginRoot.length+1).includes('/'))throw Error('节点程序不在固定目录。');
      ordinary(root,r,'dir');enabledRoots.add(r);components.add(plugin.component);
      const allowed=declaredComponents(ledger,plugin.component);
      for(const leaf of plugin.entryFiles){pinnedFile(root,ledger,leaf);if(!leaf.startsWith(r+'/')||ledger.files[leaf].component!==plugin.component||!allowed.has(ledger.files[leaf].component))throw Error('动态节点入口越出已声明依赖。');}
    }
    for(const item of fs.readdirSync(target,{withFileTypes:true}))if(!item.isDirectory()||item.isSymbolicLink()||!enabledRoots.has(pluginRoot+'/'+item.name))throw Error('ComfyUI 节点目录存在未批准动态程序。');
  }
  if(id==='voice'){
   const required=['tavern-kit/voice/managed_voice_entry.py','tavern-kit/voice/managed_voice_backend.py','engines/media/ffmpeg.exe','engines/media/ffprobe.exe','engines/voice/model-receipt.json','engines/voice/source/frost-managed-voice-overlay.json'];
   if(engine.dataLoaderVerified!==true||engine.executable!=='engines/voice/python/python.exe'||(engine.cwd||'.')!=='.'||required.some(n=>!engine.entryFiles.includes(n)))throw Error('语音必须使用固定可信 Python、媒体工具、独审数据装载和批准文件闭包。');
   const dataReceiptPath=pinnedFile(root,ledger,required.at(-2));
   if(fs.statSync(dataReceiptPath).size>2*1024*1024)throw Error('本机语音模型数据收据过大。');
   const dataReceipt=JSON.parse(fs.readFileSync(dataReceiptPath,'utf8'));
   if(dataReceipt.schema!==1||dataReceipt.kind!=='frost-local-voice-model-receipt'||dataReceipt.loader!=='forced-weights-only-v1'||dataReceipt.version!=='v5turbo'||dataReceipt.backend!=='gpt-sovits-v5'||!obj(dataReceipt.files)||!obj(dataReceipt.speaker)||!obj(dataReceipt.presets))throw Error('本机语音固定模型数据收据无效。');
   const overlayPath=pinnedFile(root,ledger,required.at(-1));
   if(fs.statSync(overlayPath).size>128*1024)throw Error('语音源适配收据过大。');
   const overlay=JSON.parse(fs.readFileSync(overlayPath,'utf8'));
   if(overlay.schema!==1||overlay.kind!=='frost-managed-voice-v1'||overlay.loader!=='forced-weights-only-v1'||overlay.sourceCommit!=='b4570b876f5c086819ba84e3215472733c6a7b70'||!obj(overlay.patches)||Object.keys(overlay.patches).length!==7)throw Error('语音独审源适配合同不完整。');
   const overlayFiles=['tools/portable_runtime.py','GPT_SoVITS/TTS_infer_pack/TTS.py','GPT_SoVITS/process_ckpt.py','GPT_SoVITS/text/LangSegmenter/langsegmenter.py','GPT_SoVITS/text/chinese2.py','GPT_SoVITS/text/g2pw/onnx_api.py','GPT_SoVITS/text/g2pw/utils.py'];
   if(overlayFiles.some(n=>!Object.hasOwn(overlay.patches,'engines/voice/source/'+n)))throw Error('语音源适配清单与受管入口不符。');
   for(const [leaf,row] of Object.entries(overlay.patches)){
    if(!leaf.startsWith('engines/voice/source/')||row.patchedSha256!==ledger.files[leaf]?.sha256||row.patchedBytes!==ledger.files[leaf]?.bytes||!declared.has(ledger.files[leaf]?.component))throw Error('语音批准源适配字节与发行不一致。');
    pinnedFile(root,ledger,leaf);
   }
  }
  for(const leaf of engine.entryFiles){pinnedFile(root,ledger,leaf);if(!declared.has(ledger.files[leaf].component))throw Error('入口脚本不属于能力组件或声明依赖。');}
  if(['agy-mcp','gateway'].includes(id)&&!engine.entryFiles.includes(expectedArgs[id][0]))throw Error('服务入口脚本不在字节闭包。');
  if(id==='gateway'&&(engine.executable!=='node/node.exe'||(engine.cwd||'.')!=='.'))throw Error('订阅网关必须使用槽内已批准 Node 和固定目录。');
  if(verifyClosure)verifyComponents(root,ledger,components);
  let systemTool;
  if(id==='lora-download'||id==='model-download'){
   const reviewFile='engines/model-transfer/inbox-curl-review.json',common=['tavern-kit/drawing/checked-os-curl.mjs','tavern-kit/config/model-system-tool.mjs',reviewFile];
   const required=id==='lora-download'?['tavern-kit/drawing/loras.mjs','tavern-kit/drawing/model-transfer.mjs',...common]:['tavern-kit/workspace/models.mjs','tavern-kit/drawing/fixed-model-assets.mjs','tavern-kit/drawing/fixed-model-download.mjs',...common];
   if(!equalPath(exe,process.execPath)||args.length||!equalPath(cwd,root)||required.some(n=>!engine.entryFiles.includes(n))||engine.systemTool!=='modelscope-curl'||!validModelSystemTool(execution.systemTools?.['modelscope-curl']))throw Error('缺少已批准的应用下载入口或 Windows curl 独立收据。');
   systemTool=Object.freeze({...execution.systemTools['modelscope-curl']});
   if(ledger.files[reviewFile]?.sha256!==systemTool.reviewSha256.toLowerCase())throw Error('系统组件审查书与签收版本不一致。');
   const reviewPath=pinnedFile(root,ledger,reviewFile);
   if(fs.statSync(reviewPath).size>8192)throw Error('系统组件审查书格式无效。');
   const review=JSON.parse(fs.readFileSync(reviewPath,'utf8'));
   if(review.schema!==1||review.kind!=='windows-modelscope-curl-review'||review.scope!=='data-only'||review.authenticodePublisher!=='Microsoft Windows'||review.signerThumbprint!==systemTool.signerThumbprint||review.sha256!==systemTool.sha256||review.bytes!==systemTool.bytes||review.version!==systemTool.version)throw Error('系统组件审查书没有覆盖当前签收字节。');
  }else if(id==='gpu-probe'){
   const reviewFile='engines/gpu-probe/os-nvidia-smi-review.json',required=['tavern-kit/config/gpu-system-tool.mjs','tavern-kit/workspace/models.mjs','tavern-kit/qq/resource-probes.mjs',reviewFile];
   if(!equalPath(exe,process.execPath)||args.length||!equalPath(cwd,root)||required.some(n=>!engine.entryFiles.includes(n))||engine.systemTool!=='nvidia-smi'||!validGpuSystemTool(execution.systemTools?.['nvidia-smi']))throw Error('缺少独立核准的只读GPU探针入口或 Windows 驱动工具收据。');
   systemTool=Object.freeze({...execution.systemTools['nvidia-smi']});
   if(ledger.files[reviewFile]?.sha256!==systemTool.reviewSha256.toLowerCase())throw Error('GPU只读系统组件收据与签收版本不一致。');
   const reviewPath=pinnedFile(root,ledger,reviewFile);if(fs.statSync(reviewPath).size>8192)throw Error('GPU系统组件收据过大。');const review=JSON.parse(fs.readFileSync(reviewPath,'utf8'));
   if(review.schema!==1||review.kind!=='windows-nvidia-smi-review'||review.scope!=='read-only-vram'||review.authenticodePublisher!=='Microsoft Windows Hardware Compatibility Publisher'||review.vendor!=='NVIDIA Corporation'||!['Catalog','Authenticode'].includes(review.signatureType)||!/^NVIDIA-SMI [0-9.]+$/.test(review.product)||review.signerThumbprint?.toLowerCase()!==systemTool.signerThumbprint.toLowerCase()||review.sha256!==systemTool.sha256||review.bytes!==systemTool.bytes||review.version!==systemTool.version)throw Error('GPU只读系统组件收据没有覆盖签收字节。');
  }
  return Object.freeze({managed:true,releaseId:marker.releaseId,exe,cwd,args:Object.freeze(args),root,entryFiles:Object.freeze([...engine.entryFiles]),...(systemTool&&{systemTool})});
 }catch(error){throw deny(id,error?.code==='ENOENT'?'缺少已核验的组件或安装清单。':String(error.message || '运行时核验失败。').replaceAll(root,'<程序槽>'));}
}
export function managedEngineStatus(id,options={}){
 try{const s=requireManagedEngine(id,options);return s?{state:'enabled',managed:true,verified:true}:{state:'legacy',managed:false};}
 catch(e){return {state:'disabled',managed:true,verified:false,reason:e.message};}
}
export function managedChildEnvironment(spec,env=process.env){
 if(!spec?.managed)return env;
 const cleaned={...env};
 for(const key of Object.keys(cleaned)){
  if(/^(?:NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|PYTHONUSERBASE|PYTHONSTARTUP|VIRTUAL_ENV|LD_PRELOAD|DYLD_.+|QT_PLUGIN_PATH|GIT_EXEC_PATH|TAVERN_AGY_BIN|TAVERN_QQ_NODE|FROST_NATIVE_GATEWAY_(?:PROOF|RUN_ID)|FROST_NATIVE_BACKEND_(?:TOKEN|RUN_ID)|TAVERN_SUPERVISOR_(?:TOKEN|URL)|TAVERN_BRIDGE_TOKEN|TAVERN_VOICE_TOKEN|TAVERN_SHUTDOWN_TOKEN|TAVERN_QUALIFICATION_COMFY_TOKEN)$/i.test(key))delete cleaned[key];
  if(/^PATH$/i.test(key))delete cleaned[key];
 }
 cleaned.PATH=path.dirname(spec.exe);cleaned.PYTHONNOUSERSITE='1';return cleaned;
}
function loopback(value){
 const u=new URL(value);
 if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('托管引擎只接受宿主核验的本机端口。');
 return u.origin;
}
export function managedSupervisor(id,endpoint,{root=defaultRoot,env=process.env}={}){
 const spec=requireManagedEngine(id,{root,env});
 if(!spec)return null;
 try{
  const token=String(env.TAVERN_SUPERVISOR_TOKEN || '');if(!token)throw Error('缺少宿主按需授权。');
  const portKey={comfyui:'TAVERN_COMFY_PORT',voice:'TAVERN_VOICE_PORT',gateway:'TAVERN_GATEWAY_PORT'}[id];if(!portKey)throw Error('未知受管服务端口。');
  const expected=Number(env[portKey]);
  const origin=loopback(endpoint),supervisor=loopback(env.TAVERN_SUPERVISOR_URL || '');
  if(!Number.isSafeInteger(expected)||Number(new URL(origin).port)!==expected)throw Error('引擎端口不是宿主固定端口。');
  return {spec,origin,supervisor,token};
 }catch(e){throw deny(id,e.message);}
}
const grantKey=(root,id)=>path.resolve(root).toLowerCase()+'|'+id;
export function recordManagedEngineGrant(id,admission,response,{root=defaultRoot}={}){
 if(!admission)return;
 if(response?.ok!==true||response.serviceId!==id||response.status!=='ready'||response.ownership!=='owned'||Number(response.port)!==Number(new URL(admission.origin).port)){grants.delete(grantKey(root,id));throw deny(id,'宿主未确认已核验的受管引擎进程。');}
 grants.set(grantKey(root,id),{origin:admission.origin,releaseId:admission.spec.releaseId});
}
export function assertManagedProtocol(id,origin,{root=defaultRoot,env=process.env}={}){
 if(!managedInstallation(root,env))return;
 try{
  const {marker}=readPolicy(root,env),grant=grants.get(grantKey(root,id));
  if(!grant||grant.releaseId!==marker.releaseId||grant.origin!==loopback(origin))throw Error('该引擎尚无本轮宿主受管启动回执。');
 }catch(e){throw deny(id,e.message);}
}
