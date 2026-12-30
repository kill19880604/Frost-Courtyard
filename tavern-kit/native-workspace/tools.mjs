// Native authenticated default-user tool desk. CPU preparation uses the actual legacy-compatible
// workflow compiler. A fixture is explicit, local and never counts as model inference.
import {qualificationDrawingCatalog} from '../config/local-media-qualification.mjs';
import fs from 'node:fs';import path from 'node:path';
import {createHash,randomUUID,randomBytes} from 'node:crypto';import {deflateSync} from 'node:zlib';import {setTimeout as wait} from 'node:timers/promises';
import {TaskHub} from '../tasks/hub.mjs';
import {validNativeDrawingOwner,sameNativeDrawingOwner} from '../drawing/drafts.mjs';
import {DRAWING_ENGINES,ALLOWED_SAMPLERS,ALLOWED_SCHEDULERS,drawingParameters,drawingWorkflow} from '../drawing/workflow.mjs';
import {withSessionLock} from '../core/session-repository.mjs';
import {readNativeSelection} from './native-settings.mjs';
import {resolveNativeToolPreset} from './preset-drawing.mjs';
import {DRAWING_MOTIFS} from '../../extensions/courtyard-workspace/drawing-motifs.js';
import {createDrawingWriterJobs} from './drawing-writer-jobs.mjs';
import {createNativeDrawingReview,nativeDrawingReviewRoutes} from './native-drawing-review.mjs';
import {createNativeDrawingDiscussion,nativeDrawingDiscussionRoutes} from './native-drawing-discussion.mjs';
import {createNativeLoraSelection,normalizeNativeLoras} from './native-lora-selection.mjs';
import {createNativeK2,nativeK2Routes} from './native-k2.mjs';
import {nativeLoraManagementFields} from '../adapters/native-lora-management-link.mjs';
import {nativeDrawingReferenceFields} from '../adapters/native-drawing-reference-link.mjs';
import {nativeDrawingArchiveRoutes,createNativeDrawingArchive} from './native-drawing-archive.mjs';
import {nativeDrawingModelCatalogRoutes,readNativeDrawingModelCatalog} from './native-drawing-model-catalog.mjs';
import {nativeImageDefaults,legacyDrawingState,normalizeDrawingPreferences,drawingPreferencesForRecipe,safeDrawingAssetName} from '../../extensions/courtyard-workspace/drawing-preferences.js';
import {CHAT_IMAGES} from '../../extensions/courtyard-workspace/media-profiles.js';
export const nativeToolRoutes=Object.freeze({...nativeDrawingReferenceFields,...nativeDrawingReviewRoutes,...nativeDrawingDiscussionRoutes,...nativeK2Routes,...nativeLoraManagementFields,...nativeDrawingArchiveRoutes,...nativeDrawingModelCatalogRoutes,'tools-state':['offset','presetScope'],'tools-draft':['kind','recipe','revision','preferences'],'tools-run':['kind','recipe','mode','requestId'],'tools-cancel':['requestId'],'tools-result':['requestId'],'tools-confirm':['requestId'],'tools-discard':['requestId','confirmed'],'tools-writer-start':['requestId','engine','description','referenceImages','expected','loras','motif','k2Selection','archiveSelection','frame','repair','discussionSelection'],'tools-loras':[],'tools-writer-status':['requestId'],'tools-writer-cancel':['requestId'],'tools-comparison-plan':['baseRecipe','variants'],'tools-comparison-start':['requestId','mode','baseRecipe','variants'],'tools-comparison-latest':[],'tools-comparison-status':['requestId'],'tools-comparison-cancel':['requestId'],'tools-comparison-retry':['requestId','slotIndex'],'tools-comparison-result':['requestId','slotIndex'],'tools-comparison-save':['requestId','slotIndex']});
const bad=(status,message)=>{throw Object.assign(Error(message),{status,code:'native-tools'});},sha=b=>createHash('sha256').update(b).digest('hex');
const uid=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
const str=(v,n)=>typeof v==='string'&&v.length<=n&&!v.includes('\0'),kindOf=k=>{if(!['image','voice'].includes(k))bad(400,'未知工具。');return k;};
function same(a,b){return path.relative(path.resolve(a),path.resolve(b))==='';}
function place(paths){
  if(paths?.managed!==true||!path.isAbsolute(paths.storageRoot||'')||!same(paths.webDataDir,path.join(paths.storageRoot,'Data','Settings','Web','default-user'))||
    !(paths.managedProfile==='synthetic'||paths.managedProfile==='production'&&paths.desktopTopology==='native-no-st'))bad(403,'工具资料必须属于本次受管原生窗口。');
  const root=path.resolve(paths.storageRoot),account=path.resolve(paths.webDataDir),base=path.join(account,'frost-tools-v1');
  function check(dir,mk=false){
    let cur=root;const pieces=path.relative(root,dir).split(path.sep).filter(Boolean);
    if(pieces.includes('..')||!same(fs.realpathSync.native(root),root))bad(403,'工具资料根不匹配。');
    for(const piece of pieces){cur=path.join(cur,piece);let st=fs.lstatSync(cur,{throwIfNoEntry:false});
      if(!st&&mk&&same(cur,base)){try{fs.mkdirSync(cur);}catch(e){if(e.code!=='EEXIST')throw e;}st=fs.lstatSync(cur);}
      if(!st)return false;
      if(!st.isDirectory()||st.isSymbolicLink()||!same(fs.realpathSync.native(cur),cur))bad(403,'工具资料位置不是当前账号的实际目录。');
    }
    return true;
  }
  function ready(mk=false){const marker=path.join(root,'.frost-b-synthetic'),m=fs.lstatSync(marker,{throwIfNoEntry:false});
    if(paths.managedProfile==='synthetic'){
      if(!m?.isFile()||m.isSymbolicLink()||m.nlink!==1||m.size!==20||!same(fs.realpathSync.native(marker),marker)||fs.readFileSync(marker,'utf8')!=='FROST_SYNTHETIC_B_V2')bad(403,'合成工具没有独立资料标记。');
    }else if(m)bad(403,'真实工具不能使用合成资料。');
    if(!check(account))bad(409,'账号资料未初始化。');return check(base,mk);
  }
  function read(leaf){if(!ready())return null;
    const p=path.join(base,leaf),s=fs.lstatSync(p,{bigint:true,throwIfNoEntry:false});if(!s)return null;
    if(!s.isFile()||s.nlink!==1n||s.size>1024n*1024n||s.isSymbolicLink()||!same(fs.realpathSync.native(p),p))bad(409,'工具记录不是可安全读取的文件。');
    const fd=fs.openSync(p,'r');let bytes;try{bytes=fs.readFileSync(fd);const a=fs.fstatSync(fd,{bigint:true});if(a.ino!==s.ino||a.size!==s.size||a.mtimeNs!==s.mtimeNs||a.ctimeNs!==s.ctimeNs||a.nlink!==1n)bad(409,'工具记录发生变化，请刷新。');}finally{fs.closeSync(fd);}
    let v;try{v=JSON.parse(bytes);}catch{bad(422,'已有工具记录无法解析，原文件未改动。');}
    if(v?.schema!==1||v.account!=='default-user')bad(422,'工具记录不属于已认证账号。');
    return {v,revision:sha(bytes)};
  }
  function write(leaf,v){const p=path.join(base,leaf),tmp=path.join(base,randomUUID()+'.partial');read(leaf);
    const bytes=Buffer.from(JSON.stringify({...v,schema:1,account:'default-user'}));if(bytes.length>1024**2)bad(413,'工具记录超过容量。');
    const fd=fs.openSync(tmp,'wx');try{try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,p);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
    return sha(bytes);
  }
  function locked(leaf,fn){ready(true);return withSessionLock(path.join(base,leaf),fn);}
  const jobs=(prefix='job-')=>ready()?fs.readdirSync(base,{withFileTypes:true}).filter(e=>e.isFile()&&e.name.startsWith(prefix)&&uid(e.name.slice(prefix.length,-5))&&e.name.endsWith('.json')).map(e=>({name:e.name,time:fs.lstatSync(path.join(base,e.name)).mtimeMs})).sort((a,b)=>b.time-a.time||a.name.localeCompare(b.name)).map(e=>e.name):[];
  return {read,write,locked,jobs};
}
const defaults=kind=>kind==='image'?nativeImageDefaults():{mode:'preview',speed:1,text:''};
function recipe(kind,v,complete){
  kindOf(kind);if(!v||typeof v!=='object'||Array.isArray(v))bad(400,'参数必须是对象。');
  const legal=kind==='image'?['engine','width','height','prompt','negativePrompt','seed','steps','cfg','loras','sampler','scheduler','hiresFix','hiresScale','hiresDenoise','hiresSteps','model','encoder','vae','device']:['mode','speed','text'];
  if(Object.keys(v).some(k=>!legal.includes(k)))bad(400,'参数中存在未认可的字段。');
  const r={...defaults(kind),...v};
  if(kind==='voice'){
    if(!['preview','quality'].includes(r.mode)||!Number.isFinite(r.speed)||r.speed<.5||r.speed>2||!str(r.text,3000)||complete&&!r.text.trim())bad(400,'请选择快速/高质量、0.5–2 倍语速，并填写最多 3000 字文本。');
  }else{
    if(!Object.hasOwn(DRAWING_ENGINES,r.engine)||!str(r.prompt,24000)||complete&&!r.prompt.trim()||r.negativePrompt!==undefined&&!str(r.negativePrompt,4000)||!Number.isSafeInteger(r.seed)||r.seed<0)bad(400,'模型、提示词或种子无效。');
    if(r.sampler!==undefined&&!ALLOWED_SAMPLERS.includes(r.sampler)||r.scheduler!==undefined&&!ALLOWED_SCHEDULERS.includes(r.scheduler)||r.hiresFix!==undefined&&typeof r.hiresFix!=='boolean'||r.device!==undefined&&!['cpu','default'].includes(r.device)||['model','encoder','vae'].some(k=>r[k]!==undefined&&!safeDrawingAssetName(r[k])))bad(400,'绘图高级参数或固定资产无效。');
    for(const field of ['width','height','steps','cfg','hiresScale','hiresDenoise','hiresSteps'])if(r[field]!==undefined&&(typeof r[field]!=='number'||!Number.isFinite(r[field])))bad(400,'绘图数值无效。');
    if(r.loras!==undefined)r.loras=normalizeNativeLoras(r.loras);
    try{drawingParameters({...r,prompt:r.prompt.trim()?r.prompt:'draft validation'});}catch(e){bad(422,e.message);}
  }
  return r;
}
export function fixtureTile(seed,width=64,height=32){
  const raw=Buffer.alloc(height*(width*3+1));for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=y*(width*3+1)+1+x*3;raw[i]=(seed+x*3)&255;raw[i+1]=(y*6+(seed>>>8))&255;raw[i+2]=125+(x+y)%90;
  }
  const chunk=(type,buf)=>{const tag=Buffer.from(type),c=Buffer.alloc(buf.length+12);c.writeUInt32BE(buf.length);tag.copy(c,4);buf.copy(c,8);let crc=-1;
    for(const v of Buffer.concat([tag,buf])){crc^=v;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}c.writeUInt32BE((~crc)>>>0,8+buf.length);return c;};
  const ih=Buffer.alloc(13);ih.writeUInt32BE(width);ih.writeUInt32BE(height,4);ih[8]=8;ih[9]=2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ih),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
export function silentFixture(){const b=Buffer.alloc(44+4000);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(4000,40);return b;}
export function createNativeTools({paths,settingsFile,historyFile,mediaLink=null,drawingWriter=null,drawingReferenceLink=null}){
  let state;
  function core(){
    if(state)return state;
    const store=place(paths),hub=new TaskHub(),active=new Map(),finalizing=new Set(),fixtureProfile=paths.managedProfile==='synthetic',qualification=paths.localMediaQualification,synthetic=fixtureProfile&&!qualification,runId=randomUUID();
    function legacyDrawing(){
      const expected=path.resolve(paths.webDataDir,'settings.json'),f=settingsFile?.()||expected;
      if(!same(f,expected))bad(403,'旧绘图偏好必须属于当前原位账号。');
      const st=fs.lstatSync(f,{throwIfNoEntry:false,bigint:true});if(!st)return legacyDrawingState({});
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>16n*1024n*1024n||!same(fs.realpathSync.native(f),expected))bad(403,'旧绘图偏好不能从该资料位置读取。');
      const stamp=x=>[x.dev,x.ino,x.size,x.mtimeNs,x.ctimeNs].join(':'),before=stamp(st),fd=fs.openSync(f,'r');let raw;
      try{if(stamp(fs.fstatSync(fd,{bigint:true}))!==before)bad(409,'原设置正在改变，请重新打开。');raw=fs.readFileSync(fd);if(BigInt(raw.length)!==st.size||stamp(fs.fstatSync(fd,{bigint:true}))!==before||stamp(fs.lstatSync(f,{bigint:true}))!==before)bad(409,'原设置正在改变，请重新打开。');}finally{fs.closeSync(fd);}
      let settings;try{settings=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{bad(422,'原位绘图偏好无法完整读取，未修改原件。');}
      return legacyDrawingState(settings);
    }
    let modelCatalog,lastCatalog=0;const drawingCatalog=(refresh=false)=>{if(refresh||!modelCatalog||Date.now()-lastCatalog>5000){modelCatalog=qualification?qualificationDrawingCatalog(qualification):readNativeDrawingModelCatalog(paths);lastCatalog=Date.now();}return modelCatalog;};
    const label=k=>k==='image'?'绘图':'语音',readDraft=k=>{const d=store.read('draft-'+k+'.json');if(k!=='image')return {revision:d?.revision||'missing',recipe:d?.v.recipe??defaults(k)};
      if(d)return {revision:d.revision,recipe:d.v.recipe,preferences:drawingPreferencesForRecipe(normalizeDrawingPreferences(d.v.preferences),d.v.recipe),origin:'native-draft'};
      return {revision:'missing',...legacyDrawing()};};
    const readJob=id=>{if(!uid(id))bad(400,'任务编号无效。');const d=store.read('job-'+id+'.json');if(!d||d.v.id!==id||!['image','voice'].includes(d.v.kind))bad(404,'本账号没有此任务。');return d.v;};
    function view(v){const {id,kind,mode,status,phase,created,finished,recipe:spec,summary}=v;
      const own=active.has(id),open=['running','queued','cancelling'].includes(status);const remoteOwned=v.remote&&v.runId===runId&&!!mediaLink,localFixture=!v.remote&&synthetic&&mode==='fixture'&&!!v.result?.media,canDiscard=kind==='image'&&status==='done'&&!v.saved&&v.disposition!=='save-pending'&&(remoteOwned&&v.canDiscard===true||localFixture);
      return {id,kind,mode,status:open&&!own?'not-owned':status,phase:open&&!own?'旧进程没有完成回执；未自动重跑。':phase,created,finished,model:spec.engine||spec.mode,...(kind==='image'&&Number.isSafeInteger(spec.seed)?{seed:spec.seed}:{}),cancellable:own&&open,result:status==='done'&&v.disposition!=='discard-pending',summary,canConfirm:kind==='image'&&status==='done'&&remoteOwned&&v.canConfirm===true&&!v.saved&&v.disposition!=='discard-pending',canDiscard,saved:v.saved===true,discardPending:v.disposition==='discard-pending'};}
    function saveDraft(b){const k=kindOf(b.kind),s=recipe(k,b.recipe,false),leaf='draft-'+k+'.json';
      if(b.revision!=='missing'&&!/^[a-f0-9]{64}$/.test(b.revision||''))bad(400,'需要草稿版本。');
      if(k!=='image'&&b.preferences!==undefined)bad(400,'绘图偏好不能写入语音草稿。');
      const authored=k==='image'&&b.preferences!==undefined?normalizeDrawingPreferences(b.preferences,{strict:true}):null;
      return store.locked(leaf,()=>{const d=readDraft(k);if(d.revision!==b.revision)bad(409,'另一个窗口已更新草稿，没有覆盖。');const fallback=k==='image'?normalizeDrawingPreferences(d.preferences):null;if(fallback)delete fallback.randomSeed;const preferences=k==='image'?drawingPreferencesForRecipe(authored||fallback,s):null;
       const revision=store.write(leaf,{kind:k,recipe:s,...(preferences?{preferences}:{})});return {recipe:s,revision,...(preferences?{preferences,origin:'native-draft'}:{})};});}
    function selection(presetScope){try{const f=settingsFile?.();if(!f)return null;const st=fs.lstatSync(f);if(!st.isFile()||st.size>16*1024**2||st.isSymbolicLink()||st.nlink!==1)return null;
        const bytes=fs.readFileSync(f),settings=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')),p=presetScope===undefined?null:resolveNativeToolPreset({dataRoot:paths.webDataDir,storageRoot:paths.storageRoot,historyFile,settings},presetScope),c=p?.selection??readNativeSelection(settings);return {model:c.modelId||'',modelId:c.modelId||'',source:c.source||'',effort:c.effort||'',settingsRevision:sha(bytes),...(p?{presetScope:p.presetScope,presetRevision:p.roleRevision,presetConfig:p.config,provenance:p.provenance}:{})};}catch(e){if(presetScope!==undefined)throw e;return null;}}
    const loraSelection=createNativeLoraSelection(mediaLink);
    const k2=createNativeK2({storageRoot:paths.storageRoot,k2Dir:paths.k2Dir});
    let archive;const drawingArchive=()=>archive??=createNativeDrawingArchive({storageRoot:paths.storageRoot,charactersFile:paths.charactersFile});
    const reviewer=createNativeDrawingReview({k2,archive:drawingArchive,loraSelection}),discussion=createNativeDrawingDiscussion({selection,writerAccessor:drawingWriter,synthetic:fixtureProfile,confirmLoras:loraSelection.confirm});
    const writerJobs=createDrawingWriterJobs({store,selection,writerAccessor:drawingWriter,synthetic:fixtureProfile,confirmLoras:loraSelection.confirm,reviewer,discussion});
    function update(job,patch){
      const leaf='job-'+job.id+'.json';return store.locked(leaf,()=>{const v=readJob(job.id);if(v.runId!==runId||['done','failed','cancelled','discarded'].includes(v.status))return v;
        const out={...v,...patch};store.write(leaf,out);return out;});
    }
    async function execute(job,ctl,task){
      try{
        await wait(job.mode==='fixture'?1400:0,undefined,{signal:ctl.signal});
        ctl.signal.throwIfAborted();
        update(job,{status:'running',phase:'正在编译原工作流或语音请求'});hub.update(task.id,{status:'running',phase:'正在编译原工作流或语音请求'});
        let payload,media,summary;
        if(job.kind==='image'){const params=drawingParameters(job.executionLoras?{...job.recipe,loras:job.executionLoras}:job.recipe),graph=drawingWorkflow(params);payload={format:'comfyui-prompt',workflow:graph,model:params.model,engine:params.engine,seed:params.seed,width:params.width,height:params.height,steps:params.steps};summary=Object.keys(graph).length+' 个原生工作流节点 · '+params.width+'×'+params.height;}
        else{payload={format:'gpt-sovits-request',request:{mode:job.recipe.mode,speed:job.recipe.speed,text:job.recipe.text},speaker:'保留本机已应用音色（本次没有读取参考音）'};summary='已生成可核对的 GPT-SoVITS 请求参数';}
        if(job.mode==='fixture'){const buf=job.kind==='image'?fixtureTile(job.recipe.seed):silentFixture();media={type:job.kind==='image'?'image/png':'audio/wav',bytes:buf.length,sha256:sha(buf),base64:buf.toString('base64')};
          summary=job.kind==='image'?'64×32 合成测试色卡（非模型生成）':'0.125 秒静音 PCM（非语音合成）';}
        ctl.signal.throwIfAborted();const result={payload,media:media||null,inference:false,externalRequest:false,modelFallback:false,sha256:sha(JSON.stringify(payload))};
        update(job,{status:'done',phase:summary,summary,finished:Date.now(),result});hub.update(task.id,{status:'done',phase:summary});
      }catch(e){const cancelled=ctl.signal.aborted;const summary=cancelled?'已取消，未执行模型或产生结果。':'准备失败，未执行引擎。';
        try{update(job,{status:cancelled?'cancelled':'failed',phase:summary,finished:Date.now()});}finally{hub.update(task.id,{status:cancelled?'cancelled':'failed',phase:summary});}
      }finally{active.delete(job.id);hub.onCancel(task.id,null);}
    }
    async function syncRemote(job){
      if(!job.remote||!mediaLink)return job;
      if(job.runId!==runId){
        if(job.kind!=='image'||job.mode!=='generate'||synthetic||job.status==='discarded'||!validNativeDrawingOwner(job.ownerBinding)||job.ownerBinding.requestId!==job.id||typeof mediaLink.resume!=='function')return job;
        let x;try{x=await mediaLink.resume(job.ownerBinding);}catch{return job;}
        if(x.requestId!==job.id||x.kind!=='image'||x.synthetic!==false||!['done','discarded'].includes(x.status))return job;
        const leaf='job-'+job.id+'.json';return store.locked(leaf,()=>{const row=readJob(job.id);if(row.runId===runId)return row;if(!sameNativeDrawingOwner(row.ownerBinding,job.ownerBinding)||row.status==='discarded')return row;
          if(x.status==='discarded'){if(row.saved)bad(409,'已保存结果与舍弃回执不一致。');const v={...row,runId,status:'discarded',phase:'已核对原工作台舍弃回执。',result:null,saved:false,canConfirm:false,canDiscard:false,disposition:'discarded'};store.write(leaf,v);return v;}
          const v={...row,runId,status:'done',phase:x.phase,canConfirm:x.canConfirm===true,canDiscard:x.canDiscard===true,saved:x.saved===true,...(x.saved?{disposition:'saved'}:{})};store.write(leaf,v);return v;});
      }
      if(!['queued','running','cancelling'].includes(job.status))return job;
      const x=await mediaLink.status(job.id);
      if(x.requestId!==job.id||x.kind!==job.kind||x.synthetic!==synthetic||!['queued','running','cancelling','done','failed','cancelled'].includes(x.status))bad(502,'本机媒体后台回执不匹配。');
      const r=update(job,{status:x.status,phase:x.phase,canConfirm:x.canConfirm===true,canDiscard:x.canDiscard===true,saved:x.saved===true,...(!['queued','running','cancelling'].includes(x.status)?{finished:Date.now()}: {})});
      if(!['queued','running','cancelling'].includes(r.status))active.delete(job.id);
      return r;
    }
    async function startRemote(k,s,b){
      const leaf='job-'+b.requestId+'.json',sig=sha(JSON.stringify([k,b.mode,s]));
      const old=store.read(leaf);
      if(old){if(old.v.signature!==sig)bad(409,'相同请求编号已用于其他参数。');try{return view(await syncRemote(old.v));}catch{return view(old.v);}}
      const availability=await mediaLink.state();
      if(availability.synthetic!==synthetic||availability.values[k]?.state!==(synthetic?'fixture':'enabled'))bad(503,'所选真实引擎未取得独立批准，未启动或替换模型。');
      if(availability.resources?.reconciling)bad(409,'上一引擎的状态尚需核对，未开始新任务。');
      const job={id:b.requestId,runId,account:'default-user',kind:k,mode:b.mode,status:'queued',phase:'等待原版媒体服务回执',created:Date.now(),signature:sig,recipe:s,remote:true,...(!synthetic&&k==='image'?{ownerBinding:{schema:1,requestId:b.requestId,proof:randomBytes(32).toString('hex')}}:{})};
      const admitted=store.locked(leaf,()=>{const seen=store.read(leaf);if(seen){if(seen.v.signature!==sig)bad(409,'相同任务号更换了参数。');return false;}store.write(leaf,job);return true;});
      if(!admitted)return view(readJob(job.id));
      active.set(job.id,{remote:true});
      try{
        const r=await mediaLink.start({requestId:job.id,kind:k,recipe:s,mode:b.mode,...(job.ownerBinding?{ownerBinding:job.ownerBinding}:{})});
        if(r.requestId!==job.id||r.kind!==k||r.synthetic!==synthetic)bad(502,'媒体受理回执不匹配。');
        return view(await syncRemote(job));
      }catch(e){
        // The request may have reached the owned engine before a reply was lost. Keep
        // this durable identity and don't submit another model request.
        update(job,{phase:'本机后台受理状态未确认；请刷新或取消，未自动重试。'});throw e;
      }
    }
    async function start(b){const k=kindOf(b.kind),s=recipe(k,b.recipe,true);const executionLoras=k==='image'&&s.loras?.length?await loraSelection.forEngine(s.engine,s.loras):undefined;if(!uid(b.requestId))bad(400,'需要一次性任务标识。');
      if(!['prepare','fixture','generate'].includes(b.mode))bad(400,'任务种类无效。');
      if(b.mode==='fixture'&&!synthetic)bad(403,'合成夹具不能运行于正式账号。');
      if(b.mode==='generate'&&synthetic)bad(403,'合成窗口不得调用真实媒体。');
      if(mediaLink&&b.mode!=='prepare')return startRemote(k,s,b);
      if(b.mode==='generate')bad(503,'该原生宿主没有经过独立验收的共享 GPU/模型通道；没有调用旧端口、云端或替代模型。');
      const leaf='job-'+b.requestId+'.json',sig=sha(JSON.stringify([k,b.mode,s]));
      return store.locked(leaf,()=>{const seen=store.read(leaf);if(seen){if(seen.v.signature!==sig)bad(409,'相同请求编号已用于其他参数。');return view(seen.v);}
        const ctrl=new AbortController(),task=hub.create({kind:k,label:label(k),scope:'native/default-user',channel:'web',cancellable:true,phase:'等待本地任务处理',model:{source:b.mode,modelId:s.engine||'GPT-SoVITS v5'}});
        const job={id:b.requestId,taskId:task.id,runId,account:'default-user',kind:k,mode:b.mode,status:'queued',phase:'本地任务已入队',created:Date.now(),signature:sig,recipe:s,...(executionLoras?{executionLoras}:{})};
        try{store.write(leaf,job);}catch(e){hub.update(task.id,{status:'failed'});throw e;}
        active.set(job.id,{ctl:ctrl,taskId:task.id});hub.onCancel(task.id,()=>ctrl.abort());
        setImmediate(()=>void execute(job,ctrl,task).catch(()=>{}));return view(job);
      });
    }
    state=async(name,b,signal)=>{if(Object.hasOwn(nativeDrawingReferenceFields,name)){if(!drawingReferenceLink)bad(503,'当前窗口没有已确认的公开参考图后台。');return drawingReferenceLink(name.slice('tools-reference-'.length),Object.fromEntries(nativeDrawingReferenceFields[name].filter(k=>Object.hasOwn(b,k)).map(k=>[k,b[k]])),signal);}if(Object.hasOwn(nativeDrawingReviewRoutes,name))return reviewer.dispatch(name,b);if(Object.hasOwn(nativeDrawingDiscussionRoutes,name))return discussion.dispatch(name,b);if(Object.hasOwn(nativeDrawingArchiveRoutes,name))return drawingArchive().handle(name,Object.fromEntries(nativeDrawingArchiveRoutes[name].filter(k=>Object.hasOwn(b,k)).map(k=>[k,b[k]])));if(Object.hasOwn(nativeK2Routes,name)){const extra=name==='tools-k2-assemble'?drawingArchive().resolve(b.archiveSelection,b.description).archiveCharacters:[];return k2.dispatch(name,b,extra);}if(Object.hasOwn(nativeLoraManagementFields,name)){if(!mediaLink?.loraManagement)bad(503,'原 LoRA 管理后台未就绪。');return mediaLink.loraManagement(name.slice('tools-lora-manage-'.length),Object.fromEntries(nativeLoraManagementFields[name].filter(k=>Object.hasOwn(b,k)).map(k=>[k,b[k]])));}if(name.startsWith('tools-comparison-')){if(!mediaLink?.comparison)bad(503,'原绘图对照后台未就绪。');const args=Object.fromEntries(nativeToolRoutes[name].filter(k=>Object.hasOwn(b,k)).map(k=>[k,b[k]]));return mediaLink.comparison(name.slice('tools-'.length),args);}switch(name){
      case 'tools-state':{const jobList=store.jobs(),offset=b.offset??0;if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)bad(400,'任务分页无效。');
        const recent=await Promise.all(jobList.slice(offset,offset+40).map(async n=>{const j=readJob(n.slice(4,-5));try{return view(await syncRemote(j));}catch{return view(j);}}));
        const bridge=mediaLink?await mediaLink.state().catch(()=>null):null,verified=bridge?.synthetic===synthetic;
        const capabilities={image:!synthetic&&verified&&bridge.values.image?.state==='enabled',voice:!synthetic&&verified&&bridge.values.voice?.state==='enabled'};
        const available=capabilities.image||capabilities.voice;
        return {synthetic,...(qualification?{qualificationOnly:true}:{}),comparisonOptions:{samplers:ALLOWED_SAMPLERS,schedulers:ALLOWED_SCHEDULERS},imageRecipeAliases:Object.fromEntries(Object.entries(CHAT_IMAGES).flatMap(([k,v])=>[[k,v.engine],[v.file,v.engine]])),imageModels:Object.entries(DRAWING_ENGINES).map(([id,s])=>({id,label:s.label,weight:s.model,steps:s.steps,cfg:s.cfg})),drawingAssetCatalog:drawingCatalog(),voiceModes:[{id:'preview',label:'快速'},{id:'quality',label:'高质量'}],drawingMotifs:DRAWING_MOTIFS.map(x=>({id:x.id,label:x.label})),writer:selection(b.presetScope),writing:writerJobs.availability(b.presetScope),loras:await loraSelection.catalog(),drafts:{image:readDraft('image'),voice:readDraft('voice')},recent,total:jobList.length,resources:{active:active.size,capabilities,backendOwned:verified===true,gpu:verified&&bridge.resources.busy?'共享 TaskHub 的 GPU 正忙':verified&&bridge.resources.reconciling?'共享资源待核对':'没有活动 GPU 租约',live:available,reason:available?'调用经同一宿主批准的原引擎；真实生成仅由明确操作触发。':'模型名保留；没有已验证的真实模型执行通道，不会改走其他服务。'}};}
      case 'tools-loras':return loraSelection.catalog(true);
      case 'tools-drawing-model-catalog':return drawingCatalog(true);
      case 'tools-writer-start':return writerJobs.start(b);
      case 'tools-writer-status':return writerJobs.status(b.requestId);
      case 'tools-writer-cancel':return writerJobs.cancel(b.requestId);
      case 'tools-draft':return saveDraft(b);
      case 'tools-run':return start(b);
      case 'tools-cancel':{const job=readJob(b.requestId),a=active.get(job.id);if(!a)return {cancelled:false,task:view(job)};
        if(a.remote){const x=await mediaLink.cancel(job.id);const j=await syncRemote(job);return {cancelled:x.status==='cancelling'||x.status==='cancelled',task:view(j)};}
        hub.cancel(a.taskId);a.ctl.abort();const next=update(job,{status:'cancelling',phase:'等待本地任务取消回执'});return {cancelled:true,task:view(next)};}
      case 'tools-result':{const j=await syncRemote(readJob(b.requestId));if(j.status!=='done'||j.disposition==='discard-pending')bad(409,'任务没有已确认可查看的结果。');
        if(j.remote){if(!mediaLink||j.runId!==runId)bad(409,'本轮桥接已关闭。已保存媒体请前往素材库；旧草稿原件没有删除。');const r=await mediaLink.result(j.id);
          if(r.task?.requestId!==j.id||r.task?.kind!==j.kind||r.inference===synthetic)bad(502,'媒体结果不是本账号这次任务的回执。');
          const payload={format:j.kind==='image'?'comfyui-result':'gpt-sovits-result',recipe:r.recipe,receipt:{saved:r.task.saved,canConfirm:r.task.canConfirm,canDiscard:r.task.canDiscard}};
          return {task:{...view(j),saved:r.task.saved,canConfirm:r.task.canConfirm&&j.disposition!=='discard-pending'&&j.disposition!=='saved',canDiscard:r.task.canDiscard&&j.disposition!=='save-pending'},result:{payload,sha256:sha(JSON.stringify(payload)),media:r.media,inference:r.inference,externalRequest:false,modelFallback:false}};}
        if(!j.result)bad(409,'任务没有已完成结果。');return {task:view(j),result:j.result};}
      case 'tools-confirm':{const j=await syncRemote(readJob(b.requestId)),leaf='job-'+j.id+'.json';if(!j.remote||j.runId!==runId||!mediaLink||j.kind!=='image'||j.status!=='done'||j.disposition==='discard-pending')bad(409,'没有可确认的真实绘图。');if(j.saved)return view(j);
        if(finalizing.has(j.id)||j.canConfirm!==true)bad(409,'此结果正在处理或不能保存。');finalizing.add(j.id);
        try{store.locked(leaf,()=>{const row=readJob(j.id);if(row.status!=='done'||row.saved||row.disposition==='discard-pending')bad(409,'绘图状态已改变。');store.write(leaf,{...row,disposition:'save-pending'});});
          const r=await mediaLink.confirm(j.id);if(r.requestId!==j.id||r.saved!==true)bad(502,'绘图没有保存回执。');
          return store.locked(leaf,()=>{const row=readJob(j.id),v={...row,saved:true,canConfirm:false,canDiscard:false,disposition:'saved',phase:'原工作台已确认保存到素材库。'};store.write(leaf,v);return view(v);});
        }finally{finalizing.delete(j.id);}}
      case 'tools-discard':{
        if(!b||b.confirmed!==true||Object.keys(b).some(k=>!['requestId','confirmed'].includes(k)))bad(400,'请明确确认舍弃尚未保存的绘图草稿。');
        const j=await syncRemote(readJob(b.requestId)),leaf='job-'+j.id+'.json';if(j.kind==='image'&&j.status==='discarded')return view(j);
        if(!view(j).canDiscard||finalizing.has(j.id))bad(409,'只允许舍弃当前账号已完成、未保存的绘图草稿。');finalizing.add(j.id);
        try{const tombstone=row=>{const v={...row,status:'discarded',phase:'已明确舍弃未保存的绘图草稿。',summary:'未保存绘图已舍弃',saved:false,canConfirm:false,canDiscard:false,disposition:'discarded',discardedAt:Date.now(),result:null};store.write(leaf,v);return view(v);};
          if(!j.remote)return store.locked(leaf,()=>{const row=readJob(j.id);if(!view(row).canDiscard||row.saved)bad(409,'草稿状态已改变。');return tombstone(row);});
          if(typeof mediaLink?.discard!=='function')bad(503,'原绘图草稿回收后台未就绪。');
          store.locked(leaf,()=>{const row=readJob(j.id);if(!view(row).canDiscard||row.saved)bad(409,'草稿状态已改变。');store.write(leaf,{...row,disposition:'discard-pending'});});
          const r=await mediaLink.discard(j.id);if(r.requestId!==j.id||r.kind!=='image'||r.status!=='discarded'||r.saved!==false||r.synthetic!==synthetic)bad(502,'未核对原绘图的舍弃回执；请保持现有任务编号核对。');
          return store.locked(leaf,()=>{const row=readJob(j.id);if(row.saved||row.disposition!=='discard-pending')bad(409,'草稿状态已变，未覆盖其他确认。');return tombstone(row);});
        }finally{finalizing.delete(j.id);}
      }
      default:bad(404,'工具路由不存在。');
    }};
    return state;
  }
  return (name,b,signal)=>core()(name,b,signal);
}

