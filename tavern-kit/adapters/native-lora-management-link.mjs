// Same native run's typed LoRA management port, not a generic HTTP proxy.
import {createHash,timingSafeEqual} from 'node:crypto';
const BASE='/_native-backend/v1/lora-management/',MAX=8*1024*1024;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),sha=b=>createHash('sha256').update(b).digest('hex');
const fail=(status,message)=>Object.assign(Error(message),{status,statusCode:status,code:'native-lora-management'});
const ops=Object.freeze({list:['roleId'],meta:['roleId','name','revision','kind','trigger','defaultStrength'],bind:['roleId','name','revision','strength'],import:['roleId','revision','url','family','kind','alias','trigger','confirmed'],thumb:['roleId','name']});
export const nativeLoraManagementFields=Object.freeze(Object.fromEntries(Object.entries(ops).map(([k,v])=>['tools-lora-manage-'+k,v])));
const exact=(op,b)=>Object.hasOwn(ops,op)&&b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).every(x=>ops[op].includes(x));
const validGrant=g=>hex(g?.token)&&typeof g?.runId==='string'&&/^[a-zA-Z0-9_.-]{1,128}$/.test(g.runId);
function authorized(req,g){const token=req.headers['x-frost-native-backend'];return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)&&req.headers.host==='127.0.0.1:'+req.socket.localPort&&!['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)&&hex(token)&&timingSafeEqual(Buffer.from(token,'hex'),Buffer.from(g.token,'hex'))&&req.headers['x-frost-native-run']===g.runId;}
async function bounded(stream,max){const a=[];let n=0;for await(const x of stream){n+=x.length;if(n>max)throw fail(413,'LoRA 数据回执过大。');a.push(x);}try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(a)));}catch{throw fail(400,'LoRA 参数或回执不是 JSON。');}}
function reply(res,status,v){if(!res.destroyed){res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(v));}}
export function createNativeLoraManagementBackplane({grant,synthetic,invoke,lifetimeSignal}={}){
 if(!validGrant(grant)||typeof synthetic!=='boolean'||typeof invoke!=='function')throw fail(503,'缺本次 LoRA 后台身份。');
 return Object.freeze({async handle(req,res){if(!String(req.url||'').startsWith(BASE))return false;
  const controller=new AbortController(),signal=AbortSignal.any([controller.signal,lifetimeSignal].filter(Boolean));res.once('close',()=>{if(!res.writableEnded)controller.abort();});
  try{if(!authorized(req,grant))throw fail(403,'不是本轮已授权 LoRA 管理。');signal.throwIfAborted();if(req.method!=='POST'||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding'])throw fail(415,'LoRA 操作只接受 JSON。');
   const op=req.url.slice(BASE.length),b=await bounded(req,32768);if(!exact(op,b))throw fail(400,'未知 LoRA 管理字段。');
   const data=await invoke(op,b,signal);signal.throwIfAborted();reply(res,200,{runId:grant.runId,data});
  }catch(e){const code=e?.statusCode??e?.status,status=[400,403,404,409,413,415,422,429,503].includes(code)?code:503;reply(res,status,{runId:grant.runId,error:status<500?String(e.message).slice(0,220):'LoRA 原位操作未完成或下载器未被批准；不自动重试。'});}
  return true;
 }});
}
export function createNativeLoraManagementLink({grant,port,synthetic,fetcher=fetch}={}){
 if(!validGrant(grant)||!Number.isInteger(port)||port<1024||port>65535||typeof synthetic!=='boolean')throw fail(503,'缺本轮 LoRA 后台。');
 const url='http://127.0.0.1:'+port,headers={'X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId};
 return async(op,b={})=>{
  if(!exact(op,b))throw fail(400,'未知 LoRA 管理字段。');const signal=AbortSignal.timeout(op==='import'?21*60_000:30000),h=await fetcher(url+'/_native-backend/v1/health',{headers,signal,redirect:'error',cache:'no-store'});
  if(!h.ok||!h.body)throw fail(503,'未确认本轮 LoRA 后台。');const id=await bounded(h.body,65536);if(id.appIdentity!=='frost-native-bridge'||id.protocol!==1||id.runId!==grant.runId||id.synthetic!==synthetic)throw fail(409,'LoRA 后台启动身份已变化。');
  const r=await fetcher(url+BASE+op,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(b),signal,redirect:'error',cache:'no-store'});
  const result=await bounded(r.body,op==='thumb'?MAX:4*1024*1024);if(result.runId!==grant.runId)throw fail(409,'LoRA 管理结果属于其他启动代次。');if(!r.ok)throw fail(r.status,result.error||'LoRA 管理未确认。');
  const v=result.data;if(op==='list'&&v?.synthetic!==synthetic)throw fail(409,'LoRA 目录资料身份不一致。');
  if(op==='thumb'){const bytes=Buffer.from(v?.base64||'','base64');if(!['image/png','image/jpeg','image/webp'].includes(v?.type)||bytes.length!==v.bytes||sha(bytes)!==v.sha256||bytes.toString('base64')!==v.base64)throw fail(422,'LoRA 缩略图原件不完整。');}
  return v;
 };
}
