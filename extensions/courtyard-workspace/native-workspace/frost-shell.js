/* Original Frost Courtyard studio view extraction (AGPL-3.0).
 * View markup/rail/home/section behavior derived from studio.js:20-181,
 * app.js:729-951,1487-1610, recent-rail.js and workbench.js:9-80.
 * The data port is exclusively the authenticated independent native API owned
 * by the host main.js. No getContext(), ST DOM mutation, remote URL, or writes.
 */
import {createIcon} from './icons.js';
import {syncRows} from './list-rows.js';
import {transitionPage} from './motion.js';
import {setupLiquidControls} from './liquid-controls.js';
import {setupNativeSurfaceMotion} from './native-surface-motion.js';
import {setupNativeMaterial} from './native-material.js';
import {openExternalUrl} from './desktop-shell.js';

const q=s=>document.querySelector(s);
const node=(tag,klass='',label='')=>Object.assign(document.createElement(tag),{className:klass,textContent:String(label??'')});
const slots={model:'#cw-header-model-slot',actions:'#cw-header-actions-slot',inspector:'#cw-inspector-slot',controls:'#cw-conversation-actions-slot',composer:'#cw-chat-composer-slot'};
const oldRoutes={home:'聊天',roles:'角色',history:'聊天记录',recents:'最近与群聊',qq:'QQ',tools:'绘图',media:'素材库',presets:'会话预设',tasks:'任务与运行',space:'空间清理',settings:'设置',worlds:'世界书',persona:'我的设定',cards:'角色卡工作台',vault:'角色备份与恢复',memory:'记忆与本地资料'};
const icons={home:'book-open',roles:'contact-round',qq:'contact-round',tools:'image',media:'image',presets:'sliders',tasks:'clock-rotate-left',space:'trash',settings:'palette',worlds:'book-open',persona:'user-round',history:'clock-rotate-left',recents:'clock-rotate-left',cards:'pencil',vault:'save',memory:'book-open',connection:'plug',parameters:'sliders',format:'type',extensions:'puzzle'};
const originalPageKey={roles:'rightNavHolder',history:'chat',recents:'rightNavHolder',qq:'qq',tools:'cw-drawing',media:'cw-library',presets:'cw-presets',tasks:'cw-tasks',space:'cw-space-cleanup',settings:'user-settings-button',worlds:'WI-SP-button',persona:'persona-management-button',cards:'rightNavHolder',vault:'rightNavHolder',memory:'chat'};
let lastStageKey='';
let shell,view={page:'home',settingsSection:null,chat:false,locked:true,profile:null,role:null,history:null};
let recentRows=[],openRecent=null,avatarPort=null,homeHost=null;
const avatarCache=new Map(),avatarJobs=new Map();
const oldRoute=p=>q('[data-page="'+p+'"]');
const route=(p,meta={})=>{if(view.locked)return;if(shell?.onNavigate)return shell.onNavigate(p,meta);return oldRoute(p)?.click();};
function button(label,image,fn,classes='cw-button'){
 const b=node('button',classes);b.type='button';
 if(image)b.append(createIcon(image));if(label)b.append(node('span','',label));
 if(fn)b.addEventListener('click',fn);return b;
}
function titleOf(row){return row?.label??row?.title??row?.historyId??row?.chatId??'';}
function ownerOf(row){return row?.owner??row?.character??'';}
function roleOf(row){return String(row?.roleId??row?.avatar??'');}
function historyOf(row){return String(row?.historyId??row?.chatId??'');}
function scopeKey(row){return JSON.stringify([row?.groupId?'group:'+row.groupId:roleOf(row),historyOf(row)]);}
function currentKey(){return view.chat?scopeKey({roleId:view.role?.id,groupId:view.role?.groupId??view.history?.groupId,historyId:view.history?.id??view.history?.historyId}):'';}
function ready(element){return !!element?.isConnected&&!element.disabled;}
function disposeAvatars(){
 for(const url of avatarCache.values())URL.revokeObjectURL(url);
 avatarCache.clear();avatarJobs.clear();
}
async function resolveAvatar(roleId){
 // Only supplied trusted native port may read account-contained avatar bytes.
 // The view accepts a bounded image Blob, never a URL/path from role metadata.
 if(!roleId||!avatarPort)return null;
 if(avatarCache.has(roleId))return avatarCache.get(roleId);
 if(avatarJobs.has(roleId))return avatarJobs.get(roleId);
 const owner=avatarPort;
 const task=Promise.resolve().then(async()=>{
   try{
    const blob=await owner(roleId);
    if(owner!==avatarPort||!(blob instanceof Blob)||!['image/png','image/jpeg','image/webp'].includes(blob.type)||!blob.size||blob.size>8*1024*1024)return null;
    const url=URL.createObjectURL(blob);avatarCache.set(roleId,url);
    if(avatarCache.size>48){const first=avatarCache.keys().next().value;if(first!==roleId){URL.revokeObjectURL(avatarCache.get(first));avatarCache.delete(first);}}
    return url;
   }catch{return null;}finally{if(avatarJobs.get(roleId)===task)avatarJobs.delete(roleId);}
 });
 avatarJobs.set(roleId,task);return task;
}
export function getFrostRoleAvatarUrl(roleId){return resolveAvatar(roleId);}
function thumbnail(host,roleId,isGroup=false){
 const key=(host.dataset.frostAvatarToken??0)+'1';host.dataset.frostAvatarToken=key;
 const picture=node('img');picture.alt='';picture.loading='lazy';picture.hidden=true;
 const fallback=createIcon(isGroup?'contact-round':'book-open');host.replaceChildren(picture,fallback);
 if(roleId&&!isGroup)void resolveAvatar(roleId).then(url=>{
  if(!url||!host.isConnected||host.dataset.frostAvatarToken!==key)return;
  picture.src=url;picture.hidden=false;fallback.hidden=true;
 });
}
function routeRow(item){
 const b=document.createElement('button');b.type='button';b.className='cw-recent-rail-entry';
 const badge=node('span','cw-recent-rail-icon'),copy=node('span','cw-recent-rail-copy'),title=node('strong'),caption=node('small');
 copy.append(title,caption);b.append(badge,copy);let entry,previousRole='',opening=false;
 b.addEventListener('click',async()=>{if(opening||view.locked||!openRecent)return;opening=true;try{await openRecent(entry);}catch(error){shell?.onError?.(error);}finally{opening=false;}});
 return {element:b,update(next){
  entry=next;title.textContent=titleOf(next);caption.textContent=ownerOf(next);
  const role=roleOf(next),key=next.groupId?'group:'+next.groupId:role;
  if(previousRole!==key){thumbnail(badge,role,!!next.groupId);previousRole=key;}
  b.title=titleOf(next)+(ownerOf(next)?' · '+ownerOf(next):'');b.setAttribute('aria-label',b.title);
  b.disabled=view.locked||!openRecent;
  if(scopeKey(next)===currentKey())b.setAttribute('aria-current','true');else b.removeAttribute('aria-current');
 }};
}
function paintRail(){
 const rows=q('.cw-rail-rows'),empty=q('.cw-rail-empty');if(!rows||!empty)return;
 syncRows(rows,recentRows.slice(0,3),scopeKey,routeRow);
 empty.textContent=recentRows.length?'':'还没有最近对话';
}
export function refreshFrostRecents({recents=[],onOpen,resolveAvatar:resolve}={}){
 const next=Array.isArray(recents)?recents:recents?.items??[];
 recentRows=next.filter(item=>item&&typeof titleOf(item)==='string'&&typeof historyOf(item)==='string'&&historyOf(item)&&(item.groupId||roleOf(item))).slice(0,75);
 if(typeof onOpen==='function')openRecent=onOpen;
 if(typeof resolve==='function'&&avatarPort!==resolve){disposeAvatars();avatarPort=resolve;}
 paintRail();
}
function clearSlots(){
 q(slots.controls).hidden=true;
 for(const selector of Object.values(slots)){const h=q(selector);if(!h)continue;if(selector===slots.actions){h.replaceChildren();}else h.replaceChildren();}
 const inspector=q(slots.inspector);if(inspector)inspector.hidden=true;
 q('#cw-frost-page-actions')?.replaceChildren();
}
function moveInto(selector){return q(selector);}
function stage(useChat){
 const sheld=q('#sheld'),panel=q('#cw-frost-page-stage'),title=q('#page-title'),back=q('#back-home'),status=q('#status'),content=q('#page-content');
 if(!sheld||!panel||!title||!back||!status||!content)return;
 const wasPanel=!panel.hidden,showPanel=!useChat;
 const settingPageKeys={preferences:'user-settings-button',connection:'sys-settings-button',parameters:'ai-config-button',format:'advanced-formatting-button',extensions:'extensions-settings-button'};
 const key=useChat?'chat':view.page==='settings'?(settingPageKeys[view.settingsSection]??originalPageKey.settings):originalPageKey[view.page]??view.page;
 if(wasPanel!==showPanel||key!==lastStageKey){transitionPage(useChat?sheld:panel,key);lastStageKey=key;}
 if(useChat){
  moveInto('#cw-character-name').append(title);moveInto('#cw-frost-back-chat').append(back);
  moveInto('#cw-frost-chat-content').append(status,content);
 }else{
  moveInto('#cw-frost-page-title').append(title);moveInto('#cw-frost-back-page').append(back);
  moveInto('#cw-frost-panel-body').append(status,content);
 }
 panel.hidden=panel.inert=!showPanel;sheld.inert=showPanel;
 document.body.classList.toggle('cw-workbench-open',showPanel);
 document.body.classList.toggle('cw-home',view.page==='home');
 q('#form_sheld').hidden=!useChat;
}
function updateNav(){
 const nav=q('#top-settings-holder'),group=q('.cw-nav-config'),config=['worlds','persona'].includes(view.page)||view.page==='settings'&&['connection','parameters','format'].includes(view.settingsSection);
 if(!nav||!group)return;
 group.classList.toggle('cw-nav-config-active',config);
 if(config)group.open=true;
 if(view.locked)group.querySelector('summary').setAttribute('aria-disabled','true');else group.querySelector('summary').removeAttribute('aria-disabled');
 for(const b of nav.querySelectorAll('[data-frost-setting]')){b.disabled=view.locked;if(view.page==='settings'&&b.dataset.frostSetting===view.settingsSection)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');}
 const settings=oldRoute('settings');if(settings){if(view.page==='settings'&&view.settingsSection==='preferences')settings.setAttribute('aria-current','page');else settings.removeAttribute('aria-current');}
 const idleSources=q('#cw-frost-idle-controls button');if(idleSources)idleSources.disabled=view.locked;
 for(const b of document.querySelectorAll('[data-frost-recent-open]'))b.disabled=view.locked||!openRecent;
 for(const b of document.querySelectorAll('[data-frost-home-action]'))b.disabled=view.locked||b.dataset.pending==='true'||b.dataset.frostHomeInactive==='true';
 // Actual old chat navigation remains selected for both solo/group chats.
 // Domain route buttons retain their data-page identity; only presentation
 // selector mirrors the active chat, never changes the domain route.
 const chat=oldRoute('home');if(chat)chat.setAttribute('aria-current',view.chat||['home','history','recents','memory'].includes(view.page)?'page':'false');
 const roles=oldRoute('roles');if(roles&&['cards','vault'].includes(view.page))roles.setAttribute('aria-current','page');
 nav.classList.toggle('cw-nav-other-page',view.page!=='home'&&!view.chat);
 paintRail();
}
function showIdle(){
 const idle=q('#cw-frost-idle-composer'),idleForm=q('[data-frost-idle-form]');if(!idle||!idleForm)return;
 if(view.page==='home'){idleForm.id='send_form';idleForm.hidden=false;}else{idleForm.removeAttribute('id');idleForm.hidden=true;}
 const controls=q('#cw-frost-idle-controls');controls?.replaceChildren();
 if(controls){
   const search=node('label','cw-frost-idle-search'),toggle=document.createElement('input');toggle.type='checkbox';toggle.disabled=true;search.append(toggle,node('strong','','联网搜索'),node('small','','搜索已关闭'));
   const sources=button('连接与来源','',()=>{if(!view.locked)route('settings',{section:'connection'});});sources.disabled=view.locked;controls.append(search,sources);controls.hidden=view.page!=='home';
 }
 idle.replaceChildren();
 const left=node('div','cw-frost-idle-left'),center=node('span','cw-frost-idle-copy','输入想发送的消息，或输入 /? 获得帮助'),send=button('','arrow-up',null,'cw-button cw-primary');
 const image=button('发图片','image',null),menu=button('','settings',null);image.disabled=true;menu.disabled=true;send.disabled=true;send.setAttribute('aria-label','先选择角色再发送');
 left.append(image,menu);idle.append(left,center,send);
 // No claim of an available connection or ability to send until there is an
 // actual selected scope; the original home composer stays stationary.
 idle.hidden=view.page!=='home';
 q('#cw-chat-composer-slot').hidden=view.page==='home';
}
export function initializeFrostShell({onNavigate,resolveAvatar:resolve,openRecent:onOpen,onError,onInspectorClose}={}){
 if(shell)return shell;
 shell={onNavigate,onError,onInspectorClose};if(typeof resolve==='function')avatarPort=resolve;if(typeof onOpen==='function')openRecent=onOpen;
 const nav=q('#top-settings-holder'),details=q('.cw-nav-config');
 const brand=q('#brand-icon');brand?.replaceChildren();
 for(const b of nav.querySelectorAll('[data-frost-setting]')){const key=b.dataset.frostSetting,label=b.textContent.trim();b.replaceChildren(createIcon(icons[key]),node('span','',label));b.addEventListener('click',()=>{if(!view.locked)route('settings',{section:key});});}
 const summary=details.querySelector('summary'),label=summary.textContent.trim();summary.replaceChildren(createIcon('sliders'),node('span','',label));
 summary.addEventListener('click',e=>{if(view.locked){e.preventDefault();return;}});
 details.addEventListener('toggle',()=>{nav.classList.toggle('cw-nav-config-open',details.open);document.dispatchEvent(new CustomEvent('cw:nav-layout-changed',{detail:{open:details.open}}));});
 const back=q('#back-home');back.replaceChildren(createIcon('arrow-right'),node('span','','工作区'));
 const inspector=q('#cw-inspector'),inspectorSlot=q('#cw-inspector-slot'),inspectorClose=q('#cw-frost-inspector-close');let inspectorOpener=null,wasInspectorOpen=false;
 inspectorClose.replaceChildren(createIcon('x'),node('span','','收起右栏'));
 const syncInspector=()=>{
  const open=!inspectorSlot.hidden&&inspectorSlot.childElementCount>0&&!q('#sheld').inert;
  if(open&&!wasInspectorOpen){const active=document.activeElement;inspectorOpener=active?.closest?.('#courtyard-header')?active:null;q('#cw-frost-inspector-body').scrollTop=0;if(inspectorOpener){inspectorOpener.setAttribute('aria-expanded','true');inspectorOpener.setAttribute('aria-controls','cw-inspector');}}else if(!open&&wasInspectorOpen)inspectorOpener?.setAttribute('aria-expanded','false');
  q('#sheld').toggleAttribute('data-cw-inspector-open',open);inspector.inert=!open;inspector.setAttribute('aria-hidden',String(!open));wasInspectorOpen=open;
 };
 const dismiss=()=>{if(!wasInspectorOpen||typeof shell.onInspectorClose!=='function')return false;const target=inspectorOpener;shell.onInspectorClose();syncInspector();if(target?.isConnected&&!target.disabled&&!target.closest('[inert]'))target.focus({preventScroll:true});return true;};
 inspectorClose.addEventListener('click',dismiss);
 const inspectObserver=new MutationObserver(syncInspector);inspectObserver.observe(inspectorSlot,{childList:true,attributes:true,attributeFilter:['hidden']});inspectObserver.observe(q('#sheld'),{attributes:true,attributeFilter:['inert']});syncInspector();
 document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.defaultPrevented&&!document.querySelector('dialog[open],:popover-open')&&dismiss()){event.preventDefault();event.stopPropagation();}},true);
 window.addEventListener('pagehide',()=>inspectObserver.disconnect(),{once:true});
 // Preserve independent existing domain listeners. Rail links in original
 // markup call the supplied current-scoped handler; no second event dispatch.
 setupNativeMaterial({legacyShell:true});
 setupNativeSurfaceMotion({legacyShell:true});
 requestAnimationFrame(()=>setTimeout(()=>setupLiquidControls({nativeControls:true,dynamicHostSelectors:['#cw-main-stage','#top-settings-holder','body']}),0));
 window.addEventListener('pagehide',disposeAvatars,{once:true});
 showIdle();return shell;
}
export function beginFrostShellPage(page,{chatIntent=false,settingsSection}={}){
 if(!shell)return;
 const prior=view.page;view={...view,page,settingsSection:page==='settings'?(settingsSection??'preferences'):null,chat:false,role:null,history:null};document.body.dataset.frostPage=page;
 clearSlots();stage(page==='home'||chatIntent);showIdle();updateNav();
 const header=q('#courtyard-header');header.dataset.activeChat='false';q('#cw-character-avatar').hidden=true;
 q('#cw-chat-subtitle').textContent=page==='home'?'本机酒馆':'';
 if(prior!==page&&page!=='home')q('#cw-frost-panel-body').scrollTop=0;
}
export function updateFrostShell({page,locked,profile,recents,role,history,chat,title,subtitle,openRecent:onOpen,resolveAvatar:resolve}={}){
 if(!shell)return;
 const next=page??view.page;
 if(next!==view.page)beginFrostShellPage(next);
 if(locked!==undefined)view.locked=!!locked;if(profile!==undefined)view.profile=profile;
 if(recents!==undefined||resolve||onOpen)refreshFrostRecents({recents:recents??recentRows,onOpen,resolveAvatar:resolve});
 if(title!==undefined)q('#page-title').textContent=title;
 if(subtitle!==undefined)q('#cw-chat-subtitle').textContent=subtitle;
 if(chat===true)setFrostShellChat({role,history});else if(chat===false&&view.chat)beginFrostShellPage(next);
 const badge=q('.cw-native-badge');
 if(badge&&profile!==undefined){badge.hidden=profile?.synthetic===false&&!profile?.readonly;badge.textContent=profile?(profile.synthetic?(profile.readonly?'合成只读候选':'合成写入候选'):(profile.readonly?'本地只读候选':'本地工作区')):'合成只读候选';}
 updateNav();
}
export function setFrostShellHeader({modelNode,actionsNode,inspectorNode}={}){
 if(!shell)return;for(const [name,value] of Object.entries({model:modelNode,actions:actionsNode,inspector:inspectorNode})){
  if(value===undefined)continue;const slot=q(name==='actions'&&!q('#cw-frost-page-stage').hidden?'#cw-frost-page-actions':slots[name]);if(!slot)continue;
  if(value===null){if(name==='actions')slot.replaceChildren();continue;}
  slot.replaceChildren(value);if(name==='inspector')slot.hidden=false;
 }
}
export function setFrostShellChat(state={}){
 if(!shell)return;
 if(state===false||state.active===false){beginFrostShellPage(view.page);return;}
 view={...view,chat:true,role:state.role??view.role,history:state.history??view.history};
 stage(true);document.body.classList.remove('cw-home');q('#courtyard-header').dataset.activeChat='true';
 const avatar=q('#cw-character-avatar');avatar.hidden=false;
 avatar.setAttribute('aria-label',view.role?.name??view.role?.label??'当前角色');
 if(state.role)thumbnail(avatar,view.role.id??view.role.roleId,!!(view.role.groupId||view.history?.groupId));
 const identity=view.role?.name??view.role?.label;
 if(identity)q('#page-title').textContent=identity;
 q('#cw-chat-subtitle').textContent=state.subtitle??view.history?.subtitle??[Number.isSafeInteger(view.history?.total)?view.history.total+' 条消息':'',view.history?.label??view.history?.id??view.history?.historyId??''].filter(Boolean).join(' · ');
 q('#cw-frost-idle-composer').hidden=true;q('#cw-frost-idle-controls').hidden=true;q('#cw-chat-composer-slot').hidden=false;
 const idleForm=q('[data-frost-idle-form]');idleForm.removeAttribute('id');idleForm.hidden=true;
 setFrostShellHeader(state);
 for(const [name,key] of Object.entries({controls:'controlsNode',composer:'composerNode'})){
   const value=state[key];if(!value)continue;const slot=q(slots[name]);if(!slot)continue;
   if(name==='actions'){slot.replaceChildren(value);}else slot.replaceChildren(value);
   if(name==='controls')slot.hidden=false;
 }
 updateNav();
}
function homeRecent(item,onOpen,actions){
 const row=node('article','recentChat'+(item.groupId?' group':'')),avatar=node('span','avatar'),info=node('div','recentChatInfo'),line=node('div','chatNameContainer');
 row.dataset.file=historyOf(item);if(item.groupId)row.dataset.group=item.groupId;else row.dataset.avatar=roleOf(item);
 if(item.pinned===true){const flag=node('span','recentChatPinned');flag.title='已置顶聊天';flag.append(createIcon('pin'));row.append(flag);}
 thumbnail(avatar,roleOf(item),!!item.groupId);
 const name=node('div','chatName'),title=node('strong','characterName',ownerOf(item)||titleOf(item)),file=node('span','cw-frost-recent-file',' – '+titleOf(item));
 name.title=historyOf(item);name.append(title,file);
 const when=Number.isFinite(item.modifiedMs)?new Date(item.modifiedMs):null,date=node('small','chatDate',when?.toLocaleDateString('zh-CN')??'');if(when)date.title=when.toLocaleString('zh-CN');
 const tools=node('div','chatActions');
 function op(name,label,icon,callback,pressed){
  if(typeof callback!=='function')return;
  const b=button('',icon,null,'menu_button menu_button_icon '+name+(pressed?' active':''));b.title=label;b.setAttribute('aria-label',label);if(pressed!==undefined)b.setAttribute('aria-pressed',String(pressed));
  b.dataset.frostHomeAction='true';b.disabled=view.locked;
  b.onclick=async()=>{if(view.locked||b.disabled)return;b.dataset.pending='true';b.disabled=true;try{await callback();}catch(error){shell?.onError?.(error);}finally{if(b.isConnected){delete b.dataset.pending;b.disabled=view.locked;}}};
  tools.append(b);
 }
 op('pinChat',item.pinned?'取消置顶':'置顶聊天','pin',typeof actions.pin==='function'?()=>actions.pin(item,!item.pinned):null,item.pinned===true);
 op('renameChat','重命名聊天','pencil',typeof actions.rename==='function'?()=>actions.rename(item):null);
 op('deleteChat','删除聊天','trash',typeof actions.delete==='function'?()=>actions.delete(item):null);
 line.append(name,date,tools);info.append(line);
 const preview=node('div','chatMessageContainer'),body=node('div','chatMessage',item.preview??'');body.title=body.textContent;
 const stats=node('div','chatStats'),count=item.messageCount??item.chatCount??item.totalMessages,bytes=item.bytes;
 if(Number.isSafeInteger(count)&&count>=0){const n=node('span','counterBlock');n.append(createIcon('message'),node('small','',count));stats.append(n);}
 if(Number.isFinite(bytes)&&bytes>=0){const n=bytes<1024?bytes+' B':bytes<1048576?(bytes/1024).toFixed(2)+' KB':(bytes/1048576).toFixed(2)+' MB';stats.append(node('small','fileSize',n));}
 preview.append(body,stats);info.append(preview);
 const open=button('继续聊天','arrow-right',async()=>{if(view.locked)return;try{await onOpen?.(item);}catch(error){shell?.onError?.(error);}},'cw-button cw-recent-open');open.dataset.frostRecentOpen='true';open.disabled=view.locked||!onOpen;
 info.append(open);row.append(avatar,info);return row;
}

export function renderFrostHome({host,profile,recents=recentRows,actions={},statusText,openRecent:onOpen}={}){
 if(!shell||!host)return;
 homeHost=host;view.profile=profile??view.profile;if(typeof actions.openRecent==='function')openRecent=actions.openRecent;else if(typeof onOpen==='function')openRecent=onOpen;refreshFrostRecents({recents});
 const panel=node('section','welcomePanel cw-home-layout');
 // Original studio.js::improveWelcome structural markup, including old portrait
 // ornament, grouped recents and keyboard instructions.
 const intro=node('section','cw-home-intro'),copy=node('div'),primary=node('div','cw-home-actions'),emblem=node('div','cw-home-emblem');emblem.setAttribute('aria-hidden','true');
 const allowed=p=>!(view.profile?.readonly)||p==='roles';
 const go=(p,meta={})=>{if(view.locked||!allowed(p))return;return typeof actions[p]==='function'?actions[p](meta):route(p,meta);};
 const homeButton=(p,label,icon,meta={},klass='cw-button')=>{const b=button(label,icon,()=>go(p,meta),klass);b.dataset.frostHomeAction='true';if(!allowed(p))b.dataset.frostHomeInactive='true';return b;};
 copy.append(node('h1','','欢迎回到霜庭'),node('p','','继续熟悉的对话，也为下一段故事留一点想象。'),primary);
 primary.append(homeButton('roles','选择角色','book-open'),homeButton('settings','连接与模型','settings',{section:'connection'}));
 emblem.append(node('span'),createIcon('courtyard'));intro.append(copy,emblem);
 const list=node('section','cw-home-recents'),welcome=node('div','welcomeHeader'),heading=node('h2','welcomeHeaderTitle recentChatsTitle','最近的聊天');
 const shortcutsBar=node('div','welcomeShortcuts'),resources=node('details','cw-resources');resources.append(node('summary','','帮助与版本'),node('span','welcomeHeaderVersionDisplay','霜庭 · 独立工作区'));
 // Fixed original upstream documentation/community links from welcomePanel.html.
 // Opening is only an explicit user click, delegated to the existing desktop
 // external-browser IPC; no prefetch, credential, or implicit remote request.
 for(const [label,icon,url] of [['文档','circle-help','https://docs.sillytavern.app/'],['GitHub','code','https://github.com/SillyTavern/SillyTavern'],['Discord','message','https://discord.gg/sillytavern']]){
  const link=button(label,icon,async()=>{if(view.locked)return;try{if(!await openExternalUrl(url))throw Error('请从桌面程序打开链接。');}catch(error){shell?.onError?.(error);}},'menu_button menu_button_icon');
  link.dataset.frostHomeAction='true';link.title=label;resources.append(link);
 }
 if(typeof actions.temporary==='function'){const tmp=button('临时聊天','message',()=>{if(!view.locked)return actions.temporary();},'openTemporaryChat menu_button menu_button_icon');tmp.dataset.frostHomeAction='true';shortcutsBar.append(tmp);}
 const all=homeButton('recents','全部聊天','clock-rotate-left',{},'menu_button menu_button_icon');all.setAttribute('aria-label','全部聊天');all.title='全部聊天';all.querySelector('span')?.classList.add('cw-frost-sr');shortcutsBar.append(all);
 welcome.append(heading,shortcutsBar);list.append(welcome);
 const recentList=node('div','recentChatList'),recentSection=node('div','welcomeRecent');recentSection.append(recentList);list.append(recentSection);
 if(recentRows.length)for(const recent of recentRows.slice(0,8))recentList.append(homeRecent(recent,openRecent,actions));
 else recentList.append(node('p','cw-rail-empty','还没有最近的聊天。选择角色后开始对话。'));
 const shortcuts=node('div','cw-home-keys');shortcuts.setAttribute('aria-label','键盘快捷操作');
 for(const [key,label] of [['Enter','发送'],['Shift + Enter','换行'],['Esc','收起工具']]){const v=node('span');v.append(node('kbd','',key),document.createTextNode(label));shortcuts.append(v);}
 shortcuts.append(resources);list.append(shortcuts);
 const guide=node('aside','cw-home-guide');guide.setAttribute('aria-label','创作指引');guide.append(node('h2','','常用操作'));
 const connect=homeButton('settings',statusText??'连接与模型','',{section:'connection'},'cw-home-connection');const quick=node('div','cw-home-tools');
 for(const [p,label,icon] of [['tools','绘图工作台','image'],['media','查看素材库','image'],['presets','会话预设','sliders'],['tasks','任务与运行','clock-rotate-left']])quick.append(homeButton(p,label,icon));
 guide.append(connect,quick);panel.append(intro,list,guide);
 host.replaceChildren(panel);showIdle();view.page='home';view.chat=false;stage(true);updateNav();
}

