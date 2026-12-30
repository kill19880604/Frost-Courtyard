// Same owned native Bridge grant as other Web services; no additional listener or fallback.
import {timingSafeEqual} from 'node:crypto';
import {createNativeMediaTrash} from '../workspace/native-media-trash.mjs';
import {createNativeMediaLibrary} from '../native-workspace/media-library.mjs';

const BASE='/_native-backend/v1/media-trash/',HEALTH='/_native-backend/v1/health';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fail=(status,code,message)=>Object.assign(Error(message),{status,statusCode:status,code});
const eq=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
function checkGrant(g){if(!hex(g?.token)||typeof g?.runId!=='string'||!/^[a-zA-Z0-9_.-]{1,128}$/.test(g.runId))throw fail(503,'media-trash-link','缺少本机回收区后台授权。');}
const fields=Object.freeze({list:['q','type','offset'],remove:['id','revision','requestId','confirmed'],restore:['trashId','revision','requestId','confirmed'],catalogList:['q','type','offset','channel','character','model','tag','from','to'],catalogBytes:['id','revision'],catalogTags:['id','revision','tags'],catalogSync:['confirmed'],catalogRegeneratePreview:['id','revision'],catalogRegenerate:['id','revision','confirmed','requestId','approval']});
function exact(b,keys){return b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).every(k=>keys.includes(k));}
async function requestBody(req){
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding'])throw fail(415,'media-trash-link','只接受原生 JSON 请求。');
 const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>65536)throw fail(413,'media-trash-link','回收区参数过大。');chunks.push(c);}
 try{return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{throw fail(400,'media-trash-link','回收区参数不是有效 JSON。');}
}
function response(res,status,data){if(!res.destroyed){res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(data));}}
function message(e){return typeof e?.code==='string'&&e.code.startsWith('media-')&&typeof e.message==='string'?e.message.slice(0,240):'回收区操作未完成，原件或回收副本已保留，请刷新核对。';}

export function createNativeMediaTrashBackplane({grant,synthetic,paths,store,lifetimeSignal,getQQScopes,getQQHistoryRows,checkQQRetention,previewRegeneration,regenerateQQ}={}){
 checkGrant(grant);if(typeof synthetic!=='boolean')throw fail(503,'media-trash-link','回收区缺少启动身份。');
 // Lazily construct, so older/readonly native fixtures without workspace media never mutate anything.
 let service,catalog;
 function ready(){if(paths?.managed!==true||synthetic!==(paths.managedProfile==='synthetic')||lifetimeSignal?.aborted)throw fail(503,'media-trash-link','当前素材宿主未核验。');}
 function currentCatalog(){ready();return catalog??=createNativeMediaLibrary(paths,{store,getQQScopes,getQQHistoryRows,lifetimeSignal});}
 function currentTrash(){ready();return service??=createNativeMediaTrash({paths,store,lifetimeSignal,getQQScopes,checkQQRetention});}
 // These methods are in-process host capabilities, not additional private HTTP operations.
 return Object.freeze({historyAsset:b=>currentCatalog().historyAsset(b),historyBytes:b=>currentCatalog().bytes(b),historyRemove:(b,ref)=>currentTrash().remove(b,ref),historyRestore:b=>currentTrash().restore(b),async handle(req,res){
  const p=String(req.url||'');if(!p.startsWith(BASE))return false;
  try{
   if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!=='127.0.0.1:'+req.socket.localPort||
      ['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)||!eq(req.headers['x-frost-native-backend'],grant.token)||req.headers['x-frost-native-run']!==grant.runId)throw fail(403,'media-trash-link','无法确认本机回收区后台和当前启动代次。');
   const op=p.slice(BASE.length);if(req.method!=='POST'||!Object.hasOwn(fields,op))throw fail(404,'media-trash-link','未知回收区操作。');
   const b=await requestBody(req);if(!exact(b,fields[op]))throw fail(400,'media-trash-link','回收区参数不允许。');
   if(paths?.managed!==true||synthetic!==(paths.managedProfile==='synthetic'))throw fail(503,'media-trash-link','回收区与当前资料环境不一致。');
   if(lifetimeSignal?.aborted)throw fail(503,'media-trash-link','当前后台正在关闭。');
   let data;
   if(op.startsWith('catalog')){
    catalog??=createNativeMediaLibrary(paths,{store,getQQScopes,getQQHistoryRows,lifetimeSignal});
    if(op==='catalogList')data=await catalog.list(b);
    else if(op==='catalogTags')data=await catalog.tags(b);
    else if(op==='catalogSync'){if(b.confirmed!==true)throw fail(403,'media-sync-confirm','请先明确同步本机历史素材。');data=await catalog.sync();}
    else if(op==='catalogRegeneratePreview'){const row=await catalog.selected(b);if(row.channel!=='qq'||!row.recipe||typeof previewRegeneration!=='function')throw fail(409,'media-regenerate-scope','当前素材没有可核准的 QQ 原配方预览服务。');data=await previewRegeneration(row);}
    else if(op==='catalogRegenerate'){
     if(b.confirmed!==true||typeof b.approval!=='string'||!/^[a-f0-9]{64}$/.test(b.approval)||typeof b.requestId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(b.requestId))throw fail(403,'media-regenerate-confirm','请明确确认本机重新生成。');
     const row=await catalog.selected(b);if(row.channel!=='qq'||!row.recipe||typeof regenerateQQ!=='function')throw fail(409,'media-regenerate-scope','当前素材缺少可重建的 QQ 配方或已核准本机服务。');
     data=await regenerateQQ(row,b.requestId,b.approval);
    }
    else{const v=await catalog.bytes(b);data={mime:v.mime,base64:v.bytes.toString('base64'),bytes:v.bytes.length};}
   }else{service??=createNativeMediaTrash({paths,store,lifetimeSignal,getQQScopes,checkQQRetention});data=await service[op](b);}
   response(res,200,{runId:grant.runId,data});
  }catch(e){
   const status=Number.isInteger(e?.status)&&e.status>=400&&e.status<600?e.status:500;
   response(res,status,{runId:grant.runId,error:{code:typeof e?.code==='string'&&e.code.startsWith('media-')?e.code:'media-trash-link',message:message(e)}});
  }
  return true;
 }});
}
async function readBounded(r,cap=1024*1024){
 const chunks=[];let n=0;if(!r.body)throw fail(502,'media-trash-link','没有回收区回执。');
 for await(const chunk of r.body){n+=chunk.length;if(n>cap)throw fail(413,'media-trash-link','回收区回执过大。');chunks.push(chunk);}
 let b;try{b=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{throw fail(502,'media-trash-link','回收区回执无效。');}return b;
}
export function createNativeMediaTrashLink({grant,port,synthetic,fetcher=fetch}={}){
 checkGrant(grant);if(!Number.isInteger(port)||port<1024||port>65535||typeof synthetic!=='boolean')throw fail(503,'media-trash-link','缺少本机回收区宿主端口。');
 const origin='http://127.0.0.1:'+port,headers={'X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId};
 async function request(op,b={}){
  const signal=AbortSignal.timeout(['list','catalogList'].includes(op)?15000:120000),h=await fetcher(origin+HEALTH,{headers,signal,redirect:'error',cache:'no-store'});
  if(!h.ok){await h.body?.cancel();throw fail(503,'media-trash-link','未确认本机受管回收区。');}
  const identity=await readBounded(h);
  if(identity.appIdentity!=='frost-native-bridge'||identity.protocol!==1||identity.runId!==grant.runId||identity.synthetic!==synthetic)throw fail(409,'media-trash-link','本机后台不是当前窗口拥有的启动代次。');
  const r=await fetcher(origin+BASE+op,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(b),signal,redirect:'error',cache:'no-store'}),reply=await readBounded(r,op==='catalogBytes'?45*1024*1024:op==='catalogList'?3*1024*1024:1024*1024);
  if(reply.runId!==grant.runId)throw fail(409,'media-trash-link','回收区回执启动代次不一致。');
  if(!r.ok)throw fail(r.status,reply.error?.code||'media-trash-link',typeof reply.error?.message==='string'?reply.error.message.slice(0,240):'回收区后台拒绝操作，未确认删除。');
  return reply.data;
 }
 return Object.freeze({list:b=>request('list',b),remove:b=>request('remove',b),restore:b=>request('restore',b),catalogList:b=>request('catalogList',b),catalogTags:b=>request('catalogTags',b),catalogSync:b=>request('catalogSync',b),catalogRegeneratePreview:b=>request('catalogRegeneratePreview',b),catalogRegenerate:b=>request('catalogRegenerate',b),catalogBytes:async b=>{const x=await request('catalogBytes',b);if(!x||typeof x.mime!=='string'||!['image/png','image/jpeg','image/webp','audio/wav','audio/ogg','audio/flac','audio/mpeg','audio/mp4'].includes(x.mime)||typeof x.base64!=='string'||!Number.isInteger(x.bytes)||x.bytes<1||x.bytes>32*1024*1024)throw fail(502,'media-trash-link','素材字节回执无效。');const bytes=Buffer.from(x.base64,'base64');if(bytes.length!==x.bytes||bytes.toString('base64')!==x.base64)throw fail(502,'media-trash-link','素材字节未通过核对。');return {bytes,mime:x.mime};}});
}

