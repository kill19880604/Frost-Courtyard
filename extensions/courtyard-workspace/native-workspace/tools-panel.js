// Native controls only. The application, not this pane, authenticates account and data paths.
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
  let data,kind='image',dirty=false,fields={},revision='missing',timer,offset=0,objURL,pollId=0,actionBusy=false,liveButton;
  const revoke=()=>{if(objURL){URL.revokeObjectURL(objURL);objURL=null;}};
  function values(){if(kind==='voice')return {text:fields.text.value,mode:fields.mode.value,speed:Number(fields.speed.value)};
    const s={engine:fields.engine.value,prompt:fields.prompt.value,width:Number(fields.width.value),height:Number(fields.height.value),seed:Number(fields.seed.value),steps:Number(fields.steps.value),cfg:Number(fields.cfg.value)};
    if(fields.negativePrompt.value)s.negativePrompt=fields.negativePrompt.value;return s;}
  function resources(){const r=data.resources;resource.replaceChildren(el('strong','资源状态'),el('span',r.gpu+' · 活动任务 '+r.active),el('span',r.reason));
    const w=data.writer;if(w?.model)resource.append(el('span','已配置画词模型：'+w.model+(w.effort?' / '+w.effort:'')+'。本地编译不会代替它写词。'));
    if(liveButton){const enabled=data.resources.capabilities?.[kind]===true;liveButton.disabled=!enabled;liveButton.textContent=(kind==='image'?'真实模型生成':'真实语音合成')+(enabled?'':'（未就绪）');liveButton.title=r.reason;}}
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
      fields.engine.addEventListener('change',()=>{fields.steps.value=spec().steps;fields.cfg.value=spec().cfg;dirty=true;});
      fields.prompt=area(s.prompt);fields.negativePrompt=area(s.negativePrompt,2);form.append(field('正向提示词（原样使用）',fields.prompt),field('负向提示词（留空使用模型默认）',fields.negativePrompt));
    }else{fields.mode=select(data.voiceModes,s.mode);fields.speed=num(s.speed,.5,2,.05);fields.text=area(s.text);
      g.append(field('GPT-SoVITS v5 档位',fields.mode),field('语速',fields.speed));form.append(field('要朗读的文本',fields.text));}
    const actions=el('div','',{class:'tool-actions'});actions.append(btn('保存草稿',save),btn(kind==='image'?'编译绘图工作流':'准备语音参数',()=>run('prepare')));
    if(data.synthetic)actions.append(btn(kind==='image'?'运行合成色卡测试':'运行静音片段测试',()=>run('fixture')));
    liveButton=el('button',kind==='image'?'真实模型生成（未就绪）':'真实语音合成（未就绪）',{type:'button',disabled:'',title:data.resources.reason});liveButton.addEventListener('click',()=>void run('generate').catch(e=>note(e.message)));actions.append(liveButton);form.append(actions);resources();
  }
  async function switchKind(next){if(kind===next)return;if(dirty)await save();if(!current())return;kind=next;revoke();result.replaceChildren();renderForm();note(next==='image'?'绘图工作台':'语音工作台');}
  nav.append(btn('绘图',()=>switchKind('image')),btn('语音',()=>switchKind('voice')),btn('刷新任务',()=>reload(false)));
  form.addEventListener('submit',e=>e.preventDefault());form.addEventListener('input',()=>{dirty=true;});
  async function reload(initial){clearTimeout(timer);const p=++pollId;const d=await api('tools-state',offset?{offset}:{});
    if(!current()||p!==pollId)return;data=d;resources();renderJobs();if(initial){renderForm();status.textContent='';}
    if((d.resources?.active||0)>0||d.recent.some(j=>['queued','running','cancelling'].includes(j.status)))timer=setTimeout(()=>{if(current())void reload(false).catch(e=>note(e.message));},450);
  }
  const observer=new MutationObserver(()=>{if(!pane.isConnected){clearTimeout(timer);revoke();observer.disconnect();}});observer.observe(host,{childList:true});
  await reload(true);
}
