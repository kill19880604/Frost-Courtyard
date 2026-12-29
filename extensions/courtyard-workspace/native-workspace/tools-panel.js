// Native controls only. The application, not this pane, authenticates account and data paths.
import {createChatImagePicker} from './chat-image-panel.js';
export async function showNativeTools({host,api,say,alive=()=>true}){
  const el=(tag,text='',a={})=>{const n=document.createElement(tag);if(text)n.textContent=text;for(const [k,v] of Object.entries(a))n.setAttribute(k,v);return n;};
  const pane=el('section','',{class:'native-tools','aria-label':'工具工作台','data-native-tools':'v1'});host.replaceChildren(pane);
  const current=()=>pane.isConnected&&alive(),note=s=>{if(current()){status.textContent=s;say?.(s);}};
  const title=el('h2','工具工作台'),intro=el('p','编译绘图工作流、准备语音参数，或从上次的草稿继续。');
  const status=el('p','正在读取本账号状态…',{role:'status','aria-live':'polite'}),resource=el('div','',{class:'tool-resources'}),nav=el('div','',{class:'tool-nav'});
  const form=el('form'),jobs=el('div'),result=el('div','',{'aria-live':'polite'});pane.append(title,intro,resource,nav,form,status,jobs,result);
  const btn=(s,fn)=>{const b=el('button',s,{type:'button'});b.addEventListener('click',async()=>{if(b.disabled||!current())return;b.disabled=true;try{await fn();}catch(e){note(e.message||'操作失败。');}finally{if(b.isConnected)b.disabled=false;}});return b;};
  const field=(s,n)=>{const box=el('label');box.append(el('span',s),n);return box;};
  const select=(opts,value)=>{const n=el('select');for(const o of opts)n.add(new Option(o.label,o.id));n.value=value;return n;};
  const num=(v,min,max,step)=>{const n=el('input','',{type:'number',step:String(step),min:String(min),max:String(max),required:''});n.value=String(v);return n;};
  const area=(v,rows=4)=>{const n=el('textarea','',{rows:String(rows)});n.value=v||'';return n;};
  let data,kind='image',dirty=false,fields={},revision='missing',timer,offset=0,objURL,pollId=0,actionBusy=false,liveButton,writerBox,writerStatus,writerStart,writerPicker,writerDescription,writerPending=false,loraStatus,loraRenderKey='';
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
      name.addEventListener('change',()=>{const x=(data.loras?.items||[]).find(x=>x.name===name.value);if(x){strength.value=x.defaultStrength;trigger.value=(x.triggers||[]).join(', ').slice(0,200);}dirty=true;});
    }
    wrap.append(btn('刷新本机 LoRA 目录',async()=>{const value=await api('tools-loras',{});if(!current())return;data.loras=value;refreshLoraOptions();note(value.reason||'LoRA 目录已刷新。');}));
    form.append(wrap);refreshLoraOptions();
  }
  function values(){if(kind==='voice')return {text:fields.text.value,mode:fields.mode.value,speed:Number(fields.speed.value)};
    const s={engine:fields.engine.value,prompt:fields.prompt.value,width:Number(fields.width.value),height:Number(fields.height.value),seed:Number(fields.seed.value),steps:Number(fields.steps.value),cfg:Number(fields.cfg.value)};
    if(fields.negativePrompt.value)s.negativePrompt=fields.negativePrompt.value;const selected=loraValues();if(selected.length)s.loras=selected;return s;}
  function resources(){const r=data.resources;resource.replaceChildren(el('strong','资源状态'),el('span',r.gpu+' · 活动任务 '+r.active),el('span',r.reason));
    const w=data.writer;if(w?.model)resource.append(el('span','已配置画词模型：'+w.model+(w.effort?' / '+w.effort:'')+'。本地编译不会代替它写词。'));
    if(liveButton){const enabled=data.resources.capabilities?.[kind]===true;liveButton.disabled=!enabled;liveButton.textContent=(kind==='image'?'真实模型生成':'真实语音合成')+(enabled?'':'（未就绪）');liveButton.title=r.reason;}}
  function renderWriter() {
    if(!writerBox?.isConnected||kind!=='image')return;
    const writing=data.writing||{},selected=writing.selection,available=writing.available===true;
    writerStart.disabled=!available||writerPending;writerStart.title=available?'只调用当前已选择主模型，未提交绘图引擎。':'请先在配置中确认当前主模型和专属连接。';
    writerStart.textContent=available?'用已选模型写提示词':'写词通道未确认';
    writerStatus.replaceChildren(el('p',selected?.modelId?'已选 '+selected.modelId+' / '+selected.effort+'（'+selected.source+'）':'未明确选择写词模型。'));
    for(const w of writing.recent||[]){
      const row=el('article','',{class:'tool-job','data-writer-status':w.status});row.append(el('strong',w.engine+' · '+w.modelId),el('span',w.phase));
      if(w.cancellable)row.append(btn('停止这次写词',async()=>{await api('tools-writer-cancel',{requestId:w.requestId});await reload(false);}));
      if(w.result){
        const info=el('details');info.append(el('summary','查看模型写词结果'),el('pre',w.result.prompt));if(w.result.negativePrompt!==undefined)info.append(el('pre',w.result.negativePrompt));row.append(info);for(const issue of w.result.blockingIssues||[])row.append(el('p','需要修订：'+issue));for(const warning of w.result.warnings||[])row.append(el('p','提醒：'+warning));
        const apply=btn('应用到当前工作流草稿',async()=>{if(fields.engine.value!==w.engine||JSON.stringify(loraValues())!==JSON.stringify(w.loras||[]))throw Error('该结果属于其他绘图档位或 LoRA 选择，请先还原同一工作流和配方。');fields.prompt.value=w.result.prompt;if(w.result.negativePrompt!==undefined)fields.negativePrompt.value=w.result.negativePrompt;dirty=true;note('已放入当前工作流草稿，尚未保存或开始绘图。');});if(w.result.blockingIssues?.length)apply.disabled=true;row.append(apply);
      }
      writerStatus.append(row);
    }
  }
  function mountWriter(){
    writerBox=el('section','',{class:'tool-writer'});writerBox.append(el('h3','让主模型写提示词'),el('p','输入中文画面需求；仅发送明确选择的参考图，不自动检索或切换模型，不启动 GPU。确认应用前不会覆盖正负词。'));
    writerDescription=area('',3);writerDescription.maxLength=12000;writerBox.append(field('画面需求',writerDescription));
    writerPicker=createChatImagePicker({onChange:()=>{},say:note,alive:current,labelText:'选择本机绘图参考图',noteText:'可选，最多4张 / 单张6 MiB / 合计12 MiB；只在点击写词后发给本次当前已选模型。'});
    writerBox.append(writerPicker.node);
    writerStart=btn('用已选模型写提示词',async()=>{
      if(writerPending)return;const content=writerDescription.value.trim();if(!content)throw Error('请填写画面需求。');
      const chosen=data.writing?.selection,k=fields.engine.value;if(!data.writing?.available||!chosen?.settingsRevision)throw Error('当前主模型未确认。');
      const pick=writerPicker,identity=pick.identity(),loras=loraValues(),loraIdentity=JSON.stringify(loras);writerPending=true;writerStart.disabled=true;pick.setDisabled(true);
      try{
        const refs=await pick.payload();if(!current()||kind!=='image'||k!==fields.engine.value||pick.identity()!==identity||JSON.stringify(loraValues())!==loraIdentity)throw Error('工作流或参考图在请求期间改变，未提交。');
        const expected={source:chosen.source,modelId:chosen.modelId,effort:chosen.effort,settingsRevision:chosen.settingsRevision};
        await api('tools-writer-start',{requestId:crypto.randomUUID(),engine:k,description:content,referenceImages:refs,expected,loras});
        if(current()) {note('明确写词任务已受理，无自动重试。');await reload(false);}
      }finally{writerPending=false;if(current()&&writerPicker===pick){pick.setDisabled(false);renderWriter();}}
    });
    writerStatus=el('div','',{'aria-live':'polite'});writerBox.append(writerStart,writerStatus);form.append(writerBox);renderWriter();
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
    const k=kind,r=values(),d=await api('tools-draft',{kind:k,recipe:r,revision});if(!current()||k!==kind)return;
    revision=d.revision;dirty=false;data.drafts[k]=d;note('草稿已保存到本账号。');
  }
  async function run(mode){
    if(!form.reportValidity()||actionBusy)return;actionBusy=true;try{
      await api('tools-run',{kind,recipe:values(),mode,requestId:crypto.randomUUID()});
      if(!current())return;offset=0;note(mode==='fixture'?'隔离合成任务已受理，没有启动真实引擎。':mode==='generate'?'原本地媒体服务已受理，请等待结果。':'本地准备任务已受理。');await reload(false);
    }finally{actionBusy=false;}
  }
  function renderForm(){
    const d=data.drafts[kind];revision=d.revision;fields={};dirty=false;form.replaceChildren();
    const s=d.recipe,g=el('div','',{class:'tool-fields'});form.append(g);
    if(kind==='image'){
      fields.engine=select(data.imageModels,s.engine);g.append(field('绘图模型 / 档位',fields.engine));
      const spec=()=>data.imageModels.find(m=>m.id===fields.engine.value)||data.imageModels[0];
      fields.width=num(s.width,512,2048,16);fields.height=num(s.height,512,2048,16);fields.seed=num(s.seed,0,Number.MAX_SAFE_INTEGER,1);
      fields.steps=num(s.steps??spec().steps,4,60,1);fields.cfg=num(s.cfg??spec().cfg,1,9,.1);
      for(const [k,l] of [['width','宽度'],['height','高度'],['seed','种子'],['steps','采样步数'],['cfg','CFG']])g.append(field(l,fields[k]));
      fields.engine.addEventListener('change',()=>{fields.steps.value=spec().steps;fields.cfg.value=spec().cfg;dirty=true;refreshLoraOptions();});
      fields.prompt=area(s.prompt);fields.negativePrompt=area(s.negativePrompt,2);form.append(field('正向提示词（原样使用）',fields.prompt),field('负向提示词（留空使用模型默认）',fields.negativePrompt));mountLoras(s.loras);mountWriter();
    }else{fields.mode=select(data.voiceModes,s.mode);fields.speed=num(s.speed,.5,2,.05);fields.text=area(s.text);
      g.append(field('GPT-SoVITS v5 档位',fields.mode),field('语速',fields.speed));form.append(field('要朗读的文本',fields.text));}
    const actions=el('div','',{class:'tool-actions'});actions.append(btn('保存草稿',save),btn(kind==='image'?'编译绘图工作流':'准备语音参数',()=>run('prepare')));
    if(data.synthetic)actions.append(btn(kind==='image'?'运行合成色卡测试':'运行静音片段测试',()=>run('fixture')));
    liveButton=el('button',kind==='image'?'真实模型生成（未就绪）':'真实语音合成（未就绪）',{type:'button',disabled:'',title:data.resources.reason});liveButton.addEventListener('click',()=>void run('generate').catch(e=>note(e.message)));actions.append(liveButton);form.append(actions);resources();
  }
  async function switchKind(next){if(kind===next)return;if(writerPending)throw Error('正在提交明确的写词请求，请稍候。');if(dirty)await save();if(!current())return;kind=next;revoke();result.replaceChildren();renderForm();note(next==='image'?'绘图工作台':'语音工作台');}
  nav.append(btn('绘图',()=>switchKind('image')),btn('语音',()=>switchKind('voice')),btn('刷新任务',()=>reload(false)));
  form.addEventListener('submit',e=>e.preventDefault());form.addEventListener('input',()=>{dirty=true;});
  async function reload(initial){clearTimeout(timer);const p=++pollId;const d=await api('tools-state',offset?{offset}:{});
    if(!current()||p!==pollId)return;data=d;resources();renderJobs();if(initial){renderForm();status.textContent='';}else{renderWriter();refreshLoraOptions();}
    if((d.resources?.active||0)>0||(d.writing?.active||0)>0||d.recent.some(j=>['queued','running','cancelling'].includes(j.status)))timer=setTimeout(()=>{if(current())void reload(false).catch(e=>note(e.message));},450);
  }
  const observer=new MutationObserver(()=>{if(!pane.isConnected){clearTimeout(timer);revoke();observer.disconnect();}});observer.observe(host,{childList:true});
  await reload(true);
}
