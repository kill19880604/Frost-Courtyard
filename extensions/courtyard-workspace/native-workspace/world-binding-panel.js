// Native bindings use original account/chat/persona fields; scoped UI only.
const el=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
const btn=(label,fn)=>{const b=el('button',label);b.type='button';b.className='cw-button';b.onclick=fn;return b;};
function activationControls(state,fieldset){
 const box=el('fieldset'),legend=el('legend','全局世界书激活规则');box.append(legend);
 const hint=el('p','原版扫描规则：0 次递归限制表示不限；最少激活数与最大递归次数择一。记住这些参数只影响本账号网页聊天（含群），不继承到QQ。');
 box.append(hint);
 const controls={},number=(key,label,min,max)=>{const row=el('label',label+' '),x=el('input');x.type='number';x.min=String(min);x.max=String(max);x.step='1';x.required=true;x.value=String(state[key]);x.setAttribute('aria-label',label);row.append(x);box.append(row);controls[key]=x;};
 const toggle=(key,label)=>{const row=el('label'),x=el('input');x.type='checkbox';x.checked=state[key]===true;x.setAttribute('aria-label',label);row.append(x,document.createTextNode(' '+label));box.append(row);controls[key]=x;};
 number('scanDepth','扫描深度（消息数）',0,1000);number('budgetPercent','世界书上下文预算（%）',1,100);
 number('budgetCap','世界书绝对预算（0为不限）',0,65536);number('minActivations','最少激活条目数',0,100);
 number('minActivationDepthMax','补扫最大深度（0为不限）',0,100);number('maxRecursionSteps','最大递归次数（0为不限）',0,10);
 const row=el('label','插入优先策略 '),strategy=el('select');strategy.setAttribute('aria-label','插入优先策略');
 for(const [v,name] of [['0','混合排序'],['1','角色世界书优先'],['2','全局世界书优先']])strategy.add(new Option(name,v));
 strategy.value=String(state.strategy);row.append(strategy);box.append(row);controls.strategy=strategy;
 toggle('includeNames','扫描时包含发言人名');toggle('recursive','递归扫描');toggle('caseSensitive','区分大小写');
 toggle('matchWholeWords','匹配完整单词');toggle('groupScoring','使用包含分组评分');toggle('overflowAlert','超出世界书预算时提醒');
 for(const [a,b] of [['minActivations','maxRecursionSteps'],['maxRecursionSteps','minActivations']])controls[a].addEventListener('input',()=>{if(Number(controls[a].value)>0&&Number(controls[b].value)>0)controls[b].value='0';});
 box.addEventListener('input',()=>fieldset.dispatchEvent(new Event('change')));
 fieldset.append(box);
 return ()=>{
    for(const c of Object.values(controls))if(!c.checkValidity()){c.reportValidity();throw Error('请检查世界书参数范围。');}
    const patch={};for(const [k,c] of Object.entries(controls)){const v=c.type==='checkbox'?c.checked:Number(c.value);if(v!==state[k])patch[k]=v;}return patch;
 };
}

export function mountWorldBindingPanel(ctx,{kind,scope={},onChanged}={}){
 if(!['global','persona','chat'].includes(kind))throw Error('缺少明确的世界书绑定类型。');
 const {api,alive,say}=ctx;const panel=el('section');panel.className='cw-management-block cw-management-form cw-world-binding';panel.dataset.worldBinding=kind;
 const title={global:'账号全局世界书绑定',persona:'人设世界书绑定',chat:'当前聊天世界书绑定'}[kind];
 const intro={global:'本账号明确选择的全局世界书适用于网页单聊及网页群；QQ不继承。',persona:'按这个头像身份保存；仅活动人设同步原账号镜像，网页群和QQ不继承个人书。',chat:'只修改这份原聊天头中的世界书绑定，原消息、分支及其他会话不变。'}[kind];
 const content=el('div'),status=el('p');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
 panel.append(el('h3',title),el('p',intro),status,content);let dirty=false,busy=false,state=null,held=[];
 const current=()=>alive()&&panel.isConnected;
 function report(s,error=false){if(current()){status.textContent=s;say?.(s,error);}}
 function lock(v){
   ctx.lock?.(v);
   if(v&&!held.length){held=[...(ctx.host?.querySelectorAll('button')??[])].filter(b=>!panel.contains(b)).map(b=>[b,b.disabled]);for(const [b]of held)b.disabled=true;}
   if(!v){for(const [b,was] of held)if(b.isConnected)b.disabled=was;held=[];}
 }
 async function load(){
   busy=true;lock(true);
   try{
      state=await api('world-bindings-read',scope);if(!current())return;
      dirty=false;render();report('已读取当前账号/会话实际绑定。');
   }catch(e){if(current())report(e.message,true);}
   finally{busy=false;if(current())lock(dirty);}
 }
 function render(){
   if(!current())return;content.replaceChildren();
   const list=el('div');list.className='cw-native-list';
   for(const b of state.books){
      const rel=b.kinds.length?b.kinds.join(' / '):'本账号库（未绑定）';
      list.append(el('p',b.name+' · '+rel+(b.available?'':' · 原文件缺失，不会自动替换。')));
   }
   const fieldset=el('fieldset'),legend=el('legend');legend.textContent=kind==='global'?'选择全局书（可多选）':'当前绑定（单选）';fieldset.append(legend);
   const active=kind==='global'?state.global:kind==='persona'?state.persona?.name:state.chat?.name;
   if(active===undefined){content.append(el('p','当前没有可核对的目标身份或会话。'),list);return;}
   let selected=()=>null,activation=()=>({});
   if(kind==='global'){
      const inputs=[];for(const b of state.books){const item=el('label'),x=el('input');x.type='checkbox';x.value=b.name;x.checked=active.includes(b.name);x.disabled=!b.available&&!x.checked;item.append(x,document.createTextNode(' '+b.name+(b.available?'':'（保留旧缺失引用，可明确解绑）')));fieldset.append(item);inputs.push(x);}
      selected=()=>inputs.filter(x=>x.checked).map(x=>x.value);activation=activationControls(state.activation,fieldset);
   }else{
      const x=el('select');x.setAttribute('aria-label',title);x.add(new Option('不绑定',''));
      for(const b of state.books){const option=new Option(b.name+(b.available?'':'（原文件缺失）'),b.name);option.disabled=!b.available&&active!==b.name;x.add(option);}
      x.value=active;fieldset.append(x);selected=()=>x.value;
   }
   if(kind==='persona'&&state.persona.descriptorDiffers)content.append(el('p','原活动人设镜像与保存描述有差异；显示当前实际生效绑定，明确保存后仅统一这个人设。'));
   const controls=el('div');controls.className='cw-world-actions cw-management-actions';
   const save=btn('保存'+title,async()=>{
      if(busy||!dirty||!current())return;let pendingActivation;try{if(kind==='global')pendingActivation=activation();}catch(e){report(e.message,true);return;}busy=true;fieldset.disabled=true;save.disabled=true;discard.disabled=true;lock(true);
      try{
        const value=selected();let result;
        if(kind==='global')result=await api('world-global-save',{revision:state.settingsRevision,names:value,activation:pendingActivation,operationId:crypto.randomUUID()});
        else if(kind==='persona')result=await api('world-persona-save',{revision:state.settingsRevision,avatarId:state.persona.id,name:value,operationId:crypto.randomUUID()});
        else result=await api('world-chat-save',{...scope,revision:state.chat.revision,name:value});
        if(!current())return;dirty=false;lock(false);
        if(onChanged)await onChanged(result);
        if(current()){await load();report('已核对并保存原世界书绑定。');}
      }catch(e){if(current())report(e.message+'；当前选择仍在，未自动覆盖他人的版本。',true);}
      finally{busy=false;if(current()){fieldset.disabled=false;save.disabled=!dirty;discard.disabled=false;lock(dirty);}}
   });
   const discard=btn('放弃未保存选择并重新读取',()=>{if(busy)return;dirty=false;void load();});
   save.disabled=true;fieldset.addEventListener('change',()=>{if(!current()||busy)return;dirty=true;save.disabled=false;lock(true);report('绑定选择尚未保存。');});
   controls.append(save,discard);content.append(fieldset,controls,list);
 }
 // Let caller insert the returned element before checking current() for the first response.
 queueMicrotask(()=>{if(current())void load();});return panel;
}
