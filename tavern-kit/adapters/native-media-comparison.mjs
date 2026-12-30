// Narrow native Web adapter over the original canonical 2-4 slot drawing comparison.
// Production uses the one existing Bridge drawingComparison instance, not a second model runner.
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {DRAWING_ENGINES,ALLOWED_SAMPLERS,ALLOWED_SCHEDULERS} from '../drawing/workflow.mjs';
import {buildComparisonPlan,createDrawingComparisonService} from '../drawing/comparison.mjs';
const bad=(status,message)=>Object.assign(Error(message),{status,statusCode:status,code:'native-comparison'});
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k)),uid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const n=x=>typeof x==='number'&&Number.isFinite(x), bounded=(v,max)=>typeof v==='string'&&v.length<=max&&!v.includes('\0'), sha=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const fields=['engine','steps','cfg','sampler','scheduler','loras','hiresFix'],baseKeys=['width','height','prompt','negativePrompt','seed','hiresScale','hiresDenoise','hiresSteps','model','encoder','vae','device',...fields];
function options(v,keys){
 if(!exact(v,keys)||v.engine!==undefined&&!Object.hasOwn(DRAWING_ENGINES,v.engine)||v.steps!==undefined&&(!Number.isInteger(v.steps)||v.steps<4||v.steps>60)||v.cfg!==undefined&&(!n(v.cfg)||v.cfg<1||v.cfg>9)||v.sampler!==undefined&&!ALLOWED_SAMPLERS.includes(v.sampler)||v.scheduler!==undefined&&!ALLOWED_SCHEDULERS.includes(v.scheduler)||v.hiresFix!==undefined&&typeof v.hiresFix!=='boolean'||v.loras!==undefined&&(!Array.isArray(v.loras)||v.loras.length>3||v.loras.some(l=>!exact(l,['name','strength','trigger'])||!bounded(l.name,180)||!n(l.strength)||l.strength<0||l.strength>2||l.trigger!==undefined&&!bounded(l.trigger,200))))throw bad(400,'对照方案含未知模型、参数或 LoRA 选择。');
 return v;
}
function prepare(b,catalog){
 if(!exact(b,['baseRecipe','variants','requestId','mode'])||!Array.isArray(b.variants)||b.variants.length<2||b.variants.length>4)throw bad(400,'请选择 2–4 个明确的对照方案。');
 const base=options(b.baseRecipe,baseKeys);
 if(!Object.hasOwn(DRAWING_ENGINES,base.engine)||!Number.isSafeInteger(base.seed)||base.seed<0||!bounded(base.prompt,24000)||!base.prompt.trim()||base.negativePrompt!==undefined&&!bounded(base.negativePrompt,4000)||!Number.isInteger(base.width)||!Number.isInteger(base.height)||['hiresScale','hiresDenoise','hiresSteps'].some(k=>base[k]!==undefined&&!n(base[k])))throw bad(400,'比较基准缺少固定模型、尺寸、提示词或数字种子。');
 if(base.device!==undefined&&!['cpu','default'].includes(base.device)||['model','encoder','vae'].some(k=>base[k]!==undefined&&(!bounded(base[k],180)||!base[k]||base[k].split(/[\\\\/]/).some(p=>!p||p==='.'||p==='..'||/[:\\x00-\\x1f]|[. ]$/.test(p)))))throw bad(400,'基准固定资产无效。');
 const rawVariants=b.variants.map(v=>{if(!exact(v,['label','overrides'])||!bounded(v.label,60)||!v.label.trim())throw bad(400,'对照方案名称无效。');return {label:v.label,overrides:{...options(v.overrides,fields)}};});
 const tracks=rawVariants.map(v=>{const engine=v.overrides.engine||base.engine,choice=v.overrides.loras??base.loras??[];
  return {...v,overrides:{...v.overrides,loras:choice.length?catalog().select(engine,choice):[]}};});
 // Validate original canonical LoRA names against every actual engine before any workflow is admitted.
 const checkedBase={...base,loras:base.loras?.length?catalog().select(base.engine,base.loras):[]};
 const input={baseRecipe:checkedBase,variants:tracks};
 let plan;try{plan=buildComparisonPlan(input);}catch(e){throw bad(422,e.message);}
 return {input,plan,raw:{baseRecipe:base,variants:rawVariants}};
}
function planView(plan){return {taskCount:plan.taskCount,seed:plan.seed,width:plan.width,height:plan.height,crossArchitecture:plan.crossArchitecture,seedNote:plan.seedNote,
 slots:plan.slots.map(s=>({index:s.index,label:s.label,diffs:s.diffs,inapplicable:s.inapplicable,assets:s.assets,recipe:s.recipe}))};}
function statusView(e,requestId,synthetic){return {requestId,synthetic,status:e.status,seed:e.seed,taskCount:e.taskCount,crossArchitecture:e.crossArchitecture,seedNote:e.seedNote,activeIndex:e.activeIndex,
 slots:e.slots.map(s=>({index:s.index,label:s.label,diffs:s.diffs,inapplicable:s.inapplicable,assets:s.assets,recipe:s.recipe,status:s.status,phase:String(s.phase||'').slice(0,120),error:s.status==='failed'?'该方案生成未完成，可在队列空闲后单独重试。':'',width:s.width,height:s.height,elapsedMs:s.elapsedMs,saved:s.saved===true}))};}
export function createNativeComparisonPort({synthetic,getComparison,getDrawing,catalog,admit,verifyMedia,readSaved,mediaReceipt,fixtureTile,saveFixture,taskHub,lifetimeSignal,fixtureFailure}={}){
 const requests=new Map();let syntheticComparison,fixtureDrawing;
 function makeFixture(){
  if(fixtureDrawing)return fixtureDrawing;
  const jobs=new Map();
  fixtureDrawing={
   start(recipe){const id=randomUUID(),ctl=new AbortController(),task=taskHub.create({kind:'image',label:'隔离合成对照',scope:'native/default-user/comparison',channel:'web',cancellable:true}),j={id,recipe,ctl,status:'running',phase:'隔离合成色卡（不调用模型）',taskId:task.id};jobs.set(id,j);taskHub.onCancel(task.id,()=>ctl.abort());
    j.running=(async()=>{try{await wait(650,undefined,{signal:ctl.signal});ctl.signal.throwIfAborted();if(fixtureFailure?.(recipe))throw Error('synthetic generation failure');
      const w=recipe.hiresFix?Math.round(recipe.width*recipe.hiresScale):recipe.width,h=recipe.hiresFix?Math.round(recipe.height*recipe.hiresScale):recipe.height;
      j.buffer=fixtureTile((recipe.seed+Math.trunc(recipe.cfg*100)+recipe.steps*17+Object.keys(DRAWING_ENGINES).indexOf(recipe.engine)*257)>>>0,w,h);j.result={width:w,height:h,saved:false};j.status='done';j.phase='隔离合成色卡完成';
     }catch{j.status=ctl.signal.aborted?'cancelled':'failed';j.phase=j.status==='cancelled'?'隔离任务已取消':'隔离任务失败';j.error=j.phase;}
     finally{taskHub.update(task.id,{status:j.status,phase:j.phase});taskHub.onCancel(task.id,null);}})();return j;},
   waitFor:id=>jobs.get(id)?.running,status:id=>jobs.get(id),async cancel(id){jobs.get(id)?.ctl.abort();await jobs.get(id)?.running;},
   async draft(id){const j=jobs.get(id);if(j?.status!=='done')throw bad(409,'该格没有完整成品。');return j.buffer;},
   async save(id){const j=jobs.get(id);if(j?.status!=='done')throw bad(409,'该格没有完整成品。');if(!j.result.saved){if(!saveFixture)throw bad(503,'合成原件保存服务未就绪。');j.result=await saveFixture(j);}return j;}
  };
  lifetimeSignal?.addEventListener('abort',()=>{for(const j of jobs.values())if(j.status==='running')j.ctl.abort();},{once:true});
  return fixtureDrawing;
 }
 const service=()=>synthetic?(syntheticComparison??=createDrawingComparisonService({drawing:makeFixture()})):getComparison?.();
 const available=()=>{const s=service();if(!s?.start||!s.status)throw bad(503,'原版绘图对照服务未就绪。');return s;};
 function current(id){if(!uid(id))throw bad(400,'对照任务编号无效。');const d=requests.get(id);if(!d)throw bad(404,'本轮窗口没有这次对照，不会自动重跑。');return d;}
 function result(d){return statusView(available().status(d.id),d.requestId,synthetic);}
 function checkEngine(){if(lifetimeSignal?.aborted)throw bad(503,'本机媒体后台正在关闭。');admit();verifyMedia();}
 const ownedRunning=except=>[...requests.values()].some(x=>x!==except&&result(x).status==='running');
 return async(op,b={})=>{
  if(lifetimeSignal?.aborted)throw bad(503,'媒体后台正在关闭。');
  if(op==='comparison-plan'){if(!exact(b,['baseRecipe','variants']))throw bad(400,'预览仅接受绘图配方。');return planView(prepare(b,catalog).plan);}
  if(op==='comparison-latest'){if(!exact(b,[]))throw bad(400,'未知对照参数。');const d=[...requests.values()].at(-1);return d?result(d):null;}
  if(op==='comparison-start'){
   if(!uid(b.requestId)||b.mode!==(synthetic?'fixture':'generate'))throw bad(403,'对照执行方式与此窗口资料环境不符。');
   const {input,raw}=prepare(b,catalog),sig=sha(raw),prior=requests.get(b.requestId);
   if(prior){if(prior.sig!==sig)throw bad(409,'同一任务编号不能换参数。');return result(prior);}
   if(requests.size>=10){const old=[...requests.values()].find(x=>result(x).status!=='running');if(!old)throw bad(429,'对照任务已达到本轮上限。');requests.delete(old.requestId);}
   checkEngine();let e;try{e=available().start(input);}catch(err){throw bad(409,err.message);}
   const d={id:e.id,requestId:b.requestId,sig,raw};requests.set(d.requestId,d);return result(d);
  }
  if(!exact(b,['requestId','slotIndex']))throw bad(400,'未知对照操作参数。');
  const d=current(b.requestId),s=available(),e=s.status(d.id);
  if(op==='comparison-status'||op==='comparison-cancel'){if(b.slotIndex!==undefined)throw bad(400,'该操作不接受格子编号。');if(op==='comparison-cancel')await s.cancel(d.id);return result(d);}
  if(!Number.isInteger(b.slotIndex)||b.slotIndex<0||b.slotIndex>=e.slots.length)throw bad(400,'无此对照格。');
  const slot=e.slots[b.slotIndex];
  if(op==='comparison-retry'){if(ownedRunning(d)||e.status==='running'||!['failed','cancelled'].includes(slot.status))throw bad(409,'只能在其余队列停止后重试未完成格。');prepare(d.raw,catalog);checkEngine();s.retrySlot(d.id,b.slotIndex);return result(d);}
  if(slot.status!=='done'||!slot.jobId)throw bad(409,'该格尚未生成完成。');
  if(op==='comparison-save'){verifyMedia();await s.saveSlot(d.id,b.slotIndex);return result(d);}
  if(op==='comparison-result'){
   const drawing=synthetic?makeFixture():getDrawing?.(),buffer=slot.saved?(synthetic?await drawing.draft(slot.jobId):readSaved(slot.result.mediaUrl)):await drawing.draft(slot.jobId);
   return {requestId:d.requestId,slotIndex:b.slotIndex,synthetic,media:mediaReceipt(buffer,'image')};
  }
  throw bad(404,'未知绘图对照操作。');
 };
}

