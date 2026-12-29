// Fixed same-run host capability for native QQ management. This is not a
// general proxy: the Bridge invokes only the canonical QQ service operations.
import {timingSafeEqual} from 'node:crypto';
const base='/_native-backend/v1/qq/';
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const eq=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const fail=(status,message)=>Object.assign(Error(message),{status,statusCode:status,code:'native-qq-management'});
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const str=(v,n=180)=>typeof v==='string'&&v.length>0&&v.length<=n&&!v.includes('\0');
const id=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(s),qq=s=>typeof s==='string'&&/^[1-9]\d{4,12}$/.test(s);
const ids=['state','connection','contacts','prepare','bind','enabled','job','history','history-media','login-state','login-action'];
const scoped=['account','revision'];
const allowedBinding=[...scoped,'kind','target','character','label','enabled','source','model','effort','imageMode','voiceMode','voiceSpeed','webSearch','split','segmentLength','contextK'];
function grantCheck(g){if(!hex(g?.token)||!id(g?.runId))throw fail(503,'缺少本次 QQ 协调授权。');}
function validate(op,b){
 if(!ids.includes(op)||!b||typeof b!=='object')throw fail(400,'未知 QQ 管理操作。');
 if(op==='state'||op==='connection'){if(!exact(b,[]))throw fail(400,'不接受读操作的任意字段。');return;}
 if(op==='prepare'){if(!exact(b,['confirmed'])||b.confirmed!==true)throw fail(400,'必须明确请求连接 QQ。');return;}
 if(op==='login-state'||op==='login-action'){
  if(!(b.account===''||qq(b.account))||!Number.isSafeInteger(b.revision)||b.revision<0)throw fail(400,'需要当前账号和已读取设置版本。');
  if(op==='login-state'&&!exact(b,scoped)||op==='login-action'&&(!exact(b,[...scoped,'action','confirmed'])||b.action!=='open-control'||b.confirmed!==true))throw fail(400,'只允许明确请求标准外部 QQ 组件控制页面。');
  return;
 }
 if(!qq(b.account)||!Number.isSafeInteger(b.revision)||b.revision<0)throw fail(400,'需要当前账号和已读取设置版本。');
 if(op==='history'){if(!exact(b,[...scoped,'id','historyRevision','end'])||!/^[a-f0-9]{20}$/.test(b.id)||b.historyRevision!==undefined&&!hex(b.historyRevision)||b.end!==undefined&&(!Number.isSafeInteger(b.end)||b.end<0||!hex(b.historyRevision)))throw fail(400,'QQ 原历史会话或分页版本无效。');}
 if(op==='history-media'){if(!exact(b,[...scoped,'id','historyRevision','index','attachment'])||!/^[a-f0-9]{20}$/.test(b.id)||!hex(b.historyRevision)||!Number.isSafeInteger(b.index)||b.index<0||!Number.isSafeInteger(b.attachment)||b.attachment<0||b.attachment>=4)throw fail(400,'QQ 原历史附件位置无效。');}
 if(op==='contacts'){if(!exact(b,[...scoped,'refresh'])||typeof b.refresh!=='boolean')throw fail(400,'联系人操作参数无效。');}
 if(op==='enabled'){if(!exact(b,[...scoped,'enabled'])||typeof b.enabled!=='boolean')throw fail(400,'必须确认全局开启或暂停。');}
 if(op==='bind'){
  if(!exact(b,allowedBinding)||!['private','group'].includes(b.kind)||!qq(b.target)||!str(b.character,128)||!/\.png$/i.test(b.character)||/[\\/:*?"<>|\x00-\x1f]/.test(b.character)||
   !str(b.label,80)||typeof b.enabled!=='boolean'||!['inherit','custom','deepseek','agy','work'].includes(b.source)||typeof b.model!=='string'||b.model.length>120||b.source!=='inherit'&&!b.model.trim()||!['auto','none','minimal','low','medium','high','xhigh','max','ultra'].includes(b.effort))throw fail(400,'会话、角色、模型或档位无效。');
  for(const k of ['imageMode','voiceMode'])if(k in b&&!['off','preview','quality'].includes(b[k]))throw fail(400,'媒体设置无效。');
  for(const k of ['webSearch','split'])if(k in b&&typeof b[k]!=='boolean')throw fail(400,'工具设置无效。');
  for(const [k,min,max] of [['voiceSpeed',.5,2],['segmentLength',80,600],['contextK',8,2048]])if(k in b&&(!Number.isFinite(b[k])||b[k]<min||b[k]>max||k!=='voiceSpeed'&&!Number.isInteger(b[k])))throw fail(400,'QQ 会话参数越界。');
 }
 if(op==='job'){
  if(!exact(b,[...scoped,'id','action','confirmed','delivery','decision','operationId'])||!id(b.id)||!['skip','resume','confirm-delivery','resend'].includes(b.action)||b.confirmed!==true)throw fail(400,'需要明确确认的原任务操作。');
  if(['confirm-delivery','resend'].includes(b.action)){
   if(!exact(b.delivery,['revision','index','type'])||!str(b.delivery.revision,128)||!Number.isInteger(b.delivery.index)||b.delivery.index<0||!['text','image','audio'].includes(b.delivery.type))throw fail(409,'请重新读取该段真实送达回执。');
   if(b.action==='resend'&&(b.decision!=='verified-not-delivered'||!id(b.operationId)))throw fail(409,'仅在明确核对未收到后，使用一个新的重新发送操作。');
  }else if(b.delivery!==undefined||b.decision!==undefined||b.operationId!==undefined)throw fail(400,'当前任务操作不接受送达信息。');
 }
}
const pick=(v,k)=>Object.fromEntries(k.filter(x=>v?.[x]!==undefined).map(x=>[x,v[x]]));
function endpoint(v){try{const u=new URL(v);if(!['ws:','wss:','http:','https:'].includes(u.protocol))return '';return u.protocol+'//'+u.host;}catch{return '';}}
const issue=s=>s?'当前操作尚未正常完成，请查看账号连接与任务状态。':'';
export function nativeQQState(v,synthetic){
 return {...pick(v,['preferenceAccount','account','revision','online','enabled','desiredEnabled','replyStatus','preparing','unassignedBindingCount']),synthetic,
  error:issue(v.error),backend:{...pick(v.backend,['mode','provider','transport','transportEnabled']),endpoint:endpoint(v.backend?.onebotUrl)},
  characters:(v.characters||[]).slice(0,2000).map(c=>pick(c,['file','name'])),
  bindings:(v.bindings||[]).slice(0,2000).map(b=>pick(b,['id','kind','target','character','label','enabled','source','model','effort','imageMode','voiceMode','voiceSpeed','webSearch','split','segmentLength','contextK','needsConfirmation','canAssociateLegacyHistory'])),
  queue:pick(v.queue,['limit','used','waiting','active','blocked','foreignHead','refused']),
  jobs:(v.jobs||[]).slice(0,300).map(j=>({...pick(j,['id','label','status','created','uncertain','canResume','sent','total','operation']),error:issue(j.error),...(j.delivery?{delivery:pick(j.delivery,['revision','index','type'])}:{})}))};
}
function result(op,r,synthetic){
 if(op==='state'||op==='enabled'||op==='job')return nativeQQState(r,synthetic);
 if(op==='bind')return {id:r.id,state:nativeQQState(r.state,synthetic)};
 if(op==='connection')return {...pick(r,['backend','provider','transport','tokenConfigured','managedLogin','state','connected','nativeReady']),endpoint:endpoint(r.onebotUrl),synthetic};
 if(op==='contacts')return {...pick(r,['account','updated']),contacts:(r.contacts||[]).slice(0,6000).map(x=>pick(x,['id','kind','target','label'])),errors:(r.errors||[]).map(()=> '部分联系人读取失败，请重新同步。').slice(0,2)};
 if(op==='prepare')return {ok:r.ok===true};
 if(op==='history')return {...pick(r,['account','id','historyRevision','start','end','total','hasOlder','associated']),rows:(r.rows||[]).map(x=>({...pick(x,['index','role','time','text','truncated','imageCount']),attachments:(x.attachments||[]).map(a=>pick(a,['index','kind','title','available']))}))};
 if(op==='history-media')return pick(r,['mime','data']);
 if(op==='login-state'||op==='login-action')return pick(r,['account','revision','provider','mode','connected','controlUrl','canOpenControl','canQr','canRestore']);
 throw fail(400,'未知结果类型。');
}
const reply=(res,status,v)=>{if(!res.destroyed){res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(v));}};
async function body(req){if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding'])throw fail(415,'只接收 JSON。');let size=0;const a=[];for await(const c of req){size+=c.length;if(size>32*1024)throw fail(413,'QQ 参数过大。');a.push(c);}try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(a)));}catch{throw fail(400,'QQ 参数无法解析。');}}
export function createNativeQQBackplane({grant,synthetic,invoke}){
 grantCheck(grant);if(typeof synthetic!=='boolean'||typeof invoke!=='function')throw fail(503,'QQ 协调器不可用。');
 return {async handle(req,res){const route=String(req.url||'');if(!route.startsWith(base))return false;
  try{if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!=='127.0.0.1:'+req.socket.localPort||['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)||!eq(req.headers['x-frost-native-backend'],grant.token)||req.headers['x-frost-native-run']!==grant.runId)throw fail(403,'仅允许本次启动的本机 QQ 后台。');
   if(req.method!=='POST')throw fail(404,'未知 QQ 操作。');const op=route.slice(base.length),b=await body(req);validate(op,b);const r=await invoke(op,b);reply(res,200,{runId:grant.runId,data:result(op,r,synthetic)});
  }catch(e){const status=[400,403,404,409,413,415,422,429,503].includes(e?.statusCode)?e.statusCode:503;
   reply(res,status,{error:status===409?'QQ 账号、设置或任务已变化，请刷新再操作。':status===403?'无权操作本次启动的 QQ 账号。':status===400||status===422?'本次 QQ 操作的字段、状态或确认不完整。':'QQ 协调器或授权功能当前不可用，未使用其他连接。'});}
  return true;
 }};
}
export function createNativeQQLink({grant,port,synthetic,fetcher=fetch}){
 grantCheck(grant);if(!Number.isInteger(port)||port<1024||port>65535||typeof synthetic!=='boolean')throw fail(503,'本机 QQ 后台端口未核验。');
 const url='http://127.0.0.1:'+port,headers={'X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId};
 async function request(op,b={}){validate(op,b);const signal=AbortSignal.timeout(30000),h=await fetcher(url+'/_native-backend/v1/health',{headers,signal,redirect:'error',cache:'no-store'});if(!h.ok)throw fail(503,'本机 QQ 后台未确认。');const v=await h.json();if(v.appIdentity!=='frost-native-bridge'||v.protocol!==1||v.runId!==grant.runId||v.synthetic!==synthetic)throw fail(409,'QQ 后台并非本次启动的协调器。');
  const r=await fetcher(url+base+op,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(b),signal,redirect:'error',cache:'no-store'});
  if(!r.ok){await r.body?.cancel();throw fail(r.status,r.status===409?'QQ 状态已变化，请刷新。':'QQ 后台拒绝操作或未就绪。');}
  const parts=[];let bytes=0;for await(const a of r.body){bytes+=a.length;if(bytes>(op==='history-media'?10:8)*1024*1024)throw fail(413,'QQ 回执过大。');parts.push(a);}const reply=JSON.parse(Buffer.concat(parts).toString('utf8'));if(reply.runId!==grant.runId)throw fail(409,'后台启动代次已变化。');return reply.data;
 }
 return Object.freeze({request,state:()=>request('state'),connection:()=>request('connection'),contacts:b=>request('contacts',b),prepare:b=>request('prepare',b),bind:b=>request('bind',b),enabled:b=>request('enabled',b),job:b=>request('job',b),history:b=>request('history',b),historyMedia:b=>request('history-media',b),loginState:b=>request('login-state',b),loginAction:b=>request('login-action',b)});
}
