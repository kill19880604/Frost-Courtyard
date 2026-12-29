// Native QQ workspace. Navigation only queries the authenticated coordinator; no auto prepare,
// login, external message, credential display, or direct Bridge connection.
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
export async function showNativeQQ(ctx){
 const {host,api,say,alive}=ctx;let state=null,conn=null,login=null,contacts=[],page='status',busy=false,dirty=false;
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
  const list=e('div');list.className='cw-native-list';for(const b of state.bindings){const x=button((b.label||b.target)+' · '+(b.kind==='group'?'群聊':'私聊')+' · '+(b.enabled?'已启用':'已暂停'),()=>editBinding(b));x.dataset.qqBinding=b.id;x.append(e('small',b.character+' · '+(b.model||'继承模型')));x.disabled=!scope;const h=button('查看 '+(b.label||b.target)+' 的 QQ 历史',run(()=>viewHistory(b)));h.disabled=!scope;list.append(bar(x,h));}
  if(!state.bindings.length)list.append(e('p','尚无此账号的已绑定会话。'));
  const add=button('添加会话绑定',()=>editBinding(null));add.disabled=!scope||!state.characters.length;
  const contactList=e('div');contactList.className='cw-native-list';const sync=refresh=>run(async()=>{const r=await api('qq-contacts',{...readScope(),refresh});if(!alive())return;if(r.account!==readScope().qqAccount)throw Error('联系人账号不一致。');contacts=r.contacts??[];render();say(r.errors?.length?'部分联系人当前不可读。':'仅显示本账号联系人。');});
  const read=button('读取本机联系人',sync(false)),refresh=button('显式同步 QQ 联系人',()=>confirm('确认同步当前 QQ 联系人',state.synthetic?'只使用本机隔离连接。':'使用当前已连接 QQ 账号读取联系人列表。',async()=>{const r=await api('qq-contacts',{...readScope(),refresh:true});if(r.account!==readScope().qqAccount)throw Error('联系人账号不一致。');contacts=r.contacts??[];locked(false);render();say('联系人同步已完成。');}));
  read.disabled=refresh.disabled=!scope;
  for(const c of contacts){const x=button((c.label||c.target)+' · '+c.target,()=>editBinding(null,c));x.dataset.qqContact=c.id||c.target;x.disabled=!scope||!state.characters.length;contactList.append(x);}
  host.append(box('已保存会话',list,add),box('当前账号联系人',bar(read,refresh),contactList));
 }

 async function viewHistory(binding,cursor=null){
   const scope=readScope(),r=await api('qq-history',{...scope,id:binding.id,...(cursor?{historyRevision:cursor.historyRevision,end:cursor.end}:{})});if(!alive())return;
   if(r.account!==scope.qqAccount||r.id!==binding.id||!Array.isArray(r.rows)||typeof r.historyRevision!=='string')throw Error('QQ 原历史回执不属于当前绑定。');
   const rows=e('div');rows.className='cw-native-library';const back=button('返回 QQ 绑定列表',()=>{page='bindings';render();});
   const older=button('更早 QQ 消息',run(()=>viewHistory(binding,{historyRevision:r.historyRevision,end:r.start})));older.disabled=!r.hasOlder;
   const newer=button('刷新最新 QQ 历史',run(()=>viewHistory(binding)));const header=box(binding.label||binding.target,e('p','当前 QQ 账号：'+r.account+' · '+(r.associated?'原已关联历史（只读）':'原绑定历史（只读）')),e('p','记录总数 '+r.total+' · 当前 '+r.start+'–'+r.end),bar(back,older,newer));
   for(const m of r.rows){const card=box(m.role==='user'?'QQ 收到的消息':m.role==='manual'?'人工回复':m.role==='assistant'?'机器人回复':'原消息',e('p',m.text+(m.truncated?'…（预览截断）':'')));card.dataset.qqHistoryRow=String(m.index);
      if(m.time)card.append(e('small',String(m.time)));
      for(const a of m.attachments||[]){const b=button(a.title||'查看原图',run(async()=>{
         const image=await api('qq-history-media',{...scope,id:binding.id,historyRevision:r.historyRevision,index:m.index,attachment:a.index});
         if(!alive()||!card.isConnected)return;
         if(!['image/png','image/jpeg','image/webp','image/gif'].includes(image?.mime)||typeof image.data!=='string')throw Error('未取得已确认原 QQ 图片。');
         const bin=atob(image.data),bytes=Uint8Array.from(bin,ch=>ch.charCodeAt(0)),src=URL.createObjectURL(new Blob([bytes],{type:image.mime})),im=e('img');im.alt=a.title||'收到的 QQ 图片';im.src=src;const media=e('div');media.className='cw-native-history-media';media.append(im);b.after(media);b.disabled=true;
         const ob=new MutationObserver(()=>{if(!im.isConnected){URL.revokeObjectURL(src);ob.disconnect();}});ob.observe(document.body,{childList:true,subtree:true});
       }));b.disabled=!a.available;card.append(b);}
      if(m.imageCount>(m.attachments||[]).length)card.append(e('p','另有未完成本机保存的 QQ 图片，不自动联网获取。'));
      rows.append(card);
   }
   if(!r.rows.length)rows.append(e('p','此账号这份已保存的绑定目前没有历史记录。'));
   host.replaceChildren(header,rows);locked(false);say('仅从当前账号及已关联的原位历史读取；没有触发发送、改绑或迁移。');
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
  const save=button('保存会话绑定',run(async()=>{const body={...scope};for(const [k,entry]of Object.entries(f)){const x=entry.x;body[k]=x.type==='checkbox'?x.checked:x.type==='number'?x.valueAsNumber:x.value.trim();}
    if(!/^\d{5,13}$/.test(body.target)||!body.label||!body.character)throw Error('请明确输入合法会话和角色卡。');
    const ret=await api('qq-bind',body);if(!ret?.state)throw Error('未取得真实绑定回执。');page='bindings';replace(ret.state);say('会话绑定已写入本账号。未发送消息。');}));
  const cancel=button('放弃会话编辑',()=>{locked(false);render();});
  host.replaceChildren(box(b?'修改已保存会话':'新增独立会话绑定',e('p','仅当前 QQ 账号，现有会话的身份不可改成另一个联系人。未开启自动回复时不会触发发送。'),...Object.values(f).map(x=>x.l),bar(save,cancel)));say('确认当前账号 '+scope.qqAccount+' 后才会应用。');
 }
 function queue(){
  const q=state.queue||{}, summary=e('p','等待 '+(q.waiting??0)+' · 占用 '+(q.used??0)+' / '+(q.limit??0)+' · '+(q.active?'有运行任务':'暂无运行任务'));
  let scoped=true;try{readScope();}catch{scoped=false;}
  const list=e('div');list.className='cw-native-library';let available=0;
  for(const j of state.jobs){const controls=bar(),canSkip=['queued','held','review','failed'].includes(j.status);
    const action=(op,title,desc,extra={})=>{const x=button(title.replace(/^确认/,'')+'…',()=>confirm(title,desc,async()=>{replace(await api('qq-job',{...readScope(),id:j.id,action:op,confirmed:true,...extra}));say('协调器已更新该任务；以真实状态为准。');}));x.disabled=!scoped;return x;};
    if(canSkip)controls.append(action('skip','确认取消此任务','跳过这份等待或待核对任务；不会撤回已经送达的 QQ 消息。'));
    if(j.canResume)controls.append(action('resume','确认继续原任务','仅继续当前账号明确可恢复且未送达的原任务，不会自动重复先前已提交的内容。'));
    if(j.delivery&&['held','review'].includes(j.status)){
      controls.append(action('confirm-delivery','确认此段已送达','请先在 QQ 客户端核对这段内容确已收到。只更新已核验送达状态，不发送。',{delivery:j.delivery}));
      controls.append(action('resend','确认未收到并重发','仅在 QQ 客户端亲自核对这段确未收到后使用。这个动作会明确发起一次重新发送，不能撤销已送达的内容。',{delivery:j.delivery,decision:'verified-not-delivered',operationId:crypto.randomUUID()}));
    }
    const item=box(j.label||j.id,e('p',(labels[j.status]||j.status)+' · 送达 '+(j.sent??0)+' / '+(j.total??0)+(j.uncertain?' · 结果需人工核对':'')),e('p',j.error||''),controls);item.dataset.qqJob=j.id;list.append(item);available++;
  }
  if(!available)list.append(e('p','当前没有本账号的任务。'));
  if(q.blocked||q.foreignHead)list.prepend(e('p','队列有暂停或其他账号的队首。禁止代替另一个账号继续或重发。'));
  host.append(box('任务队列',summary,list));
 }
 function render(){if(!alive())return;locked(false);host.replaceChildren(top());if(page==='status')status();else if(page==='bindings')bindingView();else queue();say('读取本次协调器已核验的 QQ 状态。');}
 try{await run(()=>load())();if(!state&&alive())host.replaceChildren(box('QQ 协调服务不可用',e('p','本程序尚未取得 QQ 协调器身份。没有连接外部账号或采用模拟状态。'),button('重新读取 QQ 本机状态',run(()=>load()))));}catch{}
}

