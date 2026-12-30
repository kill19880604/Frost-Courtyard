// Internal, loopback-only, one-install Web -> canonical Bridge ACP adapter.
// The dedicated per-run credential never appears in the browser or persisted data.
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {nativeAgyKeys} from './agy-native-scope.mjs';
const rootBase='/_native-backend/v1/', name='frost-native-bridge';
const channelBase=s=>s==='agy'?rootBase:s==='work'?rootBase+'work/':null;
const fail=(s,n=409,code='native-acp-link')=>Object.assign(Error(s),{statusCode:n,status:n,code});
const text=(x,n)=>typeof x==='string'&&x.length>0&&x.length<=n;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>keys.includes(k));
const secure=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===64&&b.length===64&&/^[a-f0-9]{64}$/i.test(a)&&/^[a-f0-9]{64}$/i.test(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const okId=x=>typeof x==='string'&&/^[a-zA-Z0-9_.-]{1,128}$/.test(x);
export function takeNativeBackendGrant(env=process.env){
 const token=env.FROST_NATIVE_BACKEND_TOKEN;delete env.FROST_NATIVE_BACKEND_TOKEN;
 if(token===undefined)return null;
 const runId=env.FROST_NATIVE_RUN_ID;
 if(!secure(token,token)||!okId(runId))throw fail('后台授权或启动标识无效。',503);
 return {token,runId};
}
const leaf=v=>text(v,225)&&!v.startsWith('.')&&!/[. ]$/.test(v)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(v);
const webKind=s=>s.actorId.startsWith('group:')?'group':'private';
export function webScope(s){
 if(!exact(s,['channel','accountId','conversationId','roleId','actorId'])||s.channel!=='web'||s.accountId!=='default-user'||
 !leaf(s.roleId)||s.roleId.length>128||!/\.png$/i.test(s.roleId)||/[\\/:*?"<>|\x00-\x1f]/.test(s.roleId)||!leaf(s.conversationId)||/[\\/:*?"<>|\x00-\x1f]/.test(s.conversationId)||
 !(s.actorId===s.roleId||typeof s.actorId==='string'&&/^group:[a-zA-Z0-9_-]{1,118}$/.test(s.actorId)||s.actorId==='drawing-writer'&&s.roleId==='frost-native-drawing-writer.png'&&/^drawing-[a-f0-9-]{36}$/.test(s.conversationId)))throw fail('不是当前已认证的网页角色会话。',403);
 return {channel:s.channel,accountId:s.accountId,conversationId:s.conversationId,roleId:s.roleId,actorId:s.actorId};
}
function controls(grant){if(!grant||!secure(grant.token,grant.token)||!okId(grant.runId))throw fail('本次安装没有专用后台授权。',503);}
function checkPreset(snapshot,model,effort,source){if(!snapshot||snapshot.source!==source||!text(model,256)||!text(effort,40)||snapshot.modelId!==model||(snapshot.effort||'auto')!==effort||!snapshot.revision)throw fail('不是当前资料选中的模型或档位，未发起调用。',409);}
const json=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));};
async function bodyOf(req,limit){
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding'])throw fail('未知的后台请求编码。',415);
 if(Number(req.headers['content-length']||0)>limit)throw fail('后台请求超过上限。',413);
 const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>limit)throw fail('后台请求超过上限。',413);chunks.push(c);}
 let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{throw fail('后台请求不是完整 JSON。',400);}return value;
}
// getService is a trusted closure. In an isolated slot it MUST return only
// that slot's synthetic ACP peer; absence is 503, never a fallback to real AGY.
export function createNativeAcpBackplane({grant,synthetic,getService,readSelected,now=Date.now,source='agy',resolveToolPort=null}={}){
 const base=channelBase(source);if(!base)throw fail('未知模型后台。',503);controls(grant);if(typeof synthetic!=='boolean'||typeof getService!=='function'||typeof readSelected!=='function')throw fail('缺少已认证 ACP 宿主。',503);
 const tickets=new Map();const stop=t=>{t.controller.abort();tickets.delete(t.ticket);};
 const purge=()=>{for(const t of tickets.values())if(t.expires<now())stop(t);};
 function assertSelection(t){
  t.controller.signal.throwIfAborted();t.account.signal.throwIfAborted();
  const c=readSelected(t.selectionScope??t.scope,t.presetId);checkPreset(c,t.modelId,t.effort,source);
  if(c.revision!==t.revision)throw fail('生成期间所选连接或资料修订已变化。');
 }
 async function handle(req,res){
  const route=String(req.url||'');if(!route.startsWith(base))return false;
  try{
   if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!=='127.0.0.1:'+req.socket.localPort||
     ['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)||!secure(req.headers['x-frost-native-backend'],grant.token))throw fail('无法确认本机后台调用方。',403);
   purge();
   if(route===base+'health'&&req.method==='GET'){json(res,200,{app:name,appIdentity:name,protocol:1,runId:grant.runId,synthetic});return true;}
   if(req.method!=='POST'||!['admit','stream','release'].includes(route.slice(base.length)))throw fail('未知后台操作。',404);
   if(req.headers['x-frost-native-run']!==grant.runId)throw fail('启动代次不匹配。',409);
   const op=route.slice(base.length),b=await bodyOf(req,op==='stream'?20*1024*1024:6144);
   if(op==='admit'){
    if(!exact(b,['scope','modelId','effort','presetId','selectionScope'])||b.presetId!==undefined&&!okId(b.presetId))throw fail('非法后台准入参数。',400);
    const scope=webScope(b.scope),selectionScope=b.selectionScope===undefined?undefined:webScope(b.selectionScope);if(selectionScope&&(scope.actorId!=='drawing-writer'||selectionScope.actorId==='drawing-writer'))throw fail('写词和聊天资料范围未分离。',403);const effort=b.effort||'auto',pres=readSelected(selectionScope??scope,b.presetId);checkPreset(pres,b.modelId,effort,source);
    const svc=await getService();if(!svc?.runNativeTurn||!svc.quota?.captureAccount)throw fail('本机没有通过核验的 ACP 引擎或合成对端。',503);
    const account=await svc.quota.captureAccount();
    if(!account?.signal||account.generation==null)throw fail('AGY 未提供可固定的当前账号，未调用。',503);account.signal.throwIfAborted();
    if(tickets.size>=32)throw fail('后台并发准入已满。',429);
    const ticket=randomBytes(32).toString('hex');
    tickets.set(ticket,{ticket,scope,selectionScope,modelId:b.modelId,effort,presetId:b.presetId,revision:pres.revision,outputLimit:pres.output,account,svc,expires:now()+60_000,used:false,controller:new AbortController()});
    json(res,200,{ticket,generation:account.generation,runId:grant.runId});return true;
   }
   if(!b||typeof b.ticket!=='string'||!/^[a-f0-9]{64}$/.test(b.ticket))throw fail('无效后台会话。',403);
   const t=tickets.get(b.ticket);
   if(op==='release'){
    if(!exact(b,['ticket']))throw fail('非法释放请求。',400);
    if(t)stop(t);json(res,200,{released:true});return true;
   }
   if(!t||t.used||!exact(b,['ticket','scope','modelId','effort','requestId','messages','currentMessageIndex','toolTicket','webSearch'])||!isDeepStrictEqual(webScope(b.scope),t.scope)||
     b.modelId!==t.modelId||(b.effort||'auto')!==t.effort||!text(b.requestId,256)||!Array.isArray(b.messages)||b.messages.length>20000||
     !Number.isInteger(b.currentMessageIndex)||b.messages[b.currentMessageIndex]?.role!=='user')throw fail('请求与原准入不一致或已消费。',409);
   t.used=true;t.expires=now()+10*60_000;assertSelection(t);
   const signal=AbortSignal.any([t.controller.signal,t.account.signal,AbortSignal.timeout(10*60_000)]);
   const abort=()=>{if(!res.writableFinished)t.controller.abort();};res.once('close',abort);
   const frame=e=>{signal.throwIfAborted();if(res.writableLength>256*1024)throw fail('后台输出消费滞后。',503);res.write(JSON.stringify(e)+'\n');};
   try{
    res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.flushHeaders();
    const s=t.scope,kind=webKind(s),keys=nativeAgyKeys(s,kind);let total=0;let toolPort;
    if(b.toolTicket!==undefined){if(s.actorId==='drawing-writer'||!secure(b.toolTicket,b.toolTicket)||typeof resolveToolPort!=='function'||source==='agy'&&synthetic)throw fail('当前模型没有已验证工具合同。',422);toolPort=resolveToolPort(b.toolTicket,s,b.requestId);if(!toolPort)throw fail('本轮工具端口未授权。',403);toolPort.assertScope(s);}
    if(b.webSearch===true&&!toolPort)throw fail('本轮未授权公开检索。',403);
    const result=await t.svc.runNativeTurn({turnScope:s,nativeFormat:'frost-native-v1',currentMessageIndex:b.currentMessageIndex,messages:b.messages,
     scope:keys.diskScope,sessionKey:keys.sessionKey,modelId:t.modelId,effort:t.effort,channel:'web',kind,
     requestId:b.requestId,webSearch:b.webSearch===true,allowOwner:false,outputLimit:t.outputLimit,...(toolPort?{toolPort}:{}),signal,onChunk(delta){if(typeof delta!=='string'||!delta)return;total+=delta.length;if(total>2_000_000)throw fail('后台回复过大。',413);frame({type:'delta',delta});}});
    assertSelection(t);if(result?.stopReason!=='end_turn'||!text(result.text,2_000_000)||!toolPort&&result.artifacts?.length)throw fail('模型没有返回当前范围的完整回执。',502);
    const artifacts=toolPort?toolPort.finalize([{type:'text',text:result.text},...(result.artifacts||[])]).filter(x=>x.type!=='text'):[];
    frame({type:'done',text:result.text,...(artifacts.length?{artifacts}:{}),...(result.usage&&{usage:result.usage})});res.end();
   }finally{res.off('close',abort);stop(t);}
  }catch(err){
   const status=Number.isInteger(err?.statusCode)&&[400,401,403,404,409,413,415,422,429,499,502,503].includes(err.statusCode)?err.statusCode:503;
   // No paths, credentials, remote payloads or unrelated account details.
   const message=status===429?'AGY 额度或并发不足，未改模型。':status===403?'后台身份或会话无效。':status===409?'账号、模型、会话或启动代次已变化。':'本机 ACP 未提供已核验的完整结果。';
   if(!res.destroyed&&!res.writableEnded){if(!res.headersSent)json(res,status,{ok:false,status,error:message});else res.end(JSON.stringify({type:'error',status,error:message})+'\n');}
  }
  return true;
 }
 return {handle,close(){for(const t of [...tickets.values()])stop(t);}};
}

export function createNativeAcpLink({grant,port,synthetic,fetcher=fetch,source='agy'}={}){
 const base=channelBase(source),id=source==='work'?'work-native':'agy-native';if(!base)throw fail('未知模型后台。',503);controls(grant);if(!Number.isInteger(port)||port<1||port>65535||typeof synthetic!=='boolean')throw fail('本机 ACP 服务端口未核验。',503);
 const origin='http://127.0.0.1:'+port,leases=new Map();
 async function send(op,data,signal){const res=await fetcher(origin+(op==='health'?rootBase:base)+op,{method:data?'POST':'GET',redirect:'error',cache:'no-store',signal,
  headers:{'X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId,...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});
  if(!res.ok){await res.body?.cancel();throw fail('本机 ACP 返回 '+res.status+'，未改用其他供应商。',res.status);}return res;}
 async function verify(signal){const h=await (await send('health',null,signal)).json();if(h.app!==name||h.runId!==grant.runId||h.protocol!==1||h.synthetic!==synthetic)throw fail('ACP 不是同一安装启动的桥接服务。',409);}
 const toolCapability=source==='work'||!synthetic;
 const descriptor=Object.freeze({id,apiMajor:1,capabilities:['text','vision',...(toolCapability?['tavern-tools-v1']:[])]});
 const provider=Object.freeze({id,supportsImages:true,describe:()=>descriptor,
  async admit(a){
   const lease=leases.get(a.accountRef),scope=webScope(a.scope);
   if(!lease||!isDeepStrictEqual(scope,lease.scope)||a.modelId!==lease.modelId)throw fail('网页会话未获本机 ACP 授权。',403);
   lease.assertCurrent();await verify(a.signal);
   const effort=a.effort||'auto',receipt=await (await send('admit',{scope,modelId:a.modelId,effort,...(lease.presetId?{presetId:lease.presetId}:{}),...(lease.selectionScope?{selectionScope:lease.selectionScope}:{})},a.signal)).json();
   if(!secure(receipt.ticket,receipt.ticket)||receipt.runId!==grant.runId||receipt.generation==null)throw fail('本轮 ACP 准入回执无效。');
   lease.ticket=receipt.ticket;
   const check=()=>{a.signal?.throwIfAborted();if(!leases.has(a.accountRef))throw fail('网页会话已释放。');lease.assertCurrent();};
   return {identity:{providerId:id,generation:receipt.generation},assertCurrent:check,
    async *generate(turn){
     if(!isDeepStrictEqual(webScope(turn.scope),scope)||turn.modelId!==a.modelId||(turn.effort||'auto')!==effort||turn.accountRef!==a.accountRef)throw fail('生成范围与已核验账户不符。');
     const toolPort=turn.metadata?.toolPort;if((turn.webSearch||toolPort)&&(!toolCapability||!secure(toolPort?.backendTicket,toolPort?.backendTicket)))throw fail('此模型通道没有已核准的本轮工具。',422);
     const signal=turn.signal;check();
     const res=await send('stream',{ticket:receipt.ticket,scope,modelId:a.modelId,effort,requestId:turn.requestId,messages:turn.messages,currentMessageIndex:turn.currentMessageIndex,...(toolPort?{toolTicket:toolPort.backendTicket,webSearch:turn.webSearch===true}:{})},signal);
     if(!res.headers.get('content-type')?.includes('application/x-ndjson'))throw fail('ACP 后台返回了非流式回执。',502);
     const decoder=new TextDecoder('utf-8',{fatal:true});let pending='',terminal=null;
     for await(const chunk of res.body){
      pending+=decoder.decode(chunk,{stream:true});if(pending.length>2_050_000)throw fail('ACP 帧超过上限。',502);
      let i;while((i=pending.indexOf('\n'))>=0){const row=pending.slice(0,i);pending=pending.slice(i+1);if(!row)continue;check();const o=JSON.parse(row);
       if(terminal||o.type==='error')throw fail('ACP 未完整完成本次请求。',o.status||502);
       if(o.type==='delta'&&typeof o.delta==='string'){yield {type:'delta',delta:o.delta};continue;}
       if(o.type==='done'&&text(o.text,2_000_000)){terminal=o;continue;}throw fail('ACP 后台帧无效。',502);
      }
     }
     pending+=decoder.decode();if(pending||!terminal)throw fail('ACP 连接中断；未保存不完整回复。',502);check();yield terminal;
    }};
  },
  async *generate(turn){const a=await provider.admit(turn);yield* a.generate(turn);}
 });
 return {get:key=>key===id?provider:null,allocate({scope,source,modelId,presetId,selectionScope,assertCurrent=()=>{}}){
  if((source==='agy'?'agy-native':source==='work'?'work-native':null)!==id||!text(modelId,256)||presetId!==undefined&&!okId(presetId)||leases.size>=32)throw fail('未批准这次模型请求或并发已满。');
  const ref=randomBytes(32).toString('hex'),l={scope:webScope(scope),modelId,presetId,...(selectionScope!==undefined?{selectionScope:webScope(selectionScope)}:{}),assertCurrent};if(l.selectionScope&&(l.scope.actorId!=='drawing-writer'||l.selectionScope.actorId==='drawing-writer'))throw fail('写词模型选择范围无效。',403);assertCurrent();leases.set(ref,l);
  return {providerId:id,accountRef:ref,release(){leases.delete(ref);if(l.ticket)void send('release',{ticket:l.ticket},AbortSignal.timeout(2000)).then(r=>r.body?.cancel()).catch(()=>{});}};
 }};
}
export function withNativeAcpLink(http,acp,work=null){return {get:k=>k==='agy-native'?acp?.get(k):k==='work-native'?work?.get(k):http?.get(k),allocate(a){const h=a.source==='agy'?acp:a.source==='work'?work:http;if(!h)throw fail('此安装没有本轮供应商的已核验宿主。',503);return h.allocate(a);}};}

