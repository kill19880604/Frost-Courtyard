import {cwConfirm,cwPrompt} from './modal.js';
// Original Frost native-history view port. Layout and interaction shape are
// directly retained from extensions/courtyard-workspace/history-manager.js.
// The original ST adapter is replaced only at this boundary; all operations
// use the single native repository, current actor/group and exact revision.
const node=(tag,text,cls)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=String(text);return el;};
const filename=id=>typeof id==='string'&&id.endsWith('.jsonl')?id:id+'.jsonl';
const label=id=>String(id??'').replace(/\.jsonl$/,'');
const file64=f=>new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(String(r.result).split(',')[1]);r.onerror=()=>no(Error('未读取到选择的 JSONL。'));r.readAsDataURL(f);});
function saveBytes(result){const data=atob(result.data),bytes=new Uint8Array(data.length);for(let i=0;i<data.length;i++)bytes[i]=data.charCodeAt(i);const link=node('a');const url=URL.createObjectURL(new Blob([bytes],{type:result.filename.endsWith('.txt')?'text/plain;charset=utf-8':'application/x-ndjson'}));link.href=url;link.download=result.filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),20000);}
export async function showFrostHistoryOverlay({api,alive=()=>true,roleId,role=null,group=null,currentId,opener=null,onOpen,onManage=null,onRemovedCurrent=null,onNew=null,say=()=>{},canChange=()=>true,readOnly=false}={}){
 const prior=document.getElementById('cw-history-manager');if(prior){prior.querySelector('input')?.focus();return {close:()=>prior.close()};}
 if(typeof api!=='function'||typeof onOpen!=='function'||(!group&&!roleId))return null;
 const fixed={roleId:roleId??role?.id,groupId:group?.id??null,currentId:filename(currentId)};
 let groupSnapshot=group,modalOpen=true;
 const scope=()=>groupSnapshot?{groupId:groupSnapshot.id,groupRevision:groupSnapshot.revision}:{roleId:fixed.roleId};
 const activeMember=()=>groupSnapshot?.members?.find(id=>!(groupSnapshot.disabledMembers||[]).includes(id));
 const guard=()=>{if(!modalOpen||!alive())throw Error('角色或群组已切换，请重新打开历史记录。');};
 const req=async(name,body)=>{guard();const value=await api(name,body);guard();return value;};
 const checkWrite=()=>{guard();if(readOnly||!canChange())throw Error('请先完成当前操作并保存草稿。');};
 const dialog=node('dialog',undefined,'cw-cmd-overlay');dialog.id='cw-history-manager';dialog.setAttribute('aria-labelledby','cw-history-manager-title');
 const sheet=node('section',undefined,'h-sheet'),head=node('div',undefined,'h-head'),title=node('strong','聊天记录 · '+(group?.title??role?.name??label(roleId)));
 title.id='cw-history-manager-title';
 const status=node('p','读取中…','h-status');status.setAttribute('role','status');
 const tools=node('div',undefined,'h-tools'),search=node('input');search.type='search';search.maxLength=150;search.className='text_pole';search.placeholder='搜索聊天名称或消息';search.setAttribute('aria-label','搜索聊天记录');
 const list=node('div',undefined,'h-list');list.setAttribute('aria-label','搜索结果');
 const preview=node('pre','','h-preview');preview.tabIndex=0;preview.setAttribute('aria-label','聊天预览');
 const pager=node('div',undefined,'h-tools');pager.hidden=true;pager.setAttribute('aria-label','预览分页');
 const actions=node('div',undefined,'h-actions'),choice=node('div',undefined,'h-choice');choice.hidden=true;
 const upload=node('input');upload.type='file';upload.hidden=true;upload.accept=group?'.jsonl,application/x-ndjson':'.jsonl,.json,application/x-ndjson,application/json';
 let tabs='chats',selected=null,seq=0,previewSeq=0,timer,lock=false,pending=null,focusRow=null;
 const close=()=>{if(dialog.open)dialog.close();};
 const button=(parent,text,fn,cls='cw-button')=>{const b=node('button',text,cls);b.type='button';b.onclick=async()=>{if(!modalOpen||(lock&&parent!==choice&&parent!==head))return;try{await fn();}catch(e){if(modalOpen)status.textContent=e.message;}};parent.append(b);return b;};
 function pick(message,confirm,initial){
  if(pending)pending(null);choice.hidden=false;choice.replaceChildren(node('p',message));const input=initial!==undefined?node('input'):null;
  if(input){input.value=initial;input.maxLength=180;input.className='text_pole';input.setAttribute('aria-label','新会话名');choice.append(input);}
  return new Promise(resolve=>{const done=x=>{if(!pending)return;pending=null;choice.hidden=true;resolve(x);};pending=done;button(choice,'取消',()=>done(null));button(choice,confirm,()=>{if(input&&!input.value.trim())return;done(input?input.value.trim():true);});(input||choice.querySelector('button')).focus();});
 }
 async function guarded(fn){if(lock)return;lock=true;search.disabled=true;sheet.setAttribute('aria-busy','true');try{guard();return await fn();}finally{lock=false;search.disabled=false;sheet.removeAttribute('aria-busy');}}
 function rowRequest(row){return {...scope(),historyId:row.id,revision:row.revision};}
 async function page(row,end){
  const body={...scope(),historyId:row.id,...(row.revision?{revision:row.revision}:{}),...(end!==undefined?{end}:{}),...(groupSnapshot?{}:{limit:24})};
  const part=await req(groupSnapshot?'group-window':'history-window',body);
  if(row.revision&&part.revision!==row.revision)throw Error('记录已更新，请刷新。');
  if(typeof part.revision!=='string'||!Array.isArray(part.rows))throw Error('没有原会话的核验回执。');
  row.revision=part.revision;return part;
 }
 async function pin(row){if(!row.revision)await page(row);return row;}
 async function go(id){if(id!==fixed.currentId&&!canChange())throw Error('请先完成当前操作并保存草稿。');close();await onOpen(id);}
 // All writes are explicit. Changing a group index invalidates its old CAS;
 // refresh the owning live view instead of keeping stale group controls.
 async function changed(result,row,action){
  if(groupSnapshot){
   const fresh=await req('group-read',{groupId:fixed.groupId});groupSnapshot=fresh;
   if(result?.groupRevision&&result.groupRevision!==fresh.revision)throw Error('群历史操作已完成；群版本又变化，请重新进入。');
   const dest=action==='rename'&&row?.id===fixed.currentId?result.historyId:action==='delete'&&row?.id===fixed.currentId?(fresh.active?filename(fresh.active):null):fixed.currentId;
   close();if(dest&&fresh.chats.includes(label(dest)))await onOpen(dest);else await onManage?.();return true;
  }
  if(row?.id===fixed.currentId&&action==='rename'){close();await onOpen(result.historyId);return true;}
  if(row?.id===fixed.currentId&&action==='delete'){close();await (onRemovedCurrent??onManage)?.();return true;}
  return false;
 }
 head.append(title);button(head,'关闭',close);
 tools.append(search);
 const toggle=button(tools,'备份与冲突副本',async()=>{tabs=tabs==='chats'?'backups':'chats';toggle.textContent=tabs==='chats'?'备份与冲突副本':'返回聊天';search.value='';await refresh();});
 button(tools,'刷新',()=>refresh());
 if(!readOnly){
  button(tools,'导入',()=>{checkWrite();upload.click();});
  if(onNew)button(tools,'新建聊天',async()=>{checkWrite();close();await onNew(opener);});
 }
 if(onManage)button(tools,'历史管理',async()=>{if(!canChange())throw Error('请先完成当前操作并保存草稿。');close();await onManage();});
 async function drawActions(){
  actions.replaceChildren();if(!selected)return;const row=selected,mode=tabs;
  const act=(text,fn)=>button(actions,text,()=>guarded(async()=>{if(selected!==row||tabs!==mode)throw Error('选项已改变，请重新选择。');await fn();}));
  if(mode==='backups'){
   if(!['group-members-changed','backup-unavailable'].includes(row.state))act('下载副本',async()=>{const result=await req('history-recovery-download',{...scope(),recoveryId:row.recoveryId,revision:row.revision});saveBytes(result);});
   if(!readOnly&&['ready','interrupted'].includes(row.state))act('恢复到原名称',async()=>{
    if(!await pick('保留原恢复件，仅在该会话原名未被占用时恢复？','确认恢复原历史'))return;
    checkWrite();const out=await req('history-recovery-restore',{...scope(),recoveryId:row.recoveryId,revision:row.revision,confirm:true});
    if(!out?.historyId)throw Error('没有取得原历史恢复回执。');if(groupSnapshot){await changed(out,row,'restore');return;}tabs='chats';toggle.textContent='备份与冲突副本';search.value='';await refresh('已恢复 '+label(out.historyId));
   });
   return;
  }
  act('打开聊天',async()=>{await pin(row);if(row.id===fixed.currentId){close();return;}await go(row.id);});
  if(!readOnly)act('改名',async()=>{const name=await pick('为这条会话输入新名称。','保存新名称',label(row.id));if(!name||name===label(row.id))return;checkWrite();await pin(row);const out=await req('history-rename',{...rowRequest(row),newTitle:name});if(!out?.historyId)throw Error('未取得改名回执。');if(!await changed(out,row,'rename'))await refresh('已改名为 '+name);});
  for(const format of ['jsonl','txt'])act(format==='jsonl'?'导出 JSONL':'导出文本',async()=>{await pin(row);const out=await req(format==='jsonl'?'history-export':'history-text-export',rowRequest(row));saveBytes(out);});
  if(!readOnly)act('删除',async()=>{if(!await pick('从聊天记录中移除「'+label(row.id)+'」？会先保留可恢复副本。','移除会话'))return;checkWrite();if(row.id===fixed.currentId&&!onRemovedCurrent&&!onManage&&!groupSnapshot)throw Error('无法切换当前会话；未删除。');await pin(row);const out=await req('history-delete',{...rowRequest(row),confirm:true});if(out?.recoverable!==true)throw Error('没有收到可恢复删除回执。');if(!await changed(out,row,'delete'))await refresh('已移除，会话副本保留在备份中。');});
 }
 async function showPage(row,end){
  const token=++previewSeq;pager.hidden=true;pager.replaceChildren();preview.textContent='读取预览…';
  try{const part=await page(row,end);if(!modalOpen||selected!==row||token!==previewSeq)return;
   preview.textContent=part.rows.map(r=>r.number+'. '+(r.name||'')+'：'+r.mes+(r.shortened?'…':'')).join('\n')||'没有消息正文。';preview.scrollTop=0;pager.hidden=false;
   const before=button(pager,'上一页',()=>showPage(row,part.start));before.disabled=part.start<=0;
   pager.append(node('span',part.total?'第 '+(part.start+1)+'–'+part.end+' 条，共 '+part.total+' 条':'共 0 条'));
   const after=button(pager,'下一页',()=>showPage(row,Math.min(part.total,part.end+24)));after.disabled=part.end>=part.total;
   if(end!==undefined)preview.focus({preventScroll:true});
  }catch(e){if(modalOpen&&selected===row&&token===previewSeq){preview.textContent=e.message;selected=null;actions.replaceChildren();}}
 }
 const recoveryStates={ready:'可恢复原名',interrupted:'删除中断后原名已空出，可按核验备份恢复','name-conflict':'原名已被使用，禁止覆盖','group-members-changed':'群成员与删除时不同，暂不恢复','backup-unavailable':'原恢复仓字节缺失或不可核验'};
 function renderRows(entries){
  list.replaceChildren();
  for(const row of entries){const backup=tabs==='backups',current=row.id===fixed.currentId,mark=node('button',(backup?'已移除 · ':'')+row.label+(current&&!backup?'（当前）':''),'cw-button h-row');mark.type='button';mark.title=row.label;mark.setAttribute('aria-pressed','false');mark.dataset.historyId=row.id;list.append(mark);
   mark.onclick=async()=>{if(lock||!modalOpen)return;focusRow?.setAttribute('aria-pressed','false');focusRow=mark;mark.setAttribute('aria-pressed','true');selected=row;++previewSeq;pager.hidden=true;pager.replaceChildren();preview.textContent='读取预览…';await drawActions();if(backup){const caption=(recoveryStates[row.state]||'恢复状态需核对')+' · '+row.bytes+' 字节';preview.textContent=caption;if(!['group-members-changed','backup-unavailable'].includes(row.state)){const token=previewSeq;try{const part=await req('history-recovery-preview',{...scope(),recoveryId:row.recoveryId,revision:row.revision});if(modalOpen&&selected===row&&token===previewSeq)preview.textContent=caption+'\n'+(part.rows.map(r=>r.name+'：'+r.mes+(r.shortened?'…':'')).join('\n')||'没有消息正文。');}catch(e){if(modalOpen&&selected===row&&token===previewSeq)preview.textContent=caption+'\n'+e.message;}}return;}await showPage(row);};
  }
 }
 function clearResults(){++previewSeq;selected=focusRow=null;pager.hidden=true;pager.replaceChildren();list.replaceChildren();actions.replaceChildren();preview.textContent='';list.setAttribute('aria-busy','true');}
 async function getEntries(query,token){
  if(tabs==='backups'){
   let result=[],offset=0;do{const r=await req('history-recovery-list',{...scope(),offset});if(token!==seq)return[];result.push(...r.items.map(x=>({...x,id:x.historyId,label:label(x.historyId)})));offset=r.next;}while(offset!==null);return result.filter(x=>!query||x.label.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  }
  let entries;
  if(groupSnapshot){
   const fresh=await req('group-read',{groupId:fixed.groupId});if(fresh.revision!==groupSnapshot.revision)throw Error('群记录已经变化，请关闭后重新打开。');entries=fresh.chats.map(id=>({id:filename(id),label:label(id)})).reverse();
  }else entries=(await req('history-list',{roleId:fixed.roleId})).map(r=>({id:r.id,label:r.label,modifiedMs:r.modifiedMs,bytes:r.bytes}));
  if(!query)return entries;
  const wanted=query.toLocaleLowerCase(),hits=[],other=[];for(const row of entries)(String(row.label).toLocaleLowerCase().includes(wanted)?hits:other).push(row);
  // Original Frost searched title *and* message body. Reuse the separately
  // scoped native message-content search on every non-title match, with the
  // actual pinned history version. No browser reads files or guesses actors.
  const member=groupSnapshot?activeMember():null;
  let cursor=0;const matched=[];
  async function worker(){
   while(cursor<other.length&&token===seq&&modalOpen){const row=other[cursor++];await pin(row);if(token!==seq)return;const part=await req('history-message-search',{...rowRequest(row),...(member?{roleId:member}:{}),q:query,after:0});if(part.rows.length)matched.push(row);}
  }
  if(!groupSnapshot||member)await Promise.all(Array.from({length:Math.min(4,other.length)},worker));
  if(token!==seq)return[];const chosen=new Set([...hits,...matched]);return entries.filter(row=>chosen.has(row));
 }
 async function refresh(message=''){
  clearTimeout(timer);const token=++seq;clearResults();const mode=tabs,query=search.value.trim();status.textContent='正在读取…';
  let entries;try{entries=await getEntries(query,token);}finally{if(token===seq)list.removeAttribute('aria-busy');}
  if(token!==seq||!modalOpen||tabs!==mode)return;entries.sort((a,b)=>(b.modifiedMs??b.createdAtMs??0)-(a.modifiedMs??a.createdAtMs??0));renderRows(entries);
  status.textContent=(message?message+' ':'')+(entries.length?'共 '+entries.length+' 项。选择一项预览。':'没有匹配的记录。')+(query&&groupSnapshot&&!activeMember()&&mode==='chats'?' 当前群没有可用角色，仅能匹配名称。':'');
 }
 search.oninput=()=>{clearTimeout(timer);++seq;clearResults();status.textContent='正在搜索…';timer=setTimeout(()=>refresh().catch(e=>{if(modalOpen)status.textContent=e.message;}),150);};
 upload.onchange=async()=>{const file=upload.files[0];upload.value='';if(!file)return;try{await guarded(async()=>{checkWrite();const format=file.name.toLowerCase().endsWith('.jsonl')?'jsonl':file.name.toLowerCase().endsWith('.json')&&!groupSnapshot?'json':null;if(!format||!file.size||file.size>16*1024*1024)throw Error('请选择 16 MiB 以内的非空 JSONL'+(groupSnapshot?'':' 或兼容 JSON')+'。');const out=await req('history-import',{...scope(),format,data:await file64(file),operationId:crypto.randomUUID()});if(!out?.historyId)throw Error('没有获得导入回执，原聊天未覆盖。');if(groupSnapshot){await changed(out,null,'import');return;}tabs='chats';toggle.textContent='备份与冲突副本';search.value='';await refresh('已导入 '+(out.historyIds??[out.historyId]).map(label).join('、'));});}catch(e){status.textContent=e.message;}};
 sheet.append(head,tools,status,list,preview,pager,actions,choice,upload);dialog.append(sheet);document.body.append(dialog);
 const lifetime=new MutationObserver(()=>{if(!alive())close();});lifetime.observe(document.body,{childList:true,subtree:true});
 dialog.onclose=()=>{modalOpen=false;++seq;++previewSeq;clearTimeout(timer);pending?.(null);lifetime.disconnect();dialog.remove();if(opener?.isConnected)opener.focus({preventScroll:true});};
 dialog.oncancel=e=>{if(e.isComposing)return;if(pending){e.preventDefault();pending(null);}};
 dialog.onkeydown=e=>e.stopPropagation();
 dialog.showModal();search.focus();try{await refresh();}catch(e){if(modalOpen)status.textContent=e.message;}
 return {close};
}

// Home uses the original Frost direct rename/delete prompts, preserving the
// exact history version read at the time the user picked the real card.
async function recentHistoryItem(api,item,alive,canChange){
 if(!alive()||!canChange())throw Error('请先完成当前操作并保存草稿。');
 const historyId=item?.historyId;if(typeof historyId!=='string'||!historyId.endsWith('.jsonl'))throw Error('没有已登记的原聊天文件。');
 let scope;
 if(item.groupId){const g=await api('group-read',{groupId:item.groupId});if(!alive()||!g.chats.includes(label(historyId))||item.groupRevision&&g.revision!==item.groupRevision)throw Error('群历史已变化，请刷新主页。');scope={groupId:g.id,groupRevision:g.revision};}
 else if(item.roleId)scope={roleId:item.roleId};else throw Error('没有明确的原角色或群。');
 const preview=await api(item.groupId?'group-window':'history-window',{...scope,historyId});if(!alive()||typeof preview.revision!=='string')throw Error('原聊天版本未能确认。');
 return {...scope,historyId,revision:preview.revision};
}
export async function renameFrostHistoryItem({api,item,alive=()=>true,canChange=()=>true,onChanged=()=>{}}={}){
 const scope=await recentHistoryItem(api,item,alive,canChange),value=await cwPrompt({title:'重命名聊天',message:'为这条会话输入新名称。',defaultValue:label(item.historyId),maxLength:180,confirmText:'保存新名称'});
 const title=typeof value==='string'?value.trim():'';if(!title||title===label(item.historyId))return null;
 if(!alive()||!canChange())throw Error('当前页面或操作已改变，未改名。');
 const result=await api('history-rename',{...scope,newTitle:title});if(!result?.historyId)throw Error('未取得改名回执。');if(alive())await onChanged(result);return result;
}
export async function deleteFrostHistoryItem({api,item,alive=()=>true,canChange=()=>true,onChanged=()=>{}}={}){
 const scope=await recentHistoryItem(api,item,alive,canChange),yes=await cwConfirm({title:'删除聊天',message:'从聊天记录移除「'+label(item.historyId)+'」？会先保留可恢复副本。',confirmText:'移除会话',danger:true});if(!yes)return null;
 if(!alive()||!canChange())throw Error('当前页面或操作已改变，未删除。');
 const result=await api('history-delete',{...scope,confirm:true});if(!result?.recoverable)throw Error('未取得可恢复删除回执。');if(alive())await onChanged(result);return result;
}