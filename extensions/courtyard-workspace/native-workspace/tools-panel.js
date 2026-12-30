// Native controls only. The application, not this pane, authenticates account and data paths.
import {createIcon} from './icons.js';
import {cwConfirm} from './modal.js';
import {createChatImagePicker} from './chat-image-panel.js';
import {mountNativeComparison} from './comparison-panel.js';
import {mountNativeK2} from './k2-panel.js';
import {mountNativeLoraManagement} from './lora-management-panel.js';
import {mountNativeDrawingArchive} from './drawing-archive-panel.js';
import {mountNativeDrawingReferenceManual} from './drawing-reference-manual.js';
import {mountNativeDrawingReview} from './drawing-review-panel.js';
import {mountNativeDrawingDiscussion} from './drawing-discussion-panel.js';
import {DRAWING_ENGINES} from './drawing-catalog.js';
import {DRAWING_MOTIFS,getDrawingAspects,recommendedAspectFor,remapAspectForEngine} from './drawing-motifs.js';
import {normalizeDrawingPreferences,drawingPreferencesForRecipe,drawingNegativeFor,drawingSeedForRequest} from './drawing-preferences.js';
// Exact original drawing-workbench.js descriptions; UI guidance only (the
// authenticated native engine/recipe remains the sole execution authority).
const legacyDrawingDescriptions = {
    mossyume: {
        summary: 'MossYume INT8 + 原版 Qwen3.5-9B BF16（CPU 编码）+ Flux.2 VAE',
        hints: {
            steps: '基准 30（建议 26–36；越高笔触越细，耗时略增）',
            cfg: '基准 4.0（建议 3.5–4.5；调高更听词，>5 易过锐生硬）',
            sampler: '基准 er_sde（半厚涂水粉肌理最佳）；euler 偏干净顺滑',
            scheduler: '基准 beta（光影与细笔触最自然）；simple 对比偏硬',
        },
        promptPlaceholder: '输入或由主模型生成 130–190 词 MossYume 半厚涂画师锚点 + 概念绘景提示词…',
    },
    'anima-3.8b': {
        summary: 'Anima 3.8B v1.1（52 层 DiT + Qwen3.5-4B）· 多角色与结构',
        hints: {
            steps: '基准 32（建议 28–40；越高材质与背景纵深越完整）',
            cfg: '基准 4.0（建议 3.5–4.5；>5 易发平涂或出白底，调低更松弛）',
            sampler: '基准 er_sde（手绘质感与层次最佳）；euler 线条更工整',
            scheduler: '基准 beta（暗部过渡与空气透视最稳）；normal 次之',
        },
        promptPlaceholder: '输入或由主模型生成 Anima 3.8B 半厚涂画师标签 + 自然语言提示词…',
    },
    'anima-aesthetic': {
        summary: 'Anima-Aesthetic v1.1',
        hints: {
            steps: '基准 32（建议 28–36；过低易糊，过高提升有限）',
            cfg: '基准 4.0（建议 3.5–4.5；过高易过曝平涂，过低偏灰）',
            sampler: '基准 er_sde（D 图同款水粉肌理）；euler 更轻快',
            scheduler: '基准 beta（光色过渡最柔和自然）',
        },
        promptPlaceholder: '输入或由主模型生成 Anima 2B 半厚涂画师标签 + 自然语言提示词…',
    },
    'anima-turbo': {
        summary: 'Anima-Turbo v1.1',
        hints: {
            steps: '基准 10（建议 8–12；蒸馏档位无需堆步数）',
            cfg: '基准 1.0（蒸馏模型固定 1.0，不读取负面提示词）',
            sampler: '基准 euler（10 步收敛最稳）',
            scheduler: '基准 simple（匹配蒸馏噪声曲线）',
        },
        promptPlaceholder: '输入或由主模型生成 Anima 快速正向提示词（CFG 1 忽略负词）…',
    },
    'krea2-turbo': {
        summary: 'Krea 2 Turbo 12.9B INT8（内存动态卸载）+ Qwen3-VL-4B（CPU 编码）+ Qwen-Image VAE',
        hints: {
            steps: '基准 8（蒸馏极速档建议 6–12；8 步即可完整收敛长文细节）',
            cfg: '基准 1.0（蒸馏模型固定 1.0，自动零化负向跳过二次编码）',
            sampler: '基准 euler（Comfy-Org 官方模板默认，最稳最快）',
            scheduler: '基准 simple（匹配 Krea 2 内置 shift=1.15 Flow Matching）',
        },
        promptPlaceholder: '用英文描述画面，省略画师与评分标签。也可选定母题后点「本地生成长文」。',
    },
    'krea2-raw': {
        summary: 'Krea 2 Raw 12.9B INT8（未蒸馏完整基座 · 内存动态卸载）+ Qwen3-VL-4B（CPU 编码）· 精绘可调',
        hints: {
            steps: '基准 28（建议 24–40；未蒸馏基座可塑性与纹理细节更丰富）',
            cfg: '基准 4.0（建议 3.0–5.0；支持完整负面提示词细调）',
            sampler: '基准 euler（官方推荐）；er_sde 笔触更具层次',
            scheduler: '基准 simple（原生 Flow Matching 曲线）；beta 过渡偏柔',
        },
        promptPlaceholder: '输入英文画面描述，或选定母题后点「本地生成长文」。最多 24,000 字符。',
    },
};
export async function showNativeTools({host,api,say,alive=()=>true,currentSoloPresetScope=()=>null,openDrawingEngine,openVoiceProfiles},{initialRecipe=null,presetScope=undefined}={}){
  const el=(tag,text='',a={})=>{const n=document.createElement(tag);if(text)n.textContent=text;for(const [k,v] of Object.entries(a))n.setAttribute(k,v);return n;};
  const pane=el('section','',{class:'native-tools','aria-label':'工具工作台','data-native-tools':'v1'});host.replaceChildren(pane);
  const current=()=>pane.isConnected&&alive(),note=(s,error=false)=>{if(current()){status.textContent=error?'':s;status.toggleAttribute('data-error',false);say?.(error?s:'',error);}};
  // Measured original Frost layout: drawing-workbench.js's four-step editor and
  // sticky sampling preview. The native API/state below remains the sole owner.
  const title=el('h2','工具工作台',{class:'cw-creative-context'}),intro=el('p','编译绘图工作流、准备语音参数，或从上次的草稿继续。',{class:'cw-creative-context'});
  const layout=el('div','',{class:'cw-drawing-body'}),form=el('form','',{id:'cw-drawing-editor',class:'cw-drawing-editor'}),right=el('section','',{class:'cw-drawing-result','aria-labelledby':'cw-drawing-preview-title'});
  const previewHeading=el('div','',{class:'cw-drawing-result-heading'}),previewTitle=el('h3','采样预览',{id:'cw-drawing-preview-title'});
  const resource=el('div','',{class:'cw-drawing-refresh tool-resources'}),resourcesText=el('p','',{id:'cw-drawing-connection',role:'status'}),resourceActions=el('div','',{class:'cw-drawing-refresh-actions'}),resourceDiagnostic=el('details','',{class:'cw-drawing-connection-details'}),resourceDetails=el('p');
  resourceDiagnostic.append(el('summary','连接及资源状态'),resourceDetails);resourceDiagnostic.hidden=true;resource.append(resourcesText,resourceActions,resourceDiagnostic);
  const draftsStrip=el('div','',{class:'cw-drawing-drafts','aria-label':'待保存的绘图',hidden:''}),canvas=el('div','',{class:'cw-drawing-canvas'}),emptyPreview=()=>canvas.replaceChildren(el('p',kind==='image'?'生成后，采样预览会显示在这里。':'生成后，最近语音会显示在这里。'));
  const progress=el('progress','',{id:'cw-drawing-progress','aria-label':'采样进度',hidden:''}),status=el('p','正在读取本账号状态…',{id:'cw-drawing-status',role:'status','aria-live':'polite'}),actionsHost=el('div','',{class:'cw-drawing-submit'});
  const result=el('div','',{class:'cw-drawing-output','aria-live':'polite'}),jobsBox=el('details','',{class:'cw-drawing-drafts-list'}),jobs=el('div','',{class:'cw-drawing-jobs'}),comparisonHost=el('div','',{class:'cw-compare-panel',hidden:''}),nav=el('div','',{class:'tool-nav'});
  jobsBox.append(el('summary','绘图与语音任务'),jobs);previewHeading.append(previewTitle);right.append(previewHeading,resource,draftsStrip,canvas,progress,status,actionsHost,result,comparisonHost,jobsBox,nav);layout.append(form,right);pane.append(title,intro,layout);
  const labelButton=(b,text,icon)=>{b.replaceChildren();if(icon)b.append(createIcon(icon));b.append(el('span',text));};
  const btn=(s,fn,icon='')=>{const b=el('button','',{type:'button',class:'cw-button'});labelButton(b,s,icon);b.addEventListener('click',async()=>{if(b.disabled||!current())return;b.disabled=true;try{await fn();}catch(e){note(e.message||'操作失败。',true);}finally{if(b.isConnected){b.disabled=false;if(b===liveButton&&data?.resources)resources();if(b===writerStart&&writerBox?.isConnected)renderWriter();}}});return b;};
  const field=(s,n)=>{const box=el('label');box.append(el('span',s),n);return box;};
  const select=(opts,value)=>{const n=el('select');for(const o of opts)n.add(new Option(o.label,o.id));n.value=value;return n;};
  const num=(v,min,max,step)=>{const n=el('input','',{type:'number',step:String(step),min:String(min),max:String(max),required:''});n.value=String(v);return n;};
  const area=(v,rows=4)=>{const n=el('textarea','',{rows:String(rows)});n.value=v||'';return n;};
  let data,kind='image',dirty=false,fields={},revision='missing',timer,offset=0,objURL,pollId=0,actionBusy=false,liveButton,localAssemblyButton,writerBox,writerStatus,writerStart,writerPicker,writerDescription,writerPending=false,loraStatus,loraRenderKey='',k2Panel=null,loraManager=null,archivePanel=null,reviewPanel=null,discussionPanel=null,referencePanel=null,comparisonPanel=null,reviewBlocked=false,previewTask='',previewRead=0,previewAuto=false,stopCurrent=null,submitHint=null;
  const revoke=()=>{previewRead++;if(objURL){URL.revokeObjectURL(objURL);objURL=null;}};
  let stripKey='',stripVersion=0,stripObserver=null;const stripUrls=new Set();
  function clearStrip(){stripVersion++;stripKey='';stripObserver?.disconnect();stripObserver=null;for(const u of stripUrls)URL.revokeObjectURL(u);stripUrls.clear();draftsStrip.replaceChildren();draftsStrip.hidden=true;}
  function renderDraftStrip(){
    if(kind!=='image'){clearStrip();return;}const rows=data.recent.filter(j=>j.kind==='image'&&j.canDiscard&&!j.saved&&!j.discardPending).slice(0,40),key=rows.map(j=>j.id).join(',');
    if(key===stripKey){for(const b of draftsStrip.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.id===previewTask));return;}
    clearStrip();stripKey=key;draftsStrip.hidden=!rows.length;const generation=stripVersion;
    const thumb=async(j,node)=>{try{const x=await api('tools-result',{requestId:j.id}),m=x.result?.media;if(!current()||generation!==stripVersion||!node.isConnected||m?.type!=='image/png'||m.bytes>32*1024*1024)return;const bytes=Uint8Array.from(atob(m.base64),v=>v.charCodeAt(0));if(bytes.length!==m.bytes)return;const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');if(sha!==m.sha256||generation!==stripVersion||!node.isConnected)return;const url=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));stripUrls.add(url);node.replaceChildren(el('img','',{src:url,alt:node.title,loading:'lazy'}));}catch{/* text tile remains; explicit task view reports errors */}};
    const byNode=new Map();
    if(typeof IntersectionObserver==='function')stripObserver=new IntersectionObserver(entries=>{for(const x of entries)if(x.isIntersecting){stripObserver?.unobserve(x.target);const row=byNode.get(x.target);if(row)void thumb(row,x.target);}},{root:draftsStrip,rootMargin:'44px'});
    for(const j of rows){const label='待保存 · '+j.model+(Number.isSafeInteger(j.seed)?' · 种子 '+j.seed:''),tile=btn('待保存',()=>{previewTask=j.id;previewAuto=false;renderDraftStrip();return showResult(j.id);});tile.dataset.id=j.id;tile.title=label;tile.setAttribute('aria-label',label);tile.setAttribute('aria-pressed',String(j.id===previewTask));draftsStrip.append(tile);byNode.set(tile,j);stripObserver?.observe(tile);}
  }
  emptyPreview();
  const openComfy=btn('在 ComfyUI 打开',async()=>{if(data?.qualificationOnly===true||typeof openDrawingEngine!=='function'||data?.resources?.capabilities?.image!==true)throw Error('当前没有已核准的原绘图引擎和打开入口。');await openDrawingEngine();});previewHeading.append(openComfy);
  resourceActions.append(btn('检查绘图',async()=>{await reload(false);note(data.resources.reason);},'rotate'),btn('诊断原因',()=>{resourceDiagnostic.hidden=false;resourceDiagnostic.open=true;resourceDetails.textContent=data?.resources?.reason||'本机资源尚未核验。';},'sliders'));
  function step(number,label,heading,klass=''){const block=el('section','',{class:'cw-drawing-step '+klass,'aria-label':label}),head=el('div','',{class:'cw-drawing-step-head'});head.append(el('span',String(number),{class:'cw-drawing-step-num','aria-hidden':'true'}),number===1?el('label',heading,{for:'cw-drawing-brief'}):el('span',heading,{class:'cw-drawing-section-label'}));block.append(head);return block;}
  const loraValues=()=>Object.values(fields.loras||[]).filter(r=>r.name.value).map(r=>({name:r.name.value,strength:Number(r.strength.value),trigger:r.trigger.value}));
  function refreshLoraOptions(){
    if(!loraStatus?.isConnected||kind!=='image')return;const c=data.loras||{},engine=fields.engine.value,items=c.items||[],key=JSON.stringify([engine,c.available,c.reason,items]);if(key===loraRenderKey)return;loraRenderKey=key;
    loraStatus.textContent=c.reason||(c.available?'显示当前工作流兼容的本机 LoRA，最多三个。':'原位目录尚未确认；旧选择完整保留。');if(fields.loraTotal&&c.available===true)fields.loraTotal.textContent=' 本机 '+items.length+' · 当前可用 '+items.filter(x=>x.compatibleEngines.includes(engine)).length;
    for(const row of fields.loras||[]){
      const previous=row.name.value||row.initialName||'';row.initialName='';
      row.name.replaceChildren(new Option('不启用',''));
      for(const x of items.filter(x=>x.compatibleEngines.includes(engine)))row.name.add(new Option(x.label+' · '+x.name,x.name));
      if(previous&&![...row.name.options].some(o=>o.value===previous))row.name.add(new Option('原选择未核验 · '+previous,previous));
      row.name.value=previous;
    }
  }
  function mountLoras(initial,host){
    const fold=el('details','',{class:'cw-drawing-loras'}),summary=el('summary','LoRA 挂载'),picked=el('span','',{class:'cw-drawing-lora-count'}),total=el('span','待扫描',{class:'cw-lora-total'}),wrap=el('section','',{class:'tool-loras cw-drawing-archive-body'});summary.append(picked,total);fields.loraTotal=total;fold.append(summary,wrap);host.append(fold);
    const graphicalHost=el('div'),exact=el('details','',{class:'cw-native-lora-exact-slots'}),exactBody=el('div','',{class:'cw-drawing-archive-body'});exact.append(el('summary','精确挂载槽位 · 名称、强度及触发词'),exactBody);wrap.append(graphicalHost,exact);exactBody.append(el('p','只列出本机目录已识别的兼容资产，选择后可设置模型强度及触发词。目录部分失败不删除现有草稿。'));loraStatus=el('p','',{'aria-live':'polite'});
    const updateCount=()=>{const n=loraValues().length;picked.textContent=n?' · 已选 '+n+'/3':'';};
    exactBody.append(loraStatus);fields.loras=[];loraRenderKey='';
    for(let i=0;i<3;i++){
      const original=initial?.[i]||{},name=el('select'),strength=num(original.strength??.8,0,2,.05),trigger=el('input');trigger.type='text';trigger.maxLength=200;trigger.value=original.trigger||'';
      const row={name,strength,trigger,initialName:original.name||''},line=el('div','',{class:'tool-fields'});line.append(field('LoRA '+(i+1),name),field('强度',strength),field('触发词',trigger));exactBody.append(line);fields.loras.push(row);
      name.addEventListener('change',()=>{const x=(data.loras?.items||[]).find(x=>x.name===name.value);if(x){strength.value=x.defaultStrength;trigger.value=(x.triggers||[]).join(', ').slice(0,200);}dirty=true;loraManager?.setSelected(loraValues());});
      for(const field of [strength,trigger])field.addEventListener('change',()=>{dirty=true;loraManager?.setSelected(loraValues());});
    }
    exactBody.append(btn('刷新本机 LoRA 目录',async()=>{const value=await api('tools-loras',{});if(!current())return;data.loras=value;refreshLoraOptions();note(value.reason||'LoRA 目录已刷新。');}));
    refreshLoraOptions();updateCount();wrap.addEventListener('change',updateCount);
    loraManager=mountNativeLoraManagement({host:graphicalHost,inline:true,api,alive:current,say:note,getEngine:()=>fields.engine.value,getSelected:loraValues,async onCatalogChanged(){const v=await api('tools-loras',{});if(current()){data.loras=v;refreshLoraOptions();}},onSelected(rows){
      for(const [i,slot] of (fields.loras||[]).entries()){const x=rows[i];if(x&&!Array.from(slot.name.options).some(o=>o.value===x.name))slot.name.add(new Option(x.name,x.name));slot.name.value=x?.name||'';slot.strength.value=x?.strength??.8;slot.trigger.value=x?.trigger||'';}dirty=true;updateCount();
    },getActiveChatCharacter(){const roleId=presetScope?.roleId||currentSoloPresetScope()?.roleId;if(!roleId)return null;return {avatar:roleId,name:roleId.replace(/\.png$/i,'')};}});
  }
  function values(){if(kind==='voice')return {text:fields.text.value,mode:fields.mode.value,speed:Number(fields.speed.value)};
    const s={engine:fields.engine.value,prompt:fields.prompt.value,width:Number(fields.width.value),height:Number(fields.height.value),seed:drawingSeedForRequest(fields.seed.value),steps:Number(fields.steps.value),cfg:Number(fields.cfg.value)};
    if(fields.negativePromptExplicit)s.negativePrompt=fields.negativePrompt.value;for(const k of ['sampler','scheduler'])if(fields[k]?.value)s[k]=fields[k].value;if(fields.hiresFix?.checked){s.hiresFix=true;for(const k of ['hiresScale','hiresDenoise','hiresSteps'])s[k]=Number(fields[k].value);}Object.assign(s,fields.assets||{});const selected=loraValues();if(selected.length)s.loras=selected;return s;}
  const drawingSpec=id=>DRAWING_ENGINES[id||fields.engine?.value];
  let imagePrefs=normalizeDrawingPreferences();
  function captureDrawingPrefs(engine=fields.activeEngine){
    const spec=drawingSpec(engine);if(!spec||!fields.negativePrompt)return;
    if(fields.negativePromptExplicit&&fields.negativePrompt.value!==spec.negativePrompt)imagePrefs.negativeByEngine[engine]=fields.negativePrompt.value;else delete imagePrefs.negativeByEngine[engine];
    if(spec.family==='anima'&&['cpu','default'].includes(fields.assets?.device))imagePrefs.anima2bDevice=fields.assets.device;
    if(fields.seed){if(fields.seed.value==='')imagePrefs.randomSeed=true;else delete imagePrefs.randomSeed;}
  }
  function showDrawingNegative(engine){
    const n=drawingNegativeFor(engine,imagePrefs);fields.negativePrompt.value=n.text;fields.negativePromptExplicit=n.explicit;
  }
  function resetNegative(){const spec=drawingSpec();if(!spec)return;delete imagePrefs.negativeByEngine[fields.engine.value];fields.negativePrompt.value=spec.negativePrompt;fields.negativePromptExplicit=false;dirty=true;note('已恢复当前档位默认质量负词；尚未保存。');}
  function resetDrawingParams(){const s=drawingSpec();if(!s)return;fields.steps.value=s.steps;fields.cfg.value=s.cfg;fields.sampler.value=s.sampler;fields.scheduler.value=s.scheduler;fields.hiresScale.value=1.35;fields.hiresDenoise.value=.28;fields.hiresSteps.value=14;dirty=true;note('已恢复 '+s.label+' 实测基准参数；尚未保存。');}
  function setDrawingSize(v){if(!v||![v.width,v.height].every(n=>Number.isInteger(n)&&n>=512&&n<=2048&&n%16===0))throw Error('画幅须为原支持的 512–2048、16倍数。');fields.width.value=v.width;fields.height.value=v.height;dirty=true;syncAspectSelection();comparisonPanel?.notifyBaseChanged();note('已选择 '+v.width+'×'+v.height+'；尚未保存。');}
  function swapDrawingAspect(){const target=recommendedAspectFor(fields.engine.value,Number(fields.height.value)>=Number(fields.width.value)?'landscape':'portrait');setDrawingSize(target);}
  function syncAspectSelection(){for(const box of [fields.aspectButtons,fields.aspectHD])for(const b of box?.querySelectorAll('button[data-aspect-size]')||[])b.setAttribute('aria-pressed',String(b.dataset.aspectSize===fields.width.value+'x'+fields.height.value));if(fields.width&&fields.height){const w=Number(fields.width.value),h=Number(fields.height.value);canvas.dataset.orientation=w>h?'landscape':h>w?'portrait':'square';}}
  function renderDrawingAspects(){
    if(!fields.aspectButtons)return;fields.aspectButtons.replaceChildren();fields.aspectHD.replaceChildren();
    for(const v of getDrawingAspects(fields.engine.value)){const text=(v.orientation==='portrait'?'竖':v.orientation==='landscape'?'横':'方')+(v.tier==='hd'?'精绘 ':' ')+v.width+'×'+v.height,b=btn(text,()=>setDrawingSize(v));b.dataset.aspectSize=v.width+'x'+v.height;b.title=v.label;b.setAttribute('aria-label',v.shortLabel);(v.tier==='hd'?fields.aspectHD:fields.aspectButtons).append(b);}
    fields.aspectHD.hidden=!fields.aspectHD.childElementCount;syncAspectSelection();
  }
  function mountEngineTabs(block,s){
    const familyLabels={moss:'MossYume 5B','anima-3.8b':'Anima 3.8B',anima:'Anima 2B',krea2:'Krea 2'},variantLabels={'anima-aesthetic':'精画','anima-turbo':'快速','krea2-turbo':'Turbo · 白垩光','krea2-raw':'Raw · 精绘'};
    const familyHost=el('div','',{class:'cw-drawing-engines',role:'group','aria-label':'模型家族'}),variants=el('div','',{class:'cw-drawing-variants',role:'group','aria-label':'绘图档位'}),groups=new Map();
    for(const m of data.imageModels){const spec=DRAWING_ENGINES[m.id];if(!spec)continue;if(!groups.has(spec.family))groups.set(spec.family,{ids:[],last:m.id});groups.get(spec.family).ids.push(m.id);}
    const selectEngine=id=>{if(fields.engine.value===id)return;fields.engine.value=id;fields.engine.dispatchEvent(new Event('change',{bubbles:true}));};
    for(const [family,group] of groups){group.button=btn(familyLabels[family]||family,()=>selectEngine(group.last));group.button.dataset.family=family;familyHost.append(group.button);}
    const sync=()=>{const id=fields.engine.value,active=DRAWING_ENGINES[id]?.family;for(const [family,group] of groups){const same=family===active;group.button.setAttribute('aria-pressed',String(same));if(!same)continue;group.last=id;variants.hidden=group.ids.length===1;if(variants.dataset.family!==family){variants.dataset.family=family;variants.replaceChildren(...group.ids.map(value=>{const b=btn(variantLabels[value]||DRAWING_ENGINES[value].label,()=>selectEngine(value));b.dataset.engine=value;return b;}));}for(const b of variants.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.engine===id));}};
    const semantic=field('绘图模型 / 档位',fields.engine);semantic.classList.add('cw-creative-semantic-select');block.append(familyHost,variants,semantic);fields.engine.addEventListener('change',sync);sync();
  }
  function applyDrawingGuidance(){
    const id=fields.engine?.value,spec=DRAWING_ENGINES[id],ui=legacyDrawingDescriptions[id];if(!spec||!ui||!fields.hints||!fields.engineNote)return;
    fields.engineNote.textContent=[ui.summary,spec.steps+' 步','CFG '+spec.cfg,spec.sampler+' + '+spec.scheduler].join(' · ');fields.prompt.placeholder=ui.promptPlaceholder;
    for(const k of ['steps','cfg','sampler','scheduler'])fields.hints[k].textContent=ui.hints[k];
    const fam=spec.family,hints=fam==='krea2'?['Krea 2 推荐 32 倍数原生 1K 桶（竖 832 / 方 1024 / 横 1376）','Krea 2 推荐 32 倍数原生 1K 桶（竖 1248 / 方 1024 / 横 768）']:fam==='moss'?['16 倍数 · 1 MP 竖 832 / 方 1024 / 横 1344；1.5 MP 精绘 1056 / 1408','16 倍数 · 1 MP 竖 1216 / 方 1024 / 横 768；1.5 MP 精绘 1408 / 1056']:['16 倍数 · 1 MP 甜点（竖 832 / 方 1024 / 横 1344）','16 倍数 · 1 MP 甜点（竖 1216 / 方 1024 / 横 768）'];
    fields.hints.width.textContent=hints[0];fields.hints.height.textContent=hints[1];fields.hints.seed.textContent='留空每次随机；填固定数字可复现同构图微调';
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
  function resources(){if(!data)return;const r=data.resources,w=data.writer,engine=kind==='image'?'ComfyUI':'本机语音';
    resourcesText.textContent=(data.qualificationOnly?'独立本机实测（限一图一音） · ':'')+(w?.model?'主模型 · '+w.model+(w.effort?' ('+w.effort+')':''):'主模型待连接')+' · '+engine+(r.capabilities?.[kind]?' 原执行通道已核准':' 未启动 / 未确认')+(r.active?' · 活动任务 '+r.active:'');
    resourcesText.dataset.error=String(!r.capabilities?.[kind]);resourceDetails.textContent=r.gpu+' · '+r.reason;openComfy.hidden=kind!=='image'||data.qualificationOnly===true;openComfy.disabled=data.qualificationOnly===true||kind!=='image'||typeof openDrawingEngine!=='function'||r.capabilities?.image!==true;openComfy.title=openComfy.disabled?r.reason:'打开当前已核准本机绘图界面';
    if(liveButton){const enabled=r.capabilities?.[kind]===true,blocked=kind==='image'&&!data.synthetic&&reviewBlocked,empty=kind==='image'?!fields.prompt?.value.trim():!fields.text?.value.trim(),busy=actionBusy||writerPending||!!discussionPanel?.busy||data.recent.some(j=>j.id===previewTask&&['queued','running','cancelling'].includes(j.status));
      liveButton.disabled=!enabled||blocked||empty||busy;const semantic=(kind==='image'?'真实模型生成':'真实语音合成')+(blocked?'（请先修复提示词）':enabled?'':'（未就绪）');liveButton.setAttribute('aria-label',semantic);const hires=kind==='image'&&fields.hiresFix?.checked&&!['anima-turbo','krea2-turbo'].includes(fields.engine?.value)?' + 高清精修':'';labelButton(liveButton,kind==='image'?'确认生成 · '+(drawingSpec()?.label||'绘图')+hires:'确认合成 · '+(fields.mode?.value==='quality'?'高质量':'快速'),kind==='image'?'image':'volume-2');
      const why=blocked?'提示词存在阻断项，请先按上方提示修正。':empty?(kind==='image'?'先在左侧填写提示词或由主模型生成。':'先填写朗读文字。'):busy?'正在处理当前任务，请稍候。':!enabled?r.reason:'';liveButton.title=why||r.reason;if(submitHint){submitHint.textContent=why;submitHint.hidden=!why;}
      if(fields.negativeState)fields.negativeState.textContent=Number(fields.cfg?.value)>1?'· 已启用':'· CFG ≤ 1，不参与采样';if(fields.parameterSummary)fields.parameterSummary.textContent=fields.steps.value+' 步 · CFG '+fields.cfg.value;if(fields.hiresRow)fields.hiresRow.hidden=['anima-turbo','krea2-turbo'].includes(fields.engine.value);
    }}
  function renderWriter() {
    if(!writerBox?.isConnected||kind!=='image')return;
    const writing=data.writing||{},selected=writing.selection,available=writing.available===true;
    writerStart.disabled=!available||!writerDescription?.value.trim()||writerPending||!!discussionPanel?.busy;writerStart.title=available?'只调用当前已选择主模型，未提交绘图引擎。':'请先在配置中确认当前主模型和专属连接。';
    writerStart.setAttribute('aria-label',available?'用已选模型写提示词':'写词通道未确认');labelButton(writerStart,'主模型写提示词','wand-sparkles');if(localAssemblyButton){localAssemblyButton.hidden=!String(fields.engine?.value).startsWith('krea2');localAssemblyButton.disabled=writerPending||!!discussionPanel?.busy;}
    writerStatus.replaceChildren(el('p',selected?.modelId?'已选 '+selected.modelId+' / '+selected.effort+'（'+selected.source+'）':'未明确选择写词模型。',{class:'cw-native-writer-selection-note'}));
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
  function mountWriter(brief,engine,prompt){
    writerBox=el('div','',{class:'tool-writer cw-drawing-draft-bar'});writerBox.append(el('p','根据上方设定自动生成提示词。仅发送明确选择的参考图；确认应用前不会覆盖正负词。',{class:'cw-drawing-caption'}));
    writerDescription=area('',3);writerDescription.id='cw-drawing-brief';writerDescription.setAttribute('aria-label','画面需求');writerDescription.maxLength=12000;writerDescription.placeholder='描述主体、动作、场景和光线，也可以直接在下方填写提示词。';brief.append(writerDescription);
    fields.motif=select(data.drawingMotifs||[{id:'auto',label:'自动母题（跟随需求）'}],'auto');fields.motif.id='cw-drawing-motif';const motifRow=el('div','',{class:'cw-drawing-motif-row'}),motifField=field('画面母题',fields.motif),motifHint=el('p','随画面需求与角色自动匹配光色与构图母题。',{id:'cw-drawing-motif-hint',class:'cw-drawing-caption'});motifRow.append(motifField,motifHint);engine.append(motifRow);
    const motifHost=el('div','',{class:'cw-k2-motif-host'});motifRow.append(motifHost);
    // Original drawing-workbench.js: role catalog is a collapsed sibling of
    // the motif/outfit catalog, not an always-visible card on the first screen.
    const archive=el('details','',{class:'cw-drawing-archive'}),archiveTitle=el('summary','角色库'),archiveCount=el('span','',{class:'cw-drawing-archive-count'}),archiveBody=el('div','',{class:'cw-drawing-archive-body'}),charHost=el('div','',{class:'cw-k2-char-host'});archiveTitle.append(archiveCount);archiveBody.append(el('p','写词按角色名自动命中，也可下方速搜带入。',{class:'cw-drawing-caption'}),charHost);archive.append(archiveTitle,archiveBody);engine.append(archive);
    k2Panel=mountNativeK2({host:engine,motifHost,charHost,api,alive:current,say:note,button:btn,getEngine:()=>fields.engine.value,getSize:()=>({width:Number(fields.width.value),height:Number(fields.height.value)}),setSize:v=>{setDrawingSize(v);reviewPanel?.invalidate();note('已按原版母题画幅填入尺寸。');},getDescription:()=>writerDescription.value.trim(),getPrompt:()=>fields.prompt.value,setPrompt:v=>{fields.prompt.value=v;fields.prompt.focus();fields.prompt.setSelectionRange(0,0);fields.prompt.scrollTop=0;dirty=true;reviewPanel?.invalidate();},onMeta:r=>{archiveCount.textContent=r?.available&&Number.isSafeInteger(r.characters)?' · '+r.characters.toLocaleString('en-US'):r?.available?'':' · 未安装';},onChange:v=>{if(v?.motifId){fields.motif.value='auto';motifHint.textContent='已选本地母题。内容和画面需求为准；Krea 2可直接本地生成长文。';}reviewPanel?.invalidate();},getArchiveSelection:()=>archivePanel?.selected()||null});
    const archiveHost=el('div','',{class:'cw-drawing-archive-wrap'});archiveBody.append(archiveHost);archivePanel=mountNativeDrawingArchive({host:archiveHost,api,alive:current,say:note,button:btn,getDescription:()=>writerDescription.value,onChange:()=>reviewPanel?.invalidate()});writerDescription.addEventListener('input',()=>{archivePanel?.refreshMatch();reviewPanel?.invalidate();discussionPanel?.render();renderWriter();});
    fields.motif.addEventListener('change',()=>{if(fields.motif.value!=='auto')k2Panel?.clearMotif();motifHint.textContent=DRAWING_MOTIFS.find(x=>x.id===fields.motif.value)?.hint||'随画面需求与角色自动匹配光色与构图母题。';});
    const refCount=el('span','',{class:'cw-drawing-ref-summary'});writerPicker=createChatImagePicker({onChange:()=>{const n=writerPicker.count();refCount.textContent=n?' · 已选 '+n+' 张':'';writerPicker.node.dataset.refCount=String(n);},say:note,alive:current,deduplicate:true,labelText:'选择本机绘图参考图',noteText:'可选，最多4张 / 单张6 MiB / 合计12 MiB；只在点击写词后发给本次当前已选模型。'});writerPicker.node.dataset.refCount='0';const refLabel=writerPicker.node.querySelector('label'),fileInput=refLabel.querySelector('input');fileInput.setAttribute('aria-label','选择本机绘图参考图');refLabel.classList.add('cw-drawing-ref-local-button','cw-button');refLabel.replaceChildren(createIcon('image'),el('span','添加本地图'),fileInput);
    mountLoras(fields.initialLoras,engine);
    const refFold=el('details','',{class:'cw-drawing-ref-fold'}),refBody=el('section','',{class:'cw-drawing-references','aria-label':'识图参考图'});const refSummary=el('summary','参考图');refSummary.append(refCount);refFold.append(refSummary,refBody);engine.append(refFold);refBody.append(writerPicker.node);
    const referenceHost=el('div','',{class:'cw-native-drawing-ref-search-host'});refBody.append(referenceHost);const pickForReference=writerPicker;
    referencePanel=mountNativeDrawingReferenceManual({host:referenceHost,api:(route,b,signal)=>api(route,b,true,{signal}),alive:()=>current()&&writerPicker===pickForReference,say:note,canSelect:(bytes,sha)=>pickForReference.canAddReference(bytes,sha),onSelect:r=>pickForReference.addVerifiedReference(r)});const refSearchSummary=referenceHost.querySelector('.native-reference-manual>summary');if(refSearchSummary){refSearchSummary.setAttribute('aria-label','搜索公开参考图');refSearchSummary.replaceChildren(createIcon('search'),el('span','搜索参考图'));}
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
    writerStart=btn('主模型写提示词',()=>submitWriter(),'wand-sparkles');localAssemblyButton=btn('本地生成长文',()=>k2Panel?.assemble(),'sparkles');localAssemblyButton.hidden=!String(fields.engine.value).startsWith('krea2');
    writerStatus=el('div','',{'aria-live':'polite'});const draftActions=el('div','',{class:'cw-drawing-draft-actions cw-drawing-discussion-actions'});draftActions.append(writerStart,localAssemblyButton);writerBox.prepend(draftActions);writerBox.append(writerStatus);prompt.append(writerBox);
    const reviewHost=el('div','',{class:'cw-drawing-conflicts-host'});prompt.append(reviewHost);
    reviewPanel=mountNativeDrawingReview({host:reviewHost,context:prompt,api,alive:current,button:btn,getReview:reviewInput,say:note,markInvalid:v=>{reviewBlocked=v;fields.prompt?.setAttribute('aria-invalid',String(v));if(data?.resources)resources();},
      onRepair:repair=>submitWriter({repair}),applyCommand:async c=>{
        if(writerPending||discussionPanel?.busy)throw Error('请等待当前讨论或写词结束。');
        if(c.kind==='prompt'&&c.changed){fields.prompt.value=c.prompt;if(fields.negativePrompt.value!==c.negativePrompt){fields.negativePrompt.value=c.negativePrompt;fields.negativePromptExplicit=true;captureDrawingPrefs();}dirty=true;}
        else if(c.kind==='engine'){fields.engine.value=c.engine;fields.engine.dispatchEvent(new Event('change'));}
        else if(c.kind==='params')resetDrawingParams();
        else if(c.kind==='size')setDrawingSize(c.size);
        else if(c.kind==='loras'){for(const row of fields.loras||[]){const item=c.loras.find(x=>x.name===row.name.value);if(item){row.strength.value=item.strength;row.strength.dispatchEvent(new Event('change'));}}dirty=true;}
      }});
    const discussionHost=el('div','',{class:'cw-drawing-discussion-wrap'});engine.append(discussionHost);
    discussionPanel=mountNativeDrawingDiscussion({host:discussionHost,api,alive:current,button:btn,getDescription:()=>writerDescription.value,model:()=>data.writing?.selection,canSend:()=>!writerPending&&data.writing?.available===true&&(data.writing?.active||0)===0,say:note,onState:()=>renderWriter(),start:params=>withWriterRequest(body=>api('tools-discussion-start',{...body,...params}),{allowEmpty:true}),adopt:discussionSelection=>submitWriter({discussionSelection})});
    renderWriter();

  }
  async function discardDrawing(id){
    const ok=await cwConfirm({title:'舍弃绘图草稿',message:'舍弃这张尚未保存的绘图？此操作不可撤销；不会删除已入库的素材或聊天记录。',confirmText:'舍弃草稿',danger:true});if(!ok||!current())return;
    const r=await api('tools-discard',{requestId:id,confirmed:true});if(!current())return;if(r?.id!==id||r.status!=='discarded')throw Error('未取得该绘图草稿的舍弃回执。');if(previewTask===id){previewTask='';previewAuto=false;revoke();emptyPreview();result.replaceChildren();}await reload(false);note('已舍弃尚未保存的本账号绘图草稿。');
  }
  async function showResult(id){
    const seq=++previewRead;const {result:r,task}=await api('tools-result',{requestId:id});if(!current()||seq!==previewRead)return;if(objURL){URL.revokeObjectURL(objURL);objURL=null;}result.replaceChildren(el('h3','已完成的任务结果'),el('p','工作流或请求 SHA-256：'+r.sha256));const usedSeed=r.payload?.recipe?.seed??r.payload?.seed;if(Number.isSafeInteger(usedSeed))result.append(el('p','随机种子 / 固定种子：'+usedSeed));
    if(r.media){const m=r.media,bytes=Uint8Array.from(atob(m.base64),s=>s.charCodeAt(0));
      if(bytes.length!==m.bytes||!['image/png','audio/wav'].includes(m.type))throw Error('结果字节不完整。');
      const calculated=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      if(calculated!==m.sha256)throw Error('媒体回执摘要不一致。');if(!current()||seq!==previewRead)return;
      objURL=URL.createObjectURL(new Blob([bytes],{type:m.type}));const p=el(m.type==='image/png'?'img':'audio');p.src=objURL;
      if(p.tagName==='IMG')p.alt=r.inference?'原本地模型绘图结果':'合成测试色卡，不是模型生成结果';else{p.controls=true;p.preload='none';p.setAttribute('aria-label',r.inference?'本机语音生成结果':'合成静音测试片段');}canvas.replaceChildren(p);result.append(el('p',(r.inference?'本机生成媒体 ':'合成媒体 ')+m.bytes+' 字节 · SHA-256 '+m.sha256));const download=el('a','打开预览',{href:objURL,download:m.type==='image/png'?'绘图结果.png':'语音结果.wav',class:'cw-button'});result.append(download);}else emptyPreview();
    if(task?.canConfirm){const saveImage=btn('确认保存',async()=>{await api('tools-confirm',{requestId:id});await reload(false);await showResult(id);note('已保存至本账号素材库。');},'save');saveImage.setAttribute('aria-label','确认保存成图到素材库');result.append(saveImage);}if(task?.canDiscard)result.append(btn('舍弃草稿',()=>discardDrawing(id),'trash'));
    const info=el('details');info.append(el('summary','查看完整工作流 / 请求参数'),el('pre',JSON.stringify(r.payload,null,2)));result.append(info);
  }
  function renderJobs(){
    jobs.replaceChildren(el('h3','本账号任务'));const states={queued:'排队中',running:'处理中',cancelling:'取消中',cancelled:'已取消',failed:'失败',done:'已完成',discarded:'已舍弃','not-owned':'旧进程未回执'};
    if(!data.recent.length)jobs.append(el('p','还没有任务。'));
    for(const j of data.recent){const row=el('article','',{class:'tool-job','data-tool-status':j.status});
      row.append(el('strong',(j.kind==='image'?'绘图':'语音')+' · '+(j.mode==='fixture'?'合成验收':j.mode==='generate'?'真实本机模型':'本地准备')),el('span',(states[j.status]||j.status)+' · '+j.phase));
      if(j.cancellable)row.append(btn('取消任务',async()=>{await api('tools-cancel',{requestId:j.id});await reload(false);}));
      if(j.result)row.append(btn('查看结果',()=>{previewTask=j.id;previewAuto=false;return showResult(j.id);}));if(j.canDiscard&&j.discardPending)row.append(btn('继续核对舍弃',()=>discardDrawing(j.id),'trash'));jobs.append(row);}
    renderDraftStrip();const owned=data.recent.find(j=>j.id===previewTask);if(stopCurrent){stopCurrent.hidden=!owned?.cancellable;stopCurrent.disabled=!owned?.cancellable;}progress.hidden=!owned||!['queued','running','cancelling'].includes(owned.status);if(owned&&previewAuto){if(owned.status==='done'&&owned.result){previewAuto=false;void showResult(owned.id).catch(e=>note(e.message,true));}else if(['failed','cancelled','not-owned'].includes(owned.status)){previewAuto=false;note(owned.phase||states[owned.status]||'任务没有完成。');}}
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
      const requestId=crypto.randomUUID(),recipe=values();if(kind==='image'&&mode!=='prepare')recipe.seed=drawingSeedForRequest(fields.seed.value,{generate:true});await api('tools-run',{kind,recipe,mode,requestId});
      if(!current())return;offset=0;jobsBox.open=true;if(mode!=='prepare'){previewTask=requestId;previewAuto=true;progress.hidden=false;revoke();emptyPreview();result.replaceChildren();}note(mode==='fixture'?'隔离合成任务已受理，没有启动真实引擎。':mode==='generate'?'原本地媒体服务已受理，请等待结果。':'本地准备任务已受理。');await reload(false);
    }finally{actionBusy=false;if(current())resources();}
  }
  function writeBackComparison(r){
    if(kind!=='image'||writerPending||discussionPanel?.busy||actionBusy)throw Error('请先完成当前明确操作。');
    if(!r||!DRAWING_ENGINES[r.engine]||typeof r.prompt!=='string'||!Number.isSafeInteger(r.seed)||![r.width,r.height].every(v=>Number.isInteger(v)&&v>=512&&v<=2048&&v%16===0))throw Error('该对照格没有可核对的原配方。');
    if(fields.engine.value!==r.engine){fields.engine.value=r.engine;fields.engine.dispatchEvent(new Event('change',{bubbles:true}));}
    fields.prompt.value=r.prompt;fields.seed.value=String(r.seed);delete imagePrefs.randomSeed;setDrawingSize({width:r.width,height:r.height});
    for(const key of ['steps','cfg','sampler','scheduler','hiresScale','hiresDenoise','hiresSteps'])if(r[key]!==undefined)fields[key].value=String(r[key]);
    if(typeof r.negativePrompt==='string'){fields.negativePrompt.value=r.negativePrompt;fields.negativePromptExplicit=true;captureDrawingPrefs();}
    if(typeof r.hiresFix==='boolean'){fields.hiresFix.checked=r.hiresFix;fields.hiresFix.dispatchEvent(new Event('change',{bubbles:true}));}
    for(const key of ['model','encoder','vae','device'])if(typeof r[key]==='string')fields.assets[key]=r[key];
    populateDrawingAssets();for(const [i,slot] of fields.loras.entries()){const x=(r.loras||[])[i],name=typeof x?.name==='string'?x.name.replace(/\\/g,'/'):'';if(name&&![...slot.name.options].some(o=>o.value===name))slot.name.add(new Option('原配方选择 · '+name,name));slot.name.value=name;slot.strength.value=x?.strength??.8;slot.trigger.value=x?.trigger||'';}loraManager?.setSelected(loraValues());
    dirty=true;reviewPanel?.invalidate();discussionPanel?.render();note('对照参数已明确填入当前草稿，尚未保存或运行。');
  }
  function renderForm(override=null){
    const d=override?{...data.drafts[kind],recipe:override}:data.drafts[kind];revision=d.revision;k2Panel?.dispose();k2Panel=null;loraManager?.leave();loraManager=null;archivePanel?.dispose();archivePanel=null;reviewPanel?.dispose();reviewPanel=null;reviewBlocked=false;discussionPanel?.dispose();discussionPanel=null;referencePanel?.dispose();referencePanel=null;comparisonPanel?.dispose();comparisonPanel=null;fields={};dirty=false;liveButton=null;submitHint=null;stopCurrent=null;form.replaceChildren();comparisonHost.replaceChildren();
    const s=d.recipe,g=el('div','',{class:'tool-fields cw-drawing-fields'});layout.dataset.kind=kind;previewTitle.textContent=kind==='image'?'采样预览':'最近语音';comparisonHost.hidden=true;actionsHost.replaceChildren();
    if(kind==='image'){
      const brief=step(1,'第一步，画面需求','画面需求','cw-drawing-brief'),engine=step(2,'第二步，模型、画幅与素材','模型与画幅','cw-drawing-engine-block'),prompt=step(3,'第三步：生成并审校提示词','提示词定稿','cw-drawing-prompt'),sampling=step(4,'第四步：采样微调与底模状态','模型详情','cw-drawing-sampling-step');
      form.classList.remove('cw-voice-content');sampling.querySelector('.cw-drawing-step-head')?.remove();form.append(brief,engine,prompt,sampling);
      imagePrefs=drawingPreferencesForRecipe(d.preferences,s);if(override)delete imagePrefs.randomSeed;fields.activeEngine=s.engine;
      fields.engine=select(data.imageModels,s.engine);fields.engine.setAttribute('aria-label','绘图模型 / 档位');mountEngineTabs(engine,s);
      const spec=()=>data.imageModels.find(m=>m.id===fields.engine.value)||data.imageModels[0];
      fields.width=num(s.width,512,2048,16);fields.height=num(s.height,512,2048,16);fields.seed=num(s.seed,0,Number.MAX_SAFE_INTEGER,1);fields.seed.required=false;fields.seed.placeholder='随机（留空）';if(imagePrefs.randomSeed)fields.seed.value='';fields.seed.addEventListener('input',()=>{if(fields.seed.value==='')imagePrefs.randomSeed=true;else delete imagePrefs.randomSeed;});
      fields.steps=num(s.steps??spec().steps,4,60,1);fields.cfg=num(s.cfg??spec().cfg,1,9,.1);fields.steps.dataset.cwRange='采样步数';fields.cfg.dataset.cwRange='CFG';
      fields.hints={};const parameterField=(key,label)=>{const box=field(label,fields[key]),hint=el('small','',{class:'cw-field-hint',id:'cw-hint-'+key});fields.hints[key]=hint;box.append(hint);return box;};
      for(const [k,l] of [['width','宽度'],['height','高度'],['steps','步数'],['cfg','CFG（引导强度）']]){fields[k].setAttribute('aria-label',k==='steps'?'采样步数':k==='cfg'?'CFG':l);g.append(parameterField(k,l));}
      fields.aspectButtons=el('div','',{class:'cw-drawing-sizes',role:'group','aria-label':'推荐画幅'});fields.aspectHD=el('div','',{class:'cw-drawing-sizes-hd',role:'group','aria-label':'1.5MP 原生精绘画幅',hidden:''});engine.append(fields.aspectButtons,fields.aspectHD);renderDrawingAspects();
      fields.width.addEventListener('input',syncAspectSelection);fields.height.addEventListener('input',syncAspectSelection);
      fields.engine.addEventListener('change',()=>{
        captureDrawingPrefs(fields.activeEngine);const id=fields.engine.value,next=drawingSpec(id);if(!next)return;fields.activeEngine=id;
        fields.steps.value=next.steps;fields.cfg.value=next.cfg;fields.sampler.value=next.sampler;fields.scheduler.value=next.scheduler;
        fields.assets={model:next.model,encoder:next.encoder,vae:next.vae,device:next.family==='anima'?imagePrefs.anima2bDevice:next.device};
        showDrawingNegative(id);const remap=remapAspectForEngine(Number(fields.width.value),Number(fields.height.value),id);if(remap){fields.width.value=remap.width;fields.height.value=remap.height;}
        renderDrawingAspects();populateDrawingAssets({switching:true});dirty=true;refreshLoraOptions();k2Panel?.setEngine(id);loraManager?.setEngine();
        applyDrawingGuidance();renderWriter();resources();note('已切换 '+next.label+'，恢复该档的负词、设备及基准参数'+(remap?'，画幅匹配为 '+remap.width+'×'+remap.height:'')+'；尚未保存。');
      });
      fields.prompt=area(s.prompt,8);fields.prompt.id='cw-drawing-prompt';fields.prompt.maxLength=24000;fields.prompt.spellcheck=false;fields.negativePrompt=area('',3);fields.negativePrompt.id='cw-drawing-negative';fields.negativePrompt.maxLength=4000;fields.negativePrompt.spellcheck=false;fields.negativePrompt.placeholder='填写希望排除的画面元素';fields.initialLoras=s.loras;if(Object.hasOwn(s,'negativePrompt')){fields.negativePrompt.value=s.negativePrompt;fields.negativePromptExplicit=true;}else showDrawingNegative(s.engine);
      fields.negativePrompt.addEventListener('input',()=>{fields.negativePromptExplicit=true;captureDrawingPrefs();});
      mountWriter(brief,engine,prompt);
      const promptHead=el('div','',{class:'cw-drawing-prompt-heading'}),promptLabel=el('label','正向提示词',{for:'cw-drawing-prompt'}),clear=btn('清空',()=>{fields.prompt.value='';dirty=true;reviewPanel?.invalidate();comparisonPanel?.notifyBaseChanged();resources();fields.prompt.focus();},'x');clear.setAttribute('aria-label','清空提示词');fields.prompt.setAttribute('aria-label','正向提示词（原样使用）');promptHead.append(promptLabel,clear);const words=reviewPanel?.wordCount;if(words){words.id='cw-drawing-word-count';words.classList.add('cw-drawing-word-count');promptHead.append(words);}if(reviewPanel?.checkButton)promptHead.append(reviewPanel.checkButton);const reviewHost=prompt.querySelector('.cw-drawing-conflicts-host');prompt.append(promptHead);if(reviewHost)prompt.append(reviewHost);prompt.append(fields.prompt);
      const negative=el('details','',{class:'cw-drawing-negative'}),negativeBody=el('div','',{class:'cw-drawing-negative-body'}),negativeSummary=el('summary','负面提示词 ');fields.negativeState=el('span','',{id:'cw-negative-state'});negativeSummary.append(fields.negativeState);negative.append(negativeSummary,negativeBody);negativeBody.append(field('负向提示词（留空使用模型默认）',fields.negativePrompt),el('p','各档位保存各自明确修改的负词；手动清空可明确使用空负词。恢复默认按钮重新采用原档位质量负词。',{class:'cw-drawing-caption'}),btn('恢复默认质量负词',resetNegative));prompt.append(negative);
      if(d.origin==='legacy-account-read-only')prompt.append(el('p','当前尚无新草稿：只读取原账号绘图偏好。保存会建立新草稿，不修改旧设置。'+(d.warnings?.length?' 原值待核对：'+d.warnings.join('、'):'') ,{class:'cw-drawing-caption'}));
      const advanced=el('details','',{class:'cw-drawing-models'}),advancedSummary=el('summary','');advancedSummary.append(el('span','4',{class:'cw-drawing-step-num','aria-hidden':'true'}),document.createTextNode(' 模型详情 '));fields.parameterSummary=el('span','',{class:'cw-parameter-summary'});advancedSummary.append(fields.parameterSummary);fields.engineNote=el('p','',{class:'cw-drawing-caption',id:'cw-drawing-engine-note'});const parameters=el('fieldset','',{class:'cw-drawing-parameters'}),parameterActions=el('div','',{class:'cw-drawing-param-actions'});parameters.append(g,parameterActions);advanced.append(advancedSummary,fields.engineNote,parameters);parameterActions.append(btn('交换横竖画幅',swapDrawingAspect));
      const samplerLabels={er_sde:'er_sde（半厚涂质感首选）',res_multistep:'res_multistep（Anima 3.8B 备选）',euler:'euler（快速 / 干净顺滑）',euler_ancestral:'euler_ancestral（偏松弛）',beta:'beta（精绘首选 · 笔触光影自然）',simple:'simple（快速档位 / 对比略硬）'};const choices=(key)=>[{id:'',label:'模型默认'},...(data.comparisonOptions?.[key]||[]).map(x=>({id:x,label:samplerLabels[x]||x}))];fields.sampler=select(choices('samplers'),s.sampler||'');fields.sampler.setAttribute('aria-label','采样器');fields.scheduler=select(choices('schedulers'),s.scheduler||'');fields.scheduler.setAttribute('aria-label','调度器');
      fields.hiresFix=el('input','',{type:'checkbox'});fields.hiresFix.checked=s.hiresFix===true;
      fields.hiresScale=num(s.hiresScale??1.35,1.1,1.6,.05);fields.hiresDenoise=num(s.hiresDenoise??.28,.15,.55,.01);fields.hiresSteps=num(s.hiresSteps??14,4,30,1);
      g.append(parameterField('sampler','采样器'),parameterField('scheduler','调度器'),parameterField('seed','种子'));const hires=el('div','',{class:'cw-drawing-hires-row'}),hiresFields=el('div','',{class:'cw-drawing-fields cw-drawing-hires-fields'});fields.hiresRow=hires;hires.append(field('高清精修',fields.hiresFix),hiresFields);hiresFields.append(field('放大倍率',fields.hiresScale),field('降噪强度',fields.hiresDenoise),field('精修步数',fields.hiresSteps));hiresFields.hidden=!fields.hiresFix.checked;fields.hiresFix.addEventListener('change',()=>{hiresFields.hidden=!fields.hiresFix.checked;});parameters.append(hires);parameterActions.append(btn('恢复当前引擎基准参数',resetDrawingParams,'rotate'));
      const assetsHeading=el('h4','权重与运行设备');advanced.append(assetsHeading);mountDrawingAssets(advanced,s);sampling.append(advanced);applyDrawingGuidance();
      comparisonPanel=mountNativeComparison({host:comparisonHost,api,current,baseRecipe:values,getData:()=>data,say:note,applyRecipeToDraft:writeBackComparison,getRawSeed:()=>fields.seed.value});
    }else{
      form.classList.add('cw-voice-content');fields.mode=select(data.voiceModes,s.mode);fields.mode.id='cw-native-voice-mode';fields.speed=num(s.speed,.5,2,.05);fields.speed.dataset.cwRange='语速';fields.speed.id='cw-voice-speed';fields.text=area(s.text,4);fields.text.id='cw-voice-text';fields.text.placeholder='写下想让角色说的话…';const voiceMode=el('div','',{class:'cw-mode-group'}),switcher=el('div','',{class:'cw-mode-switch',role:'group','aria-label':'GPT-SoVITS v5 档位'}),modeSemantic=field('GPT-SoVITS v5 档位',fields.mode);modeSemantic.classList.add('cw-creative-semantic-select');const modeButtons=data.voiceModes.map(v=>{const b=btn(v.label,()=>{fields.mode.value=v.id;fields.mode.dispatchEvent(new Event('change',{bubbles:true}));dirty=true;resources();});b.classList.add('cw-mode');switcher.append(b);return [v.id,b];});const modes=()=>{for(const [id,b] of modeButtons)b.setAttribute('aria-pressed',String(id===fields.mode.value));};fields.mode.addEventListener('change',modes);modes();voiceMode.append(el('span','语音',{class:'cw-label'}),switcher,modeSemantic);
      const voiceStep=el('section','',{class:'cw-drawing-step cw-voice-tool'}),custom=el('details','',{id:'cw-voice-custom',open:''}),voiceSettings=el('section','',{class:'cw-voice-settings'});custom.append(el('summary','自定义朗读文本'),field('要朗读的文本',fields.text));voiceSettings.append(field('语速',fields.speed));const presets=el('div','',{class:'cw-mode-switch','aria-label':'语速预设'});for(const [label,rate] of [['舒缓 · 0.8 倍',.8],['正常 · 1 倍',1],['轻快 · 1.2 倍',1.2],['快速 · 1.5 倍',1.5]])presets.append(btn(label,()=>{fields.speed.value=rate;fields.speed.dispatchEvent(new Event('input',{bubbles:true}));}));voiceSettings.append(presets);voiceStep.append(voiceMode,custom,voiceSettings,el('p','参考音色及档案可在原模型管理中明确选择。本机合成不使用云端替代。',{class:'cw-voice-note'}));if(typeof openVoiceProfiles==='function')voiceStep.append(btn('参考音色管理',()=>openVoiceProfiles()));form.append(voiceStep);
    }
    const actions=el('div','',{class:'tool-actions cw-creative-secondary-actions'});actions.append(btn('保存草稿',save),btn(kind==='image'?'编译绘图工作流':'准备语音参数',()=>run('prepare')));
    if(data.synthetic)actions.append(btn(kind==='image'?'运行合成色卡测试':'运行静音片段测试',()=>run('fixture')));
    liveButton=el('button','',{type:'button',class:'cw-button cw-primary',disabled:'',title:data.resources.reason});liveButton.addEventListener('click',()=>void run('generate').catch(e=>note(e.message,true)));stopCurrent=btn(kind==='image'?'停止生成':'停止语音',async()=>{if(!previewTask)return;await api('tools-cancel',{requestId:previewTask});await reload(false);},'square');stopCurrent.hidden=true;submitHint=el('p','',{class:'cw-drawing-submit-hint',hidden:''});actionsHost.append(submitHint,liveButton,stopCurrent);if(kind==='image')actionsHost.append(btn('加入对照',()=>{if(comparisonPanel)comparisonPanel.open();},'sliders'));const moreActions=el('details','',{class:'cw-drawing-extra-actions'});moreActions.append(el('summary','草稿及本地准备'),actions);actionsHost.append(moreActions);resources();
  }
  async function switchKind(next){if(kind===next)return;if(writerPending)throw Error('正在提交明确的写词请求，请稍候。');if(dirty)await save();if(!current())return;kind=next;previewTask='';previewAuto=false;revoke();clearStrip();emptyPreview();result.replaceChildren();renderForm();renderDraftStrip();note(next==='image'?'绘图工作台':'语音工作台');}
  nav.append(btn('绘图',()=>switchKind('image')),btn('语音',()=>switchKind('voice')),btn('刷新任务',()=>reload(false)));
  form.addEventListener('submit',e=>e.preventDefault());form.addEventListener('input',()=>{dirty=true;reviewPanel?.invalidate();discussionPanel?.render();comparisonPanel?.notifyBaseChanged();resources();});form.addEventListener('change',()=>{reviewPanel?.invalidate();discussionPanel?.render();comparisonPanel?.notifyBaseChanged();resources();});
  async function reload(initial){clearTimeout(timer);const p=++pollId;const d=await api('tools-state',{...(offset?{offset}:{}),...(presetScope?{presetScope}:{})});
    if(!current()||p!==pollId)return;data=d;if(initial){renderForm();status.textContent='';const recent=d.recent.find(j=>j.kind===kind&&(j.cancellable||j.canDiscard)&&!j.discardPending);if(recent){previewTask=recent.id;previewAuto=true;}}resources();renderJobs();if(!initial){renderWriter();refreshLoraOptions();if(kind==='image'&&fields.assetControls)populateDrawingAssets();}
    if((d.resources?.active||0)>0||(d.writing?.active||0)>0||d.recent.some(j=>['queued','running','cancelling'].includes(j.status)))timer=setTimeout(()=>{if(current())void reload(false).catch(e=>note(e.message,true));},450);
  }
  function showPreset(){
    if(!presetScope||!current())return;const box=el('section','',{'aria-label':'已选会话预设'}),s=data.writing?.selection,p=s?.presetConfig;if(!s?.presetScope||!p)throw Error('没有确认本次会话的创作组合。');
    box.append(el('h3','本次会话创作组合'),el('p','写词将使用 '+s.modelId+' / '+s.effort+'，只属于明确打开的原会话。绘图 '+(p.drawingEngine||'继承工作台')+' · 母题 '+(p.drawingMotif||'自动')+' · 语速 '+p.voiceSpeed+'。不会改变其他会话、账号默认或实际启动引擎。'));
    box.append(btn('明确应用会话预设到当前创作草稿',async()=>{const live=await api('tools-state',{presetScope});if(!current())return;const v=live.writing?.selection;if(v?.settingsRevision!==s.settingsRevision||v?.presetRevision!==s.presetRevision)throw Error('会话预设已改变，请返回原会话重新打开。');
      if(kind==='image'){if(p.drawingEngine){if(!data.imageModels.some(x=>x.id===p.drawingEngine))throw Error('该原绘图档位已不可用。');if(fields.engine.value!==p.drawingEngine){fields.engine.value=p.drawingEngine;fields.engine.dispatchEvent(new Event('change'));}}if(p.drawingMotif){if(!(data.drawingMotifs||[]).some(x=>x.id===p.drawingMotif))throw Error('该原画面母题已不可用。');fields.motif.value=p.drawingMotif;}}
      else{if(['preview','quality'].includes(p.voiceMode))fields.mode.value=p.voiceMode;fields.speed.value=String(p.voiceSpeed);}
      dirty=true;note('当前工作台草稿/母题已采用会话组合；未保存或运行。');}));pane.insertBefore(box,layout);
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
      if(kind!==chosen){previewTask='';previewAuto=false;kind=chosen;revoke();emptyPreview();result.replaceChildren();}kind=chosen;renderForm(next);dirty=true;note('原配方已填入当前草稿（未保存/未运行）。'+(warning?' '+warning:''));
    });box.append(apply);pane.insertBefore(box,layout);
  }
  const observer=new MutationObserver(()=>{if(!pane.isConnected){clearTimeout(timer);revoke();k2Panel?.dispose();loraManager?.leave();archivePanel?.dispose();reviewPanel?.dispose();discussionPanel?.dispose();referencePanel?.dispose();comparisonPanel?.dispose();clearStrip();observer.disconnect();}});observer.observe(host,{childList:true});
  await reload(true);if(current())say?.('');showPreset();showInitial();
}
