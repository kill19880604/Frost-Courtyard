// Same private, per-start Native Bridge grant; never a second listener or an
// unrestricted Bridge proxy. Browser cookies/origins cannot use this port.
import {timingSafeEqual} from 'node:crypto';
import {createNativeMemoryDocs,nativeMemoryDocsOps} from '../workspace/native-memory-docs.mjs';
const BASE='/_native-backend/v1/memory-docs/',HEALTH='/_native-backend/v1/health';
const HEX=/^[a-f0-9]{64}$/,ok=v=>typeof v==='string'&&HEX.test(v),eq=(a,b)=>ok(a)&&ok(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const fail=(status,message)=>Object.assign(Error(message),{status,statusCode:status,code:'native-memory-docs'});
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
function grantCheck(g){if(!ok(g?.token)||typeof g?.runId!=='string'||!/^[a-zA-Z0-9_.-]{1,128}$/.test(g.runId))throw fail(503,'本次启动没有记忆与资料后台授权。');}
async function bounded(stream,max){if(!stream)throw fail(502,'没有本机后台回执。');let n=0;const list=[];for await(const c of stream){n+=c.length;if(n>max)throw fail(413,'记忆或本地资料请求／回执过大。');list.push(c);}try{return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(list)));}catch{throw fail(400,'记忆或本地资料 JSON 无效。');}}
function reply(res,status,value){if(!res.destroyed){res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));}}
function checked(op,b){if(!Object.hasOwn(nativeMemoryDocsOps,op)||!exact(b,nativeMemoryDocsOps[op]))throw fail(400,'记忆或本地资料操作参数无效。');}
export function createNativeMemoryDocsBackplane({grant,synthetic,paths,profileRoot,store,getLocalDocs,bridgeBinding,getQQSelection,getQQSummary,publish}={}){
 grantCheck(grant);if(typeof synthetic!=='boolean')throw fail(503,'本机记忆后台缺少当前启动身份。');let service;
 return Object.freeze({async handle(req,res){const route=String(req.url||'');if(!route.startsWith(BASE))return false;
  try{
   if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!=='127.0.0.1:'+req.socket.localPort||['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)||!eq(req.headers['x-frost-native-backend'],grant.token)||req.headers['x-frost-native-run']!==grant.runId)throw fail(403,'只允许本次已核验的本机 Web 宿主访问记忆与资料。');
   const op=route.slice(BASE.length);if(req.method!=='POST'||!Object.hasOwn(nativeMemoryDocsOps,op))throw fail(404,'未知资料管理操作。');
   if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding'])throw fail(415,'只接受 UTF-8 JSON。');
   const b=await bounded(req,op==='docs-upload'?14*1024*1024:1024*1024);checked(op,b);
   if(paths?.managed!==true||synthetic!==(paths.managedProfile==='synthetic'))throw fail(503,'启动身份与本机资料不一致。');
   service??=createNativeMemoryDocs({paths,profileRoot,store,getLocalDocs,bridgeBinding,getQQSelection,getQQSummary,publish});const data=await service.request(op,b);reply(res,200,{runId:grant.runId,data});
  }catch(e){const status=Number.isInteger(e?.status)&&e.status>=400&&e.status<600?e.status:500;reply(res,status,{runId:grant.runId,error:{code:'native-memory-docs',message:e.code==='native-memory-docs'&&typeof e.message==='string'?e.message.slice(0,240):'资料管理未完成，请重新载入核对；不会改用其他账户或连接。'}});}return true;
 }});
}
export function createNativeMemoryDocsLink({grant,port,synthetic,fetcher=fetch}={}){
 grantCheck(grant);if(!Number.isInteger(port)||port<1024||port>65535||typeof synthetic!=='boolean')throw fail(503,'资料后台端口未获本次授权。');
 const origin='http://127.0.0.1:'+port,headers={'X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId};
 async function request(op,b={}){
  checked(op,b);const signal=AbortSignal.timeout(20000),h=await fetcher(origin+HEALTH,{headers,signal,redirect:'error',cache:'no-store'});
  if(!h.ok){await h.body?.cancel();throw fail(503,'本机记忆后台未确认。');}
  const identity=await bounded(h.body,65536);if(identity.appIdentity!=='frost-native-bridge'||identity.protocol!==1||identity.runId!==grant.runId||identity.synthetic!==synthetic)throw fail(409,'后台不属于当前启动代次。');
  const r=await fetcher(origin+BASE+op,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(b),signal,redirect:'error',cache:'no-store'}),v=await bounded(r.body,op==='docs-document'?14*1024*1024:1024*1024);
  if(v.runId!==grant.runId)throw fail(409,'后台资料回执的启动代次不一致。');if(!r.ok)throw fail(r.status,v.error?.message||'本机资料操作被拒绝。');return v.data;
 }
 return Object.freeze({request,consumeCitation:b=>request('docs-consume',b)});
}
