const el=(t,s='')=>{const n=document.createElement(t);n.textContent=s;return n;},wrap=(...els)=>{const n=el('div');n.className='cw-native-actions';n.append(...els);return n;};
const btn=(s,fn)=>{const n=el('button',s);n.type='button';n.onclick=fn;return n;},box=(s,...v)=>{const n=el('section');n.className='cw-native-card';n.append(el('h2',s),...v);return n;};
const file64=f=>new Promise((ok,no)=>{const reader=new FileReader();reader.onload=()=>ok(String(reader.result).split(',')[1]);reader.onerror=()=>no(Error('未读取到选择的 JSONL。'));reader.readAsDataURL(f);});
function download(data,name){const bin=atob(data),b=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)b[i]=bin.charCodeAt(i);const url=URL.createObjectURL(new Blob([b],{type:name.endsWith('.txt')?'text/plain;charset=utf-8':'application/x-ndjson'})),a=el('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),20000);}
export async function showHistoryTools(ctx,{roleId=null,historyId=null,revision=null,total=null,groupId=null}={}){
 const {host,alive,say,api}=ctx;let busy=false,group=null;
 const run=f=>async(...args)=>{if(busy||!alive())return;busy=true;ctx.lock(true);host.inert=true;try{await f(...args);}catch(e){if(alive())say(e.message||'未完成操作。',true);}finally{busy=false;ctx.lock(false);host.inert=false;}};
 async function chooseGroup(g){group=await api('group-read',{groupId:g});if(alive())groupList();}
 const common=()=>group?{groupId:group.id,groupRevision:group.revision}:{roleId};
 const grant=(v)=>{if(!v?.historyId?.endsWith('.jsonl'))throw Error('没有收到独立会话的确认。');};
 async function afterCopy(v){grant(v);if(!alive())return;if(group){group=await api('group-read',{groupId:group.id});await read(v.historyId);}else await ctx.openSolo(roleId,v.historyId);}
 async function memberPicker(selected=[]){const profile=await api('bootstrap'),existing=new Set(selected),list=el('fieldset');list.append(el('legend','群成员（按角色卡身份）'));
   for(const r of profile.roles){const l=el('label'),x=el('input');x.type='checkbox';x.value=r.id;x.checked=existing.has(r.id);l.append(x,document.createTextNode(' '+r.label+' · '+r.id));list.append(l);}
   for(const id of selected.filter(x=>!profile.roles.some(r=>r.id===x))){const l=el('p','原角色文件未找到：'+id+'（不会自动移除）');list.append(l);}
   return {node:list,ids:()=>Array.from(list.querySelectorAll('input:checked'),x=>x.value)};
 }
 async function newGroup(){const m=await memberPicker(),l=el('label','群名称'),name=el('input');l.className='cw-native-search';name.maxLength=160;l.append(name);const op=crypto.randomUUID();
   host.replaceChildren(box('新建原位群聊',l,m.node,wrap(btn('保存新群',run(async()=>{group=await api('group-create',{operationId:op,name:name.value,members:m.ids()});if(alive()){groupList();say('新群已创建；原群组未改。');}})),btn('返回最近与群聊',run(dashboard)))));say('请选择角色建立新群。');}
 async function editMembers(){const m=await memberPicker(group.members);
   host.replaceChildren(box('群成员管理',m.node,wrap(btn('保存群成员',run(async()=>{if(group.members.some(id=>!m.node.querySelector('input[value="'+CSS.escape(id)+'"]')))throw Error('原群中仍有已移走的角色，请先核对；未自动删除。');group=await api('group-members',{groupId:group.id,groupRevision:group.revision,members:m.ids()});if(alive()){groupList();say('已保存群成员；原聊天记录未修改。');}})),btn('取消成员编辑',groupList))));say('选择新成员不覆盖原聊天历史。');}
 function importer(){const l=el('label','选择要作为独立会话导入的 JSONL'),f=el('input');l.className='cw-native-search';f.type='file';f.accept='.jsonl,application/x-ndjson';l.append(f);let operationId;f.onchange=()=>operationId=crypto.randomUUID();
  return box('导入历史',l,btn('确认导入为新会话',run(async()=>{const file=f.files[0];if(!file||!operationId||!file.size||file.size>16*1024*1024)throw Error('请选择 16 MiB 以内的非空 JSONL。');const data=await file64(file);await afterCopy(await api('history-import',{...common(),data,operationId}));})));}
 function access(current,rev,count){
  const ops=wrap();ops.append(btn('导出这个版本的原始 JSONL',run(async()=>{const data=await api('history-export',{...common(),historyId:current,revision:rev});if(alive()){download(data.data,data.filename);say('已导出当前核定版本的原始字节。');}})));
  ops.append(btn('导出纯文本',run(async()=>{const data=await api('history-text-export',{...common(),historyId:current,revision:rev});if(alive()){download(data.data,data.filename);say('已导出纯文本；原 JSONL 不变。');}})));
  const nameLabel=el('label','新的历史文件名称（无需 .jsonl）'),name=el('input');nameLabel.className='cw-native-search';name.value=current.slice(0,-6);name.maxLength=180;nameLabel.append(name);
  const rename=btn('重命名这份历史',run(async()=>{const v=await api('history-rename',{...common(),historyId:current,revision:rev,newTitle:name.value});grant(v);
    if(group){group=await api('group-read',{groupId:group.id});await read(v.historyId);}else await ctx.openSolo(roleId,v.historyId);}));
  const del=btn('删除这份历史…',()=>{const prompt=el('section');prompt.className='cw-native-card';prompt.append(el('strong','确认删除 '+current+'？'),el('p','已有历史会先按当前版本存入恢复仓，未确认不改动原件。其他群或角色资料不删除。'),wrap(btn('确认删除并保留恢复件',run(async()=>{await api('history-delete',{...common(),historyId:current,revision:rev,confirm:true});if(!alive())return;if(group){group=await api('group-read',{groupId:group.id});groupList();}else await ctx.openRoleHistory(roleId);say('已删除当前历史文件。');})),btn('取消删除',()=>{prompt.remove();del.disabled=false;})));ops.after(prompt);del.disabled=true;prompt.addEventListener('click',()=>{if(!prompt.isConnected)del.disabled=false;});});
  const l=el('label','分支保留到第几条（含，0 为仅会话头）');l.className='cw-native-search';const n=el('input');n.type='number';n.step='1';n.min='0';n.max=String(count);n.value=String(count);l.append(n);let op=crypto.randomUUID();n.oninput=()=>op=crypto.randomUUID();
  const branch=btn('创建独立分支',run(async()=>{const end=n.valueAsNumber;if(!Number.isSafeInteger(end)||end<0||end>count)throw Error('分支终点超出这份历史的范围。');await afterCopy(await api('history-branch',{...common(),historyId:current,revision:rev,end,operationId:op}));}));
  return box('历史文件操作',el('p','原件不动。导出保留原格式；导入和分支得到新的文件名及会话身份。'),ops,nameLabel,wrap(rename,del),l,branch);
 }
 async function dashboard(){
   const [rec,groups]=await Promise.all([api('recent-list'),api('group-list')]);if(!alive())return;
   const recent=el('div');recent.className='cw-native-list';for(const r of rec.items){const b=btn(r.owner+' · '+r.label,run(async()=>{if(r.groupId){group=await api('group-read',{groupId:r.groupId});await read(r.historyId);}else await ctx.openSolo(r.roleId,r.historyId);}));recent.append(b);}
   const gl=el('div');gl.className='cw-native-list';for(const r of groups){const b=btn(r.title+(r.unsupported?' · 需核对':' · '+r.chatCount+' 个会话'),run(()=>chooseGroup(r.id)));b.dataset.nativeGroup=r.id;gl.append(b);}
   host.replaceChildren(box('最近使用',el('p','共 '+rec.total+' 份，按原文件修改时间显示最近 75 份。'),recent),box('群聊',btn('新建群聊',run(newGroup)),gl));say('从原会话与群组索引读取。');
 }
 function groupList(){groupId=group.id;roleId=null;const list=el('div');list.className='cw-native-list';
  for(const id of group.chats){const b=btn(id+(id===group.active?'（当前）':''),run(()=>read(id+'.jsonl')));b.dataset.groupHistory=id;list.append(b);}
  const title=el('label','群显示名称');title.className='cw-native-search';const n=el('input');n.value=group.title;n.maxLength=160;title.append(n);
  const createId=crypto.randomUUID();host.replaceChildren(box(group.title,el('p','成员：'+group.members.join('、')),wrap(btn('管理群成员',run(editMembers)),btn('新建群会话',run(async()=>{const r=await api('group-chat-new',{groupId:group.id,groupRevision:group.revision,operationId:createId});group=r.group;await read(r.historyId);}))),title,btn('保存群名',run(async()=>{group=await api('group-title',{groupId:group.id,groupRevision:group.revision,title:n.value});if(alive()){groupList();say('已保存群名，会话和成员不变。');}})),list),importer(),btn('返回最近与群聊',run(dashboard)));say('群索引 '+group.id+'，只列出此群所拥有的会话。');
 }
 async function editMessage(id,revision,line){
   const original=await api('group-message-open',{...common(),historyId:id,revision,line});if(!alive())return;
   const label=el('label','群消息正文'),area=el('textarea');label.className='cw-native-search';area.maxLength=100000;area.rows=6;area.value=original.mes;label.append(area);
   host.replaceChildren(box('编辑群原消息第 '+line+' 条',label,wrap(btn('保存群原消息',run(async()=>{await api('group-message-save',{...common(),historyId:id,revision,line,text:area.value});if(alive())await read(id);})),btn('取消编辑群消息',run(()=>read(id))))));say('暂不改动磁盘；仅明确保存后写入。');area.focus();
 }
 async function read(id,cursor=null){
  const r=await api('group-window',{...common(),historyId:id,...(cursor?{revision:cursor.revision,end:cursor.end}:{})});if(!alive())return;
  const msgs=el('div'),bar=wrap();for(const m of r.rows){const n=el('article');n.className='cw-native-message';n.append(el('strong',m.name),el('p',m.mes+(m.shortened?'…':'')),btn('编辑群消息第 '+m.number+' 条',run(()=>editMessage(id,r.revision,m.number))));ctx.renderGroupAttachments(n,m,group,id,r.revision);msgs.append(n);}
  const prev=btn('更早的群消息',run(()=>read(id,{revision:r.revision,end:r.start}))),next=btn('更新的群消息',run(()=>read(id,{revision:r.revision,end:Math.min(r.total,r.end+24)})));
  prev.disabled=r.start===0;next.disabled=r.end>=r.total;bar.append(prev,next,btn('返回群会话列表',groupList));
  if(group.active!==id.slice(0,-6))bar.append(btn('设为群当前会话',run(async()=>{group=await api('group-choose',{...common(),historyId:id});if(alive()){await read(id);say('群当前会话已更改。');}})));
  host.replaceChildren(box(id,bar,msgs),ctx.composeGroup(group,id,r.revision,()=>read(id)),access(id,r.revision,r.total));say('群 '+group.title+' · '+r.total+' 条，当前窗口 '+r.start+'–'+r.end+'。');
 }
 if(roleId){host.replaceChildren(...(historyId?[access(historyId,revision,total)]:[]),importer());say('已固定当前角色，其他角色不受影响。');}
 else if(groupId)await run(()=>chooseGroup(groupId))();else await run(dashboard)();
}

