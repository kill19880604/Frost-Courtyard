// Account-native UI over the existing role preset store and configuration resolver.
import {cwConfirm} from './modal.js';
import {groupModels,agySelection,agyBase} from './model-catalog.js';
const el=(tag,t='')=>{const n=document.createElement(tag);if(t)n.textContent=t;return n;};
const button=(t,fn)=>{const b=el('button',t);b.type='button';b.className='cw-button';b.onclick=fn;return b;};
const row=(...nodes)=>{const n=el('div');n.className='cw-native-actions cw-inline-actions';n.append(...nodes);return n;};
const field=(label,input)=>{const n=el('label');n.className='cw-native-search';n.append(el('span',label),input);return n;};
const select=(values,v)=>{const n=el('select');for(const [id,name] of values)n.add(new Option(name,id));n.value=v??'';return n;};
const modes=[['off','关闭'],['preview','快速'],['quality','高质量']];
const efforts=['auto','none','minimal','low','medium','high','xhigh','max','ultra'];
const labels={source:'模型连接',model:'模型 ID',effort:'思考强度',voiceProfileId:'音色',voiceMode:'语音档',voiceSpeed:'语速',imageMode:'绘图档',drawingEngine:'工作台绘图引擎',drawingMotif:'工作台画面母题',webSearch:'公开关键词检索',contextK:'自动压缩阈值（K tokens）'};
const defaultValue={source:'inherit',model:'',effort:'auto',voiceProfileId:'',voiceMode:'off',voiceSpeed:1,imageMode:'off',drawingEngine:'',drawingMotif:'',webSearch:false,contextK:256};
const providers=[['inherit','继承账号模型'],['custom','自定义 / OpenAI 兼容'],['deepseek','DeepSeek'],['agy','Antigravity'],['work','Work']];
const num=(v,min,max,step)=>{const n=el('input');n.type='number';n.value=String(v);n.min=min;n.max=max;n.step=step;n.required=true;return n;};
function input(v,max){const n=el('input');n.type='text';n.value=v??'';n.maxLength=max;return n;}
function checkbox(v){const n=el('input');n.type='checkbox';n.checked=v===true;return n;}
function effectiveLabel(d){return d.config.model+' · '+d.config.effort+' · '+({turn_override:'本次',session:'会话',character_preset:'角色默认',app_default:'账号默认'}[d.provenance.model]??'当前配置')+' · 压缩 '+d.config.contextK+' K';}
export async function showNativePresets(ctx){
 const {host,api,say,alive}=ctx;const box=el('section');box.className='cw-frost-management cw-frost-preset-page';box.dataset.nativePresets='v1';const status=el('p'),list=el('div'),edit=el('div'),right=el('aside'),left=el('section'),layout=el('div');status.setAttribute('role','status');status.className='cw-management-note';layout.className='cw-preset-layout';list.className='cw-preset-list';edit.className='cw-preset-edit';right.className='cw-preset-form';
 left.append(el('h3','已保存的角色配置'),el('p','保存模型、音色与工作流组合；删除预设不影响原位聊天记录。'),status,list,edit);layout.append(left,right);box.append(layout);host.replaceChildren(box);
 const current=()=>alive()&&box.isConnected,report=(s,e=false)=>{if(current()){status.textContent=s;say?.(s,e);}};
 let data,options,settings,voices=[],busy=false,dirty=false;
 function lock(v){ctx.lock?.(v);for(const b of [...list.querySelectorAll('button'),...right.querySelectorAll('button')])b.disabled=v||data?.readonly===true||(b.textContent==='保存当前配置'&&!ctx.currentSoloPresetScope?.());}
 const load=async()=>{busy=true;lock(true);try{
    [data,options,settings]=await Promise.all([api('presets-list',{}),api('presets-options',{}),api('settings-read',{})]);
    const v=await api('voice-profile-list',{}).catch(()=>null);voices=v?.profiles||[];
    if(current()){dirty=false;edit.replaceChildren();render();report(data.readonly?'当前没有唯一预设写者，只读显示旧组合。':'原位预设已读取。');}
 }catch(e){report(e.message,true);}finally{busy=false;if(current())lock(dirty);}};
 function render(){
    list.replaceChildren();right.replaceChildren();if(!data)return;const add=button('新建角色预设',()=>open(null));add.disabled=data.readonly===true;list.append(row(add));
    const scope=ctx.currentSoloPresetScope?.(),name=input('',80);name.placeholder='例如：日常聊天与配图';const role=select(options.roles.map(x=>[x.id,x.label]),scope?.roleId||'');role.disabled=true;
    const saveCurrent=button('保存当前配置',()=>void capture(name.value.trim()));saveCurrent.classList.add('cw-primary');saveCurrent.disabled=data.readonly===true||!scope;
    right.append(el('h3','保存当前配置'),field('预设名称',name),field('角色',role),el('p',scope?'使用目前明确打开的原单聊配置。确认前不会修改原资料。':'先进入一个原单聊，即可保存其真实当前组合。'),saveCurrent);
    for(const p of data.presets){const card=el('article');card.className='cw-preset-row';card.append(el('h4',p.name+(p.isCharacterDefault?'（角色默认）':'')),el('p',(options.roles.find(r=>r.id===p.character)?.label||p.character)+' · '+(p.source==='inherit'?'继承账号模型':p.model||'原模型待确认')+' · '+(p.effort||'auto')));
      if(p.unsupported||p.roleUnavailable)card.append(el('p','此原预设或角色已缺失/存在未知字段，不会自动改写。'));
      const controls=row();if(!p.unsupported&&!p.roleUnavailable)controls.append(button('打开角色并应用',()=>void openApply(p)),button('编辑预设',()=>open(p)));
      controls.append(button('删除预设',async()=>{if(busy||dirty||data.readonly)return;if(!await cwConfirm({title:'删除角色预设',message:'只删除“'+p.name+'”这份配置组合。已有会话日志和独立会话设置保留。',confirmText:'删除预设',danger:true})||!current())return;
       busy=true;lock(true);try{data=await api('presets-delete',{id:p.id,revision:data.revision});render();report('已删除原预设。');}catch(e){report(e.message,true);}finally{busy=false;lock(false);}}));card.append(controls);list.append(card);}
 }

 async function capture(capturedName=''){
   if(busy||dirty||data.readonly)return;const currentScope=ctx.currentSoloPresetScope?.();if(!currentScope)return report('先打开一个明确的角色聊天记录，再保存当前配置。',true);
   busy=true;lock(true);let saved;try{saved=await api('presets-capture',currentScope);}catch(e){report(e.message,true);}finally{busy=false;if(current())lock(false);}
   if(current()&&saved){if(saved.roleId!==currentScope.roleId||saved.historyId!==currentScope.historyId||saved.historyRevision!==currentScope.revision)return report('原会话读取回执不匹配。',true);open(null,{...saved.config,character:saved.roleId,...(capturedName?{name:capturedName}:{})});}
 }
 async function openApply(p){
   if(busy||dirty||data.readonly)return;busy=true;lock(true);let histories;
   try{histories=await api('history-list',{roleId:p.character});}catch(e){report(e.message,true);}finally{busy=false;if(current())lock(false);}
   if(!current()||!histories)return;if(!histories.length){report('此角色还没有可应用的原单聊。请先打开角色并建立聊天。');return ctx.openRoleHistory?.(p.character);}
   dirty=true;lock(true);edit.replaceChildren();const currentScope=ctx.currentSoloPresetScope?.();const exact=currentScope?.roleId===p.character&&histories.some(r=>r.id===currentScope.historyId)?currentScope.historyId:'';
   const choice=select([['','明确选择原会话'],...histories.map(h=>[h.id,h.label+' · '+h.id])],exact);
   const apply=button('确认应用并打开',async()=>{if(busy||!choice.value||!histories.some(h=>h.id===choice.value))return;busy=true;apply.disabled=cancel.disabled=true;
      try{const historyId=choice.value,history=await api('history-window',{roleId:p.character,historyId,limit:1});if(history.roleId!==p.character||history.historyId!==historyId)throw Error('原会话回执不同，未应用。');
        const effective=await api('presets-effective',{roleId:p.character,historyId,turnPresetId:p.id});if(!effective.config||!effective.presets.some(x=>x.id===p.id&&!x.unsupported))throw Error('原预设已不存在或无法使用。');
        const result=await api('presets-apply',{roleId:p.character,historyId,revision:history.revision,settingsRevision:effective.settingsRevision,presetRevision:effective.roleRevision,presetId:p.id,operationId:crypto.randomUUID()});
        if(!current())return;dirty=false;edit.replaceChildren();lock(false);report(result.voicePending?'已应用到所选原会话，音色仍待本机语音服务确认。':'已应用到所选原会话。');await ctx.openSolo?.(p.character,historyId);
      }catch(e){report(e.message+'；未自动改用另一会话或模型。',true);}finally{busy=false;if(current()){apply.disabled=!choice.value;cancel.disabled=false;lock(dirty);}}});
   const cancel=button('取消应用',()=>{if(busy)return;dirty=false;edit.replaceChildren();lock(false);});apply.disabled=!choice.value;choice.onchange=()=>{apply.disabled=!choice.value;};
   edit.append(el('h3','打开角色并应用'),el('p',p.name+' · '+(options.roles.find(r=>r.id===p.character)?.label||p.character)+'；明确选择此角色的原单聊，不影响其他角色或历史。'),field('应用到原会话',choice),row(apply,cancel));choice.focus();
 }

 function open(existing,captured=null){
   if(busy||dirty||data.readonly)return;dirty=true;lock(true);edit.replaceChildren();const form=el('form'),v={...defaultValue,...options.defaults,...captured,...existing},name=input(v.name,80);name.required=true;
   const role=select(options.roles.map(x=>[x.id,x.label+' · '+x.id]),v.character||options.roles[0]?.id),def=checkbox(v.isCharacterDefault);if(captured)role.disabled=true;
   const extra=(choices,id)=>id&&!choices.some(x=>x[0]===id)?[...choices,[id,id+'（原值）']]:choices;
   const controls={source:select(providers,v.source),model:input(v.model,120),effort:select(efforts.map(x=>[x,x]),v.effort),voiceProfileId:select(extra([['','继承本机音色'],...voices.map(x=>[x.id,x.name])],v.voiceProfileId),v.voiceProfileId),voiceMode:select(modes,v.voiceMode),voiceSpeed:num(v.voiceSpeed,.5,2,.05),imageMode:select(modes,v.imageMode),
     drawingEngine:select(extra([['','继承默认'],...options.drawingEngines.map(x=>[x.id,x.label])],v.drawingEngine),v.drawingEngine),drawingMotif:select(extra([['','继承默认'],...options.drawingMotifs.map(x=>[x.id,x.label])],v.drawingMotif),v.drawingMotif),webSearch:checkbox(v.webSearch),contextK:num(v.contextK,8,2048,1)};
   form.className='cw-preset-edit cw-management-form';form.append(el('h3',existing?'修改原预设':captured?'保存当前配置':'新建预设'),field('预设名称',name),field('所属角色',role),field('设为角色默认',def));
   const enabled={},sections={};for(const [k,n]of Object.entries(controls)){const c=['source','model','effort'].includes(k)?'角色与模型':['webSearch','contextK'].includes(k)?'联网与记忆':'图片与语音';if(!sections[c]){const panel=el('section');panel.className='cw-preset-config-group';panel.append(el('h4',c));const fields=el('div');fields.className='cw-preset-config-fields';panel.append(fields);form.append(panel);sections[c]=fields;}const inherit=checkbox(v.overrides?.[k]!==false);enabled[k]=inherit;const label=el('label');label.className='cw-preset-check cw-check';label.append(inherit,document.createTextNode(' 本预设覆盖此字段'));const group=el('fieldset');group.className='cw-preset-config-field';group.append(field(labels[k],n),label);sections[c].append(group);}
   const known=select([['','选择已保存型号或填写模型 ID']],'');known.setAttribute('aria-label','选择已保存型号');const catalogBtn=button('读取已核验的 ACP 模型',()=>void discover()),modelNote=el('p','型号建议来自当前账号已保存选择与本地组合；不代表连接已核验。');let acpGroups=null;
   const savedEffort=id=>settings?.savedEfforts?.[id]||(settings?.modelId===id?settings.effort:'auto');
   const choices=()=>{const s=controls.source.value,suggestions=new Set([settings?.savedSelections?.[s],...(data?.presets||[]).filter(p=>!p.unsupported&&p.source===s).map(p=>p.model)].filter(Boolean));if(settings?.source===s&&settings.modelId)suggestions.add(settings.modelId);
     if(s==='deepseek')for(const id of ['deepseek-flash','deepseek-v4-pro'])suggestions.add(id);
     const rows=[...suggestions].map(id=>[id,id+'（已保存或已知 ID）']);if(s==='agy'&&acpGroups)for(const g of acpGroups.values())rows.push(['verified:'+g.id,g.name+'（已核 ACP）']);return rows;
   };
   function updateLevels(preferred=controls.effort.value){
     const s=controls.source.value,verified=s==='agy'&&acpGroups?.get(agyBase(controls.model.value));let values=s==='inherit'?['auto']:s==='deepseek'?['auto','none','low','high','max']:verified?agySelection(controls.model.value,preferred,acpGroups).levels:efforts;
     const prior=preferred&&efforts.includes(preferred)?preferred:'auto';
     const rows=values.map(x=>[x,x]);if(!values.includes(prior))rows.push([prior,prior+'（原值未核）']);controls.effort.replaceChildren(...rows.map(([id,label])=>new Option(label,id)));controls.effort.value=s==='inherit'?'auto':prior;controls.effort.disabled=s==='inherit';
   }
   function update(sourceChanged=false){const s=controls.source.value;controls.model.disabled=s==='inherit';controls.model.required=!controls.model.disabled;known.disabled=controls.model.disabled;catalogBtn.hidden=s!=='agy';
     if(sourceChanged){controls.model.value=settings?.savedSelections?.[s]||(settings?.source===s?settings.modelId:'')||'';updateLevels(savedEffort(controls.model.value));}else updateLevels();
     known.replaceChildren(new Option('选择已保存型号或填写模型 ID',''),...choices().map(([id,label])=>new Option(label,id)));if(choices().some(([id])=>id===controls.model.value))known.value=controls.model.value;else known.value='';
   }
   controls.source.onchange=()=>update(true);controls.model.onchange=()=>{update();};known.onchange=()=>{if(!known.value)return;if(known.value.startsWith('verified:')&&controls.source.value==='agy'&&acpGroups){const pick=agySelection(known.value.slice(9),controls.effort.value,acpGroups);controls.model.value=pick.modelId;updateLevels(pick.effort);}else{controls.model.value=known.value;updateLevels(savedEffort(known.value));}};
   controls.effort.onchange=()=>{if(controls.source.value==='agy'&&acpGroups?.has(agyBase(controls.model.value))&&controls.effort.value!=='auto'){const pick=agySelection(controls.model.value,controls.effort.value,acpGroups);if(pick.effort===controls.effort.value)controls.model.value=pick.modelId;}};
   async function discover(){if(!current()||controls.source.value!=='agy'||catalogBtn.disabled)return;catalogBtn.disabled=true;try{const r=await api('provider-admin-status',{provider:'agy'});if(!current()||!form.isConnected||controls.source.value!=='agy')return;if(r?.modelsVerified!==true||!Array.isArray(r.models)||!r.models.length)throw Error('暂无已核验的 ACP 型号；原选择未改变。');acpGroups=groupModels(r.models);update();modelNote.textContent='已读取本机已核型号与实际档位；请选择明确型号，不会登录或调用模型。';}catch(e){if(current()&&form.isConnected)modelNote.textContent=e.message;}finally{catalogBtn.disabled=false;}}
   const modelGroup=controls.model.closest('fieldset');modelGroup?.append(field('已有模型选择',known),catalogBtn,modelNote);update();
   const cancel=button('放弃并返回',()=>{if(busy)return;dirty=false;edit.replaceChildren();lock(false);report('已放弃未保存组合。');}),save=button('保存组合',async()=>{
     if(busy||!form.reportValidity()||!role.value)return;
     const p={...(existing?{id:existing.id}:{}),name:name.value.trim(),character:role.value,isCharacterDefault:def.checked,overrides:Object.fromEntries(Object.entries(enabled).map(([k,n])=>[k,n.checked]))};
     for(const [k,n]of Object.entries(controls))p[k]=n.type==='checkbox'?n.checked:n.type==='number'?Number(n.value):n.value;if(p.source==='inherit')p.model='';
     const replaces=def.checked&&data.presets.some(x=>x.character===p.character&&x.id!==p.id&&x.isCharacterDefault);
     if(replaces&&!await cwConfirm({title:'替换角色默认预设',message:'将此组合设为该角色的新默认。旧组合本身仍保留。',confirmText:'替换默认'})||!current())return;
     busy=true;save.disabled=cancel.disabled=true;try{data=await api('presets-save',{preset:p,revision:data.revision,...(replaces?{confirmReplaceDefault:true}:{})});if(!current())return;dirty=false;edit.replaceChildren();render();report('预设已保存到原有工作区索引。');}catch(e){report(e.message+'；编辑内容仍保留。',true);}finally{busy=false;if(current()){save.disabled=cancel.disabled=false;lock(dirty);}}
   });form.addEventListener('submit',e=>{e.preventDefault();save.click();});form.append(row(save,cancel));edit.append(form);name.focus();
 }
 await load();
 return ()=>ctx.lock?.(false);
}
// One turn selector from the actual role/session lease. Group changes re-read the role data;
// it never applies a solo session override to a group or uses another role's presets.
export function mountNativeTurnPreset(ctx,{scope,onChange,onApplied}={}){
 const {api,alive,say}=ctx;const node=el('section');node.className='cw-native-card';node.dataset.turnPreset='v1';const choice=el('select');choice.setAttribute('aria-label','本次对话预设');choice.add(new Option('按当前会话优先级（默认）',''));
 const status=el('p','正在读取实际角色预设…');status.setAttribute('role','status');node.append(el('h3','角色与本次预设'),field('本次对话预设',choice),status);
 let data=null,seq=0,busy=false,disabled=false,selection=null;
 const current=()=>alive()&&node.isConnected;const note=(s,e=false)=>{if(current()){status.textContent=s;if(e)say?.(s,true);}};
 const emit=()=>onChange?.(selection);const apply=button('应用所选组合到此会话',()=>void mutate(true)),clear=button('清除当前会话覆盖',()=>void mutate(false));
 const update=()=>{choice.disabled=disabled||busy||!data;apply.disabled=disabled||busy||!data?.config||!selection;clear.disabled=disabled||busy||!data?.sessionApplied;};
 async function refresh(reset=true){
    const token=++seq,prior=reset?'':choice.value,where=scope();data=null;selection=null;emit();busy=true;update();
    try{const {revision,...base}=where;const v=await api('presets-effective',{...base,...(prior?{turnPresetId:prior}:{})});if(!current()||token!==seq)return;data=v;choice.replaceChildren(new Option('按当前会话优先级（默认）',''));
      for(const p of v.presets){const o=new Option(p.name+(p.isCharacterDefault?'（角色默认）':'')+(p.unsupported?'（原配置待核）':''),p.id);o.disabled=p.unsupported===true;choice.add(o);}choice.value=prior;selection=choice.value?{turnPresetId:choice.value,turnPresetRevision:v.roleRevision}:null;emit();if(v.config)note('实际生效 '+effectiveLabel(v));else note((v.unavailableReason||'原预设需要核对。')+' 可明确清除会话覆盖或在预设库修订，未选择其他模型。',true);}
    catch(e){if(current()&&token===seq)note(e.message,true);}finally{if(token===seq){busy=false;update();}}
 }
 choice.onchange=()=>void refresh(false);
 async function mutate(set){
   if(disabled||busy||!data||set&&!selection)return;const w=scope();if(w.groupId)return;busy=true;update();ctx.lock?.(true);
   try{const value=await api(set?'presets-apply':'presets-clear-session',{roleId:w.roleId,historyId:w.historyId,revision:w.revision,settingsRevision:data.settingsRevision,operationId:crypto.randomUUID(),...(set?{presetId:selection.turnPresetId,presetRevision:selection.turnPresetRevision}:{})});
     if(current()){if(value.voicePending)say?.('组合已应用；所选音色仍待本机语音服务实际应用。');await onApplied?.(value);if(current())await refresh(true);}}
   catch(e){note(e.message,true);}finally{busy=false;if(current()){ctx.lock?.(false);update();}}
 }
 if(!scope().groupId)node.append(row(apply,clear));else node.append(el('p','网页群只使用当前发言角色的默认与本次明确选择；不套用另一单聊的设置。'));
 queueMicrotask(()=>{if(current())void refresh();});return {node,refresh:()=>refresh(true),setDisabled(v){disabled=!!v;update();},selection:()=>selection,ready:()=>!busy&&!!data?.config};
}

