// Render-only native adapters of the original Frost workspace/role directory.
import {createIcon} from './icons.js';
export const element=(tag,text='',cls='')=>Object.assign(document.createElement(tag),{textContent:text,className:cls});
export function frostButton(label,click,{icon='',primary=false,iconOnly=false}={}){
 const b=element('button','','cw-button'+(primary?' cw-primary':'')+(iconOnly?' cw-management-icon':''));
 b.type='button';b.setAttribute('aria-label',label);b.title=label;
 if(icon)b.append(createIcon(icon));
 if(!iconOnly)b.append(element('span',label));
 b.onclick=click;return b;
}
export function frostActions(...children){const x=element('div','','cw-inline-actions cw-management-actions');x.append(...children);return x;}
export function frostSection(title='',...children){const x=element('section','','cw-management-block');if(title)x.append(element('h3',title));x.append(...children);return x;}
export function frostSettingsFrame({title,nav,pane,head=[]}){
 const root=element('section','','cw-frost-management cw-management-page cw-settings-tabs');
 if(title)root.setAttribute('aria-label',title);
 if(head.length){const top=element('div','','cw-settings-utilities cw-management-toolbar');top.append(...head);root.append(top);}
 const layout=element('div','','cw-management-settings-layout');nav.classList.add('cw-settings-nav');pane.classList.add('cw-settings-pane');layout.append(nav,pane);root.append(layout);return root;
}
const makeSelect=(values,current,label)=>{const n=element('select');n.setAttribute('aria-label',label);for(const [id,t] of values)n.append(new Option(t,id));n.value=current;return n;};
const collapse=t=>String(t||'').replace(/\s+/g,' ').trim();
const bounded=t=>collapse(t).slice(0,180);
// Data always originates in the existing native account-bound role API. Avatar bytes are never
// obtained from an unrestricted file URL; only visible requested actors are read, with two
// concurrent lazy tasks, and the original PNG is not altered or saved by rendering.
export function mountFrostRoleDirectory(host,{roles=[],readonly=false,api,alive=()=>true,onOpen,onCreate,onImport,onVault,onWorlds,onPersona,onGroup,onGroupOpen,selectedRoleId=null,onDirectChat,setHeaderActions}={}){
 const page=element('section','','cw-frost-management cw-role-directory');
 const tools=element('div','','cw-role-toolbar'),left=element('div','','cw-role-tools'),right=element('div','','cw-role-sort');
 // Original character-list header (workspace.js): world/persona and current-role chat,
 // independent of the directory's local toolbar and favorite quick-switch region.
 const header=element('div','','cw-role-directory-intro');
 const currentRole=roles.some(x=>x.id===selectedRoleId)?selectedRoleId:(roles.length===1?roles[0].id:null);
 const direct=onDirectChat?frostButton('与此角色聊天',()=>{if(currentRole)onDirectChat(currentRole);},{icon:'arrow-right',primary:true}):null;if(direct)direct.disabled=!currentRole;
 const headerActions=frostActions(...[onWorlds&&frostButton('世界书',onWorlds,{icon:'book-open'}),onPersona&&frostButton('我的设定',onPersona,{icon:'user-round'}),direct].filter(Boolean));headerActions.classList.add('cw-role-shell-actions');
 if(!setHeaderActions)header.append(headerActions);
 if(!readonly){if(onCreate)left.append(frostButton('新建角色',onCreate,{icon:'plus',iconOnly:true}));if(onImport)left.append(frostButton('导入角色卡',()=>onImport({folderTagId:directory?.tags.find(t=>t.id===selectedTag&&t.folderType!=='NONE')?.id||''}),{icon:'upload',iconOnly:true}));if(onVault)left.append(frostButton('整角色备份与恢复',onVault,{icon:'download',iconOnly:true}));if(onGroup)left.append(frostButton('最近与群聊',onGroup,{icon:'message',iconOnly:true}));}
 const search=element('input');search.type='search';search.placeholder='名称或原标识';search.setAttribute('aria-label','搜索角色卡文件');search.maxLength=256;
 const sort=makeSelect([['az','A-Z'],['za','Z-A']],'az','角色排序');search.hidden=true;const searchToggle=frostButton('搜索角色卡文件',()=>{search.hidden=!search.hidden;searchToggle.setAttribute('aria-expanded',String(!search.hidden));if(!search.hidden)search.focus();else if(search.value){search.value='';searchDirectory();}},{icon:'search',iconOnly:true});searchToggle.setAttribute('aria-expanded','false');right.append(sort,searchToggle,search);tools.append(left,right);
 const paging=element('div','','cw-role-pagination');const count=element('span','','cw-role-range');count.setAttribute('role','status');
 const limit=makeSelect([['15','15 / 页'],['30','30 / 页'],['50','50 / 页']],'50','每页角色数');
 let index=0,grid=false,round=0,closed=false,active=0,observer=null,pending=[],directory=null,filter='all',selectedTag='',onlyFolders=false,saving=false,searchGeneration=0,searchTimer=null,fuzzyResult=null;const cache=new Map(),urls=new Set();
 const list=element('div','','cw-role-rows');list.setAttribute('aria-label','角色列表');
 const aliveNow=()=>alive()&&!closed&&page.isConnected;
 const directoryBar=element('div','','cw-role-directory-filters'),hot=element('div','','cw-role-hot-switch'),tagBar=element('div','','cw-role-tag-filters'),editor=element('section','','cw-management-block cw-role-tag-editor'),status=element('p','','cw-management-note');status.setAttribute('role','status');editor.hidden=true;
 const entries=()=>directory?[...directory.roles,...directory.groups]:roles.map(x=>({...x,kind:'role',favorite:false,tagIds:[]}));const openItem=x=>x.kind==='group'?(onGroupOpen?onGroupOpen(x.id):onGroup?.()):onOpen?.(x.id);
 async function loadDirectory(){try{const next=await api('role-directory-read');if(!aliveNow())return;directory=next;render();}catch(error){if(aliveNow())status.textContent='收藏与标签读取未完成：'+error.message;}}
 async function action(route,body,accept){if(saving||!aliveNow())return;saving=true;page.inert=true;try{const next=await api(route,body);if(!aliveNow())return;accept(next);status.textContent='已保存原位目录设置。';render();}catch(error){if(aliveNow())status.textContent=error.message||'原设置未保存。';}finally{saving=false;page.inert=false;}}
 function toggleFavorite(x){const route=x.kind==='group'?'group-favorite-save':'role-favorite-save',favorite=x.favoriteConflicted?true:!x.favorite;return action(route,{[x.kind==='group'?'groupId':'roleId']:x.id,revision:x.revision,favorite},next=>{x.favorite=next.favorite;x.favoriteConflicted=next.favoriteConflicted===true;x.revision=next.revision;});}
 function editTags(x){if(!directory||!x.tagsEditable)return;editor.hidden=false;const choices=element('div','','cw-management-form'),chosen=new Map();for(const t of directory.tags){const label=element('label'),box=element('input');box.type='checkbox';box.checked=x.tagIds.includes(t.id);chosen.set(t.id,box);label.append(box,document.createTextNode(' '+t.name));choices.append(label);}if(!chosen.size)choices.append(element('p','没有账号标签，先使用「管理标签」创建。'));const cancel=frostButton('取消',()=>{editor.hidden=true;editor.replaceChildren();});const save=frostButton('保存标签',()=>action('role-tag-save',{revision:directory.revision,action:'assign',targetKind:x.kind,targetId:x.id,tagIds:[...chosen].filter(([,v])=>v.checked).map(([id])=>id)},next=>{directory=next;editor.hidden=true;editor.replaceChildren();}),{primary:true});editor.replaceChildren(element('h3',x.label+' · 标签'),choices,frostActions(save,cancel));editor.scrollIntoView({block:'nearest'});}
 function manageTags(){if(!directory)return;editor.hidden=false;const select=makeSelect([['','新增标签'],...directory.tags.map(t=>[t.id,t.name])],'','管理的标签');const name=element('input');name.placeholder='标签名称';name.setAttribute('aria-label','标签名称');const folder=makeSelect([['NONE','普通标签'],['OPEN','打开的文件夹'],['CLOSED','关闭的文件夹']],'NONE','文件夹类型');const del=frostButton('删除标签',()=>{const t=directory.tags.find(x=>x.id===select.value);if(!t)return;const yes=frostButton('确认删除该标签及其原关联',()=>action('role-tag-save',{revision:directory.revision,action:'delete',tagId:t.id,confirmed:true},next=>{directory=next;selectedTag=selectedTag===t.id?'':selectedTag;editor.hidden=true;}),{primary:true}),no=frostButton('取消删除',manageTags);editor.replaceChildren(element('p','删除标签「'+t.name+'」及其账号关联？角色、群与聊天文件均保留。'),frostActions(yes,no));});const save=frostButton('保存标签',()=>{const id=select.value,body={revision:directory.revision,action:id?'edit':'create',...(id?{tagId:id}:{}),name:name.value,folderType:folder.value};void action('role-tag-save',body,next=>{directory=next;editor.hidden=true;});},{primary:true});const sync=()=>{const t=directory.tags.find(x=>x.id===select.value);name.value=t?.name||'';folder.value=t?.folderType||'NONE';save.disabled=t?.folderEditable===false;del.disabled=!t;};select.onchange=sync;sync();editor.replaceChildren(element('h3','原账号标签与文件夹'),select,name,folder,frostActions(save,del,frostButton('返回目录',()=>{editor.hidden=true;editor.replaceChildren();})));editor.scrollIntoView({block:'nearest'});}
 function drawFilters(){
  directoryBar.replaceChildren();
  const filterButton=(id,label,icon,mark)=>{const b=frostButton(label,()=>{filter=filter===id?'all':id;onlyFolders=false;refresh(true);},{icon,iconOnly:true});if(mark)b.replaceChildren(element('span',mark,'cw-role-filter-star'));b.setAttribute('aria-pressed',String(filter===id&&!onlyFolders));b.disabled=!directory&&['group','favorite'].includes(id);return b;};
  directoryBar.append(filterButton('favorite','★ 收藏','', '★'),filterButton('group','群聊','community'),filterButton('role','角色','user-round'));
  const folders=frostButton('文件夹',()=>{onlyFolders=!onlyFolders;selectedTag='';refresh(true);},{icon:'plus',iconOnly:true});folders.setAttribute('aria-pressed',String(onlyFolders));folders.disabled=!directory;directoryBar.append(folders);
  const manage=frostButton('管理标签',manageTags,{icon:'settings',iconOnly:true});manage.disabled=!directory||readonly;directoryBar.append(manage);
  const clear=frostButton('清除角色筛选',()=>{filter='all';onlyFolders=false;selectedTag='';search.value='';searchDirectory();},{icon:'x',iconOnly:true});directoryBar.append(clear);
  hot.replaceChildren();tagBar.replaceChildren();const toggle=frostButton('切换角色列表与卡片视图',()=>{grid=!grid;view.setAttribute('aria-pressed',String(grid));render();},{icon:'menu',iconOnly:true});toggle.setAttribute('aria-pressed',String(grid));hot.append(toggle);
  const favorites=entries().filter(x=>x.favorite);
  const strip=element('div','','cw-role-hot-items');if(favorites.length){strip.append(...favorites.map(x=>frostButton(x.label,()=>openItem(x),{icon:x.kind==='group'?'message':'user-round'})));}else strip.append(element('span','★ 收藏角色以将它们添加到快速热切换区','cw-management-note'));hot.append(strip);
  if(!directory||!directory.tags.length)return;const choices=[['','所有标签'],...directory.tags.map(t=>[t.id,(t.folderType==='OPEN'?'▱ ':t.folderType==='CLOSED'?'▣ ':'')+t.name])];for(const [id,label]of choices){const b=frostButton(label,()=>{selectedTag=id;onlyFolders=false;refresh(true);});b.setAttribute('aria-pressed',String(selectedTag===id));tagBar.append(b);}
 }
 function stop(){closed=true;clearTimeout(searchTimer);searchGeneration++;observer?.disconnect();pending=[];for(const u of urls)URL.revokeObjectURL(u);urls.clear();life.disconnect();}
 const life=new MutationObserver(()=>{if(!host.contains(page))stop();});life.observe(host,{childList:true});
 function refresh(reset=false){if(reset)index=0;render();}
 function searchDirectory(){
  const query=search.value.trim(),gen=++searchGeneration;clearTimeout(searchTimer);fuzzyResult=null;status.textContent='';refresh(true);
  if(!query||document.body.dataset.cwFuzzyRoleSearch!=='true'||readonly||!api)return;
  status.textContent='按原角色高级搜索读取…';searchTimer=setTimeout(async()=>{
   try{const r=await api('role-directory-search',{query});if(!aliveNow()||gen!==searchGeneration||search.value.trim()!==query)return;if(!Array.isArray(r.roleIds)||!Array.isArray(r.groupIds))throw Error('原高级搜索没有有效回执。');fuzzyResult={query:query.toLocaleLowerCase(),roles:new Set(r.roleIds),groups:new Set(r.groupIds)};status.textContent='';refresh(true);}
   catch(error){if(aliveNow()&&gen===searchGeneration){status.textContent='高级搜索未完成，当前仅按名称和文件名筛选：'+error.message;}}
  },120);
 }
 const first=frostButton('第一页',()=>{index=0;render();},{icon:'chevron-left',iconOnly:true});const prev=frostButton('上一页',()=>{index--;render();},{icon:'chevron-left',iconOnly:true});
 const next=frostButton('下一页',()=>{index++;render();},{icon:'chevron-right',iconOnly:true});const last=frostButton('最后一页',()=>{index=Number.MAX_SAFE_INTEGER;render();},{icon:'chevron-right',iconOnly:true});
 const view=frostButton('切换角色列表与卡片视图',()=>{grid=!grid;view.setAttribute('aria-pressed',String(grid));render();},{icon:'menu',iconOnly:true});view.setAttribute('aria-pressed','false');
 const editSelected=frostButton('编辑选中角色',()=>{if(currentRole)onOpen?.(currentRole);},{icon:'pencil',iconOnly:true});editSelected.disabled=!currentRole;paging.append(count,first,prev,next,last,limit,view,editSelected);
 function apply(row,value,generation){
  if(!aliveNow()||!row.node.isConnected||generation!==round)return;
  row.title.textContent=value.name||row.title.textContent;
  const original=directory?.roles?.find(x=>x.id===row.id)?.directoryFields??{};
  row.info.textContent=bounded(original.creator_notes);row.info.hidden=!row.info.textContent;
  row.version.textContent=String(original[document.body.dataset.cwRoleSubtitle||'character_version']||'');row.version.hidden=!row.version.textContent;
  if(value.url){row.avatar.replaceChildren();const img=element('img');img.alt=value.name+' 头像';img.src=value.url;img.decoding='async';row.avatar.append(img);}
 }
 async function readItem(row,generation){
  if(!api||!aliveNow()||generation!==round)return;
  let data=cache.get(row.id);if(data){apply(row,data,generation);if(data.url||data.avatarUnavailable)return;}
  try{
   const r=await api('role',{roleId:row.id});if(!aliveNow()||generation!==round||r.id!==row.id)return;
   data={name:r.name,description:r.description,version:r.version};cache.set(row.id,data);apply(row,data,generation);
   if(typeof r.revision==='string'){
    const a=await api('role-card-export',{roleId:row.id,revision:r.revision,format:'png'});
    if(!aliveNow()||generation!==round||a.roleId!==row.id||a.revision!==r.revision||a.format!=='png'||typeof a.data!=='string'||a.data.length>18*1024*1024)return;
    // Keep source raw bytes in memory only; a thumbnail image cannot execute as markup.
    const bytes=Uint8Array.from(atob(a.data),c=>c.charCodeAt(0));
    if(bytes[0]!==137||bytes[1]!==80||bytes[2]!==78||bytes[3]!==71)return;
    const url=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));urls.add(url);data={...data,url};cache.set(row.id,data);apply(row,data,generation);
   }
  }catch{/* Broken or read-only cards stay addressable by verified filename; no automatic repair. */}
 }
 function pump(){while(active<2&&pending.length&&aliveNow()){const {row,generation}=pending.shift();if(generation!==round)continue;active++;void readItem(row,generation).finally(()=>{active--;pump();});}}
 function render(){
  if(closed)return;const generation=++round;observer?.disconnect();pending=[];
  const term=search.value.trim().toLocaleLowerCase(),n=Number(limit.value);
  drawFilters();if(onlyFolders){list.replaceChildren();for(const t of (directory?.tags||[]).filter(x=>x.folderType!=='NONE'&&(!term||x.name.toLocaleLowerCase().includes(term)))){const action=frostButton((t.folderType==='OPEN'?'▱ ':'▣ ')+t.name+' · '+entries().filter(x=>x.tagIds.includes(t.id)).length,()=>{selectedTag=t.id;onlyFolders=false;refresh(true);});list.append(action);}if(!list.children.length)list.append(element('p','没有匹配的原标签文件夹。'));count.textContent='标签文件夹';first.disabled=prev.disabled=next.disabled=last.disabled=true;return;}
  const closedTags=new Set((directory?.tags||[]).filter(t=>t.folderType==='CLOSED').map(t=>t.id));const ordered=entries().filter(x=>(filter==='all'||filter===x.kind||filter==='favorite'&&x.favorite)&&(selectedTag?x.tagIds.includes(selectedTag):!x.tagIds.some(id=>closedTags.has(id)))&&(!term||fuzzyResult?.query===term&&(x.kind==='group'?fuzzyResult.groups:fuzzyResult.roles).has(x.id)||[x.label,x.id].some(v=>String(v||'').toLocaleLowerCase().includes(term)))).sort((a,b)=>(sort.value==='za'?-1:1)*String(a.label).localeCompare(String(b.label),'zh-CN'));
  const pages=Math.max(1,Math.ceil(ordered.length/n));index=Math.max(0,Math.min(index,pages-1));count.textContent=ordered.length?(index*n+1)+'–'+Math.min((index+1)*n,ordered.length)+' · '+ordered.length:'0 / 0';
  first.disabled=prev.disabled=index===0;next.disabled=last.disabled=index>=pages-1;list.classList.toggle('cw-role-grid',grid);list.replaceChildren();
  const visible=ordered.slice(index*n,(index+1)*n);if(!visible.length){list.append(element('p','没有匹配的原角色卡。','cw-management-note'));return;}
  const rowByNode=new Map();
  for(const r of visible){
   const item=element('button','','cw-role-directory-row cw-button');item.type='button';if(r.kind==='group')item.dataset.groupId=r.id;else item.dataset.roleId=r.id;item.setAttribute('aria-label',r.label);if(r.kind!=='group'&&r.id===currentRole)item.setAttribute('aria-current','true');
   const avatar=element('span','','cw-role-avatar');avatar.setAttribute('aria-hidden','true');avatar.append(createIcon(r.kind==='group'?'message':'user-round'));
   const text=element('span','','cw-role-copy'),name=element('strong',r.label,'cw-role-name'),info=element('span',bounded(r.directoryFields?.creator_notes),'cw-role-description'),version=element('small',r.directoryFields?.[document.body.dataset.cwRoleSubtitle||'character_version']||'','cw-role-version');info.hidden=!info.textContent;version.hidden=!version.textContent;text.append(name,info);if(document.body.dataset.cwShowAvatarFilename==='true'&&r.kind==='role')text.append(element('small',r.id,'cw-role-avatar-url'));item.append(avatar,text,version);item.onclick=()=>openItem(r);const wrap=element('div','','cw-role-directory-item');wrap.append(item);if(directory){const fav=frostButton((r.favorite?'取消收藏 ':'收藏 ')+r.label,()=>toggleFavorite(r),{iconOnly:false});fav.replaceChildren(element('span',r.favorite?'★':'☆'));fav.classList.add('cw-role-favorite');fav.setAttribute('aria-pressed',String(r.favorite));fav.disabled=!r.favoriteEditable;const tags=frostButton('编辑标签 '+r.label,()=>editTags(r),{icon:'sliders',iconOnly:true});tags.disabled=!r.tagsEditable;const controls=element('div','','cw-role-directory-actions');controls.append(fav,tags);wrap.append(controls);if(r.kind==='group'){info.hidden=false;info.textContent='群聊 · '+(r.memberCount??'')+' 成员 · '+(r.chatCount??'')+' 记录';}const badges=element('div','','cw-role-row-tags');for(const id of r.tagIds){const t=directory.tags.find(x=>x.id===id);if(t)badges.append(element('small',t.name));}text.append(badges);}list.append(wrap);
   if(r.kind!=='group'){const row={id:r.id,node:item,title:name,info,version,avatar};rowByNode.set(item,row);const known=cache.get(r.id);if(known)apply(row,known,generation);}
  }
  if(typeof IntersectionObserver==='function'){
   observer=new IntersectionObserver(entries=>{for(const x of entries)if(x.isIntersecting){observer.unobserve(x.target);pending.push({row:rowByNode.get(x.target),generation});}pump();},{rootMargin:'140px'});
   for(const node of rowByNode.keys())observer.observe(node);
  }else {for(const row of Array.from(rowByNode.values()).slice(0,Math.min(8,n)))pending.push({row,generation});pump();}
 }
 search.oninput=searchDirectory;sort.onchange=()=>refresh(true);limit.onchange=()=>refresh(true);page.append(header,hot,tools,directoryBar,tagBar,status,editor,paging,list);host.replaceChildren(page);setHeaderActions?.(headerActions);render();if(!readonly&&api)void loadDirectory();return stop;
}

// Character inspector: old portrait/identity header and scoped action rail,
// with the existing native detail operations supplied by the owning page.
export function renderFrostRoleDetail(host,{role,readonly=false,actions={},api,alive=()=>true}={}){
 if(!role?.id||typeof role.name!=='string')throw Error('缺少明确的原角色身份。');
 const page=element('section','','cw-frost-management cw-frost-role-detail'),head=element('header','','cw-role-detail-header');
 const identity=element('div','','cw-role-identity'),portrait=element('div','','cw-role-detail-portrait'),title=element('div','','cw-role-copy');
 portrait.append(createIcon('user-round'));title.append(element('h2',role.name),element('p',role.id,'cw-management-note'),element('p','格式：'+(role.version||'原角色卡')+' · 内嵌世界书：'+(role.embeddedWorldCount??'无')+' · 其他开场：'+(role.alternateGreetings??'无'),'cw-management-note'));identity.append(portrait,title);
 const action=(k,label,icon,opts={})=>typeof actions[k]==='function'?frostButton(label,actions[k],{icon,...opts}):null;
 const primary=frostActions(...[action('back','返回角色列表','chevron-left'),action('history','查看聊天记录','clock-rotate-left'),!readonly&&action('createChat','新建聊天','plus',{primary:!actions.continueChat}),!readonly&&action('continueChat','继续已选会话','message',{primary:true})].filter(Boolean));head.append(identity,primary);
 const layout=element('div','','cw-role-detail-layout'),left=element('section','','cw-inspector-shell cw-role-detail-side'),right=element('section','','cw-role-detail-fields');
 left.append(element('h3','角色资料'),element('p','原位身份，不会在查看时修改角色文件。','cw-management-note'));
 if(role.worldbook)left.append(action('worldbook','查看已绑定主世界书：'+role.worldbook,'book-open')||element('p',role.worldbook));
 if(!readonly){for(const n of [action('edit','编辑原角色卡','pencil',{primary:true}),action('primary','主世界书绑定','book-open'),action('auxiliary','附加世界书','book-open'),action('vault','整角色备份与恢复','download')])if(n)left.append(n);}
 const fields=[['角色描述',role.description],['性格',role.personality],['场景',role.scenario],['开场白',role.greeting]];
 for(const [label,value]of fields){if(typeof value!=='string'||!value)continue;const block=element('section','','cw-management-block');const detail=element('div',value,'cw-role-detail-text');block.append(element('h3',label));if(document.body.dataset.cwSpoilerFree==='true'&&['角色描述','开场白'].includes(label)){const peek=element('details');peek.className='cw-role-spoiler-peek';peek.append(element('summary','查看'+label),detail);block.append(peek);}else block.append(detail);right.append(block);}
 if(!right.children.length)right.append(element('p','原角色未保存可显示的描述字段。','cw-management-note'));
 layout.append(left,right);page.append(head,layout);host.replaceChildren(page);
 if(!readonly&&api){const note=element('p','','cw-management-note'),star=frostButton('收藏角色',async()=>{if(!fav||star.disabled||!alive()||!page.isConnected)return;star.disabled=true;try{const next=await api('role-favorite-save',{roleId:role.id,revision:fav.revision,favorite:fav.favoriteConflicted?true:!fav.favorite});if(!alive()||!page.isConnected)return;fav=next;role.revision=next.revision;sync();note.textContent='原角色收藏已保存。';}catch(error){if(page.isConnected){note.textContent=error.message||'未保存收藏。';sync();}}});let fav=null;function sync(){star.disabled=!fav?.favoriteEditable;star.setAttribute('aria-label',fav?.favorite?'取消收藏角色':'收藏角色');star.setAttribute('aria-pressed',String(fav?.favorite===true));star.replaceChildren(element('span',fav?.favorite?'★ 已收藏':'☆ 收藏'));}star.disabled=true;primary.append(star);left.append(note);void api('role-card-read',{roleId:role.id}).then(x=>{if(alive()&&page.isConnected&&x.roleId===role.id){fav=x;sync();if(x.favoriteConflicted)note.textContent='原收藏镜像不一致；明确点击后按所选状态修正。';}}).catch(error=>{if(page.isConnected)note.textContent=error.message||'原收藏暂不可读。';});}
 let url=null,disposed=false;const release=()=>{disposed=true;if(url){URL.revokeObjectURL(url);url=null;}observer.disconnect();};
 const observer=new MutationObserver(()=>{if(!host.contains(page))release();});observer.observe(host,{childList:true});
 if(api&&typeof role.revision==='string')void api('role-card-export',{roleId:role.id,revision:role.revision,format:'png'}).then(r=>{
  if(disposed||!alive()||!page.isConnected||r.roleId!==role.id||r.revision!==role.revision||r.format!=='png'||typeof r.data!=='string'||r.data.length>18*1024*1024)return;
  const bytes=Uint8Array.from(atob(r.data),c=>c.charCodeAt(0));if(bytes[0]!==137||bytes[1]!==80||bytes[2]!==78||bytes[3]!==71)return;
  url=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));const img=element('img');img.alt=role.name+' 头像';img.src=url;portrait.replaceChildren(img);
 }).catch(()=>{});
 return release;
}
