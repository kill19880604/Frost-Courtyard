// Explicit native account management, using only the current managed Bridge.
import {timingSafeEqual} from 'node:crypto';
const base='/_native-backend/v1/providers/';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),safe=(x,n)=>typeof x==='string'&&x.length>0&&x.length<=n&&!x.includes('\0');
const eq=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const err=(status,m)=>Object.assign(Error(m),{status,statusCode:status,code:'native-provider-admin'});
const exact=(b,k)=>b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).every(x=>k.includes(x));
function grantCheck(g){if(!hex(g?.token)||!/^[a-zA-Z0-9_.-]{1,128}$/.test(g?.runId||''))throw err(503,'没有本次启动的模型账号后台授权。');}
function validate(op,b){
 if(!['work','agy'].includes(b?.provider))throw err(400,'未知模型账号。');
 if(op==='status'){if(!exact(b,['provider']))throw err(400,'状态读取不接受其他字段。');return;}
 if(op!=='action'||!exact(b,['provider','action','confirmed','clientId','modelId','effort'])||b.confirmed!==true||!['login','logout','select','refresh'].includes(b.action))throw err(400,'必须明确选择模型账号操作。');
 if(b.provider==='work'){
   if(b.modelId!==undefined||b.effort!==undefined||b.action==='select'&&!safe(b.clientId,256)||b.clientId!==undefined&&!(b.action==='login'||b.action==='select')||b.clientId!==undefined&&b.clientId!==''&&!safe(b.clientId,256))throw err(400,'Work 账户操作参数无效。');
 }else{
   if(b.clientId!==undefined||b.action==='select'&&(!safe(b.modelId,128)||!/^[A-Za-z0-9][A-Za-z0-9_+.@:/-]{0,127}$/.test(b.modelId)||!['auto','none','minimal','low','medium','high','xhigh','max','ultra'].includes(b.effort))||b.action!=='select'&&(b.modelId!==undefined||b.effort!==undefined))throw err(400,'AGY 模型或档位无效。');
 }
}
const pick=(v,keys)=>Object.fromEntries(keys.filter(k=>v?.[k]!==undefined).map(k=>[k,v[k]]));
function models(v){return Array.isArray(v)?v.slice(0,200).map(x=>typeof x==='string'?{modelId:x}:pick(x,['modelId','name','id'])).filter(x=>safe(x.modelId||x.id,128)):[];}
function quota(q){if(!q||typeof q!=='object')return null;return {...pick(q,['checkedAt','tripped','allowed','state','percentage','remainingPct']),...(q.gemini?{gemini:pick(q.gemini,['tripped','allowed','remainingPct'])}:{}),...(q.thirdParty?{thirdParty:pick(q.thirdParty,['tripped','allowed','remainingPct'])}:{})};}
function filtered(b,r,synthetic){
 const p=b.provider,base={provider:p,synthetic};
 if(b.action==='login'&&p==='work'){let v;try{v=new URL(r?.url);}catch{throw err(503,'Work 没有正式 OAuth 回执。');}
   if(v.origin!=='https://auth.openai.com'||v.pathname!=='/api/accounts/authorize'||v.username||v.password||v.hash)throw err(409,'Work OAuth 地址无效。');return {...base,ok:true,authorizationUrl:v.href};}
 return {...base,...pick(r,['ok','revoked','online','authenticated','installed','acpAlive','modelsVerified','observed','credentialRevision','state','hasLocalKey','modelId','active','email']),...(r?.profiles?{profiles:r.profiles.slice(0,100).map(x=>pick(x,['client_id','email','authorized','active']))}:{}),...(r?.models?{models:models(r.models)}:{}),...(r?.quota?{quota:quota(r.quota)}:{})};
}
async function body(req){if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding'])throw err(415,'仅接收 JSON。');let n=0;const a=[];for await(const c of req){n+=c.length;if(n>8*1024)throw err(413,'请求过大。');a.push(c);}try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(a)));}catch{throw err(400,'请求无效。');}}
const reply=(res,status,v)=>{res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(v));};
export function createNativeProviderAdminBackplane({grant,synthetic,invoke}){
 grantCheck(grant);if(typeof synthetic!=='boolean'||typeof invoke!=='function')throw err(503,'模型账号后台无效。');
 return {async handle(req,res){const route=String(req.url||'');if(!route.startsWith(base))return false;try{
   if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!=='127.0.0.1:'+req.socket.localPort||['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)||!eq(req.headers['x-frost-native-backend'],grant.token)||req.headers['x-frost-native-run']!==grant.runId)throw err(403,'仅本次宿主可管理模型账号。');
   if(req.method!=='POST')throw err(404,'未知操作。');const op=route.slice(base.length),b=await body(req);validate(op,b);
   if(synthetic&&op==='action')throw err(503,'隔离资料无法真实登录、刷新或使用供应商。');
   const r=synthetic?{online:false,authenticated:false,installed:false,state:'synthetic-disabled'}:await invoke(op,b);
   reply(res,200,{runId:grant.runId,data:filtered(b,r,synthetic)});
  }catch(e){const status=[400,403,404,409,413,415,422,429,503].includes(e?.statusCode)?e.statusCode:503;reply(res,status,{error:'模型账号操作未完成，未调用未授权的替代连接。'});}return true;}};
}
export function createNativeProviderAdminLink({grant,port,synthetic,fetcher=fetch}){
 grantCheck(grant);if(!Number.isInteger(port)||port<1024||port>65535||typeof synthetic!=='boolean')throw err(503,'模型账号后台端口无效。');
 const url='http://127.0.0.1:'+port,headers={'X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId};
 async function request(op,b){validate(op,b);const signal=AbortSignal.timeout(90000),h=await fetcher(url+'/_native-backend/v1/health',{headers,signal,redirect:'error',cache:'no-store'});if(!h.ok)throw err(503,'模型账号后台未确认。');const v=await h.json();
  if(v.appIdentity!=='frost-native-bridge'||v.protocol!==1||v.runId!==grant.runId||v.synthetic!==synthetic)throw err(409,'模型账号后台非本次启动。');
  const r=await fetcher(url+base+op,{method:'POST',signal,headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(b),redirect:'error',cache:'no-store'});if(!r.ok){await r.body?.cancel();throw err(r.status,'模型账号操作未完成或无授权。');}
  const j=await r.json();if(j.runId!==grant.runId)throw err(409,'模型账号后台启动代次已变化。');return j.data;}
 return {status:b=>request('status',b),action:b=>request('action',b),request};
}
