// Native Web ↔ canonical Bridge: fixed one-run authenticated media port, not a generic proxy.
import {createHash,timingSafeEqual} from 'node:crypto';
import {qualificationBudget,qualificationUsed} from '../config/local-media-qualification.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {requireManagedEngine,managedEngineStatus} from '../config/managed-execution.mjs';
import {resolveTavernPaths} from '../config/paths.mjs';
import {DRAWING_ENGINES,drawingParameters} from '../drawing/workflow.mjs';
import {fixtureTile,silentFixture} from '../native-workspace/tools.mjs';
import {createNativeLoraCatalog} from '../drawing/native-lora-catalog.mjs';
import {createNativeComparisonPort} from './native-media-comparison.mjs';
import {validNativeDrawingOwner,sameNativeDrawingOwner} from '../drawing/drafts.mjs';
import {saveDrawingImage} from '../drawing/save.mjs';
import {createNativeLoraManagementLink} from './native-lora-management-link.mjs';

const BASE='/_native-backend/v1/media/',health='/_native-backend/v1/health',MAX=32*1024**2;
const sha=b=>createHash('sha256').update(b).digest('hex'),hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fail=(status,message)=>Object.assign(Error(message),{status,statusCode:status,code:'native-media-link'});
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const active=s=>['queued','running','cancelling'].includes(s);
const eq=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
function grantCheck(g){if(!hex(g?.token)||typeof g?.runId!=='string'||!/^[a-zA-Z0-9_.-]{1,128}$/.test(g.runId))throw fail(503,'缺少本机媒体后台专用授权。');}
function exact(v,keys){return v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(x=>keys.includes(x));}
async function body(req){
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding'])throw fail(415,'只接受 JSON 请求。');
  const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>128*1024)throw fail(413,'媒体参数过大。');chunks.push(c);}
  try{return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{throw fail(400,'媒体参数不是 JSON。');}
}
function recipe(k,r){
  if(k==='image'){
    if(!exact(r,['engine','width','height','steps','cfg','seed','prompt','negativePrompt','loras','sampler','scheduler','hiresFix','hiresScale','hiresDenoise','hiresSteps','model','encoder','vae','device'])||!Object.hasOwn(DRAWING_ENGINES,r.engine)||!Number.isSafeInteger(r.seed))throw fail(400,'媒体引擎或参数无效。');
    return drawingParameters(r);
  }
  if(k!=='voice'||!exact(r,['mode','speed','text'])||!['preview','quality'].includes(r.mode)||typeof r.text!=='string'||!r.text.trim()||r.text.length>3000||r.text.includes('\0')||
    typeof r.speed!=='number'||!Number.isFinite(r.speed)||r.speed<.5||r.speed>2)throw fail(400,'语音请求参数无效。');
  return {mode:r.mode,speed:r.speed,text:r.text};
}
const verify=(p,isFile)=>{const st=fs.lstatSync(p,{bigint:true});if(st.isSymbolicLink()||path.relative(p,fs.realpathSync.native(p))!==''||(!isFile&&!st.isDirectory())||
      (isFile&&(!st.isFile()||st.nlink!==1n||st.size>BigInt(MAX))))throw fail(409,'语音原件目录或大小不符合资料合同。');return st;};
function mediaDirectory(source,kind,approvedPaths){
  let d=path.resolve(source);verify(d,false);const parts=['user',kind==='image'?'images':'files'];
  if(approvedPaths.desktopTopology==='native-no-st'||approvedPaths.managedProfile==='synthetic'){
    const storage=path.resolve(approvedPaths.storageRoot),logical=path.join(d,...parts),segment=parts[1]==='images'?'Images':'Audio';
    if(path.relative(d,approvedPaths.webDataDir)!=='')throw fail(409,'素材回执资料根不匹配。');
    verify(path.dirname(logical),false);const mapped=path.join(storage,'Library',segment,'Web');
    if(!fs.lstatSync(logical).isSymbolicLink()||path.relative(mapped,fs.realpathSync.native(logical))!=='')throw fail(409,'素材目录不是用户原位的 S0 资料联接。');
    d=storage;verify(d,false);for(const p of ['Library',segment,'Web']){d=path.join(d,p);verify(d,false);}
  }else for(const p of parts){d=path.join(d,p);verify(d,false);}
  return d;
}
function readOrdinaryMedia(source,url,approvedPaths){
  if(typeof url!=='string'||!/^\/user\/(?:files\/agent-[a-f0-9-]{36}\.wav|images\/drawing-[a-f0-9-]{36}\.png)$/i.test(url))throw fail(409,'回执不属于本机 Web 工具资料。');
  const parts=url.slice(1).split('/'),d=mediaDirectory(source,parts[1]==='images'?'image':'voice',approvedPaths);
  const f=path.join(d,parts.at(-1)),s=verify(f,true),fd=fs.openSync(f,'r');
  try{const b=fs.readFileSync(fd),after=fs.fstatSync(fd,{bigint:true}),end=verify(f,true);
    const ver=x=>[x.dev,x.ino,x.size,x.mtimeNs,x.ctimeNs].join(':');
    if(ver(s)!==ver(after)||ver(s)!==ver(end)||BigInt(b.length)!==s.size)throw fail(409,'语音原件正在变化。');return b;
  }finally{fs.closeSync(fd);}
}
function media(b,k){b=Buffer.from(b);const type=k==='image'?'image/png':'audio/wav';
  if(!b.length||b.length>MAX||k==='image'&&!b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))||k==='voice'&&(b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE'))throw fail(409,'成品字节或格式未通过核验。');
  return {type,bytes:b.length,sha256:sha(b),base64:b.toString('base64')};
}
function reply(res,status,b){if(!res.destroyed){res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(b));}}
export function createNativeMediaBackplane({grant,synthetic,root,getDrawing,getComparison,addMedia,getAgent,taskHub,getResourceManager,source,lifetimeSignal,env=process.env,fixtureComparisonFailure,qualification=null}={}){
  grantCheck(grant);if(typeof synthetic!=='boolean'||!taskHub||typeof getDrawing!=='function'||typeof getAgent!=='function')throw fail(503,'媒体后台缺少受管资源服务。');
  if(qualification&&!synthetic)throw fail(403,'本机实测资格只能属于合成隔离资料。');const fixtureProfile=synthetic;synthetic=fixtureProfile&&!qualification;
  const jobs=new Map();
  const loras=()=>createNativeLoraCatalog({paths:resolveTavernPaths({root,env}),synthetic:fixtureProfile});
  const engine=k=>k==='image'?'comfyui':'voice';
  const admit=k=>{if(synthetic)return;if(!requireManagedEngine(engine(k),{root,env}))throw fail(503,'媒体引擎没有托管许可。');};
  const paths=()=>resolveTavernPaths({root,env}),verifyMedia=()=>{const p=paths();if(p.desktopTopology==='native-no-st'||synthetic)mediaDirectory(source,'image',p);};
  const comparison=createNativeComparisonPort({synthetic,getComparison,getDrawing,catalog:loras,admit:()=>admit('image'),verifyMedia,readSaved:url=>readOrdinaryMedia(source,url,paths()),mediaReceipt:media,fixtureTile,taskHub,lifetimeSignal,fixtureFailure:synthetic?fixtureComparisonFailure:null,
    saveFixture:synthetic&&typeof addMedia==='function'?j=>saveDrawingImage({root,source,id:j.id,png:j.buffer,origin:{name:'隔离合成对照'},recipe:j.recipe,addMedia,resolvedPaths:paths()}):null});
  function status(job){
    if(job.hubId && job.kind==='voice'){
      const t=taskHub.tasks.get(job.hubId);if(t&&active(job.status)){job.phase=t.phase||job.phase;if(t.status==='cancelling')job.status='cancelling';}
    }
    if(job.drawingId&&job.status!=='discarded'){const r=getDrawing().status(job.drawingId);job.status=r.status;job.phase=r.status==='failed'?'绘图引擎返回失败，未替换模型。':String(r.phase||r.status).slice(0,120);job.saved=r.result?.saved===true;job.hasDraft=!!r.result&&!job.saved;if(job.saved)job.url=r.result.mediaUrl;}
    const unsaved=job.kind==='image'&&job.status==='done'&&!job.saved&&(synthetic?Buffer.isBuffer(job.buffer):job.hasDraft===true);
    return {requestId:job.id,kind:job.kind,status:job.status,phase:job.phase,saved:job.saved===true,synthetic,canConfirm:unsaved&&!synthetic&&!job.finalizing,canDiscard:unsaved&&!job.finalizing,canCancel:active(job.status)};
  }
  function found(id,k){if(!uuid(id))throw fail(400,'媒体任务编号无效。');const j=jobs.get(id);if(!j||(k&&k!==j.kind))throw fail(404,'本轮桥接没有此媒体任务，不会自动重跑。');return j;}
  async function generateAsync(job,task){
    try{
      const signal=job.controller.signal;
      if(synthetic){
        await wait(1400,undefined,{signal});signal.throwIfAborted();job.buffer=job.kind==='image'?fixtureTile(job.spec.seed):silentFixture();
        job.status='done';job.phase='隔离合成夹具（没有实际模型调用）';job.saved=false;
      }else{
        const a=getAgent();if(!a?.executeSingleStep)throw fail(503,'现有语音 Agent 未就绪。');
        const v=await a.executeSingleStep({step:'speech',args:job.spec,context:{channel:'web',config:{voiceMode:job.spec.mode,voiceSpeed:job.spec.speed}},task,signal,stepKey:job.id});
        if(!v?.artifact||v.artifact.type!=='audio')throw fail(502,'语音没有完整原件回执。');
        job.url=v.artifact.url;job.duration=v.duration;job.status='done';job.saved=true;job.phase='语音已按原工作台保存到素材库。';
      }
      taskHub.update(task.id,{status:'done',phase:job.phase});
    }catch(e){
      const cancelled=job.controller.signal.aborted&&e.resourceUnconfirmed!==true;
      job.status=cancelled?'cancelled':'failed';job.phase=e.resourceUnconfirmed?'未确认引擎已停；资源管理进入核对。':cancelled?'已取消，无已完成媒体。':'引擎失败，没有替换或降级模型。';taskHub.update(task.id,{status:job.status,phase:job.phase});
    }finally{taskHub.onCancel(task.id,null);}
  }
  function start(b){
    if(!exact(b,['requestId','kind','recipe','mode','ownerBinding'])||!uuid(b.requestId)||b.mode!==(synthetic?'fixture':'generate'))throw fail(403,'资料环境与媒体执行方式不一致。');
    const ownedImage=!synthetic&&b.kind==='image';if(ownedImage?(!validNativeDrawingOwner(b.ownerBinding)||b.ownerBinding.requestId!==b.requestId):b.ownerBinding!==undefined)throw fail(403,'绘图所属持久回执未核验。');
    let input=b.recipe;
    if(b.kind==='image'&&b.recipe?.loras!==undefined){
      if(!Array.isArray(b.recipe.loras))throw fail(400,'LoRA 必须是明确选择的列表。');
      if(b.recipe.loras.length)input={...b.recipe,loras:loras().select(b.recipe.engine,b.recipe.loras)};
    }
    const spec=recipe(b.kind,input),key=sha(JSON.stringify([b.kind,b.mode,spec]));
    const old=jobs.get(b.requestId);if(old){if(old.key!==key||ownedImage&&!sameNativeDrawingOwner(old.ownerBinding,b.ownerBinding))throw fail(409,'同一任务不能更换参数或所属回执。');return status(old);}
    admit(b.kind);if(qualification)qualificationBudget(root,qualification,b.kind,b.requestId,spec).consume();if(jobs.size>=5000)throw fail(429,'媒体后台已达到本轮队列上限，请重启已空闲的应用。');
    if(!synthetic){const approvedPaths=resolveTavernPaths({root,env});if(approvedPaths.desktopTopology==='native-no-st')mediaDirectory(source,b.kind,approvedPaths);}
    const j={id:b.requestId,kind:b.kind,spec,key,created:Date.now(),status:'queued',phase:'等待已批准的本机引擎',controller:new AbortController()};
    if(!synthetic&&j.kind==='image'){
      const d=getDrawing();if(typeof d?.startNative!=='function')throw fail(503,'原绘图持久所属服务未初始化。');
      const begun=d.startNative(input,b.ownerBinding);if(begun.id!==j.id)throw fail(502,'原绘图任务编号没有绑定当前所有者。');j.drawingId=begun.id;j.ownerBinding=structuredClone(b.ownerBinding);
      jobs.set(j.id,j);
    }else{
      const task=taskHub.create({kind:j.kind==='image'?'image':'audio',label:j.kind==='image'?'隔离绘图':'语音工具',scope:'native/default-user/tools',phase:'准备中',channel:'web',cancellable:true});
      j.hubId=task.id;jobs.set(j.id,j);taskHub.onCancel(task.id,()=>j.controller.abort());j.status='running';
      if(lifetimeSignal?.aborted)j.controller.abort();
      setImmediate(()=>void generateAsync(j,task));
    }
    return status(j);
  }
  async function op(name,b){
    if(lifetimeSignal?.aborted)throw fail(503,'媒体后台正在关闭。');
    if(name.startsWith('comparison-')){if(qualification)throw fail(403,'一次媒体实测不允许批量绘图。');return comparison(name,b);}
    if(name==='loras'){
      if(!exact(b,[]))throw fail(400,'LoRA 目录仅接受本账号的查询。');
      return loras().list();
    }
    if(name==='state'){
      if(!exact(b,[]))throw fail(400,'未知媒体状态参数。');
      const values=Object.fromEntries(['image','voice'].map(k=>[k,synthetic?{state:'fixture'}:qualification&&qualificationUsed(root,qualification,k)?{state:'qualification-consumed'}:managedEngineStatus(engine(k),{root,env,verifyClosure:false})]));
      const x=getResourceManager?.()?.snapshot?.(),owner=taskHub.owner;
      return {synthetic,...(qualification?{qualificationOnly:true}:{}),values,resources:{activeEngine:x?.activeEngine||null,reconciling:x?.reconciling===true,busy:!!owner,queue:taskHub.queue.length}};
    }
    if(name==='start')return start(b);
    if(name==='resume'){
      if(synthetic||!exact(b,['ownerBinding'])||!validNativeDrawingOwner(b.ownerBinding))throw fail(403,'只接受经过核验的持久本机绘图所属回执。');
      const binding=b.ownerBinding,id=binding.requestId,prior=jobs.get(id);if(prior){if(!sameNativeDrawingOwner(prior.ownerBinding,binding))throw fail(403,'本轮绘图所属不匹配。');return status(prior);}
      const d=getDrawing();if(typeof d?.recoverNative!=='function')throw fail(503,'原绘图持久恢复服务未就绪。');let recovered;
      try{recovered=d.recoverNative(binding);}catch{throw fail(409,'没有已独立核对的原绘图所属原件；原件保留，不重跑。');}
      if(recovered?.id!==id||!['done','discarded'].includes(recovered.status))throw fail(409,'原绘图持久回执未确认。');
      const j={id,kind:'image',spec:recovered.recipe||null,ownerBinding:structuredClone(binding),status:recovered.status,phase:'从已验证的原位绘图回执恢复。',saved:recovered.saved===true,drawingId:recovered.status==='done'?id:null};jobs.set(id,j);return status(j);
    }
    if(!exact(b,name==='discard'?['requestId','confirmed']:['requestId'])||name==='discard'&&b.confirmed!==true)throw fail(400,'需要明确确认的本机媒体任务参数。');
    const j=found(b.requestId);
    if(name==='status')return status(j);
    if(name==='cancel'){
      const v=status(j);if(!v.canCancel)return v;
      if(j.drawingId)await getDrawing().cancel(j.drawingId);else{taskHub.cancel(j.hubId);j.controller.abort();j.status='cancelling';}
      return status(j);
    }
    if(name==='confirm'){
      const v=status(j);if(v.saved)return v;
      if(!v.canConfirm)throw fail(409,'没有待确认的真实绘图。');
      j.finalizing='confirm';
      try{const approvedPaths=resolveTavernPaths({root,env});if(approvedPaths.desktopTopology==='native-no-st')mediaDirectory(source,'image',approvedPaths);
       const r=await getDrawing().save(j.drawingId);if(r.result?.saved!==true)throw fail(502,'原绘图未确认保存。');
      }finally{j.finalizing=null;}return status(j);
    }
    if(name==='discard'){
      const v=status(j);if(j.kind==='image'&&j.status==='discarded')return v;
      if(!v.canDiscard||j.finalizing)throw fail(409,'只能明确舍弃本轮已完成、未保存的绘图草稿。');j.finalizing='discard';
      try{if(!synthetic){if(!j.drawingId||typeof getDrawing().discard!=='function')throw fail(503,'原绘图草稿回收服务不可用。');const r=await getDrawing().discard(j.drawingId);if(r?.ok!==true)throw fail(502,'原绘图没有舍弃回执。');}else j.buffer=null;
       j.status='discarded';j.phase='已明确舍弃未保存绘图草稿。';j.hasDraft=false;j.saved=false;
      }finally{j.finalizing=null;}return status(j);
    }
    if(name==='result'){
      const v=status(j);if(v.status!=='done')throw fail(409,'后台尚无完整结果。');
      const b=synthetic?j.buffer:j.drawingId&&!j.saved?await getDrawing().draft(j.drawingId):readOrdinaryMedia(source,j.url,resolveTavernPaths({root,env}));
      return {task:v,media:media(b,j.kind),inference:!synthetic,externalRequest:false,recipe:j.spec};
    }
    throw fail(404,'未知媒体操作。');
  }
  return {async handle(req,res){
    const p=String(req.url||'');if(!p.startsWith(BASE))return false;
    try{
      if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!=='127.0.0.1:'+req.socket.localPort||
        ['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)||!eq(req.headers['x-frost-native-backend'],grant.token)||req.headers['x-frost-native-run']!==grant.runId)throw fail(403,'无法确认本机后台与此窗口的启动代次。');
      if(req.method!=='POST'||!['state','start','resume','status','cancel','confirm','discard','result','loras','comparison-plan','comparison-start','comparison-latest','comparison-status','comparison-cancel','comparison-retry','comparison-result','comparison-save'].includes(p.slice(BASE.length)))throw fail(404,'未知媒体接口。');
      const data=await op(p.slice(BASE.length),await body(req));reply(res,200,{runId:grant.runId,data});
    }catch(e){const code=Number.isInteger(e.statusCode)?e.statusCode:Number.isInteger(e.status)?e.status:503;reply(res,code,{error:code===503?'媒体或其批准运行时未就绪。':String(e.message||'媒体操作失败。').slice(0,200)});}
    return true;
  }};
}
export function createNativeMediaLink({grant,port,synthetic,fetcher=fetch}={}){
  grantCheck(grant);if(!Number.isInteger(port)||port<1024||port>65535||typeof synthetic!=='boolean')throw fail(503,'媒体后台端口或账户未核验。');
  const url='http://127.0.0.1:'+port,headers={'X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId};
  async function request(operation,b={},signal=AbortSignal.timeout(operation==='result'||operation==='comparison-result'?45_000:operation==='comparison-cancel'?120_000:15_000)){
    const h=await fetcher(url+health,{headers,signal,redirect:'error',cache:'no-store'});
    if(!h.ok)throw fail(503,'未确认本机受管媒体后台。');
    const identity=await h.json();if(identity.appIdentity!=='frost-native-bridge'||identity.protocol!==1||identity.runId!==grant.runId||identity.synthetic!==synthetic)throw fail(409,'本机桥接不是本次窗口拥有的后台。');
    const r=await fetcher(url+BASE+operation,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(b),signal,redirect:'error',cache:'no-store'});
    if(!r.ok){let msg='媒体后台拒绝或尚未确认此操作，不会调用其他引擎。';if(operation.startsWith('comparison-'))try{const chunks=[];let total=0;for await(const x of r.body){total+=x.length;if(total>8192)throw Error('bounded');chunks.push(x);}const j=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(typeof j.error==='string'&&j.error.length<=200)msg=j.error;}catch{}else await r.body?.cancel();throw fail(r.status,msg);}
    const chunks=[];let n=0;for await(const chunk of r.body){n+=chunk.length;if(n>(operation==='result'||operation==='comparison-result'?MAX*2:3*1024**2))throw fail(413,'媒体回执过大。');chunks.push(chunk);}
    const reply=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(reply.runId!==grant.runId)throw fail(409,'媒体启动代次不一致。');return reply.data;
  }
  return Object.freeze({state:()=>request('state'),loras:()=>request('loras'),loraManagement:createNativeLoraManagementLink({grant,port,synthetic,fetcher}),start:(b,signal)=>request('start',b,signal),resume:ownerBinding=>request('resume',{ownerBinding}),status:id=>request('status',{requestId:id}),cancel:id=>request('cancel',{requestId:id}),result:id=>request('result',{requestId:id}),confirm:id=>request('confirm',{requestId:id}),discard:id=>request('discard',{requestId:id,confirmed:true}),comparison:(op,b)=>{if(!['comparison-plan','comparison-start','comparison-latest','comparison-status','comparison-cancel','comparison-retry','comparison-result','comparison-save'].includes(op))throw fail(400,'未知绘图对照操作。');return request(op,b);}});
}

