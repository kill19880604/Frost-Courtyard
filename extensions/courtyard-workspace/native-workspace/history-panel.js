const el=(t,s='')=>{const n=document.createElement(t);n.textContent=s;return n;},wrap=(...els)=>{const n=el('div');n.className='cw-native-actions';n.append(...els);return n;};
import {createNativeNewChatAction} from './native-conversation-command.js';
import {createFrostChatAvatars,decorateFrostMessage,mountFrostChatFrame} from './frost-chat-presentation.js';
import {beginFrostShellPage,setFrostShellChat} from './frost-shell.js';
import {showFrostHistoryOverlay} from './frost-history-manager.js';
import {readConversationWindow,conversationPageSize,conversationFocusEnd} from './conversation-window.js';
const btn=(s,fn)=>{const n=el('button',s);n.type='button';n.onclick=fn;return n;},box=(s,...v)=>{const n=el('section');n.className='cw-native-card';n.append(el('h2',s),...v);return n;};
const file64=f=>new Promise((ok,no)=>{const reader=new FileReader();reader.onload=()=>ok(String(reader.result).split(',')[1]);reader.onerror=()=>no(Error('未读取到选择的 JSONL。'));reader.readAsDataURL(f);});
function download(data,name){const bin=atob(data),b=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)b[i]=bin.charCodeAt(i);const url=URL.createObjectURL(new Blob([b],{type:name.endsWith('.txt')?'text/plain;charset=utf-8':'application/x-ndjson'})),a=el('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),20000);}
export function messageSearchPanel({api,alive,say,scope,data,openAt}){
 const label=el('label','搜索当前会话正文'),input=el('input');input.type='search';input.maxLength=150;label.className='cw-native-search';label.append(input);
 const results=el('div'),status=el('p');status.setAttribute('role','status');let cursor=null,query='',busy=false;
 const search=btn('查找消息正文',()=>lookup(false)),more=btn('更多匹配',()=>lookup(true));more.hidden=true;
 async function lookup(append){
   if(busy||!alive())return;if(!input.value.trim())return;
   if(!append){results.replaceChildren();query=input.value;cursor=0;}if(cursor===null)return;
   busy=true;search.disabled=true;more.disabled=true;
   try{const r=await api('history-message-search',{...scope,revision:data.revision,q:query,after:cursor});if(!alive())return;
      if(r.revision!==data.revision)throw Error('原历史已经改变，请重新打开。');
      for(const row of r.rows){const b=btn('第 '+row.line+' 条 · '+row.name+' · '+row.preview,()=>openAt(row.line));b.dataset.messageMatch=String(row.line);results.append(b);}
      cursor=r.next;more.hidden=cursor===null;status.textContent=results.children.length?'已找到 '+results.children.length+' 条；点结果定位原行。':'当前会话未找到匹配正文。';
   }catch(e){if(alive())say(e.message,true);}finally{busy=false;search.disabled=false;more.disabled=false;}
 }
 input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();void lookup(false);}};
 return box('会话正文搜索',label,search,status,results,more);
}
export function candidateControls(row,{onSelect}){
 if(!row.candidate||row.candidate.total<=1)return null;
 const state=row.candidate,back=btn('上一候选第 '+row.number+' 条',()=>onSelect(state.index-1)),next=btn('下一候选第 '+row.number+' 条',()=>onSelect(state.index+1));
 back.disabled=state.index===0;next.disabled=state.index===state.total-1;
 const label=el('span','候选 '+(state.index+1)+' / '+state.total);label.setAttribute('aria-live','polite');
 return wrap(back,label,next);
}
export async function attachHistoryParent({api,scope,host,alive,say,canChange=()=>true,open}){
 const current=()=>alive()&&host.isConnected;
 try{const p=await api('history-parent',scope);if(!current()||!p.hasParent)return;const back=btn('返回父聊天',async()=>{if(!current()||!canChange())return say('请先完成当前操作并保存草稿。');back.disabled=true;try{const latest=await api('history-parent',scope);if(!current())return;if(!latest.available||typeof latest.historyId!=='string')throw Error('父聊天已不存在或不属于此原位范围。');await open(latest.historyId);}catch(e){if(current())say(e.message,true);}finally{if(back.isConnected)back.disabled=false;}});back.disabled=!p.available;if(!p.available)back.title='父聊天已不存在或未能核对同一会话范围';host.append(back);}
 catch(e){if(current())say(e.message||'未核对父聊天。',true);}
}
export async function showHistoryTools(ctx,{roleId=null,historyId=null,revision=null,total=null,groupId=null,initialLine=null,initialRevision=null,branchEnd=null}={}){
 const {host,alive,say,api}=ctx;let busy=false,group=null,openingNew=false,groupChatFrame=null,groupEditing=false;
 // Preserve actual group mutation handlers when the original chat header and
 // composer now live in independent Frost shell slots instead of this host.
 function leaveChatFrame(){if(!groupChatFrame)return;groupChatFrame.dispose?.();groupChatFrame=null;if(ctx.mountGroupChat)ctx.mountGroupChat.leave();else beginFrostShellPage('recents');}
 const run=(f,duringEdit=false)=>async(...args)=>{if(busy||!alive())return;if(groupEditing&&!duringEdit)return say('请先保存或取消当前群消息编辑。');busy=true;ctx.lock(true);const locked=[host,groupChatFrame?.actionsNode,groupChatFrame?.controlsNode,groupChatFrame?.composerNode].filter(Boolean).map(n=>[n,n.inert]);for(const [n] of locked)n.inert=true;try{await f(...args);}catch(e){if(alive())say(e.message||'未完成操作。',true);}finally{busy=false;ctx.lock(groupEditing);for(const [n,was] of locked)n.inert=was;}};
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
   leaveChatFrame();host.replaceChildren(box('新建原位群聊',l,m.node,wrap(btn('保存新群',run(async()=>{group=await api('group-create',{operationId:op,name:name.value,members:m.ids()});if(alive()){groupList();say('新群已创建；原群组未改。');}})),btn('返回最近与群聊',run(dashboard)))));say('请选择角色建立新群。');}
 async function editMembers(){const m=await memberPicker(group.members);
   leaveChatFrame();host.replaceChildren(box('群成员管理',m.node,wrap(btn('保存群成员',run(async()=>{if(group.members.some(id=>!m.node.querySelector('input[value="'+CSS.escape(id)+'"]')))throw Error('原群中仍有已移走的角色，请先核对；未自动删除。');group=await api('group-members',{groupId:group.id,groupRevision:group.revision,members:m.ids()});if(alive()){groupList();say('已保存群成员；原聊天记录未修改。');}})),btn('取消成员编辑',groupList))));say('选择新成员不覆盖原聊天历史。');}
 function importer(){const l=el('label','选择要作为独立会话导入的 JSONL'+(group?'':' 或兼容 JSON')),f=el('input');l.className='cw-native-search';f.type='file';f.accept=group?'.jsonl,application/x-ndjson':'.jsonl,.json,application/x-ndjson,application/json';l.append(f);let operationId;f.onchange=()=>operationId=crypto.randomUUID();
  return box('导入历史',l,btn('确认导入为新会话',run(async()=>{const file=f.files[0],format=file?.name?.toLowerCase().endsWith('.jsonl')?'jsonl':!group&&file?.name?.toLowerCase().endsWith('.json')?'json':null;if(!format||!operationId||!file.size||file.size>16*1024*1024)throw Error('请选择 16 MiB 以内的非空 JSONL'+(group?'':' 或兼容 JSON')+'。');const data=await file64(file);await afterCopy(await api('history-import',{...common(),format,data,operationId}));})));}
 function recoveryPanel(){
  const scope=common(),list=el('div'),status=el('p');list.className='cw-native-list';status.setAttribute('role','status');let cursor=null;
  const states={ready:'可恢复原名',interrupted:'删除中断后原名已空出，可按核验备份恢复','name-conflict':'原名已被使用，禁止覆盖','group-members-changed':'群成员与删除时不同，暂不恢复','backup-unavailable':'原恢复仓字节缺失或不可核验'};
  const more=btn('更多已删除历史',run(()=>load(true)));more.hidden=true;
  async function restore(row){
   const v=await api('history-recovery-restore',{...scope,recoveryId:row.recoveryId,revision:row.revision,confirm:true});grant(v);if(!alive())return;
   say(v.recoveryNeedsReview?'原记录已恢复，但恢复状态索引需重新核对；原备份仍保留。':'原名及原字节已恢复，恢复仓保留。');
   if(group){group=await api('group-read',{groupId:scope.groupId});await read(v.historyId);}else await ctx.openSolo(scope.roleId,v.historyId);
  }
  async function load(append=false){
   if(!append){list.replaceChildren();cursor=0;}if(cursor===null)return;
   const r=await api('history-recovery-list',{...scope,offset:cursor});if(!alive())return;
   for(const row of r.items){const line=el('div');line.className='cw-native-card';line.append(el('strong',row.historyId),el('p',row.bytes+' 字节 · '+new Date(row.createdAtMs).toLocaleString('zh-CN')+' · '+(states[row.state]||'恢复状态需核对')));
    if(['ready','interrupted'].includes(row.state)){const action=btn('恢复到原名称…',()=>{if(!alive()||busy)return;action.disabled=true;const demand=el('section');demand.className='cw-native-card';demand.append(el('strong','确认恢复 '+row.historyId+'？'),el('p','将核验原恢复件的全部字节，仅在原名称未被使用时写回。恢复仓不会被删除。'),wrap(btn('确认恢复原历史',run(()=>restore(row))),btn('取消恢复',()=>{demand.remove();action.disabled=false;})));line.append(demand);});line.append(action);}
    list.append(line);
   }
   cursor=r.next;more.hidden=cursor===null;status.textContent=r.total?'当前范围共 '+r.total+' 份可核对的删除备份。':'当前范围没有可核对的删除备份。';
  }
  return box('已删除历史恢复',el('p','仅列当前角色或群的已核验删除记录。旧版本未记录归属证明的备份仍在原恢复仓，不会自动认领；如明确知道原文件，可通过“导入历史”选择 JSONL 创建独立会话。'),btn('查看已删除历史',run(()=>load(false))),status,list,more);
 }
 function access(current,rev,count,chosenEnd=null){
  const ops=wrap();ops.append(btn('导出这个版本的原始 JSONL',run(async()=>{const data=await api('history-export',{...common(),historyId:current,revision:rev});if(alive()){download(data.data,data.filename);say('已导出当前核定版本的原始字节。');}})));
  ops.append(btn('导出纯文本',run(async()=>{const data=await api('history-text-export',{...common(),historyId:current,revision:rev});if(alive()){download(data.data,data.filename);say('已导出纯文本；原 JSONL 不变。');}})));
  const nameLabel=el('label','新的历史文件名称（无需 .jsonl）'),name=el('input');nameLabel.className='cw-native-search';name.value=current.slice(0,-6);name.maxLength=180;nameLabel.append(name);
  const rename=btn('重命名这份历史',run(async()=>{const v=await api('history-rename',{...common(),historyId:current,revision:rev,newTitle:name.value});grant(v);
    if(group){group=await api('group-read',{groupId:group.id});await read(v.historyId);}else await ctx.openSolo(roleId,v.historyId);}));
  const del=btn('删除这份历史…',()=>{const prompt=el('section');prompt.className='cw-native-card';prompt.append(el('strong','确认删除 '+current+'？'),el('p','已有历史会先按当前版本存入恢复仓，未确认不改动原件。其他群或角色资料不删除。'),wrap(btn('确认删除并保留恢复件',run(async()=>{await api('history-delete',{...common(),historyId:current,revision:rev,confirm:true});if(!alive())return;if(group){group=await api('group-read',{groupId:group.id});groupList();}else await ctx.openRoleHistory(roleId);say('已删除当前历史文件。');})),btn('取消删除',()=>{prompt.remove();del.disabled=false;})));ops.after(prompt);del.disabled=true;prompt.addEventListener('click',()=>{if(!prompt.isConnected)del.disabled=false;});});
  const l=el('label','分支保留到第几条（含，0 为仅会话头）');l.className='cw-native-search';const n=el('input');n.type='number';n.step='1';n.min='0';n.max=String(count);n.value=String(chosenEnd??count);n.dataset.branchEnd='';l.append(n);let op=crypto.randomUUID();n.oninput=()=>op=crypto.randomUUID();
  const branch=btn('创建独立分支',run(async()=>{const end=n.valueAsNumber;if(!Number.isSafeInteger(end)||end<0||end>count)throw Error('分支终点超出这份历史的范围。');await afterCopy(await api('history-branch',{...common(),historyId:current,revision:rev,end,operationId:op}));}));
  return box('历史文件操作',el('p','原件不动。导出保留原格式；导入和分支得到新的文件名及会话身份。'),ops,nameLabel,wrap(rename,del),l,branch);
 }
 async function dashboard(){
   const [rec,groups]=await Promise.all([api('recent-list'),api('group-list')]);if(!alive())return;
   const recent=el('div');recent.className='cw-native-list';for(const r of rec.items){const b=btn(r.owner+' · '+r.label,run(async()=>{if(r.groupId){group=await api('group-read',{groupId:r.groupId});await read(r.historyId);}else await ctx.openSolo(r.roleId,r.historyId);}));recent.append(b);}
   const gl=el('div');gl.className='cw-native-list';for(const r of groups){const b=btn(r.title+(r.unsupported?' · 需核对':' · '+r.chatCount+' 个会话'),run(()=>chooseGroup(r.id)));b.dataset.nativeGroup=r.id;gl.append(b);}
   leaveChatFrame();host.replaceChildren(box('最近使用',el('p','共 '+rec.total+' 份，按原文件修改时间显示最近 75 份。'),recent),box('群聊',btn('新建群聊',run(newGroup)),gl));say('从原会话与群组索引读取。');
 }
 async function newFromHistory(id,revision,opener){
  const fixed=group;if(!fixed||!alive()||!opener.isConnected||busy||!ctx.canChangeHistory())return say('请先完成当前操作并保存草稿。');
  const command=createNativeNewChatAction({api,origin:{kind:'group',ownerId:fixed.id,chatId:id,label:fixed.title,revision,groupRevision:fixed.revision},alive:()=>alive()&&opener.isConnected,canChange:()=>!busy&&ctx.canChangeHistory()&&group?.id===fixed.id&&group.revision===fixed.revision,lock:ctx.lock,open:async r=>{group=r.group;await read(r.historyId);},inspect:groupList,say});
  return command(opener);
 }
 async function newFromGroupList(opener){
  if(openingNew||busy||!alive()||!ctx.canChangeHistory())return;openingNew=true;
  const fixed=group;try{const id=fixed.active+'.jsonl',original=await api('group-window',{groupId:fixed.id,groupRevision:fixed.revision,historyId:id});if(!alive()||group!==fixed||!opener.isConnected)return;await newFromHistory(id,original.revision,opener);}
  catch(e){if(alive()&&opener.isConnected){say('无法核定群当前旧会话；没有创建或删除。 '+e.message,true);const alternative=btn('仅新建空白群会话（不删除旧记录）',run(async()=>{
    if(group!==fixed)throw Error('群当前资料已切换，请重新选择。');const op=crypto.randomUUID(),v=await api('group-chat-new',{groupId:fixed.id,groupRevision:fixed.revision,operationId:op});grant(v);const saved=await api('group-window',{groupId:fixed.id,groupRevision:v.group.revision,historyId:v.historyId});if(saved.total!==0)throw Error('新群原件未确认。');group=await api('group-choose',{groupId:fixed.id,groupRevision:v.group.revision,historyId:v.historyId});if(alive())await read(v.historyId);say('已仅新建空白群会话，没有删除任何旧记录。');}));if(!opener.parentElement.querySelector('[data-group-new-only]')){alternative.dataset.groupNewOnly='';opener.after(alternative);}}}
  finally{openingNew=false;}
 }
 function groupList(){groupId=group.id;roleId=null;const list=el('div');list.className='cw-native-list';
  for(const id of group.chats){const b=btn(id+(id===group.active?'（当前）':''),run(()=>read(id+'.jsonl')));b.dataset.groupHistory=id;list.append(b);}
  const title=el('label','群显示名称');title.className='cw-native-search';const n=el('input');n.value=group.title;n.maxLength=160;title.append(n);
  const newChat=btn('新建群会话',()=>void newFromGroupList(newChat));leaveChatFrame();host.replaceChildren(box(group.title,el('p','成员：'+group.members.join('、')),wrap(btn('管理群成员',run(editMembers)),newChat),title,btn('保存群名',run(async()=>{group=await api('group-title',{groupId:group.id,groupRevision:group.revision,title:n.value});if(alive()){groupList();say('已保存群名，会话和成员不变。');}})),list),recoveryPanel(),importer(),btn('返回最近与群聊',run(dashboard)));say('群索引 '+group.id+'，只列出此群所拥有的会话。');
 }
 async function editMessage(id,revision,line,item){
   const original=await api('group-message-open',{...common(),historyId:id,revision,line});if(!alive()||!item?.isConnected)return;
   const block=item.querySelector('.mes_block')||item,body=block.querySelector('.mes_text');if(!body)throw Error('原消息显示未能进入编辑，请重新打开。');
   const label=el('label','群消息正文'),area=el('textarea');label.className='cw-native-search';area.className='edit_textarea';area.setAttribute('aria-label','群消息正文');area.maxLength=100000;area.rows=6;area.value=original.mes;label.append(area);
   const controlsBefore=[...new Set([host,groupChatFrame?.actionsNode,groupChatFrame?.controlsNode,groupChatFrame?.composerNode].filter(Boolean).flatMap(n=>[...n.querySelectorAll('button,input,select,textarea')]))].map(n=>[n,n.disabled]);
   const oldHidden=body.hidden,editor=el('section');editor.className='cw-frost-inline-edit';editor.dataset.frostInlineEdit=String(line);groupEditing=true;for(const [n] of controlsBefore)n.disabled=true;body.hidden=true;
   const unlock=()=>{groupEditing=false;for(const [n,disabled] of controlsBefore)if(n.isConnected)n.disabled=disabled;body.hidden=oldHidden;editor.remove();};
   const save=btn('保存群原消息',run(async()=>{await api('group-message-save',{...common(),historyId:id,revision,line,text:area.value});unlock();if(alive())await read(id);},true));
   const cancel=btn('取消编辑群消息',run(()=>{unlock();item.querySelector('button[aria-label^="编辑群消息"]')?.focus();},true));editor.append(label,wrap(save,cancel));body.after(editor);say('原消息在本行编辑；仅明确保存后写入。');area.focus();
 }
 async function read(id,cursor=null){
  const fixedGroup=group.id,fixedRevision=group.revision;const r=await readConversationWindow(page=>api('group-window',{groupId:fixedGroup,groupRevision:fixedRevision,historyId:id,view:'conversation',...page}),{...(cursor??{}),alive:()=>alive()&&group?.id===fixedGroup&&group?.revision===fixedRevision});if(!r||!alive())return;
  const enabled=group.members.filter(x=>!(group.disabledMembers||[]).includes(x));const msgs=el('div'),bar=wrap(),accessPane=access(id,r.revision,r.total),avatars=createFrostChatAvatars({api,alive,group});const latest=r.end===r.total?[...r.rows].reverse().find(m=>!m.isUser&&!m.isSystem):null;for(const m of r.rows){const n=el('article');n.className='cw-native-message';n.dataset.messageNumber=String(m.number);n.append(el('strong',m.name),el('p',m.mes+(m.shortened?'…':'')),btn('编辑群消息第 '+m.number+' 条',run(()=>editMessage(id,r.revision,m.number,n))),btn('从第 '+m.number+' 条建立分支…',()=>{if(!ctx.canChangeHistory())return say('请等待当前操作或先保存草稿。');const inspector=accessPane.closest('details[data-frost-conversation-inspector]');if(inspector)inspector.open=true;const input=accessPane.querySelector('[data-branch-end]');input.value=String(m.number);input.dispatchEvent(new Event('input'));input.scrollIntoView({block:'center'});input.focus({preventScroll:true});}));ctx.renderGroupAttachments(n,m,group,id,r.revision);if(enabled.includes(m.speakerId)){const controls=candidateControls(m,{onSelect:index=>{if(!ctx.canChangeHistory())return say('请等待当前操作或先保存草稿。');return run(async()=>{const s=await api('history-swipe',{...common(),roleId:m.speakerId,historyId:id,revision:r.revision,line:m.number,index});if(alive())await read(id,{revision:s.revision,end:r.end});})();}});if(controls)n.append(controls);}msgs.append(n);}
  for(const m of r.rows){const node=msgs.querySelector('[data-message-number="'+m.number+'"]');if(node){ctx.renderGroupVoice?.(node,m,group,id,r.revision);decorateFrostMessage(node,m,{avatars,alive,latest:latest?.number===m.number});}}
  const prev=btn('更早的群消息',run(()=>read(id,{revision:r.revision,end:r.start}))),next=btn('更新的群消息',run(()=>read(id,{revision:r.revision,end:Math.min(r.total,r.end+conversationPageSize())})));
  prev.disabled=r.start===0;next.disabled=r.end>=r.total;const newChat=btn('新建群会话',()=>void newFromHistory(id,r.revision,newChat));const historyButton=btn('返回群会话列表',()=>showFrostHistoryOverlay({api,alive,group,currentId:id,opener:historyButton,readOnly:ctx.readOnly===true,say,canChange:ctx.canChangeHistory,onOpen:opened=>run(async()=>{group=await api('group-read',{groupId:group.id});if(alive())await read(opened);})(),onManage:()=>run(async()=>{group=await api('group-read',{groupId:group.id});if(alive())groupList();})(),onNew:()=>newFromHistory(id,r.revision,newChat)}));bar.append(newChat,prev,next,historyButton);
  if(enabled.length)bar.append(btn('当前群聊天世界书绑定',()=>{if(!ctx.canChangeHistory())return say('请等待或先保存草稿。');leaveChatFrame();host.replaceChildren(btn('返回群会话',run(()=>read(id))),mountWorldBindingPanel(ctx,{kind:'chat',scope:{...common(),roleId:enabled[0],historyId:id},onChanged:()=>read(id)}));}));
  if(typeof ctx.openGroupVoice==='function')bar.append(btn('语音',()=>{if(!ctx.canChangeHistory())return say('请等待或先保存草稿。');ctx.openGroupVoice({...common(),historyId:id,revision:r.revision});}));
  if(enabled.length)bar.append(btn('当前群会话记忆与本地资料',()=>{if(!ctx.canChangeHistory())return say('请等待或先保存草稿。');ctx.openMemory({kind:'session',roleId:enabled[0],historyId:id,historyRevision:r.revision,...common()},r.rows);}));
  if(group.active!==id.slice(0,-6))bar.append(btn('设为群当前会话',run(async()=>{group=await api('group-choose',{...common(),historyId:id});if(alive()){await read(id);say('群当前会话已更改。');}})));
  const search=enabled.length?messageSearchPanel({api,alive,say,scope:{...common(),roleId:enabled[0],historyId:id},data:r,openAt:line=>{if(!ctx.canChangeHistory())return say('请等待当前操作或先保存草稿。');return run(async()=>{await read(id,{revision:r.revision,end:conversationFocusEnd(r.total,line)});host.querySelector('[data-message-number="'+line+'"]')?.scrollIntoView({block:'center'});})();}}):null;
  const last=r.rows.at(-1),prior=r.rows.at(-2),regenerate=r.end===r.total&&last?.candidate&&prior?.plainInput&&enabled.includes(last.speakerId)?{line:last.number,speakerId:last.speakerId}:null;
  const continuation=r.end===r.total&&last&&!last.isUser&&!last.isSystem&&enabled.includes(last.speakerId)?{line:last.number,speakerId:last.speakerId}:null;const model=ctx.renderGroupModel?.(),composer=ctx.composeGroup(group,id,r.revision,()=>read(id),regenerate,continuation),drawer=composer.querySelector('[data-native-chat-draw]');if(drawer)bar.append(btn('为本条配图',()=>{if(drawer.isConnected&&!drawer.disabled)drawer.click();}));if(groupChatFrame)groupChatFrame.dispose?.();beginFrostShellPage('recents',{chatIntent:true});const inspector=el('div');inspector.append(accessPane,recoveryPanel());host.replaceChildren(msgs);groupChatFrame=mountFrostChatFrame({host,rows:msgs,controls:bar,searchPanel:search,modelNode:model,composer,role:{id:group.id,name:group.title,groupId:group.id},history:{id,total:r.total,groupId:group.id},avatars,group:true,inspectorNode:inspector});if(ctx.mountGroupChat)ctx.mountGroupChat.mount(groupChatFrame);else setFrostShellChat(groupChatFrame);ctx.renderGroupLatestVoice?.(msgs,group,id,r.revision);void attachHistoryParent({api,scope:{...common(),historyId:id,revision:r.revision},host:bar,alive,say,canChange:ctx.canChangeHistory,open:parent=>run(async()=>{group=await api('group-choose',{...common(),historyId:parent});if(alive())await read(parent);})()});say('群 '+group.title+' · '+r.total+' 条，当前窗口 '+r.start+'–'+r.end+'。');
 }
 if(roleId){host.replaceChildren(...(historyId?[access(historyId,revision,total,branchEnd)]:[]),recoveryPanel(),importer());if(branchEnd!==null){const input=host.querySelector('[data-branch-end]');input?.scrollIntoView({block:'center'});input?.focus({preventScroll:true});}say('已固定当前角色，其他角色不受影响。');}
 else if(groupId)await run(async()=>{await chooseGroup(groupId);if(historyId&&alive()){const id=historyId.endsWith('.jsonl')?historyId:historyId+'.jsonl';let cursor=null;if(initialLine){const found=await api('group-window',{...common(),historyId:id});if(initialLine>found.total||initialRevision&&found.revision!==initialRevision)throw Error('原群聊消息已变化，不能定位旧记录。');cursor={revision:found.revision,end:conversationFocusEnd(found.total,initialLine)};}await read(id,cursor);if(initialLine)host.querySelector('[data-message-number="'+initialLine+'"]')?.scrollIntoView({block:'center'});}})();else await run(dashboard)();
 return ()=>{groupChatFrame?.dispose?.();groupChatFrame=null;};
}

import {mountWorldBindingPanel} from './world-binding-panel.js';
