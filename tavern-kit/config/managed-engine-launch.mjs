// Invoked only by the current Tauri host with its approved Node executable and a cleared environment.
// The manifest, complete component bytes and approved entrypoint are re-verified before emitting a launch contract.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {requireManagedEngine} from './managed-execution.mjs';
import {managedLayout} from './managed-layout.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const id=process.argv[2];
try{
 const profile=process.env.FROST_MANAGED_PROFILE,qualification=profile==='synthetic'&&managedLayout(root,process.env)?.localMediaQualification;
 if(process.argv.length!==3||!['comfyui','voice','gateway'].includes(id)||profile!=='production'&&!(qualification&&['comfyui','voice'].includes(id)))throw Error('仅允许正式受管媒体和网关，或明确的一次本机媒体验收。');
 const spec=requireManagedEngine(id,{root,verifyClosure:true});
 if(!spec?.managed)throw Error('缺少独立运行许可。');
 if(!path.isAbsolute(spec.exe)||!path.isAbsolute(spec.cwd))throw Error('入口合同不完整。');
 const relative=p=>path.relative(root,p).replaceAll(path.sep,'/')||'.';
 if(id==='comfyui'&&(relative(spec.exe)!=='engines/comfyui/python/python.exe'||relative(spec.cwd)!=='.'||JSON.stringify(spec.args)!==JSON.stringify(['-I','-B','-S','tavern-kit/drawing/managed_comfy_entry.py','--listen','127.0.0.1','--port','@FROST_SERVICE_PORT@','--disable-auto-launch','--disable-partner-nodes','--offline'])))throw Error('必须使用受管绘图固定程序和资料路径启动入口。');
 // Fixed arguments cannot contain the mutable profile or be supplied by a browser.
 console.log(JSON.stringify({schema:1,releaseId:spec.releaseId,id,executable:relative(spec.exe),cwd:relative(spec.cwd),fixedArgs:spec.args}));
}catch{process.stderr.write('媒体组件没有完整独立批准或程序合同已发生变化。\n');process.exitCode=3;}
