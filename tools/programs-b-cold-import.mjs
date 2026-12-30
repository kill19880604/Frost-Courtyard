// Fresh Node process, read-only approved module trees; never start servers, access accounts or call models.
import path from 'node:path';import fs from 'node:fs';import {fileURLToPath,pathToFileURL} from 'node:url';import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
export const managedST=['src/frost-managed-settings.js','src/managed-runtime.js'];
export function coldST(project,full=false){
 const st=path.join(path.resolve(project),'SillyTavern'),required=[...managedST,...(full?['src/util.js']:[])],sha=b=>createHash('sha256').update(b).digest('hex');const facts={};
 for(const rel of required){const f=path.join(st,rel);if(!fs.lstatSync(f).isFile()||fs.realpathSync.native(f).toLowerCase()!==f.toLowerCase())throw Error('Managed cold-load input missing or linked: '+rel);facts[rel]=sha(fs.readFileSync(f));}
 const code=["import {pathToFileURL} from 'node:url';import path from 'node:path';const imp=n=>import(pathToFileURL(path.resolve(n)).href);const a=await imp('src/frost-managed-settings.js'),b=await imp('src/managed-runtime.js');if(typeof a.readManagedSettings!=='function'||typeof b.createManagedProgramPolicy!=='function')throw Error('Invalid managed helper exports');",full?"const u=await imp('src/util.js');if(typeof u.getConfigValue!=='function')throw Error('Actual util import failed');":"","console.log('FROST_COLD_IMPORT_COMPLETE')"].join('\n');
 const shared=[],seen=new Set(),projectRoot=path.resolve(project),stSrc=path.join(st,'src')+path.sep,frost=path.join(projectRoot,'tavern-kit')+path.sep;
 function inspect(f){if(seen.has(f))return;seen.add(f);const b=fs.readFileSync(f);const re=/(?:^|;)[ \t]*(?:import\s+(?:[^'";(]*?\s+from\s*)?|export\s+(?:[^'";]*?\s+from\s*))['"](\.\.?\/[^'"]+)['"]/gm;for(const hit of b.toString('utf8').matchAll(re)){const p=path.resolve(path.dirname(f),hit[1].split(/[?#]/)[0]);if(!/\.[cm]?js$/i.test(p))continue;
  if(!p.startsWith(stSrc)){const rel=path.relative(projectRoot,p).replaceAll('\\','/');if(!p.startsWith(frost)||!/^tavern-kit\/(?:config|core|adapters|characters|conversation|media|shared)\/[a-zA-Z0-9_./-]+\.[cm]?js$/.test(rel))throw Error('Unexpected external executable input in managed cold test: '+rel);
    if(!fs.lstatSync(p).isFile()||fs.realpathSync.native(p).toLowerCase()!==p.toLowerCase())throw Error('Managed shared executable input missing or linked: '+rel);shared.push(p);facts[rel]=sha(fs.readFileSync(p));}
  inspect(p);}}for(const n of required)inspect(path.join(st,n));
 const scope=[path.join(st,'src'),path.join(st,'package.json'),...new Set(shared),...(full?[path.join(st,'node_modules')]:[])];
 const out=execFileSync(process.execPath,['--permission',...scope.map(p=>'--allow-fs-read='+p),'--input-type=module','--eval',code],{cwd:st,env:{SystemRoot:process.env.SystemRoot||'C:\\Windows',WINDIR:process.env.WINDIR||'C:\\Windows',PATH:'C:\\Windows\\System32',TAVERN_SKIP_EXTERNAL_QQ:'1'},windowsHide:true,encoding:'utf8',timeout:45000,stdio:['ignore','pipe','pipe']});
 if(!out.includes('FROST_COLD_IMPORT_COMPLETE'))throw Error('Fresh Node did not finish the real module import');
 return {actualFreshNode:true,readOnly:true,mode:full?'util-and-managed-helpers':'managed-helpers',files:facts};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){try{console.log(JSON.stringify(coldST(process.argv[2],process.argv[3]==='full')));}catch(e){console.error('Required managed cold import failed: '+e.message);process.exitCode=1;}}
