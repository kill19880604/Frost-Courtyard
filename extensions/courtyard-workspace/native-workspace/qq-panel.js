// Native QQ workspace. Navigation only queries the authenticated coordinator; no auto prepare,
// login, external message, credential display, or direct Bridge connection.
import {groupModels,agySelection,agyBase} from './model-catalog.js';
import {mountAgyPolicyControls} from './connection-admin-panel.js';
// Ephemeral like the original panel: never persist plaintext draft across restarts.
const manualDrafts=new Map();
const e=(tag,s='')=>Object.assign(document.createElement(tag),{textContent:s});
const box=(name,...nodes)=>{const n=e('section');n.className='cw-native-card';n.append(e('h2',name),...nodes);return n;};
const bar=(...nodes)=>{const n=e('div');n.className='cw-native-actions';n.append(...nodes);return n;};
const button=(s,f)=>{const n=e('button',s);n.type='button';n.onclick=f;return n;};
const field=(s,v,type='text',options)=>{const l=e('label'),x=e(options?'select':'input');l.className='cw-native-search';l.append(e('span',s),x);
 if(options)for(const [id,name]of options)x.append(new Option(name,id));else x.type=type;
 if(type==='checkbox')x.checked=!!v;else x.value=v??'';return {l,x};};
const labels={queued:'等待',working:'处理中',sending:'正在发送',held:'暂停待核对',review:'需人工核对',failed:'失败',done:'完成',skipped:'已取消'};
const modes=[['off','不启用'],['preview','快速'],['quality','高质量']];
const sources=[['inherit','跟随已保存模型'],['custom','自定义兼容接口'],['deepseek','DeepSeek'],['agy','Antigravity'],['work','ChatGPT Work']];
const efforts=['auto','none','minimal','low','medium','high','xhigh','max','ultra'].map(x=>[x,x]);
const finite=(n,d)=>Number.isFinite(n)?n:d;
export async function showNativeQQ(ctx,{bindingId=null,account=null}={}){
 const {host,api,say,alive}=ctx;let state=null,conn=null,login=null,contacts=[],page='status',busy=false,dirty=false,contactQuery='',contactFilter='all';
 const locked=v=>{dirty=v;ctx.lock(v||busy);};
 const run=f=>async(...args)=>{if(busy||!alive())return;busy=true;ctx.lock(true);host.inert=true;
  try{await f(...args);}catch(err){if(alive())say(err?.message||'QQ 操作未完成，未切换账号。',true);}
  finally{busy=false;ctx.lock(dirty);host.inert=false;}};
 function readScope(){const a=state?.account||state?.preferenceAccount;if(!/^\d{5,13}$/.test(a||'')||!Number.isSafeInteger(state?.revision)||state.revision<0)throw Error('没有核验的 QQ 账号版本，请先刷新。');
  if(state.account&&state.preferenceAccount&&state.account!==state.preferenceAccount)throw Error('活动账号与已保存设置不一致，未套用另一个账号。');
  return {qqAccount:a,revision:state.revision};}
 function readLoginScope(){const a=state?.account||state?.preferenceAccount||'';if(a&&!/^\d{5,13}$/.test(a)||!Number.isSafeInteger(state?.revision)||state.revision<0||state.account&&state.preferenceAccount&&state.account!==state.preferenceAccount)throw Error('当前 QQ 账号代次尚未核验。');return {qqAccount:a,revision:state.revision};}
 function approvedControl(v){if(typeof v!=='string'||v.length>140)return null;try{const u=new URL(v);return u.protocol==='http:'&&['127.0.0.1','localhost'].includes(u.hostname)&&!u.username&&!u.password&&!u.search&&!u.hash&&(u.port==='3080'&&u.pathname==='/'||u.port==='6099'&&['/webui','/webui/'].includes(u.pathname))?u.href:null;}catch{return null;}}
 async function load(renderNow=true){const [s,c]=await Promise.all([api('qq-state'),api('qq-connection')]);if(!alive())return;
   if(!s||!Array.isArray(s.bindings)||!Array.isArray(s.jobs)||!Array.isArray(s.characters)||typeof s.synthetic!=='boolean')throw Error('QQ 协调器没有提供完整状态。');
   const old=state;state=s;conn=c;login=null;
   try{const scope=readLoginScope(),v=await api('qq-login-state',scope);if(!alive())return;if(v?.account!==scope.qqAccount||v?.revision!==scope.revision||typeof v.canOpenControl!=='boolean'||v.canQr!==false||v.canRestore!==false)throw Error();login=v;}catch{}
   if(old&&(old.account!==s.account||old.preferenceAccount!==s.preferenceAccount))contacts=[];
   if(renderNow)render();
 }
 function replace(s){if(!s||!Array.isArray(s.bindings)||!Array.isArray(s.jobs))throw Error('未取得新的 QQ 版本。');state=s;locked(false);render();}
 function confirm(label,description,action){const p=box(label,e('p',description));const yes=button(label,run(async()=>{await action();if(p.isConnected)p.remove();})),no=button('取消',()=>{p.remove();locked(false);});p.append(bar(yes,no));host.append(p);locked(true);yes.focus();}
 function tab(title,target){const b=button(title,()=>{if(dirty)return;page=target;render();});b.setAttribute('aria-current',page===target?'page':'false');return b;}
 function top(){const header=box(state.synthetic?'QQ 隔离验收工作台':'QQ 机器人工作台',e('p',state.synthetic?'本次连接只针对隔离测试环境，不会连接真实 QQ 或发送到外部。':'这里管理本机已核验 QQ 协调器，不显示登录密钥。'));
  const tabs=bar(tab('账号与连接','status'),tab('会话与角色绑定','bindings'),tab('队列与送达核对','queue'));
  tabs.setAttribute('aria-label','QQ 配置页');header.append(tabs,button('刷新 QQ 本机状态',run(()=>load())));return header;
 }
 function status(){
  let scoped=true;try{readScope();}catch{scoped=false;}
  const info=box('连接状态',e('p',state.online?'已连接 QQ 协调器报告的账号':'QQ 当前未连接'),
    e('p','活动账号：'+(state.account||'尚未连接')+' · 保存设置账号：'+(state.preferenceAccount||'尚未建立')),e('p','实际回复：'+(state.enabled?'正在接收回复任务':'暂停')+'；保存意图：'+(state.desiredEnabled?'开启':'暂停')),
    e('p','模式：'+(conn?.backend?.mode||state.backend?.mode||'未确认')+'；提供方：'+(conn?.provider||state.backend?.provider||'未确认')+'；传输：'+(conn?.transport||state.backend?.transport||'未确认')),
    e('p','已配置本机端点：'+(conn?.endpoint||state.backend?.endpoint||'未确认')+' · 连接凭据：'+(conn?.tokenConfigured?'已配置':'未确认')),
    e('p',conn?.connected?'传输已连接':state.preparing?'正在准备连接':'暂未启动传输'));
  const prepare=button('准备 QQ 连接',()=>confirm('确认启动已配置 QQ 连接',state.synthetic?'仅准备本次隔离连接，不会联系真实 QQ。':'会使用当前已保存的本机 QQ 协议设置。不会选择其他账号或自动重发待核对消息。',async()=>{await api('qq-prepare',{confirmed:true});await load();say('已请求准备连接；实际状态以协调器回执为准。');}));prepare.disabled=!!state.preparing||!!state.online;
  const enabled=!state.desiredEnabled,enable=button(enabled?'启用自动回复':'暂停自动回复',()=>confirm(enabled?'确认启用回复':'确认暂停回复',enabled?'启用明确授权的已绑定会话；不意味着历史待核对消息会自动重发。':'停止接收新的待回复任务。运行中的任务及送达状态请单独核对。',async()=>{replace(await api('qq-enabled',{...readScope(),enabled}));say(enabled?'已保存启用设置。':'已保存暂停设置。');}));
  enable.disabled=!scoped;info.append(bar(prepare,enable));if(state.error)info.append(e('p',state.error));host.append(info);
  const loginText=state.synthetic?'隔离验收禁止打开外部 QQ 客户端控制页。':login?.mode==='external-control'?'扫码、首次登录和账号恢复由已配置的 QQ 协议组件负责；本窗口只提供明确的外部本机控制入口，不冒充组件登录。':'该组件本机控制地址尚未确认；请在组件自身窗口处理扫码或账号恢复。';
  const access=box('QQ 登录 / 扫码 / 账号恢复',e('p',loginText),e('p','本窗口不会自动扫码、恢复账号、打开另一个账号或显示登录密钥。'));
  access.dataset.qqLogin=state.synthetic?'synthetic-disabled':login?.mode||'unavailable';
  if(!state.synthetic&&login?.canOpenControl===true){const open=button('准备打开本机 QQ 组件控制页',()=>confirm('确认打开本机组件控制页','此动作只请求已配置的本机控制地址。实际登录和扫码必须由你在组件页面操作。',async()=>{const scope=readLoginScope(),v=await api('qq-login-action',{...scope,action:'open-control',confirmed:true}),u=approvedControl(v?.controlUrl);if(!u||v.account!==scope.qqAccount||v.revision!==scope.revision||v.canOpenControl!==true||!access.isConnected)throw Error('当前组件控制地址或账号代次未通过核验。');const a=e('a','前往已确认的本机控制页');a.href=u;a.target='_blank';a.rel='noopener noreferrer';access.append(a);say('已核验本机地址，点击链接后由你在组件自身页面登录。');}));access.append(open);}else{const unavailable=button('本机组件登录入口暂不可用',()=>{});unavailable.disabled=true;access.append(unavailable);}
  host.append(access);
 }
 function bindingView(){
  let scope;try{scope=readScope();}catch{scope=null;}
  const list=e('div');list.className='cw-native-list';const search=field('搜索 QQ 好友或群名称、号码',contactQuery,'search'),filter=field('联系人类别',contactFilter,'text',[['all','全部好友与群'],['private','仅好友'],['group','仅群聊']]);const matched=row=>(contactFilter==='all'||row.kind===contactFilter)&&(!contactQuery||[row.label,row.target].some(x=>String(x||'').toLocaleLowerCase().includes(contactQuery.toLocaleLowerCase())));
  function renderBindings(){list.replaceChildren();for(const b of state.bindings.filter(matched)){const x=button((b.label||b.target)+' · '+(b.kind==='group'?'群聊':'私聊')+' · '+(b.enabled?'已启用':'已暂停'),()=>editBinding(b));x.dataset.qqBinding=b.id;x.append(e('small',b.character+' · '+(b.model||'继承模型')));x.disabled=!scope;const h=button('查看 '+(b.label||b.target)+' 的 QQ 历史',run(()=>viewHistory(b)));h.disabled=!scope;list.append(bar(x,h));}
  if(!state.bindings.filter(matched).length)list.append(e('p',state.bindings.length?'未找到符合条件的已绑定会话。':'尚无此账号的已绑定会话。'));}
  const add=button('添加会话绑定',()=>editBinding(null));add.disabled=!scope||!state.characters.length;
  const contactList=e('div');contactList.className='cw-native-list';const sync=refresh=>run(async()=>{const r=await api('qq-contacts',{...readScope(),refresh});if(!alive())return;if(r.account!==readScope().qqAccount)throw Error('联系人账号不一致。');contacts=r.contacts??[];render();say(r.errors?.length?'部分联系人当前不可读。':'仅显示本账号联系人。');});
  const read=button('读取本机联系人',sync(false)),refresh=button('显式同步 QQ 联系人',()=>confirm('确认同步当前 QQ 联系人',state.synthetic?'只使用本机隔离连接。':'使用当前已连接 QQ 账号读取联系人列表。',async()=>{const r=await api('qq-contacts',{...readScope(),refresh:true});if(r.account!==readScope().qqAccount)throw Error('联系人账号不一致。');contacts=r.contacts??[];locked(false);render();say('联系人同步已完成。');}));
  read.disabled=refresh.disabled=!scope;
  function renderContacts(){contactList.replaceChildren();for(const c of contacts.filter(matched)){const x=button((c.label||c.target)+' · '+c.target,()=>editBinding(null,c));x.dataset.qqContact=c.id||c.target;x.disabled=!scope||!state.characters.length;contactList.append(x);}if(!contacts.filter(matched).length)contactList.append(e('p',contacts.length?'未找到符合条件的好友或群。':'尚未读取本账号联系人。'));}
  search.x.oninput=()=>{contactQuery=search.x.value.trim();renderBindings();renderContacts();};filter.x.onchange=()=>{contactFilter=filter.x.value;renderBindings();renderContacts();};renderBindings();renderContacts();
  host.append(box('好友与群筛选',search.l,filter.l),box('已保存会话',list,add),box('当前账号联系人',bar(read,refresh),contactList));
  const selection=field('自检使用已保存会话',state.bindings[0]?.id||'','text',state.bindings.map(b=>[b.id,b.label||b.target]));const model=field('自检模型','session','text',[['session','使用该会话当前模型'],['deepseek-flash','DeepSeek Flash']]);
  const diagnostic=box('工具自检',e('p',state.synthetic?'隔离只在注入合成模型及工具时开放，不连接外部。':'本机固定测试检索、绘图与语音三项工具，不使用好友/群聊历史，不向 QQ 发送。真实模型及检索可能计费；仅明确确认才开始。'),selection.l,model.l);
  const runTest=button('启动工具自检',()=>confirm('确认运行本机工具自检','仅测试这份明确选择的本机模型与工具，不会向 QQ 发消息。',async()=>{const r=await api('qq-test-start',{...readScope(),id:selection.x.value,testModel:model.x.value,confirmed:true});if(!r?.id)throw Error('未取得自检任务回执。');page='queue';await load();say('工具自检已登记，在队列内查看实际执行记录。');}));
  const syncTest=()=>{const selected=state.bindings.find(b=>b.id===selection.x.value);runTest.disabled=!scope||!state.selfTest?.available||!selected||model.x.value==='session'&&selected.effectiveSource==='agy'||model.x.value==='deepseek-flash'&&!state.selfTest?.deepSeekConfigured;};selection.x.onchange=model.x.onchange=syncTest;syncTest();diagnostic.append(runTest);host.append(diagnostic);
 }

 async function viewHistory(binding,cursor=null){
   const scope=readScope(),r=await api('qq-history',{...scope,id:binding.id,...(cursor?{historyRevision:cursor.historyRevision,end:cursor.end}:{})});if(!alive())return;
   if(r.account!==scope.qqAccount||r.id!==binding.id||!Array.isArray(r.rows)||typeof r.historyRevision!=='string')throw Error('QQ 原历史回执不属于当前绑定。');
   const rows=e('div');rows.className='cw-native-library';const back=button('返回 QQ 绑定列表',()=>{page='bindings';render();});
   const older=button('更早 QQ 消息',run(()=>viewHistory(binding,{historyRevision:r.historyRevision,end:r.start})));older.disabled=!r.hasOlder;
   const newer=button('刷新最新 QQ 历史',run(()=>viewHistory(binding)));const header=box(binding.label||binding.target,e('p','当前 QQ 账号：'+r.account+' · '+(r.associated?'原已关联历史（只读）':'原绑定历史（只读）')),e('p','记录总数 '+r.total+' · 当前 '+r.start+'–'+r.end),bar(back,older,newer));
   if(binding.canAssociateLegacyHistory&&!r.associated){const attach=button('关联本账号的旧历史',()=>confirm('确认关联本账号旧历史','只沿用本账号、联系人及同角色原记录；不移动或覆盖文件，当前非空拒绝合并。',async()=>{const s=await api('qq-associate-history',{...readScope(),id:binding.id,confirmed:true});state=s;await viewHistory(s.bindings.find(x=>x.id===binding.id));say('已关联原会话历史，未覆盖旧文件。');}));attach.disabled=!state.online;header.append(attach);}
   const context=box('上下文压缩');const detail=button('查看当前上下文与历史摘要',run(async()=>{const c=await api('qq-context',{...readScope(),id:binding.id});if(!context.isConnected)return;const summary=e('textarea');summary.readOnly=true;summary.rows=4;summary.setAttribute('aria-label','QQ 会话历史摘要');summary.value=c.summary||'还没有生成摘要。';const compact=button('压缩此会话',()=>confirm('确认压缩此会话','用当前已保存会话模型整理本机历史摘要，可能产生模型计费；原历史不变，不向QQ发消息。',async()=>{const result=await api('qq-compact',{...readScope(),id:binding.id,confirmed:true});if(!result?.id)throw Error('未取得压缩任务回执。');page='queue';await load();say('本机压缩任务已登记。');}));compact.disabled=c.canCompact!==true;context.replaceChildren(e('h2','上下文压缩'),e('p','阈值 '+c.thresholdK+'K · 当前可用约 '+c.effectiveBudgetK+'K · '+(c.summary?'已有摘要，已压缩 '+(c.through||c.coveredCount||0)+' 条':'尚无历史摘要')+(c.unavailableReason?' · '+c.unavailableReason:'')),summary,bar(detail,compact));}));context.append(detail);
   const key='cw.qq.manual.v1:'+scope.qqAccount+':'+binding.id,cacheKey=scope.qqAccount+':'+binding.id,draft=e('textarea');draft.rows=3;draft.setAttribute('aria-label','人工消息');draft.maxLength=12000;draft.value=manualDrafts.get(cacheKey)||'';draft.oninput=()=>manualDrafts.set(cacheKey,draft.value);const composer=box('人工消息',e('p','明确确认后人工接管此会话并发送，自动回复将暂停。没有发送回执时不要重发。'),draft);
   const pending=state.manualReview?.find(m=>m.bindingId===binding.id);if(pending){composer.append(e('p','这份会话存在尚未明确送达的人工消息，请先在队列与送达核对处理。'),button('查看送达核对',()=>{page='queue';render();}));}
   const sendManual=button('人工接管并发送',run(async()=>{const value=draft.value;if(!value.trim())throw Error('请先填写人工消息。');const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');let intent;try{intent=JSON.parse(localStorage.getItem(key));}catch{}
     if(intent?.digest===digest&&intent.awaitingReview){const s=await api('qq-manual-status',{...readScope(),id:binding.id,operationId:intent.id});if(['confirmed','confirmed-by-owner'].includes(s.status)){localStorage.removeItem(key);manualDrafts.delete(cacheKey);draft.value='';await load(false);await viewHistory(binding);say('上次已确认送达，没有重新发送。');return;}if(s.status==='uncertain')throw Error('上一条人工消息送达结果未知，请先核对，不自动重发。');if(s.status==='not-delivered-by-owner')intent=null;}
     if(intent?.digest!==digest)intent={digest,id:crypto.randomUUID()};
     confirm('确认人工接管并发送','将人工消息发送给当前 QQ 会话 '+(binding.label||binding.target)+'，并暂停此会话自动回复。若未收到回执，不自动重试。',async()=>{if(draft.value!==value)throw Error('人工消息已修改，请重新确认。');localStorage.setItem(key,JSON.stringify({...intent,awaitingReview:true}));let result;
       try{result=await api('qq-manual-start',{...readScope(),id:binding.id,operationId:intent.id,text:value,confirmed:true});}catch(error){await load(false);await viewHistory(state.bindings.find(x=>x.id===binding.id)||binding);throw Error('人工操作未取得确认，请查看队列中的送达核对；不会自动重发。');}
       localStorage.removeItem(key);manualDrafts.delete(cacheKey);state=result;await viewHistory(result.bindings.find(x=>x.id===binding.id)||binding);say('人工消息已确认送达，原会话自动回复已暂停。');});}));sendManual.disabled=!state.online||!!pending;composer.append(sendManual);
   for(const m of r.rows){const card=box(m.role==='user'?'QQ 收到的消息':m.role==='manual'?'人工回复':m.role==='assistant'?'机器人回复':'原消息',e('p',m.text+(m.truncated?'…（预览截断）':'')));card.dataset.qqHistoryRow=String(m.index);
      if(m.time)card.append(e('small',String(m.time)));
      for(const a of m.attachments||[]){const b=button(a.title||'查看原图',run(async()=>{
         const image=await api('qq-history-media',{...scope,id:binding.id,historyRevision:r.historyRevision,index:m.index,attachment:a.index});
         if(!alive()||!card.isConnected)return;
         if(!['image/png','image/jpeg','image/webp','image/gif'].includes(image?.mime)||typeof image.data!=='string')throw Error('未取得已确认原 QQ 图片。');
         const bin=atob(image.data),bytes=Uint8Array.from(bin,ch=>ch.charCodeAt(0)),src=URL.createObjectURL(new Blob([bytes],{type:image.mime})),im=e('img');im.alt=a.title||'收到的 QQ 图片';im.src=src;const media=e('div');media.className='cw-native-history-media';media.append(im);b.after(media);b.disabled=true;
         const ob=new MutationObserver(()=>{if(!im.isConnected){URL.revokeObjectURL(src);ob.disconnect();}});ob.observe(document.body,{childList:true,subtree:true});
       }));b.disabled=!a.available;card.append(b);}
      for(const a of m.generated||[]){const pane=e('div'),isImage=a.type==='image',open=button('查看'+a.title,run(async()=>{const input={...scope,id:binding.id,historyRevision:r.historyRevision,index:m.index,outputIndex:a.index},out=await api('qq-history-output',{...input,action:'view'});if(!card.isConnected)return;pane.replaceChildren(e('p',a.title));
        if(out.status==='active'){const allowed=isImage?['image/png','image/jpeg','image/webp']:['audio/wav','audio/ogg','audio/flac','audio/mpeg','audio/mp4'];if(!allowed.includes(out.mime)||typeof out.data!=='string')throw Error('原输出媒体未通过类型核对。');const source=URL.createObjectURL(new Blob([Uint8Array.from(atob(out.data),ch=>ch.charCodeAt(0))],{type:out.mime})),node=e(isImage?'img':'audio');node.src=source;if(isImage){node.alt=a.title;node.style.maxWidth='min(100%,320px)';}else{node.controls=true;node.preload='metadata';node.setAttribute('aria-label',a.title);}pane.append(node);const ob=new MutationObserver(()=>{if(!node.isConnected){if(!isImage){node.pause();node.removeAttribute('src');}URL.revokeObjectURL(source);ob.disconnect();}});ob.observe(document.body,{childList:true,subtree:true});
          if(out.canTrash===true){const requestId=crypto.randomUUID();pane.append(button('将此原输出移到回收区',()=>confirm('确认移到 QQ 素材回收区','只移动本账号、此原会话中明确选中的这个生成文件；不改原消息字节，若有其他引用或未核资料会拒绝。可在同绑定恢复。',async()=>{await api('qq-history-output',{...input,action:'remove',confirmed:true,requestId});await viewHistory(binding);say('原输出素材已进入回收区，原消息保留。');})));}
        }else if(out.status==='trashed'&&out.canRestore===true){pane.append(e('p','本机原件在回收区；原历史仍保留。'));const requestId=crypto.randomUUID();pane.append(button('恢复此原输出素材',()=>confirm('确认恢复 QQ 原输出素材','恢复到原文件位置；若有其他文件绝不覆盖。',async()=>{await api('qq-history-output',{...input,action:'restore',confirmed:true,requestId});await viewHistory(binding);say('原输出素材已恢复，原消息未改。');})));}else pane.append(e('p','当前原件未核验或已移除，没有可用素材回执。'));open.disabled=true;}));open.disabled=!a.available;card.append(open,pane);}
      if(m.imageCount>(m.attachments||[]).length)card.append(e('p','另有未完成本机保存的 QQ 图片，不自动联网获取。'));
      rows.append(card);
   }
   if(!r.rows.length)rows.append(e('p','此账号这份已保存的绑定目前没有历史记录。'));
   host.replaceChildren(header,rows,context,composer);locked(false);say('仅从当前账号及已关联的原位历史读取；没有触发发送、改绑或迁移。');
 }
 function editBinding(b,contact=null){
  const scope=readScope(),f={};locked(true);
  const roleOpts=state.characters.map(c=>[c.file,(c.name||c.file)+' · '+c.file]);if(b?.character&&!roleOpts.some(([id])=>id===b.character))roleOpts.push([b.character,b.character+'（卡已缺失）']);
  f.kind=field('会话类型',b?.kind||contact?.kind||'private','text',[['private','私聊'],['group','群聊']]);f.target=field('QQ 号或群号',b?.target||contact?.target||'');f.label=field('会话显示名称',b?.label||contact?.label||'');f.character=field('绑定角色',b?.character||roleOpts[0]?.[0],'text',roleOpts);
  f.enabled=field('此会话允许自动回复',b?.enabled??false,'checkbox');f.source=field('模型连接',b?.source||'inherit','text',sources);f.model=field('指定模型 ID（继承可留空）',b?.model||'');f.effort=field('思考档位',b?.effort||'auto','text',efforts);
  f.imageMode=field('图像工具',b?.imageMode||'off','text',modes);f.voiceMode=field('语音工具',b?.voiceMode||'off','text',modes);f.voiceSpeed=field('语速',finite(b?.voiceSpeed,1),'number');f.voiceSpeed.x.min='.5';f.voiceSpeed.x.max='2';f.voiceSpeed.x.step='.1';
  f.webSearch=field('允许联网搜索工具',b?.webSearch??false,'checkbox');f.split=field('长回复分段发送',b?.split??true,'checkbox');f.segmentLength=field('分段长度',finite(b?.segmentLength,300),'number');f.segmentLength.x.min='80';f.segmentLength.x.max='600';
  f.contextK=field('上下文容量（K）',finite(b?.contextK,32),'number');f.contextK.x.min='8';f.contextK.x.max='2048';
  if(b){f.kind.x.disabled=true;f.target.x.readOnly=true;}
  const presetChoice=field('使用同角色已保存预设','','text',[['','先读取当前角色预设']]);let presets=[];
  const presetRead=button('读取当前角色预设',run(async()=>{const character=f.character.x.value,r=await api('qq-binding-presets',{...scope,character});if(r?.character!==character||f.character.x.value!==character||!Array.isArray(r.presets))throw Error('预设角色已改变。');presets=r.presets;presetChoice.x.replaceChildren(new Option('不选择',''),...presets.map(x=>new Option(x.name,x.id)));}));
  const applyPreset=button('填入所选预设',()=>{const s=presets.find(x=>x.id===presetChoice.x.value&&x.character===f.character.x.value);if(!s){say('请先选择当前角色的预设。',true);return;}for(const k of ['source','model','effort','imageMode','voiceMode','voiceSpeed','webSearch','contextK','split','segmentLength'])if(Object.hasOwn(s,k)){const x=f[k]?.x;if(!x)continue;if(x.type==='checkbox')x.checked=s[k]===true;else x.value=s[k];}say('已填入预设，确认实际模型接收方并保存后才应用。');});
  f.character.x.onchange=()=>{presets=[];presetChoice.x.replaceChildren(new Option('先读取当前角色预设',''));};
  let agyGroups=null,agyStatus=null,savedSelections={};const pickers=[];
  const agyCard=box('Antigravity（AGY）额度与模型目录',e('p','只读取本机已核验目录及已缓存额度；不会自动登录或访问外部服务。'));
  const agyInfo=e('div');const content=e('p','尚未读取本机缓存。');agyInfo.append(content);
  function selectedAgyModel(){return f.source.x.value==='agy'?f.model.x.value:f.source.x.value==='inherit'&&b?.effectiveSource==='agy'?(f.model.x.value||b.effectiveModel):'';}
  function renderQuota(){if(!agyStatus)return;const id=selectedAgyModel(),group=/claude|gpt|^3p-/i.test(id)?'thirdParty':'gemini',q=agyStatus.quota?.[group];agyInfo.replaceChildren(e('p',!id?'当前没有明确的 AGY 模型；以下仅显示当前缓存的默认 Gemini 组。':'当前 AGY 型号 '+id),e('p',agyStatus.modelsVerified===true?'ACP目录已核验。':'暂无已核验 ACP 目录，保留当前原模型选择。'));
   if(agyStatus.quota?.checkedAt)agyInfo.append(e('p','已缓存观测：'+new Date(agyStatus.quota.checkedAt).toLocaleString()));for(const [k,title]of [['fiveHour','5h 剩余'],['weekly','周剩余']]){const v=q?.[k+'Pct'],row=e('div'),label=e('p',title+'：'+(typeof v==='number'?v+'%':q?.[k+'Freshness']==='expired'?'缓存已过期':'未观测'));row.append(label);if(typeof v==='number'){const bar=e('progress');bar.max=100;bar.value=v;row.append(bar);}agyInfo.append(row);}if(q?.tripped===true)agyInfo.append(e('p','当前额度熔断已生效。'));}
  function chooser(title,src,model,effort){const known=field(title,'','text',[['','读取已知目录后选择，或保留准确ID']]);const controls={src,model,effort,known};pickers.push(controls);
   function selectLevel(preferred){if(src.x.value==='agy'&&agyGroups?.has(agyBase(model.x.value))){const chosen=agySelection(model.x.value,preferred,agyGroups);model.x.value=chosen.modelId;effort.x.replaceChildren(...chosen.levels.map(x=>new Option(x,x)));effort.x.value=chosen.effort;}else{const old=effort.x.value;effort.x.replaceChildren(...efforts.map(([x,l])=>new Option(l,x)));effort.x.value=efforts.some(([x])=>x===old)?old:'auto';}}
   function options(){const s=src.x.value,prev=known.x.value,values=[['','选择已知型号或保留准确ID']];if(s==='agy'&&agyGroups?.size)values.push(...[...agyGroups.values()].map(x=>[x.id,x.name]));else if(s==='deepseek')values.push(...['deepseek-flash','deepseek-v4-pro'].map(x=>[x,x]));if(savedSelections[s]&&!values.some(([x])=>x===savedSelections[s]))values.push([savedSelections[s],savedSelections[s]+'（已保存）']);known.x.replaceChildren(...values.map(([x,l])=>new Option(l,x)));known.x.value=s==='agy'&&agyGroups?.has(agyBase(model.x.value))?agyBase(model.x.value):values.some(([x])=>x===model.x.value)?model.x.value:values.some(([x])=>x===prev)?prev:'';known.x.disabled=values.length===1;}
   controls.update=()=>{options();};known.x.onchange=()=>{if(!known.x.value)return;model.x.value=src.x.value==='agy'&&agyGroups?.has(known.x.value)?agySelection(known.x.value,effort.x.value,agyGroups).modelId:known.x.value;selectLevel(effort.x.value);renderQuota();};src.x.addEventListener('change',()=>{controls.update();selectLevel(effort.x.value);renderQuota();});model.x.addEventListener('change',()=>{controls.update();renderQuota();});effort.x.addEventListener('change',()=>{selectLevel(effort.x.value);renderQuota();});return known.l;}
  async function refreshKnown(){const [s, a]=await Promise.all([api('settings-read').catch(()=>({})),api('provider-admin-status',{provider:'agy'})]);if(!agyCard.isConnected)return;savedSelections=s?.savedSelections||{};agyStatus=a;if(a?.modelsVerified===true&&Array.isArray(a.models))agyGroups=groupModels(a.models);else agyGroups=null;for(const p of pickers)p.update();renderQuota();refreshQuota.disabled=loginAgy.disabled=!!a.synthetic;}
  const readModels=button('读取已有型号与 AGY 缓存额度',run(refreshKnown));const refreshQuota=button('明确刷新 AGY 额度',()=>confirm('确认刷新 AGY 额度','这会向已批准的 AGY 额度服务显式刷新，不选择其他模型或发送聊天。',async()=>{await api('provider-admin-action',{provider:'agy',action:'refresh',confirmed:true});await refreshKnown();})),loginAgy=button('明确登录 AGY 授权',()=>confirm('确认打开 AGY 登录授权','登录由已批准的 AGY 组件完成，不将 QQ 会话模型改成其他型号。',async()=>{await api('provider-admin-action',{provider:'agy',action:'login',confirmed:true});await refreshKnown();}));refreshQuota.disabled=loginAgy.disabled=true;agyCard.append(agyInfo,bar(readModels,refreshQuota,loginAgy));mountAgyPolicyControls(agyCard,{api,alive:()=>alive()&&agyCard.isConnected,say});const primaryChooser=chooser('当前连接已知模型目录',f.source,f.model,f.effort);
  const policy=b?.policy||{},p={enabled:field('启用会话策略（默认关闭）',policy.enabled,'checkbox'),reasoningEffort:field('明确深度推理时的档位',policy.reasoningEffort||'','text',[['','不变更'],...efforts]),dailyImageLimit:field('每日绘图次数（0 不限）',finite(policy.dailyImageLimit,0),'number'),dailyVoiceLimit:field('每日语音次数（0 不限）',finite(policy.dailyVoiceLimit,0),'number')};
  for(const k of ['dailyImageLimit','dailyVoiceLimit']){p[k].x.min='0';p[k].x.max='500';p[k].x.step='1';}
  const candidateSources=[['','不启用此候选'],...sources.filter(([x])=>x!=='inherit')];
  function candidate(title,v){const src=field(title+' · 连接',v?.source||'','text',candidateSources),model=field(title+' · 模型 ID',v?.model||''),effort=field(title+' · 档位',v?.effort||'auto','text',efforts);const known=chooser(title+' · 已知模型目录',src,model,effort);return {fields:[src.l,known,model.l,effort.l],value:()=>{if(!src.x.value)return null;if(!model.x.value.trim())throw Error('请填写 '+title+' 的模型 ID。');return {source:src.x.value,model:model.x.value.trim(),effort:effort.x.value};}};}
  const vision=candidate('图片消息候选',policy.visionFallback),fallbacks=Array.from({length:4},(_,i)=>candidate('额度不足候选 '+(i+1),policy.quotaFallbacks?.[i]));
  const disclosure=box('模型接收方确认',e('p','先核对实际默认连接及策略接收方，确认后才保存。仅核对配置，不实际调用任何模型。'));
  function formBody(){const body={...scope};for(const [k,entry]of Object.entries(f)){const x=entry.x;body[k]=x.type==='checkbox'?x.checked:x.type==='number'?x.valueAsNumber:x.value.trim();}
    if(!/^\d{5,13}$/.test(body.target)||!body.label||!body.character)throw Error('请明确输入合法会话和角色卡。');
    body.policy={enabled:p.enabled.x.checked,reasoningEffort:p.reasoningEffort.x.value,visionFallback:vision.value(),quotaFallbacks:fallbacks.map(c=>c.value()).filter(Boolean),dailyImageLimit:p.dailyImageLimit.x.valueAsNumber,dailyVoiceLimit:p.dailyVoiceLimit.x.valueAsNumber};return body;}
  const save=button('保存会话绑定',run(async()=>{const body=formBody(),r=await api('qq-policy-preview',body);if(!Array.isArray(r?.providers)||!r?.policyReceipt||!r.default)throw Error('未取得实际模型接收方清单。');const stamp=JSON.stringify(body);
    disclosure.replaceChildren(e('h2','核对将接收消息的模型连接'),e('p','默认模型：'+r.default.source+' / '+(r.default.model||'未指定')+' · '+r.default.effort),...r.providers.map(x=>e('p',x.role+'：'+x.label+' / '+x.model)),e('p',body.policy.enabled?'策略已启用；只有明确配置的候选有资格介入，额度按本机日期计算。':'策略关闭；保留设置但不自动切换。'));
    disclosure.append(bar(button('确认接收方并保存',run(async()=>{if(JSON.stringify(formBody())!==stamp)throw Error('会话配置已修改，请再次核对接收方。');const ret=await api('qq-bind',{...body,policyReceipt:r.policyReceipt});if(!ret?.state)throw Error('未取得真实绑定回执。');page='bindings';replace(ret.state);say('会话绑定与策略已写入本账号。未发送消息。');})),button('返回继续编辑',()=>{disclosure.replaceChildren(e('p','尚未保存，修改后重新核对。'));})));}));
  const cancel=button('放弃会话编辑',()=>{locked(false);render();});
  host.replaceChildren(box(b?'修改已保存会话':'新增独立会话绑定',e('p','仅当前 QQ 账号，现有会话的身份不可改成另一个联系人。未开启自动回复时不会触发发送。'),...Object.values(f).map(x=>x.l),primaryChooser,agyCard,box('会话预设',presetChoice.l,bar(presetRead,applyPreset)),box('会话策略与每日预算',e('p','仅明确启用时才按规则选择模型。候选按从上到下顺序；达到预算时跳过相应工具。'),...Object.values(p).map(x=>x.l),...vision.fields,...fallbacks.flatMap(c=>c.fields)),bar(save,cancel),disclosure));say('确认当前账号 '+scope.qqAccount+' 后才会应用。');
 }
 function queue(){
  const q=state.queue||{}, summary=e('p','等待 '+(q.waiting??0)+' · 占用 '+(q.used??0)+' / '+(q.limit??0)+' · '+(q.active?'有运行任务':'暂无运行任务'));
  let scoped=true;try{readScope();}catch{scoped=false;}
  const list=e('div');list.className='cw-native-library';let available=0;
  for(const j of state.jobs){const controls=bar(),isDiag=j.operation==='agent-test',local=['agent-test','compact','regenerate'].includes(j.operation),canSkip=!isDiag&&['queued','held','review','failed'].includes(j.status);
    const action=(op,title,desc,extra={})=>{const x=button(title.replace(/^确认/,'')+'…',()=>confirm(title,desc,async()=>{replace(await api('qq-job',{...readScope(),id:j.id,action:op,confirmed:true,...extra}));say('协调器已更新该任务；以真实状态为准。');}));x.disabled=!scoped;return x;};
    if(canSkip)controls.append(action('skip','确认取消此任务','跳过这份等待或待核对任务；不会撤回已经送达的 QQ 消息。'));
    if(j.canResume)controls.append(action('resume','确认继续原任务','仅继续当前账号明确可恢复且未送达的原任务，不会自动重复先前已提交的内容。'));
    if(!isDiag&&j.delivery&&['held','review'].includes(j.status)&&j.uncertain){
      controls.append(action('confirm-delivery','确认此段已送达','请先在 QQ 客户端核对这段内容确已收到。只更新已核验送达状态，不发送。',{delivery:j.delivery}));
      controls.append(action('resend','确认未收到并重发','仅在 QQ 客户端亲自核对这段确未收到后使用。这个动作会明确发起一次重新发送，不能撤销已送达的内容。',{delivery:j.delivery,decision:'verified-not-delivered',operationId:crypto.randomUUID()}));
    }
    if(!isDiag&&j.delivery&&['held','review'].includes(j.status)&&!j.uncertain)controls.append(action('continue-delivery','确认继续发送','这段已知尚未送达；只继续当前队首的剩余分段。',{delivery:j.delivery}));
    if(isDiag&&!['queued','working','sending'].includes(j.status)){const clear=button('清理自检结果',()=>confirm('确认清理自检结果','仅清理本账号这份已结束的本机自检及未保留产物，不影响普通会话。',async()=>{replace(await api('qq-test-clear',{...readScope(),id:j.id,confirmed:true}));say('本机自检结果已清理。');}));clear.disabled=!scoped;controls.append(clear);}
    const item=box(j.label||j.id,e('p',(labels[j.status]||j.status)+(local?' · '+(isDiag?'本机工具自检':j.operation==='compact'?'本机上下文压缩':'本机素材重新生成')+'（无 QQ 发送）':' · 送达 '+(j.sent??0)+' / '+(j.total??0))+(j.uncertain?' · 结果需人工核对':'')),e('p',j.error||''),...(j.compaction?[e('p',j.compaction.changed?'历史摘要已写入原会话；原消息保留。约 '+j.compaction.before+' → '+j.compaction.after+' 规划单位':j.compaction.reason==='short-history'?'历史尚短，无需压缩。':'本次未改变摘要。')]:[]),...(j.toolRuns||[]).map(r=>e('p','工具 '+r.tool+' · '+(labels[r.status]||r.status)+(r.sourceCount?' · '+r.sourceCount+' 条检索结果':'')+(r.error?' · '+r.error:''))),...(j.diagnosticMedia?.length?[e('p','实际媒体回执：'+j.diagnosticMedia.map(m=>m.type==='image'?'图片':'语音').join('、'))]:[]),controls);item.dataset.qqJob=j.id;
    for(const r of j.toolRuns||[])for(const s of r.sources||[]){try{const u=new URL(s.url);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)continue;const link=e('a',s.title);link.href=u.href;link.target='_blank';link.rel='noopener noreferrer';item.append(link);}catch{}}
    if(isDiag)for(const [index,m]of (j.diagnosticMedia||[]).entries()){const isImage=m.type==='image',p=button(isImage?'查看本机自检图片':'播放本机自检语音',run(async()=>{const data=await api('qq-test-media',{...readScope(),id:j.id,index}),mime=isImage?'image/png':'audio/wav';if(!item.isConnected||data?.mime!==mime||typeof data.data!=='string')throw Error('未取得本机自检产物。');const source=URL.createObjectURL(new Blob([Uint8Array.from(atob(data.data),x=>x.charCodeAt(0))],{type:mime})),node=e(isImage?'img':'audio');node.src=source;if(isImage){node.alt='本机自检生成图片';node.style.maxWidth='220px';}else{node.controls=true;node.preload='metadata';node.setAttribute('aria-label','本机自检语音');}p.after(node);p.disabled=true;const ob=new MutationObserver(()=>{if(!node.isConnected){URL.revokeObjectURL(source);ob.disconnect();}});ob.observe(document.body,{childList:true,subtree:true});}));p.disabled=!scoped;item.append(p);}
    if(['queued','held','review','failed'].includes(j.status)){const diag=box('只读诊断');diag.hidden=true;const d=button('诊断原因',run(async()=>{const r=await api('qq-diagnose',{...readScope(),id:j.id});if(r?.readOnly!==true||!Array.isArray(r.checks))throw Error('未取得本机只读诊断。');diag.replaceChildren(e('h2','只读诊断'),...r.checks.map(c=>e('p',c.label+' · '+c.summary)));diag.hidden=false;}));d.disabled=!scoped;item.append(d,diag);}
    list.append(item);available++;
  }
  if(!available)list.append(e('p','当前没有本账号的任务。'));
  if(q.blocked||q.foreignHead)list.prepend(e('p','队列有暂停或其他账号的队首。禁止代替另一个账号继续或重发。'));
  const reviews=[];for(const b of state.budgetReview||[]){const decide=(decision,title)=>button(title,()=>confirm('核对预算：'+title,'先核对本轮实际绘图/语音结果，只更改原预算回执。',async()=>{replace(await api('qq-budget-reconcile',{...readScope(),id:b.bindingId,receipt:b.receipt,decision,confirmed:true}));}));const y=decide('generated','确认已生成'),n=decide('not-generated','确认没有生成');y.disabled=n.disabled=!scoped||!state.online;reviews.push(box('预算待核对 '+b.date+' · '+(b.kind==='image'?'绘图':'语音'),bar(y,n)));}
  for(const m of state.manualReview||[]){const decide=(decision,title)=>button(title,()=>confirm('核对人工消息：'+title,'请先在 QQ 核对；这里只登记状态，绝不重新发送。',async()=>{replace(await api('qq-manual-reconcile',{...readScope(),id:m.bindingId,operationId:m.operationId,decision,confirmed:true}));}));const y=decide('seen','确认已看到'),n=decide('not-seen','确认未收到');y.disabled=n.disabled=!scoped||!state.online;reviews.push(box('人工消息待核对 '+m.operationId,bar(y,n)));}
  host.append(box('任务队列',summary,list),...reviews);
 }
 function render(){if(!alive())return;locked(false);host.replaceChildren(top());if(page==='status')status();else if(page==='bindings')bindingView();else queue();say('读取本次协调器已核验的 QQ 状态。');}
 try{await run(async()=>{await load();if(!bindingId||!alive())return;const scope=readScope(),matched=state.bindings.filter(b=>b.id===bindingId);if(!state.online||!account||scope.qqAccount!==account||matched.length!==1)throw Error('原素材所属 QQ 账号或会话已变化；没有打开其他账号。');page='bindings';await viewHistory(matched[0]);})();if(!state&&alive())host.replaceChildren(box('QQ 协调服务不可用',e('p','本程序尚未取得 QQ 协调器身份。没有连接外部账号或采用模拟状态。'),button('重新读取 QQ 本机状态',run(()=>load()))));}catch{}
}

