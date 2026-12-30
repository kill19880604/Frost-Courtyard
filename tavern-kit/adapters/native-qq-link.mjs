// Fixed same-run host capability for native QQ management. This is not a
// general proxy: the Bridge invokes only the canonical QQ service operations.
import {timingSafeEqual} from 'node:crypto';
import {normalizeBindingPolicy} from '../qq/policy.mjs';
const base='/_native-backend/v1/qq/';
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const eq=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const fail=(status,message)=>Object.assign(Error(message),{status,statusCode:status,code:'native-qq-management'});
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const str=(v,n=180)=>typeof v==='string'&&v.length>0&&v.length<=n&&!v.includes('\0');
const id=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(s),qq=s=>typeof s==='string'&&/^[1-9]\d{4,12}$/.test(s);
const ids=['state','connection','contacts','prepare','bind','enabled','job','history','history-media','history-output','login-state','login-action','policy-preview','test-start','test-clear','budget-reconcile','manual-reconcile','diagnose','test-media','associate-history','context','compact','manual-start','manual-status','binding-presets'];
const scoped=['account','revision'];
const allowedBinding=[...scoped,'kind','target','character','label','enabled','source','model','effort','imageMode','voiceMode','voiceSpeed','webSearch','split','segmentLength','contextK','policy','policyReceipt'];
const efforts=['auto','none','minimal','low','medium','high','xhigh','max','ultra'];
function validPolicy(p){const candidate=v=>exact(v,['source','model','effort'])&&['custom','deepseek','agy','work'].includes(v.source)&&str(v.model,120)&&v.model===v.model.trim()&&efforts.includes(v.effort);return exact(p,['enabled','reasoningEffort','visionFallback','quotaFallbacks','dailyImageLimit','dailyVoiceLimit'])&&typeof p.enabled==='boolean'&&['',...efforts].includes(p.reasoningEffort)&&(p.visionFallback===null||candidate(p.visionFallback))&&Array.isArray(p.quotaFallbacks)&&p.quotaFallbacks.length<=4&&p.quotaFallbacks.every(candidate)&&['dailyImageLimit','dailyVoiceLimit'].every(k=>Number.isInteger(p[k])&&p[k]>=0&&p[k]<=500);}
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
 if(op==='history-output'&&(!exact(b,[...scoped,'id','historyRevision','index','outputIndex','action','confirmed','requestId'])||!/^[a-f0-9]{20}$/.test(b.id)||!hex(b.historyRevision)||!Number.isSafeInteger(b.index)||b.index<0||!Number.isSafeInteger(b.outputIndex)||b.outputIndex<0||b.outputIndex>=40||!['view','remove','restore'].includes(b.action)||(b.action==='view'?(b.confirmed!==undefined||b.requestId!==undefined):(b.confirmed!==true||typeof b.requestId!=='string'||!/^[a-f0-9-]{36}$/.test(b.requestId)))))throw fail(400,'请选择当前原历史输出媒体及明确操作。');
 if(op==='history-media'){if(!exact(b,[...scoped,'id','historyRevision','index','attachment'])||!/^[a-f0-9]{20}$/.test(b.id)||!hex(b.historyRevision)||!Number.isSafeInteger(b.index)||b.index<0||!Number.isSafeInteger(b.attachment)||b.attachment<0||b.attachment>=4)throw fail(400,'QQ 原历史附件位置无效。');}
 if(op==='contacts'){if(!exact(b,[...scoped,'refresh'])||typeof b.refresh!=='boolean')throw fail(400,'联系人操作参数无效。');}
 if(op==='enabled'){if(!exact(b,[...scoped,'enabled'])||typeof b.enabled!=='boolean')throw fail(400,'必须确认全局开启或暂停。');}
 if(op==='bind'||op==='policy-preview'){
  if(!exact(b,allowedBinding)||!['private','group'].includes(b.kind)||!qq(b.target)||!str(b.character,128)||!/\.png$/i.test(b.character)||/[\\/:*?"<>|\x00-\x1f]/.test(b.character)||
   !str(b.label,80)||typeof b.enabled!=='boolean'||!['inherit','custom','deepseek','agy','work'].includes(b.source)||typeof b.model!=='string'||b.model.length>120||b.source!=='inherit'&&!b.model.trim()||!['auto','none','minimal','low','medium','high','xhigh','max','ultra'].includes(b.effort))throw fail(400,'会话、角色、模型或档位无效。');
  for(const k of ['imageMode','voiceMode'])if(k in b&&!['off','preview','quality'].includes(b[k]))throw fail(400,'媒体设置无效。');
  for(const k of ['webSearch','split'])if(k in b&&typeof b[k]!=='boolean')throw fail(400,'工具设置无效。');
  for(const [k,min,max] of [['voiceSpeed',.5,2],['segmentLength',80,600],['contextK',8,2048]])if(k in b&&(!Number.isFinite(b[k])||b[k]<min||b[k]>max||k!=='voiceSpeed'&&!Number.isInteger(b[k])))throw fail(400,'QQ 会话参数越界。');
  if(b.policy!==undefined&&!validPolicy(b.policy)||op==='policy-preview'&&(b.policy===undefined||b.policyReceipt!==undefined)||op==='bind'&&(b.policy!==undefined?!hex(b.policyReceipt):b.policyReceipt!==undefined))throw fail(400,'策略或模型接收方确认版本无效。');
 }
 if(op==='job'){
  if(!exact(b,[...scoped,'id','action','confirmed','delivery','decision','operationId'])||!id(b.id)||!['skip','resume','confirm-delivery','resend','continue-delivery'].includes(b.action)||b.confirmed!==true)throw fail(400,'需要明确确认的原任务操作。');
  if(['confirm-delivery','resend','continue-delivery'].includes(b.action)){
   if(!exact(b.delivery,['revision','index','type'])||!str(b.delivery.revision,128)||!Number.isInteger(b.delivery.index)||b.delivery.index<0||!['text','image','audio'].includes(b.delivery.type))throw fail(409,'请重新读取该段真实送达回执。');
   if(b.action!=='resend'&&(b.decision!==undefined||b.operationId!==undefined))throw fail(400,'当前送达操作无需重新发送凭证。');
   if(b.action==='resend'&&(b.decision!=='verified-not-delivered'||!id(b.operationId)))throw fail(409,'仅在明确核对未收到后，使用一个新的重新发送操作。');
  }else if(b.delivery!==undefined||b.decision!==undefined||b.operationId!==undefined)throw fail(400,'当前任务操作不接受送达信息。');
 }
 if(['associate-history','compact'].includes(op)&&(!exact(b,[...scoped,'id','confirmed'])||!/^[a-f0-9]{20}$/.test(b.id)||b.confirmed!==true))throw fail(400,'请选择当前已保存会话并明确确认。');
 if(op==='context'&&(!exact(b,[...scoped,'id'])||!/^[a-f0-9]{20}$/.test(b.id)))throw fail(400,'请选择当前已保存会话。');
 if(op==='binding-presets'&&(!exact(b,[...scoped,'character'])||!str(b.character,128)||!/\.png$/i.test(b.character)||/[\\/:*?"<>|\x00-\x1f]/.test(b.character)))throw fail(400,'请选择当前角色卡。');
 if(op==='manual-status'&&(!exact(b,[...scoped,'id','operationId'])||!/^[a-f0-9]{20}$/.test(b.id)||!id(b.operationId)))throw fail(400,'请选择原人工发送操作。');
 if(op==='manual-start'&&(!exact(b,[...scoped,'id','operationId','text','confirmed'])||!/^[a-f0-9]{20}$/.test(b.id)||!id(b.operationId)||!str(b.text,12000)||!b.text.trim()||b.confirmed!==true))throw fail(400,'请确认人工接管当前原会话及消息。');
 if(op==='diagnose'&&(!exact(b,[...scoped,'id'])||!id(b.id)))throw fail(400,'请选择本账号任务。');
 if(op==='test-media'&&(!exact(b,[...scoped,'id','index'])||!id(b.id)||!Number.isInteger(b.index)||b.index<0||b.index>=10))throw fail(400,'请选择本机自检结果。');
 if(op==='test-start'&&(!exact(b,[...scoped,'id','testModel','confirmed'])||!id(b.id)||!['session','deepseek-flash'].includes(b.testModel)||b.confirmed!==true))throw fail(400,'请选择当前已保存会话并明确自检。');
 if(op==='test-clear'&&(!exact(b,[...scoped,'id','confirmed'])||!id(b.id)||b.confirmed!==true))throw fail(400,'需要确认清理已结束的本机自检。');
 if(op==='budget-reconcile'&&(!exact(b,[...scoped,'id','receipt','decision','confirmed'])||!id(b.id)||!/^[a-f0-9]{32}$/.test(b.receipt)||!['generated','not-generated'].includes(b.decision)||b.confirmed!==true))throw fail(400,'请核对实际工具和预算回执。');
 if(op==='manual-reconcile'&&(!exact(b,[...scoped,'id','operationId','decision','confirmed'])||!id(b.id)||!id(b.operationId)||!['seen','not-seen'].includes(b.decision)||b.confirmed!==true))throw fail(400,'请核对实际送达状态。');
}
const pick=(v,k)=>Object.fromEntries(k.filter(x=>v?.[x]!==undefined).map(x=>[x,v[x]]));
function endpoint(v){try{const u=new URL(v);if(!['ws:','wss:','http:','https:'].includes(u.protocol))return '';return u.protocol+'//'+u.host;}catch{return '';}}
const issue=s=>s?'当前操作尚未正常完成，请查看账号连接与任务状态。':'';
const providerRows=v=>(v||[]).slice(0,6).map(x=>pick(x,['source','model','label','role']));
export function nativeQQState(v,synthetic){
 return {...pick(v,['preferenceAccount','account','revision','online','enabled','desiredEnabled','replyStatus','preparing','unassignedBindingCount']),synthetic,
  error:issue(v.error),backend:{...pick(v.backend,['mode','provider','transport','transportEnabled']),endpoint:endpoint(v.backend?.onebotUrl)},
  characters:(v.characters||[]).slice(0,2000).map(c=>pick(c,['file','name'])),
  bindings:(v.bindings||[]).slice(0,2000).map(b=>({...pick(b,['id','kind','target','character','label','enabled','source','model','effort','imageMode','voiceMode','voiceSpeed','webSearch','split','segmentLength','contextK','needsConfirmation','canAssociateLegacyHistory','effectiveSource','effectiveModel','effectiveEffort']),policy:normalizeBindingPolicy(b.policy),policyProviders:providerRows(b.policyProviders)})),
  budgetReview:(v.budgetReview||[]).slice(0,300).map(x=>pick(x,['bindingId','date','kind','at','receipt'])),manualReview:(v.manualReview||[]).slice(0,300).map(x=>pick(x,['bindingId','at','operationId','status'])),selfTest:pick(v.selfTest,['available','deepSeekConfigured','synthetic']),
  queue:pick(v.queue,['limit','used','waiting','active','blocked','foreignHead','refused']),
  jobs:(v.jobs||[]).slice(0,300).map(j=>({...pick(j,['id','label','status','created','uncertain','canResume','sent','total','operation','diagnosticBindingId']),...(j.compaction?{compaction:pick(j.compaction,['changed','before','after','reason','message','threshold'])}:{}),error:issue(j.error),toolRuns:(j.toolRuns||[]).slice(0,30).map(r=>({...pick(r,['tool','status','phase','started','finished']),error:issue(r.error),sourceCount:Array.isArray(r.sources)?r.sources.length:0,sources:(Array.isArray(r.sources)?r.sources:[]).slice(0,6).flatMap(s=>{try{const u=new URL(s.url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.href.length>1000||[...u.searchParams.keys()].some(k=>/token|key|secret|authorization/i.test(k)))return [];return [{title:String(s.title||u.hostname).slice(0,160),url:u.href}];}catch{return []}})})),diagnosticMedia:(j.diagnosticMedia||[]).slice(0,10).map(m=>pick(m,['type'])),...(j.delivery?{delivery:pick(j.delivery,['revision','index','type'])}:{})}))};
}
function result(op,r,synthetic){
 if(['state','enabled','job','test-clear','budget-reconcile','manual-reconcile','associate-history','manual-start'].includes(op))return nativeQQState(r,synthetic);
 if(op==='policy-preview')return {policy:normalizeBindingPolicy(r.policy),policyReceipt:r.policyReceipt,providers:providerRows(r.providers),default:pick(r.default,['source','model','effort'])};
 if(op==='test-start'||op==='compact')return pick(r,['id']);
 if(op==='manual-status')return pick(r,['status','operationId']);
 if(op==='context')return pick(r,['contextK','thresholdK','effectiveBudgetK','canCompact','provider','unavailableReason','summary','through','coveredCount','coverage','totalMessages','before','after']);
 if(op==='binding-presets')return {character:r.character,presets:(r.presets||[]).slice(0,100).map(x=>pick(x,['id','name','character','source','model','effort','imageMode','voiceMode','voiceSpeed','webSearch','contextK','split','segmentLength']))};
 if(op==='test-media')return pick(r,['mime','data']);
 if(op==='diagnose')return {...pick(r,['symptom','readOnly','checkedAt','overall']),checks:(r.checks||[]).map(x=>pick(x,['id','label','state','summary']))};
 if(op==='bind')return {id:r.id,state:nativeQQState(r.state,synthetic)};
 if(op==='connection')return {...pick(r,['backend','provider','transport','tokenConfigured','managedLogin','state','connected','nativeReady']),endpoint:endpoint(r.onebotUrl),synthetic};
 if(op==='contacts')return {...pick(r,['account','updated']),contacts:(r.contacts||[]).slice(0,6000).map(x=>pick(x,['id','kind','target','label'])),errors:(r.errors||[]).map(()=> '部分联系人读取失败，请重新同步。').slice(0,2)};
 if(op==='prepare')return {ok:r.ok===true};
 if(op==='history')return {...pick(r,['account','id','historyRevision','start','end','total','hasOlder','associated']),rows:(r.rows||[]).map(x=>({...pick(x,['index','role','time','text','truncated','imageCount']),attachments:(x.attachments||[]).map(a=>pick(a,['index','kind','title','available'])),generated:(x.generated||[]).map(a=>pick(a,['index','type','title','available']))}))};
 if(op==='history-media')return pick(r,['mime','data']);
 if(op==='history-output')return pick(r,['status','type','mime','data','canTrash','canRestore']);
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
  const parts=[];let bytes=0;for await(const a of r.body){bytes+=a.length;if(bytes>(op==='history-output'?45:['history-media','test-media'].includes(op)?10:8)*1024*1024)throw fail(413,'QQ 回执过大。');parts.push(a);}const reply=JSON.parse(Buffer.concat(parts).toString('utf8'));if(reply.runId!==grant.runId)throw fail(409,'后台启动代次已变化。');return reply.data;
 }
 return Object.freeze({request,state:()=>request('state'),connection:()=>request('connection'),contacts:b=>request('contacts',b),prepare:b=>request('prepare',b),bind:b=>request('bind',b),enabled:b=>request('enabled',b),job:b=>request('job',b),history:b=>request('history',b),historyMedia:b=>request('history-media',b),loginState:b=>request('login-state',b),loginAction:b=>request('login-action',b)});
}
