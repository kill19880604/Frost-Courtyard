// Read-only: explain why a candidate is not yet an independent desktop application.
// Never dereference a package link or inspect private documents, plugins or account files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const declared = [
 ['desktop-web','SillyTavern/server.js','完整 ST 服务入口'],
 ['desktop-web-code','SillyTavern/src/server-main.js','ST Web 服务实现'],
 ['native-chat','SillyTavern/public/script.js','ST 原生聊天入口'],
 ['st-dependencies','SillyTavern/node_modules','ST 完整依赖树'],
 ['bridge-dependencies','tavern-kit/node_modules','霜庭协调服务依赖'],
 ['node-runtime','node','桌面 Node 运行时'],
 ['search-plugin','tavern-kit/search/extension','搜索插件'],
 ['media-tools','tavern-kit/qq/media-tools','媒体工具'],
];
function under(root,p){const rel=path.relative(root,p);return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);}
function probe(root,relative){
 const target=path.join(root,...relative.split('/'));let cursor=root;
 for(const part of relative.split('/')){
  cursor=path.join(cursor,part);
  const st=fs.lstatSync(cursor,{throwIfNoEntry:false});if(!st)return {present:false,state:'absent'};
  // Some Windows Global namespace junctions set a reparse point but Node's
  // lstat().isSymbolicLink() returns false; the native resolved path differs.
  let actual;try{actual=fs.realpathSync.native(cursor);}catch{return {present:true,state:'broken-link'};}
  const key=x=>process.platform==='win32'?x.toLowerCase():x;
  if(st.isSymbolicLink() || key(actual)!==key(cursor)){
   return {present:true,state:under(root,actual)?'in-package-link':'external-link'};
  }
 }
 const st=fs.statSync(target);
 return {present:true,state:st.isFile()?'file':st.isDirectory()?'directory':'other'};
}
export function inspectClosure(program){
 const root=fs.realpathSync.native(program);
 const files=declared.map(([id,relative,purpose])=>({id,relative,purpose,...probe(root,relative)}));
 const blockers=[];
 for(const entry of files){
  if(['desktop-web','desktop-web-code','native-chat','st-dependencies'].includes(entry.id)&&entry.present)blockers.push('FULL_ST:'+entry.relative);
  if(['external-link','broken-link'].includes(entry.state))blockers.push('UNFROZEN_CODE:'+entry.relative);
 }
 const executable=probe(root,'Frost Courtyard.exe');
 const hostSha256=executable.state==='file'?crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'Frost Courtyard.exe'))).digest('hex'):null;
 if(!hostSha256)blockers.push('HOST_MISSING_OR_EXTERNAL');
 return {schema:1,scope:'static markers only; not complete dynamic loader/signature/component verification',hostSha256,files,blockers,staticMarkersClear:blockers.length===0,desktopOrExternalTestsPassed:null,independentReleaseApproved:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const flags=process.argv.slice(2);const program=flags.find(x=>!x.startsWith('--'));
 if(!program)throw Error('Usage: node tools/d6-runtime-closure.mjs <frozen-program> [--require-no-st]');
 const result=inspectClosure(program);console.log(JSON.stringify(result,null,2));
 if(flags.includes('--require-no-st')&&!result.staticMarkersClear)process.exitCode=2;
}