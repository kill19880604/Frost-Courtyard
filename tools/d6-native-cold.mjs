// Deny writes, filesystem outside the candidate, child workers, server binds, and
// outside network. No production jar/profile/OS setting is changed by this test.
import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const hash=x=>createHash('sha256').update(x).digest('hex');
const inside=String.raw`
import fs from 'node:fs';import path from 'node:path';import net from 'node:net';import http from 'node:http';import https from 'node:https';import tls from 'node:tls';
import {createRequire,syncBuiltinESMExports,registerHooks,isBuiltin} from 'node:module';import {pathToFileURL,fileURLToPath} from 'node:url';
const root=fs.realpathSync.native(process.cwd()),toURL=n=>pathToFileURL(path.join(root,n)).href;
function safe(v){if(typeof v!=='string')throw Error('Invalid module');const r=path.relative(root,v);if(r==='..'||r.startsWith('..'+path.sep)||path.isAbsolute(r))throw Error('Load outside frozen native program');}
registerHooks({resolve(s,c,next){const r=next(s,c);if(isBuiltin(r.url)||r.url.startsWith('node:'))return r;if(r.url.startsWith('file:'))safe(fileURLToPath(r.url));else throw Error('Unexpected module origin '+r.url);return r;}});
const stop=()=>{throw Error('Unapproved external call or service bind during cold load');};
globalThis.fetch=stop;globalThis.WebSocket=stop;net.Socket.prototype.connect=stop;net.Server.prototype.listen=stop;tls.connect=stop;http.request=http.get=https.request=https.get=stop;syncBuiltinESMExports();
if(fs.existsSync(path.join(root,'SillyTavern')))throw Error('Not a native-only program');
for(const name of ['native-workspace/server','qq/server','gateway/server','drawing/references','drawing/reference-sources','adapters/frozen-openai-budget'])await import(toURL('tavern-kit/'+name+'.mjs'));
const require=createRequire(toURL('tavern-kit/package.json'));
const {imageSize}=require('image-size'),{PNG}=require('pngjs'),image=fs.readFileSync(path.join(root,'extensions/courtyard-workspace/neko-emblem.png')),size=imageSize(image),decoded=PNG.sync.read(image);
const parsed=require('cheerio').load('<article><h1>frost-cold-fixture</h1></article>')('article h1').text();
const codec=require('tiktoken').get_encoding('o200k_base');let tokens;try{tokens=codec.encode('霜庭离线验证').length;}finally{codec.free();}
if(!(size.width>0&&size.height>0&&decoded.width===size.width&&decoded.height===size.height&&decoded.data.length===decoded.width*decoded.height*4&&tokens>0&&parsed==='frost-cold-fixture'))throw Error('Cold decoder/parser/WASM semantic test failed');
console.log('FROST_NATIVE_COLD:'+JSON.stringify({modules:6,image:size,decodedPng:{width:decoded.width,height:decoded.height,rgbaBytes:decoded.data.length},parser:parsed,tokens,stPresent:false}));
`;
export function coldNative(target,{node=process.execPath}={}){
 const root=fs.realpathSync.native(target),blocked=['SillyTavern','node_modules','extensions/courtyard-workspace/index.js','extensions/courtyard-workspace/qq-worker.js'];
 for(const n of blocked)if(fs.existsSync(path.join(root,n)))throw Error('Excluded code found: '+n);
 for(const n of ['tavern-kit/native-workspace/server.mjs','tavern-kit/qq/server.mjs','tavern-kit/node_modules/tiktoken/tiktoken_bg.wasm']){
  const p=path.join(root,n);if(!fs.lstatSync(p).isFile()||fs.realpathSync.native(p).toLowerCase()!==p.toLowerCase())throw Error('Linked or missing native input: '+n);
 }
 const opts={cwd:root,windowsHide:true,encoding:'utf8',timeout:45000,stdio:['ignore','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot||'C:\\Windows',WINDIR:process.env.WINDIR||'C:\\Windows',OS:process.env.OS||'',SystemDrive:process.env.SystemDrive||'C:',HOME:path.join(root,'unused-home'),USERPROFILE:path.join(root,'unused-home'),TAVERN_SKIP_EXTERNAL_QQ:'1'}};
 const raw=execFileSync(node,['--permission','--allow-fs-read='+root,'--input-type=module','-e',inside],opts);
 const line=raw.split(/\r?\n/).find(x=>x.startsWith('FROST_NATIVE_COLD:'));if(!line)throw Error('No native cold execution receipt');
 return {schema:1,scope:'cold import and actual decoder/HTML parser/tokenizer, not product/desktop signoff',nodeSha256:hash(fs.readFileSync(node)),...JSON.parse(line.slice('FROST_NATIVE_COLD:'.length))};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){console.log(JSON.stringify(coldNative(process.argv[2],{node:process.argv[3]||process.execPath})));}
