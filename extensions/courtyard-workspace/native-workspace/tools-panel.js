// Native controls only. The application, not this pane, authenticates account and data paths.
import {createChatImagePicker} from './chat-image-panel.js';
import {mountNativeComparison} from './comparison-panel.js';
import {mountNativeK2} from './k2-panel.js';
import {mountNativeLoraManagement} from './lora-management-panel.js';
import {mountNativeDrawingArchive} from './drawing-archive-panel.js';
import {mountNativeDrawingReferenceManual} from './drawing-reference-manual.js';
import {mountNativeDrawingReview} from './drawing-review-panel.js';
import {mountNativeDrawingDiscussion} from './drawing-discussion-panel.js';
import {DRAWING_ENGINES} from './drawing-catalog.js';
import {getDrawingAspects,recommendedAspectFor,remapAspectForEngine} from './drawing-motifs.js';
import {normalizeDrawingPreferences,drawingPreferencesForRecipe,drawingNegativeFor} from './drawing-preferences.js';
export async function showNativeTools({host,api,say,alive=()=>true,currentSoloPresetScope=()=>null},{initialRecipe=null,presetScope=undefined}={}){
  const el=(tag,text='',a={})=>{const n=document.createElement(tag);if(text)n.textContent=text;for(const [k,v] of Object.entries(a))n.setAttribute(k,v);return n;};
  const pane=el('section','',{class:'native-tools','aria-label':'工具工作台','data-native-tools':'v1'});host.replaceChildren(pane);
  const current=()=>pane.isConnected&&alive(),note=s=>{if(current()){status.textContent=s;say?.(s);}};
  const title=el('h2','工具工作台'),intro=el('p','编译绘图工作流、准备语音参数，或从上次的草稿继续。');
  const status=el('p','正在读取本账号状态…',{role:'status','aria-live':'polite'}),resource=el('div','',{class:'tool-resources'}),nav=el('div','',{class:'tool-nav'});
  const form=el('form'),comparisonHost=el('div'),jobs=el('div'),result=el('div','',{'aria-live':'polite'});pane.append(title,intro,resource,nav,form,comparisonHost,status,jobs,result);
  const btn=(s,fn)=>{const b=el('button',s,{type:'button'});b.addEventListener('click',async()=>{if(b.disabled||!current())return;b.disabled=true;try{await fn();}catch(e){note(e.message||'操作失败。');}finally{if(b.isConnected){b.disabled=false;if(b===liveButton&&data?.resources)resources();}}});return b;};
  const field=(s,n)=>{const box=el('label');box.append(el('span',s),n);return box;};
  const select=(opts,value)=>{const n=el('select');for(const o of opts)n.add(new Option(o.label,o.id));n.value=value;return n;};
  const num=(v,min,max,step)=>{const n=el('input','',{type:'number',step:String(step),min:String(min),max:String(max),required:''});n.value=String(v);return n;};
  const area=(v,rows=4)=>{const n=el('textarea','',{rows:String(rows)});n.value=v||'';return n;};
  let data,kind='image',dirty=false,fields={},revision='missing',timer,offset=0,objURL,pollId=0,actionBusy=false,liveButton,writerBox,writerStatus,writerStart,writerPicker,writerDescription,writerPending=false,loraStatus,loraRenderKey='',k2Panel=null,loraManager=null,archivePanel=null,reviewPanel=null,discussionPanel=null,referencePanel=null,reviewBlocked=false;
  const revoke=()=>{if(objURL){URL.revokeObjectURL(objURL);objURL=null;}};
  const loraValues=()=>Object.values(fields.loras||[]).filter(r=>r.name.value).map(r=>({name:r.name.value,strength:Number(r.strength.value),trigger:r.trigger.value}));
  function refreshLoraOptions(){
    if(!loraStatus?.isConnected||kind!=='image')return;const c=data.loras||{},engine=fields.engine.value,items=c.items||[],key=JSON.stringify([engine,c.available,c.reason,items]);if(key===loraRenderKey)return;loraRenderKey=key;
    loraStatus.textContent=c.reason||(c.available?'显示当前工作流兼容的本机 LoRA，最多三个。':'原位目录尚未确认；旧选择完整保留。');
    for(const row of fields.loras||[]){
      const previous=row.name.value||row.initialName||'';row.initialName='';
      row.name.replaceChildren(new Option('不启用',''));
      for(const x of items.filter(x=>x.compatibleEngines.includes(engine)))row.name.add(new Option(x.label+' · '+x.name,x.name));
      if(previous&&![...row.name.options].some(o=>o.value===previous))row.name.add(new Option('原选择未核验 · '+previous,previous));
      row.name.value=previous;
    }
  }
  function mountLoras(initial){
    const wrap=el('section','',{class:'tool-loras'});wrap.append(el('h3','LoRA 目录及串联'),el('p','只列出本机目录已识别的兼容资产，选择后可设置模型强度及触发词。目录部分失败不删除现有草稿。'));loraStatus=el('p','',{'aria-live':'polite'});
    wrap.append(loraStatus);fields.loras=[];loraRenderKey='';
    for(let i=0;i<3;i++){
      const original=initial?.[i]||{},name=el('select'),strength=num(original.strength??.8,0,2,.05),trigger=el('input');trigger.type='text';trigger.maxLength=200;trigger.value=original.trigger||'';
      const row={name,strength,trigger,initialName:original.name||''},line=el('div','',{class:'tool-fields'});line.append(field('LoRA '+(i+1),name),field('强度',strength),field('触发词',trigger));wrap.append(line);fields.loras.push(row);
      name.addEventListener('change',()=>{const x=(data.loras?.items||[]).find(x=>x.name===name.value);if(x){strength.value=x.defaultStrength;trigger.value=(x.triggers||[]).join(', ').slice(0,200);}dirty=true;loraManager?.setSelected(loraValues());});
      for(const field of [strength,trigger])field.addEventListener('change',()=>{dirty=true;loraManager?.setSelected(loraValues());});
    }
    wrap.append(btn('刷新本机 LoRA 目录',async()=>{const value=await api('tools-loras',{});if(!current())return;data.loras=value;refreshLoraOptions();note(value.reason||'LoRA 目录已刷新。');}));
    form.append(wrap);refreshLoraOptions();
    loraManager=mountNativeLoraManagement({host:wrap,api,alive:current,say:note,getEngine:()=>fields.engine.value,getSelected:loraValues,async onCatalogChanged(){const v=await api('tools-loras',{});if(current()){data.loras=v;refreshLoraOptions();}},onSelected(rows){
      for(const [i,slot] of (fields.loras||[]).entries()){const x=rows[i];if(x&&!Array.from(slot.name.options).some(o=>o.value===x.name))slot.name.add(new Option(x.name,x.name));slot.name.value=x?.name||'';slot.strength.value=x?.strength??.8;slot.trigger.value=x?.trigger||'';}dirty=true;
    },getActiveChatCharacter(){const roleId=presetScope?.roleId||currentSoloPresetScope()?.roleId;if(!roleId)return null;return {avatar:roleId,name:roleId.replace(/\.png$/i,'')};}});
  }
  function values(){if(kind==='voice')return {text:fields.text.value,mode:fields.mode.value,speed:Number(fields.speed.value)};
    const s={engine:fields.engine.value,prompt:fields.prompt.value,width:Number(fields.width.value),height:Number(fields.height.value),seed:Number(fields.seed.value),steps:Number(fields.steps.value),cfg:Number(fields.cfg.value)};
    if(fields.negativePromptExplicit)s.negativePrompt=fields.negativePrompt.value;for(const k of ['sampler','scheduler'])if(fields[k]?.value)s[k]=fields[k].value;if(fields.hiresFix?.checked){s.hiresFix=true;for(const k of ['hiresScale','hiresDenoise','hiresSteps'])s[k]=Number(fields[k].value);}Object.assign(s,fields.assets||{});const selected=loraValues();if(selected.length)s.loras=selected;return s;}
  const drawingSpec=id=>DRAWING_ENGINES[id||fields.engine?.value];
  let imagePrefs=normalizeDrawingPreferences();
  function captureDrawingPrefs(engine=fields.activeEngine){
    const spec=drawingSpec(engine);if(!spec||!fields.negativePrompt)return;
    if(fields.negativePromptExplicit&&fields.negativePrompt.value!==spec.negativePrompt)imagePrefs.negativeByEngine[engine]=fields.negativePrompt.value;else delete imagePrefs.negativeByEngine[engine];
    if(spec.family==='anima'&&['cpu','default'].includes(fields.assets?.device))imagePrefs.anima2bDevice=fields.assets.device;
  }
  function showDrawingNegative(engine){
    const n=drawingNegativeFor(engine,imagePrefs);fields.negativePrompt.value=n.text;fields.negativePromptExplicit=n.explicit;
  }
  function resetNegative(){const spec=drawingSpec();if(!spec)return;delete imagePrefs.negativeByEngine[fields.engine.value];fields.negativePrompt.value=spec.negativePrompt;fields.negativePromptExplicit=false;dirty=true;note('已恢复当前档位默认质量负词；尚未保存。');}
  function resetDrawingParams(){const s=drawingSpec();if(!s)return;fields.steps.value=s.steps;fields.cfg.value=s.cfg;fields.sampler.value=s.sampler;fields.scheduler.value=s.scheduler;fields.hiresScale.value=1.35;fields.hiresDenoise.value=.28;fields.hiresSteps.value=14;dirty=true;note('已恢复 '+s.label+' 实测基准参数；尚未保存。');}
  function setDrawingSize(v){if(!v||![v.width,v.height].every(n=>Number.isInteger(n)&&n>=512&&n<=2048&&n%16===0))throw Error('画幅须为原支持的 512–2048、16倍数。');fields.width.value=v.width;fields.height.value=v.height;dirty=true;syncAspectSelection();note('已选择 '+v.width+'×'+v.height+'；尚未保存。');}
  function swapDrawingAspect(){const target=recommendedAspectFor(fields.engine.value,Number(fields.height.value)>=Number(fields.width.value)?'landscape':'portrait');setDrawingSize(target);}
  function syncAspectSelection(){for(const b of fields.aspectButtons?.querySelectorAll('button[data-aspect-size]')||[])b.setAttribute('aria-pressed',String(b.dataset.aspectSize===fields.width.value+'x'+fields.height.value));}
  function renderDrawingAspects(){
    if(!fields.aspectButtons)return;fields.aspectButtons.replaceChildren();
    for(const v of getDrawingAspects(fields.engine.value)){const b=btn(v.shortLabel,()=>setDrawingSize(v));b.dataset.aspectSize=v.width+'x'+v.height;b.title=v.label;fields.aspectButtons.append(b);}
    fields.aspectButtons.append(btn('交换横竖画幅',swapDrawingAspect));syncAspectSelection();
  }
  function populateDrawingAssets({switching=false}={}){
    if(!fields.assetControls)return;const id=fields.engine.value,s=drawingSpec(id),catalog=data.drawingAssetCatalog||{},options=catalog.engines?.[id]||{},family=s.family;
    const assetRows=fields.assetRows,assets=fields.assets;
    const renderKey=()=>JSON.stringify([id,catalog.available,catalog.partial,catalog.reason,options,assets]);if(!switching&&fields.assetRenderKey===renderKey())return;
    for(const key of ['model','encoder','vae']){
      const n=fields.assetControls[key],items=options[key]||[];let wanted=assets[key]||s[key];
      const canonical=v=>String(v||'').replaceAll('\\','/').toLowerCase(),item=v=>items.find(x=>canonical(x.name)===canonical(v));
      // Expressly changing Krea lane may choose an available weight of that
      // exact variant; never silently repick a saved missing/unknown weight.
      if(switching&&key==='model'&&family==='krea2'&&!item(wanted)){const exact=items.find(x=>x.variant===id);if(exact)wanted=exact.name;}
      const entries=[...items];if(!item(wanted))entries.push({name:wanted,registered:false,absent:true});
      n.replaceChildren(...entries.map(x=>{const retained=item(wanted)===x&&wanted!==x.name;const value=retained?wanted:x.name,present=!x.absent,label=x.name+(present?(x.registered?'（原登记文件名）':x.variant==='unclassified'?'（未标档位，自定义需确认）':'（兼容文件名）'):(catalog.available&&!catalog.partial?'（未安装；保留原选择）':'（未核验；保留原选择）'));const op=new Option(label,value);op.disabled=!present;return op;}));
      n.value=wanted;assets[key]=wanted;
      n.onchange=()=>{const selected=items.find(x=>canonical(x.name)===canonical(n.value));if(!selected){n.value=assets[key];return;}assets[key]=n.value;dirty=true;};
      assetRows[key].hidden=key==='encoder'&&family==='anima'||key==='vae'&&!['moss','krea2'].includes(family);
    }
    const device=fields.assetControls.device;assetRows.device.hidden=family==='anima-3.8b';device.value=family==='anima-3.8b'?'default':assets.device||s.device;assets.device=device.value;
    device.onchange=()=>{assets.device=device.value;if(family==='anima')imagePrefs.anima2bDevice=device.value;dirty=true;};
    const effectiveEncoder=family==='anima'?s.encoder:assets.encoder,effectiveVae=['anima','anima-3.8b'].includes(family)?s.vae:assets.vae;
    fields.assetNote.textContent=(catalog.reason||'本机原目录尚未确认。')+' 当前编译编码器：'+effectiveEncoder+'；VAE：'+effectiveVae+'；编码设备：'+(assets.device==='cpu'?'CPU':'自动')+'。'+(effectiveEncoder!==assets.encoder||effectiveVae!==assets.vae?'旧记录固定资产名保留，但该档位实际使用上述固定编码器／VAE。':'');
    fields.assetRenderKey=renderKey();
  }
  function mountDrawingAssets(advanced,s){
    fields.assets=Object.fromEntries(['model','encoder','vae','device'].filter(k=>typeof s[k]==='string').map(k=>[k,s[k]]));
    if(drawingSpec().family==='anima'&&!fields.assets.device)fields.assets.device=imagePrefs.anima2bDevice;
    fields.assetControls={};fields.assetRows={};for(const [k,label]of [['model','绘图主模型（本机权重）'],['encoder','文本编码器（本机权重）'],['vae','VAE（本机权重）']]){
      const n=el('select');n.setAttribute('aria-label',label);fields.assetControls[k]=n;fields.assetRows[k]=field(label,n);advanced.append(fields.assetRows[k]);
    }
    const dev=select([{id:'cpu',label:'CPU（节省显存）'},{id:'default',label:'自动（由原引擎决定）'}],s.device||drawingSpec().device);fields.assetControls.device=dev;dev.setAttribute('aria-label','文本编码设备');fields.assetRows.device=field('文本编码设备',dev);advanced.append(fields.assetRows.device);
    fields.assetNote=el('p');advanced.append(fields.assetNote,btn('检查本机绘图目录与连接状态',async()=>{data.drawingAssetCatalog=await api('tools-drawing-model-catalog');if(!current()||kind!=='image')return;populateDrawingAssets();await reload(false);note((data.drawingAssetCatalog.reason||'已刷新本机目录。')+' 未唤醒绘图引擎。');}));
    populateDrawingAssets();
  }
  function resources(){const r=data.resources;resource.replaceChildren(el('strong','资源状态'),el('span',r.gpu+' · 活动任务 '+r.active),el('span',r.reason));
    const w=data.writer;if(w?.model)resource.append(el('span','已配置画词模型：'+w.model+(w.effort?' / '+w.effort:'')+'。本地编译不会代替它写词。'));
    if(liveButton){const enabled=data.resources.capabilities?.[kind]===true,blocked=kind==='image'&&!data.synthetic&&reviewBlocked;liveButton.disabled=!enabled||blocked;liveButton.textContent=(kind==='image'?'真实模型生成':'真实语音合成')+(blocked?'（请先修复提示词）':enabled?'':'（未就绪）');liveButton.title=blocked?'当前草稿有原提示词格式阻断问题。':r.reason;}}
  function renderWriter() {
    if(!writerBox?.isConnected||kind!=='image')return;
    const writing=data.writing||{},selected=writing.selection,available=writing.available===true;
    writerStart.disabled=!available||writerPending||!!discussionPanel?.busy;writerStart.title=available?'只调用当前已选择主模型，未提交绘图引擎。':'请先在配置中确认当前主模型和专属连接。';
    writerStart.textContent=available?'用已选模型写提示词':'写词通道未确认';
    writerStatus.replaceChildren(el('p',selected?.modelId?'已选 '+selected.modelId+' / '+selected.effort+'（'+selected.source+'）':'未明确选择写词模型。'));
    for(const w of writing.recent||[]){
      const row=el('article','',{class:'tool-job','data-writer-status':w.status});row.append(el('strong',w.engine+' · '+w.modelId),el('span',w.phase));
      if(w.cancellable)row.append(btn('停止这次写词',async()=>{await api('tools-writer-cancel',{requestId:w.requestId});await reload(false);}));
      if(w.result){
        const info=el('details');info.append(el('summary','查看模型写词结果'),el('pre',w.result.prompt));if(w.result.negativePrompt!==undefined)info.append(el('pre',w.result.negativePrompt));row.append(info);for(const issue of w.result.blockingIssues||[])row.append(el('p','需要修订：'+issue));for(const warning of w.result.warnings||[])row.append(el('p','提醒：'+warning));
        const apply=btn('应用到当前工作流草稿',async()=>{if(w.repairOrigin){const p=fields.prompt.value,n=fields.negativePrompt.value,hashText=async v=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v))),x=>x.toString(16).padStart(2,'0')).join('');const [a,b]=await Promise.all([hashText(p),hashText(n)]);if(!current()||p!==fields.prompt.value||n!==fields.negativePrompt.value||a!==w.repairOrigin.promptSha||b!==w.repairOrigin.negativeSha)throw Error('定点修复结果属于之前的原稿；当前正负词已改变，未覆盖。');}if(fields.engine.value!==w.engine||JSON.stringify(loraValues())!==JSON.stringify(w.loras||[])||w.frame&&(w.frame.width!==Number(fields.width.value)||w.frame.height!==Number(fields.height.value)))throw Error('该结果属于其他绘图档位、画幅或 LoRA 选择，请先还原同一工作流和配方。');if((w.motif||'auto')!==fields.motif.value||w.k2Selection&&JSON.stringify(w.k2Selection)!==JSON.stringify(k2Panel?.selected())||w.archiveSelection&&JSON.stringify(w.archiveSelection)!==JSON.stringify(archivePanel?.selected()))throw Error('该结果使用另外的画面母题或自建档案，请先还原同一选择。');fields.prompt.value=w.result.prompt;if(w.result.negativePrompt!==undefined){fields.negativePrompt.value=w.result.negativePrompt;fields.negativePromptExplicit=true;captureDrawingPrefs();}dirty=true;reviewPanel?.invalidate();note('已放入当前工作流草稿，尚未保存或开始绘图。');});if(w.result.blockingIssues?.length)apply.disabled=true;row.append(apply);
      }
      writerStatus.append(row);
    }discussionPanel?.render();
  }
  function mountWriter(){
    writerBox=el('section','',{class:'tool-writer'});writerBox.append(el('h3','让主模型写提示词'),el('p','输入中文画面需求；仅发送明确选择的参考图，不自动检索或切换模型，不启动 GPU。确认应用前不会覆盖正负词。'));
    writerDescription=area('',3);writerDescription.maxLength=12000;fields.motif=select(data.drawingMotifs||[{id:'auto',label:'自动'}],'auto');writerBox.append(field('画面母题',fields.motif),field('画面需求',writerDescription));
    const k2Host=el('div');writerBox.append(k2Host);
    k2Panel=mountNativeK2({host:k2Host,api,alive:current,say:note,button:btn,getEngine:()=>fields.engine.value,getSize:()=>({width:Number(fields.width.value),height:Number(fields.height.value)}),setSize:v=>{setDrawingSize(v);reviewPanel?.invalidate();note('已按原版母题画幅填入尺寸。');},getDescription:()=>writerDescription.value.trim(),setPrompt:v=>{fields.prompt.value=v;fields.prompt.focus();dirty=true;reviewPanel?.invalidate();},onChange:v=>{if(v?.motifId)fields.motif.value='auto';reviewPanel?.invalidate();},getArchiveSelection:()=>archivePanel?.selected()||null});
    const archiveHost=el('div');writerBox.append(archiveHost);archivePanel=mountNativeDrawingArchive({host:archiveHost,api,alive:current,say:note,button:btn,getDescription:()=>writerDescription.value,onChange:()=>reviewPanel?.invalidate()});writerDescription.addEventListener('input',()=>{archivePanel?.refreshMatch();reviewPanel?.invalidate();discussionPanel?.render();});
    fields.motif.addEventListener('change',()=>{if(fields.motif.value!=='auto')k2Panel?.clearMotif();});
    writerPicker=createChatImagePicker({onChange:()=>{},say:note,alive:current,deduplicate:true,labelText:'选择本机绘图参考图',noteText:'可选，最多4张 / 单张6 MiB / 合计12 MiB；只在点击写词后发给本次当前已选模型。'});
    writerBox.append(writerPicker.node);
    const referenceHost=el('div');writerBox.append(referenceHost);const pickForReference=writerPicker;
    referencePanel=mountNativeDrawingReferenceManual({host:referenceHost,api:(route,b,signal)=>api(route,b,true,{signal}),alive:()=>current()&&writerPicker===pickForReference,say:note,canSelect:(bytes,sha)=>pickForReference.canAddReference(bytes,sha),onSelect:r=>pickForReference.addVerifiedReference(r)});
    function reviewInput(){return {draft:{engine:fields.engine.value,prompt:fields.prompt.value,negativePrompt:fields.negativePrompt.value,description:writerDescription.value.trim(),width:Number(fields.width.value),height:Number(fields.height.value),steps:Number(fields.steps.value),cfg:Number(fields.cfg.value),loras:loraValues()},k2Selection:k2Panel?.selected()||null,archiveSelection:archivePanel?.selected()||null};}
    async function withWriterRequest(operation,{allowEmpty=false}={}){
      if(writerPending)return;const content=writerDescription.value.trim();if(!content&&!allowEmpty)throw Error('请填写画面需求。');
      const chosen=data.writing?.selection,k=fields.engine.value,motif=fields.motif.value;if(!data.writing?.available||!chosen?.settingsRevision)throw Error('当前主模型未确认。');
      const frame={width:Number(fields.width.value),height:Number(fields.height.value)};if(![frame.width,frame.height].every(n=>Number.isSafeInteger(n)&&n>=512&&n<=2048&&n%16===0))throw Error('请先填写有效画幅。');
      const pick=writerPicker,identity=pick.identity(),loras=loraValues(),loraIdentity=JSON.stringify(loras),k2Selection=k2Panel?.selected()||null,k2Identity=JSON.stringify(k2Selection),archiveSelection=archivePanel?.selected()||null,archiveIdentity=JSON.stringify(archiveSelection);writerPending=true;writerStart.disabled=true;pick.setDisabled(true);referencePanel?.setDisabled(true);
      try{
        const refs=await pick.payload();if(!current()||kind!=='image'||content!==writerDescription.value.trim()||k!==fields.engine.value||motif!==fields.motif.value||frame.width!==Number(fields.width.value)||frame.height!==Number(fields.height.value)||pick.identity()!==identity||JSON.stringify(loraValues())!==loraIdentity||JSON.stringify(k2Panel?.selected()||null)!==k2Identity||JSON.stringify(archivePanel?.selected()||null)!==archiveIdentity)throw Error('工作流、画面需求或参考图在请求期间改变，未提交。');
        const expected={source:chosen.source,modelId:chosen.modelId,effort:chosen.effort,settingsRevision:chosen.settingsRevision,...(chosen.presetScope?{presetScope:chosen.presetScope,presetRevision:chosen.presetRevision}:{})};
        return await operation({requestId:crypto.randomUUID(),engine:k,description:content,referenceImages:refs,expected,loras,motif,frame,...(k2Selection?{k2Selection}:{}),...(archiveSelection?{archiveSelection}:{})});
      }finally{writerPending=false;if(current()&&writerPicker===pick){pick.setDisabled(false);referencePanel?.setDisabled(false);renderWriter();}}
    }
    async function submitWriter(extra={}){if(writerPending||discussionPanel?.busy)throw Error('请等待当前明确讨论或写词结束。');
      const r=await withWriterRequest(async body=>{if(extra.repair&&JSON.stringify(reviewInput().draft)!==JSON.stringify(extra.repair.draft))throw Error('当前原稿已变化，未请求定点修复。');return api('tools-writer-start',{...body,...extra});},{allowEmpty:!!extra.repair});if(current()&&r){note('明确写词任务已受理，无自动重试。');await reload(false);}return r;
    }
    writerStart=btn('用已选模型写提示词',()=>submitWriter());
    writerStatus=el('div','',{'aria-live':'polite'});writerBox.append(writerStart,writerStatus);form.append(writerBox);
    const reviewHost=el('div');writerBox.append(reviewHost);
    reviewPanel=mountNativeDrawingReview({host:reviewHost,api,alive:current,button:btn,getReview:reviewInput,say:note,markInvalid:v=>{reviewBlocked=v;fields.prompt?.setAttribute('aria-invalid',String(v));if(data?.resources)resources();},
      onRepair:repair=>submitWriter({repair}),applyCommand:async c=>{
        if(writerPending||discussionPanel?.busy)throw Error('请等待当前讨论或写词结束。');
        if(c.kind==='prompt'&&c.changed){fields.prompt.value=c.prompt;if(fields.negativePrompt.value!==c.negativePrompt){fields.negativePrompt.value=c.negativePrompt;fields.negativePromptExplicit=true;captureDrawingPrefs();}dirty=true;}
        else if(c.kind==='engine'){fields.engine.value=c.engine;fields.engine.dispatchEvent(new Event('change'));}
        else if(c.kind==='params')resetDrawingParams();
        else if(c.kind==='size')setDrawingSize(c.size);
        else if(c.kind==='loras'){for(const row of fields.loras||[]){const item=c.loras.find(x=>x.name===row.name.value);if(item){row.strength.value=item.strength;row.strength.dispatchEvent(new Event('change'));}}dirty=true;}
      }});
    const discussionHost=el('div');writerBox.append(discussionHost);
    discussionPanel=mountNativeDrawingDiscussion({host:discussionHost,api,alive:current,button:btn,getDescription:()=>writerDescription.value,model:()=>data.writing?.selection,canSend:()=>!writerPending&&data.writing?.available===true&&(data.writing?.active||0)===0,say:note,onState:()=>renderWriter(),start:params=>withWriterRequest(body=>api('tools-discussion-start',{...body,...params}),{allowEmpty:true}),adopt:discussionSelection=>submitWriter({discussionSelection})});
    renderWriter();

  }
  async function showResult(id){
    const {result:r,task}=await api('tools-result',{requestId:id});if(!current())return;revoke();result.replaceChildren(el('h3','已完成的任务结果'),el('p','工作流或请求 SHA-256：'+r.sha256));
    if(r.media){const m=r.media,bytes=Uint8Array.from(atob(m.base64),s=>s.charCodeAt(0));
      if(bytes.length!==m.bytes||!['image/png','audio/wav'].includes(m.type))throw Error('结果字节不完整。');
      const calculated=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      if(calculated!==m.sha256)throw Error('媒体回执摘要不一致。');if(!current())return;
      objURL=URL.createObjectURL(new Blob([bytes],{type:m.type}));const p=el(m.type==='image/png'?'img':'audio');p.src=objURL;
      if(p.tagName==='IMG')p.alt=r.inference?'原本地模型绘图结果':'合成测试色卡，不是模型生成结果';else{p.controls=true;p.preload='none';p.setAttribute('aria-label',r.inference?'本机语音生成结果':'合成静音测试片段');}result.append(p,el('p',(r.inference?'本机生成媒体 ':'合成媒体 ')+m.bytes+' 字节 · SHA-256 '+m.sha256));}
    if(task?.canConfirm)result.append(btn('确认保存成图到素材库',async()=>{await api('tools-confirm',{requestId:id});await reload(false);await showResult(id);note('已保存至本账号素材库。');}));
    const info=el('details');info.append(el('summary','查看完整工作流 / 请求参数'),el('pre',JSON.stringify(r.payload,null,2)));result.append(info);
  }
  function renderJobs(){
    jobs.replaceChildren(el('h3','本账号任务'));const states={queued:'排队中',running:'处理中',cancelling:'取消中',cancelled:'已取消',failed:'失败',done:'已完成','not-owned':'旧进程未回执'};
    if(!data.recent.length)jobs.append(el('p','还没有任务。'));
    for(const j of data.recent){const row=el('article','',{class:'tool-job','data-tool-status':j.status});
      row.append(el('strong',(j.kind==='image'?'绘图':'语音')+' · '+(j.mode==='fixture'?'合成验收':j.mode==='generate'?'真实本机模型':'本地准备')),el('span',(states[j.status]||j.status)+' · '+j.phase));
      if(j.cancellable)row.append(btn('取消任务',async()=>{await api('tools-cancel',{requestId:j.id});await reload(false);}));
      if(j.result)row.append(btn('查看结果',()=>showResult(j.id)));jobs.append(row);}
    if(data.total>40){if(offset>0)jobs.append(btn('上一页',async()=>{offset=Math.max(0,offset-40);await reload(false);}));
      if(offset+40<data.total)jobs.append(btn('下一页',async()=>{offset+=40;await reload(false);}));}
  }
  async function save(){
    if(!form.reportValidity())throw Error('参数格式需要更正。');
    const k=kind;if(k==='image')captureDrawingPrefs();const r=values(),d=await api('tools-draft',{kind:k,recipe:r,revision,...(k==='image'?{preferences:imagePrefs}:{})});if(!current()||k!==kind)return;
    if(k==='image')imagePrefs=normalizeDrawingPreferences(d.preferences);revision=d.revision;dirty=false;data.drafts[k]=d;note('草稿已保存到本账号。');
  }
  async function run(mode){
    if(!form.reportValidity()||actionBusy)return;actionBusy=true;try{
      if(mode==='generate'&&kind==='image'&&!data.synthetic){const review=await reviewPanel?.check();if(!review||!current()||kind!=='image')throw Error('当前完整提示词未通过最终本地检查，未启动引擎。');if(review.blocking.length)throw Error('当前提示词存在阻断问题，请先明确修复；未启动引擎。');}
      await api('tools-run',{kind,recipe:values(),mode,requestId:crypto.randomUUID()});
      if(!current())return;offset=0;note(mode==='fixture'?'隔离合成任务已受理，没有启动真实引擎。':mode==='generate'?'原本地媒体服务已受理，请等待结果。':'本地准备任务已受理。');await reload(false);
    }finally{actionBusy=false;}
  }
  function renderForm(override=null){
    const d=override?{...data.drafts[kind],recipe:override}:data.drafts[kind];revision=d.revision;k2Panel?.dispose();k2Panel=null;loraManager?.leave();loraManager=null;archivePanel?.dispose();archivePanel=null;reviewPanel?.dispose();reviewPanel=null;reviewBlocked=false;discussionPanel?.dispose();discussionPanel=null;referencePanel?.dispose();referencePanel=null;fields={};dirty=false;form.replaceChildren();comparisonHost.replaceChildren();
    const s=d.recipe,g=el('div','',{class:'tool-fields'});form.append(g);
    if(kind==='image'){
      imagePrefs=drawingPreferencesForRecipe(d.preferences,s);fields.activeEngine=s.engine;
      fields.engine=select(data.imageModels,s.engine);fields.engine.setAttribute('aria-label','绘图模型 / 档位');g.append(field('绘图模型 / 档位',fields.engine));
      const spec=()=>data.imageModels.find(m=>m.id===fields.engine.value)||data.imageModels[0];
      fields.width=num(s.width,512,2048,16);fields.height=num(s.height,512,2048,16);fields.seed=num(s.seed,0,Number.MAX_SAFE_INTEGER,1);
      fields.steps=num(s.steps??spec().steps,4,60,1);fields.cfg=num(s.cfg??spec().cfg,1,9,.1);fields.steps.dataset.cwRange='采样步数';fields.cfg.dataset.cwRange='CFG';
      for(const [k,l] of [['width','宽度'],['height','高度'],['seed','种子'],['steps','采样步数'],['cfg','CFG']])g.append(field(l,fields[k]));
      fields.aspectButtons=el('div','',{class:'tool-actions','aria-label':'推荐画幅'});form.append(fields.aspectButtons);renderDrawingAspects();
      fields.width.addEventListener('input',syncAspectSelection);fields.height.addEventListener('input',syncAspectSelection);
      fields.engine.addEventListener('change',()=>{
        captureDrawingPrefs(fields.activeEngine);const id=fields.engine.value,next=drawingSpec(id);if(!next)return;fields.activeEngine=id;
        fields.steps.value=next.steps;fields.cfg.value=next.cfg;fields.sampler.value=next.sampler;fields.scheduler.value=next.scheduler;
        fields.assets={model:next.model,encoder:next.encoder,vae:next.vae,device:next.family==='anima'?imagePrefs.anima2bDevice:next.device};
        showDrawingNegative(id);const remap=remapAspectForEngine(Number(fields.width.value),Number(fields.height.value),id);if(remap){fields.width.value=remap.width;fields.height.value=remap.height;}
        renderDrawingAspects();populateDrawingAssets({switching:true});dirty=true;refreshLoraOptions();k2Panel?.setEngine(id);loraManager?.setEngine();
        note('已切换 '+next.label+'，恢复该档的负词、设备及基准参数'+(remap?'，画幅匹配为 '+remap.width+'×'+remap.height:'')+'；尚未保存。');
      });
      fields.prompt=area(s.prompt);fields.negativePrompt=area('',2);if(Object.hasOwn(s,'negativePrompt')){fields.negativePrompt.value=s.negativePrompt;fields.negativePromptExplicit=true;}else showDrawingNegative(s.engine);
      fields.negativePrompt.addEventListener('input',()=>{fields.negativePromptExplicit=true;captureDrawingPrefs();});
      form.append(field('正向提示词（原样使用）',fields.prompt),field('负向提示词（留空使用模型默认）',fields.negativePrompt),
        el('p','各档位保存自己明确修改的负词；手动清空可明确使用空负词。恢复默认按钮重新采用原档位质量负词。'),btn('恢复默认质量负词',resetNegative));
      if(d.origin==='legacy-account-read-only')form.append(el('p','当前尚无新草稿：只读取原账号绘图偏好。保存会建立新草稿，不修改旧设置。'+(d.warnings?.length?' 原值待核对：'+d.warnings.join('、'):'') ));
      const advanced=el('details');advanced.append(el('summary','高级采样与高清精修'));
      const choices=(key)=>[{id:'',label:'模型默认'},...(data.comparisonOptions?.[key]||[]).map(x=>({id:x,label:x}))];fields.sampler=select(choices('samplers'),s.sampler||'');fields.sampler.setAttribute('aria-label','采样器');fields.scheduler=select(choices('schedulers'),s.scheduler||'');fields.scheduler.setAttribute('aria-label','调度器');
      fields.hiresFix=el('input','',{type:'checkbox'});fields.hiresFix.checked=s.hiresFix===true;
      fields.hiresScale=num(s.hiresScale??1.35,1.1,1.6,.05);fields.hiresDenoise=num(s.hiresDenoise??.28,.15,.55,.01);fields.hiresSteps=num(s.hiresSteps??14,4,30,1);
      advanced.append(field('采样器',fields.sampler),field('调度器',fields.scheduler),field('高清精修',fields.hiresFix),field('放大倍率',fields.hiresScale),field('降噪强度',fields.hiresDenoise),field('精修步数',fields.hiresSteps),btn('恢复当前引擎基准参数',resetDrawingParams));
      mountDrawingAssets(advanced,s);form.append(advanced);
      mountLoras(s.loras);mountWriter();mountNativeComparison({host:comparisonHost,api,current,baseRecipe:values,getData:()=>data,say:note});
    }else{fields.mode=select(data.voiceModes,s.mode);fields.speed=num(s.speed,.5,2,.05);fields.speed.dataset.cwRange='语速';fields.text=area(s.text);
      g.append(field('GPT-SoVITS v5 档位',fields.mode),field('语速',fields.speed));form.append(field('要朗读的文本',fields.text));}
    const actions=el('div','',{class:'tool-actions'});actions.append(btn('保存草稿',save),btn(kind==='image'?'编译绘图工作流':'准备语音参数',()=>run('prepare')));
    if(data.synthetic)actions.append(btn(kind==='image'?'运行合成色卡测试':'运行静音片段测试',()=>run('fixture')));
    liveButton=el('button',kind==='image'?'真实模型生成（未就绪）':'真实语音合成（未就绪）',{type:'button',disabled:'',title:data.resources.reason});liveButton.addEventListener('click',()=>void run('generate').catch(e=>note(e.message)));actions.append(liveButton);form.append(actions);resources();
  }
  async function switchKind(next){if(kind===next)return;if(writerPending)throw Error('正在提交明确的写词请求，请稍候。');if(dirty)await save();if(!current())return;kind=next;revoke();result.replaceChildren();renderForm();note(next==='image'?'绘图工作台':'语音工作台');}
  nav.append(btn('绘图',()=>switchKind('image')),btn('语音',()=>switchKind('voice')),btn('刷新任务',()=>reload(false)));
  form.addEventListener('submit',e=>e.preventDefault());form.addEventListener('input',()=>{dirty=true;reviewPanel?.invalidate();discussionPanel?.render();});form.addEventListener('change',()=>{reviewPanel?.invalidate();discussionPanel?.render();});
  async function reload(initial){clearTimeout(timer);const p=++pollId;const d=await api('tools-state',{...(offset?{offset}:{}),...(presetScope?{presetScope}:{})});
    if(!current()||p!==pollId)return;data=d;resources();renderJobs();if(initial){renderForm();status.textContent='';}else{renderWriter();refreshLoraOptions();if(kind==='image'&&fields.assetControls)populateDrawingAssets();}
    if((d.resources?.active||0)>0||(d.writing?.active||0)>0||d.recent.some(j=>['queued','running','cancelling'].includes(j.status)))timer=setTimeout(()=>{if(current())void reload(false).catch(e=>note(e.message));},450);
  }
  function showPreset(){
    if(!presetScope||!current())return;const box=el('section','',{'aria-label':'已选会话预设'}),s=data.writing?.selection,p=s?.presetConfig;if(!s?.presetScope||!p)throw Error('没有确认本次会话的创作组合。');
    box.append(el('h3','本次会话创作组合'),el('p','写词将使用 '+s.modelId+' / '+s.effort+'，只属于明确打开的原会话。绘图 '+(p.drawingEngine||'继承工作台')+' · 母题 '+(p.drawingMotif||'自动')+' · 语速 '+p.voiceSpeed+'。不会改变其他会话、账号默认或实际启动引擎。'));
    box.append(btn('明确应用会话预设到当前创作草稿',async()=>{const live=await api('tools-state',{presetScope});if(!current())return;const v=live.writing?.selection;if(v?.settingsRevision!==s.settingsRevision||v?.presetRevision!==s.presetRevision)throw Error('会话预设已改变，请返回原会话重新打开。');
      if(kind==='image'){if(p.drawingEngine){if(!data.imageModels.some(x=>x.id===p.drawingEngine))throw Error('该原绘图档位已不可用。');if(fields.engine.value!==p.drawingEngine){fields.engine.value=p.drawingEngine;fields.engine.dispatchEvent(new Event('change'));}}if(p.drawingMotif){if(!(data.drawingMotifs||[]).some(x=>x.id===p.drawingMotif))throw Error('该原画面母题已不可用。');fields.motif.value=p.drawingMotif;}}
      else{if(['preview','quality'].includes(p.voiceMode))fields.mode.value=p.voiceMode;fields.speed.value=String(p.voiceSpeed);}
      dirty=true;note('当前工作台草稿/母题已采用会话组合；未保存或运行。');}));pane.insertBefore(box,form);
  }
  function showInitial(){
    if(!initialRecipe||!['image','voice'].includes(initialRecipe.kind)||!initialRecipe.recipe||!current())return;
    const old=initialRecipe.recipe,chosen=initialRecipe.kind,box=el('section','',{'aria-label':'原素材配方'});box.append(el('h3','原素材配方'),el('p','此处只预览来源记录。应用到草稿不会保存、启动模型或发送 QQ。'),el('pre',JSON.stringify(old,null,2)));
    const apply=btn('明确应用原素材配方到草稿',async()=>{
      let next,warning='';
      if(chosen==='voice'){
        if(typeof old.text!=='string'||!old.text.trim()||!['preview','quality'].includes(old.mode)||!Number.isFinite(old.speed))throw Error('原语音缺少完整文本、档位或语速，不能自动重建。');
        next={text:old.text,mode:old.mode,speed:old.speed};
        if(old.voice)warning='原记录音色为 '+old.voice+'；当前运行仍需要本机已独立授权的音色。';
      }else{
        const engine=old.engine||data.imageRecipeAliases?.[old.workflow]||data.imageRecipeAliases?.[old.mode]||old.workflow;
        if(!(data.imageModels||[]).some(x=>x.id===engine)||!Number.isInteger(old.width)||!Number.isInteger(old.height)||!Number.isSafeInteger(old.seed)||typeof (old.resolvedPrompt||old.prompt)!=='string')throw Error('原绘图缺少可识别的固定档位、尺寸、种子或提示词；未改草稿。');
        next={engine,width:old.width,height:old.height,seed:old.seed,prompt:old.resolvedPrompt||old.prompt};
        for(const k of ['steps','cfg','negativePrompt','sampler','scheduler','hiresFix','hiresScale','hiresDenoise','hiresSteps','model','encoder','vae','device'])if(old[k]!==undefined)next[k]=old[k];
        if(next.cfg===undefined&&Number.isFinite(old.scale))next.cfg=old.scale;
        if(Array.isArray(old.loras))next.loras=old.loras.map(l=>({...l,name:l.name.replace(/\\/g,'/'),trigger:l.trigger||''}));
        if(old.referenceCount)warning='原记录存在参考图，但素材索引未保留可自动重建的引用内容；请人工核对。';
        if(!Object.hasOwn(old,'negativePrompt')||!Object.hasOwn(old,'loras')&&old.workflow?.endsWith('.json'))warning+=(warning?' ':'')+'旧聊天记录没有保存全部负词/LoRA；缺失参数只显示当前档位默认值，请核对后再生成。';
      }
      if(dirty&&current()&&kind!==chosen)throw Error('当前草稿有未保存编辑，请先保存或明确放弃。');
      kind=chosen;renderForm(next);dirty=true;note('原配方已填入当前草稿（未保存/未运行）。'+(warning?' '+warning:''));
    });box.append(apply);pane.insertBefore(box,form);
  }
  const observer=new MutationObserver(()=>{if(!pane.isConnected){clearTimeout(timer);revoke();k2Panel?.dispose();loraManager?.leave();archivePanel?.dispose();reviewPanel?.dispose();discussionPanel?.dispose();referencePanel?.dispose();observer.disconnect();}});observer.observe(host,{childList:true});
  await reload(true);showPreset();showInitial();
}
