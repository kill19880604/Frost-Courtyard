// Server-only reference coordinator; heavy canonical parsing/image read is never imported by the native Web client.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {createReferenceLibrary} from '../drawing/references.mjs';
import {artwork} from '../drawing/reference-site-contract.mjs';
import {ExaClient,isLoginWall} from '../search/exa.mjs';
import {BASE,MAX,hash,fail,eq,grantCheck,validate,bounded} from './native-drawing-reference-contract.mjs';
const same=(a,b)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
function folder(p){const s=fs.lstatSync(p,{bigint:true,throwIfNoEntry:false});if(!s?.isDirectory()||s.isSymbolicLink()||!same(fs.realpathSync.native(p),p))throw fail(403,'参考图目录不是本次原位实际目录。');return [s.dev,s.ino].join(':');}
function stamp(s){return [s.dev,s.ino,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');}
function sourceStore(paths,synthetic){
 if(paths?.managed!==true||synthetic!==(paths.managedProfile==='synthetic')||!path.isAbsolute(paths.storageRoot||''))throw fail(403,'参考图只允许在本轮受管原位 Web 资料中选择。');
 const root=path.resolve(paths.storageRoot),bridge=path.join(root,'Data','Settings','Bridge'),web=path.join(root,'Data','Settings','Web','default-user'),directory=path.join(bridge,'drawing-references');
 if(!same(paths.dataDir||'',bridge)||!same(paths.webDataDir||'',web))throw fail(403,'参考图资料目录不属于当前 Web 账号。');
 const parents=[root,path.join(root,'Data'),path.join(root,'Data','Settings'),bridge,path.dirname(web),web].map(p=>[p,folder(p)]);
 let identity=null;const marker=path.join(root,'.frost-b-synthetic');
 function check(create=false){
  for(const [p,id] of parents)if(folder(p)!==id)throw fail(403,'原位参考图资料目录已替换。');
  const m=fs.lstatSync(marker,{throwIfNoEntry:false});if(synthetic?(!m?.isFile()||m.isSymbolicLink()||m.nlink!==1||m.size!==20||!same(fs.realpathSync.native(marker),marker)||fs.readFileSync(marker,'utf8')!=='FROST_SYNTHETIC_B_V2'):!!m)throw fail(403,'参考图资料环境不匹配。');
  let s=fs.lstatSync(directory,{throwIfNoEntry:false});if(!s&&!create){if(identity)throw fail(403,'原位参考图目录已替换。');return false;}
  if(!s){if(identity)throw fail(403,'原位参考图目录已替换。');try{fs.mkdirSync(directory);}catch(e){if(e.code!=='EEXIST')throw e;}}
  const now=folder(directory);if(identity&&identity!==now)throw fail(403,'原位参考图目录已替换。');identity=now;return true;
 }
 const target=id=>{if(!/^[a-f0-9]{64}\.(?:jpg|png|webp)$/.test(id||''))throw fail(400,'无效参考图编号。');return path.join(directory,id);};
 function read(id){
  if(!check())throw fail(404,'参考图尚未保存。');const f=target(id),s=fs.lstatSync(f,{bigint:true,throwIfNoEntry:false});
  if(!s?.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size>BigInt(MAX)||!same(fs.realpathSync.native(f),f))throw fail(403,'参考图原件不属于当前原位资料。');
  const fd=fs.openSync(f,'r');try{if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(s))throw fail(409,'参考图原件变化。');const b=fs.readFileSync(fd);
   check();if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(s)||stamp(fs.lstatSync(f,{bigint:true}))!==stamp(s)||BigInt(b.length)!==s.size||hash(b)!==id.slice(0,64))throw fail(409,'参考图原件变化。');return b;
  }finally{fs.closeSync(fd);}
 }
 function write(id,b){
  if(!Buffer.isBuffer(b)||b.length>MAX||hash(b)!==id.slice(0,64))throw fail(422,'参考图字节不完整。');
  check(true);const f=target(id);
  if(fs.existsSync(f)||fs.lstatSync(f,{throwIfNoEntry:false})){if(!read(id).equals(b))throw fail(409,'已有同名参考图字节异常，未覆盖。');return;}
  const tmp=path.join(directory,'.'+randomUUID()+'.partial'),fd=fs.openSync(tmp,'wx');
  try{try{fs.writeFileSync(fd,b);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   check();if(fs.lstatSync(f,{throwIfNoEntry:false})){if(!read(id).equals(b))throw fail(409,'已有同名参考图字节异常，未覆盖。');return;}
   // Use a no-overwrite final creation, not rename-overwrite, and immediately
   // check actual content/identity. A previous valid canonical reference stays.
   try{fs.copyFileSync(tmp,f,fs.constants.COPYFILE_EXCL);}catch(e){if(e.code!=='EEXIST')throw e;}
   if(!read(id).equals(b))throw fail(409,'参考图保存未确认。');
  }finally{try{check();if(fs.lstatSync(tmp,{throwIfNoEntry:false})?.isFile())fs.unlinkSync(tmp);}catch{}}
 }
 check();return {directory,check,read,write};
}
function fixturePng(){
 const w=48,h=48,raw=Buffer.alloc(h*(w*3+1));for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*(w*3+1)+1+3*x;raw[i]=20+x;raw[i+1]=120+y;raw[i+2]=230;}
 const chunk=(type,b)=>{const t=Buffer.from(type),o=Buffer.alloc(b.length+12);o.writeUInt32BE(b.length);t.copy(o,4);b.copy(o,8);let c=-1;for(const v of Buffer.concat([t,b])){c^=v;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}o.writeUInt32BE((~c)>>>0,8+b.length);return o;};
 const hdr=Buffer.alloc(13);hdr.writeUInt32BE(w);hdr.writeUInt32BE(h,4);hdr[8]=8;hdr[9]=2;
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',hdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
function fixtureTransport(){
 const image=fixturePng(),json=v=>new Response(JSON.stringify(v),{headers:{'content-type':'application/json'}}),png=()=>new Response(image,{headers:{'content-type':'image/png'}});
 const asset={danbooru:'https://cdn.donmai.us/fixture.png',safebooru:'https://safebooru.org/images/fixture.png',pixiv:'https://i.pximg.net/fixture.png',artstation:'https://cdn.artstation.com/fixture.png'};
 const pages={pixiv:'https://www.pixiv.net/artworks/101',artstation:'https://www.artstation.com/artwork/fixture'};
 const tags='fixture_guide fixture_artist blue_coat from_front full_body';
 return {search:{chrome:{connected:false},exa:{async search(q,{signal}={}){signal?.throwIfAborted();const sites=Object.keys(pages).filter(k=>q.includes(k));return {results:sites.map(k=>({url:pages[k],title:'Fixture Guide 合成公开角色图',snippet:'隔离合成公开来源'}))};}}},fetcher:async(url,{signal}={})=>{
  signal?.throwIfAborted();const u=new URL(url);if(Object.values(asset).includes(u.href))return png();
  if(u.hostname==='danbooru.donmai.us'&&['/tags.json','/wiki_pages.json'].includes(u.pathname))return json(u.pathname==='/tags.json'?[{name:'fixture_guide'}]:[]);
  if(u.hostname==='danbooru.donmai.us'&&u.pathname==='/posts.json')return json([{id:1,rating:'g',tag_string:tags,tag_string_character:'fixture_guide',tag_string_artist:'fixture_artist',file_url:asset.danbooru},{id:2,rating:'s',tag_string:tags,file_url:asset.danbooru}]);
  if(u.hostname==='safebooru.org'&&u.pathname==='/index.php'&&u.searchParams.get('page')==='dapi')return json([{id:3,rating:'safe',tags,file_url:asset.safebooru},{id:4,rating:'e',tags,file_url:asset.safebooru}]);
  if(u.href===pages.pixiv){const pre=JSON.stringify({illust:{'101':{xRestrict:0}}}).replace(/"/g,'&quot;');return new Response('<meta name="preload-data" content="'+pre+'"><meta property="og:title" content="Fixture Guide"><meta property="og:image" content="'+asset.pixiv+'">');}
  if(u.href==='https://www.artstation.com/projects/fixture.json')return json({title:'Fixture Guide',adult_content:false,is_published:true,assets:[{image_url:asset.artstation}]});
  return new Response('',{status:404});
 }};
}
function publicTransport(){
 const exa=new ExaClient({fetcher:(u,o)=>{if(String(u)!=='https://mcp.exa.ai/mcp')throw fail(403,'未知公开搜索服务。');return fetch(u,{...o,credentials:'omit',redirect:'error'});}});
 return {fetcher:(u,o)=>fetch(u,{...o,credentials:'omit',redirect:'manual'}),search:{chrome:{connected:false},exa:{async search(q,o){const r=await exa.search(q,o);return {...r,results:r.results.filter(row=>!isLoginWall(row))};}}}};
}
function receipt(image){
 const b=Buffer.from(image?.bytes||[]),mimeType=image?.mime;
 if(!['image/png','image/jpeg','image/webp'].includes(mimeType)||!b.length||b.length>MAX)throw fail(422,'参考图字节未确认。');
 return {mimeType,base64:b.toString('base64'),bytes:b.length,sha256:hash(b)};
}
function boundedText(x,max){return String(x??'').slice(0,max);}
function reply(res,status,b){if(!res.destroyed){res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(b));}}
export function createNativeDrawingReferenceBackplane({grant,synthetic,root,paths,lifetimeSignal}={}){
 grantCheck(grant);if(typeof synthetic!=='boolean')throw fail(503,'缺少参考图环境身份。');
 let library,store;const own=new Map();let busy=false;
 function ensure(){if(!library){store=sourceStore(paths,synthetic);const t=synthetic?fixtureTransport():publicTransport();library=createReferenceLibrary({root,directory:store.directory,strictPublic:true,nativeStore:store,...t});}store.check();}
 async function dispatch(op,b,signal){
  ensure();signal.throwIfAborted();
  if(op==='find'){
   if(busy)throw fail(409,'本轮已有公开参考图搜索，请等待或取消。');busy=true;own.clear();
   try{const results=await library.find(b,signal);signal.throwIfAborted();store.check();const now=Date.now();for(const [k,v] of own)if(v.expires<now)own.delete(k);
    const groups=results.map(g=>({site:g.site,provider:boundedText(g.provider,60),terms:boundedText(g.terms,400),issue:boundedText(g.issue,220),found:Number(g.found)||0,results:g.results.slice(0,6).map(row=>{
     const key=randomUUID();own.set(key,{canonical:row.key,expires:now+30*60*1000});return {key,title:boundedText(row.title,180),site:g.site,url:artwork(g.site,row.url)?.url||'',width:row.width,height:row.height,thumbnailOnly:row.thumbnailOnly===true,via:synthetic?'合成公开夹具':'公开图片'};
    })}));while(own.size>80)own.delete(own.keys().next().value);return {synthetic,groups};
   }finally{busy=false;}
  }
  if(busy)throw fail(409,'正在处理本次公开参考图，请等待。');
  const row=own.get(b.key);if(!row||row.expires<Date.now())throw fail(404,'候选不属于本次已选择的公开检索结果。');
  if(op==='preview'){const v=receipt(await library.preview(row.canonical,signal,false));signal.throwIfAborted();if(own.get(b.key)!==row)throw fail(409,'检索候选已更新，请重新预览。');row.previewSha256=v.sha256;return v;}
  if(row.previewSha256!==b.previewSha256)throw fail(409,'这张候选未按当前预览确认，请重新预览。');
  busy=true;try{const saved=await library.select(row.canonical,signal,false,b.previewSha256);signal.throwIfAborted();store.check();return {...receipt(await library.file(saved.id)),id:saved.id,site:saved.site,title:boundedText(saved.title,180),synthetic};}finally{busy=false;}
 }
 return Object.freeze({async handle(req,res){if(!String(req.url||'').startsWith(BASE))return false;
  const ctl=new AbortController(),signal=AbortSignal.any([ctl.signal,lifetimeSignal,AbortSignal.timeout(55000)].filter(Boolean));res.once('close',()=>{if(!res.writableEnded)ctl.abort();});
  try{
   if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!=='127.0.0.1:'+req.socket.localPort||['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)||!eq(req.headers['x-frost-native-backend'],grant.token)||req.headers['x-frost-native-run']!==grant.runId)throw fail(403,'仅允许本次已授权的原生 Web 宿主。');
   if(req.method!=='POST'||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding'])throw fail(415,'只接受 JSON。');
   const op=req.url.slice(BASE.length),b=validate(op,await bounded(req,16384)),data=await dispatch(op,b,signal);signal.throwIfAborted();reply(res,200,{runId:grant.runId,data});
  }catch(e){const s=[400,403,404,409,413,415,422,429,503].includes(e?.status)?e.status:503;reply(res,s,{runId:grant.runId,error:s<500?boundedText(e.message,180):'当前公开参考图未确认；不会自动回退到登录浏览器。'});}
  return true;
 }});
}
