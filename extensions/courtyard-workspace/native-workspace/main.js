import {createIcon} from './icons.js';
import {cwConfirm} from './modal.js';
import {setupDesktopShell,notifyDesktopReady} from './desktop-shell.js';

import {createChatImagePicker,renderHistoryAttachments} from './chat-image-panel.js';
import {showNativeQQ} from './qq-panel.js';
import {showNativeTools} from './tools-panel.js';
import {showHistoryTools,messageSearchPanel,candidateControls,attachHistoryParent} from './history-panel.js';
import {readConversationWindow,conversationPageSize,conversationFocusEnd,createConversationStreamPainter} from './conversation-window.js';
import {createNativeNewChatAction} from './native-conversation-command.js';
import {mountNativeChatModel} from './chat-header-panel.js';
import {showNativeSettings,showNativePreferences} from './settings-panel.js';
import * as settingsPresentation from './settings-panel.js';
import {mountMediaLibrary} from './media-panel.js';
import {mountWorldBindingPanel} from './world-binding-panel.js';
import {showNativeProvider,setNativePortraitMotion} from './native-material.js';
import {setupNativeCommands} from './native-commands.js';
import {createNativeVoiceUI} from './voice-panel.js';
import {createNativeSpeechRecognizer} from './native-speech-input.js';
import {showNativeTaskCenter,showNativeSpaceCleanup} from './maintenance-panel.js';
import {showNativeMemoryCenter,createNativeLocalDocsPanel} from './memory-docs-panel.js';
import {showNativePresets,mountNativeTurnPreset} from './presets-panel.js';
import {openFirstRun} from './first-run.js';
import {applyNativeAppearance,applyNativeLanguagePreference} from './native-appearance.js';
import {showPersonaEditor,showWorldEditor,showCardWorkbench,showRoleVault,showAuxiliaryBooks,showStoredCardEditor,showPrimaryBook,showCreateRole} from './library-panel.js';
import {initializeFrostShell,beginFrostShellPage,updateFrostShell,setFrostShellChat,setFrostShellHeader,renderFrostHome,refreshFrostRecents} from './frost-shell.js';
import {createFrostChatAvatars,decorateFrostMessage,decorateFrostComposer,mountFrostChatFrame,showFrostHistoryOverlay,renameFrostHistoryItem,deleteFrostHistoryItem} from './frost-chat-presentation.js';
import * as frostManagement from './frost-management-presentation.js';
let libraryLocked=false,disposeView=null;
const q=s=>document.querySelector(s),content=q('#page-content'),status=q('#status'),title=q('#page-title');
const account='default-user',sessionKey='frost-native-window-v1';
let proof=null,profile=null,selectedRole=null,selectedHistory=null,windowData=null,sequence=0,currentPage='home',bootBusy=false,activeEdit=null,activeTurn=null;
function takeLaunch(){const ticket=new URLSearchParams(location.hash.slice(1)).get('launch');if(location.hash)history.replaceState(null,'',location.pathname);return ticket;}
let launch=takeLaunch(); // never send/log one-time capability in an HTTP URL
const text=(tag,value,klass='')=>Object.assign(document.createElement(tag),{textContent:String(value??''),className:klass});
const action=(label,fn,icon)=>{const b=document.createElement('button');b.type='button';if(icon)b.append(createIcon(icon),text('span',label));else b.textContent=label;b.addEventListener('click',fn);return b;};
const card=(heading,...children)=>{const section=text('section','','cw-native-card');if(heading)section.append(text('h2',heading));section.append(...children);return section;};
const say=(message,error=false)=>{status.textContent=message;status.toggleAttribute('data-error',error);};
let nativeSpeechReady=false,recents=[],recentPinRevision=null,recentReadSequence=0,lastChatRoute=null;
const voiceUI=createNativeVoiceUI({api,say,confirm:cwConfirm,isSynthetic:()=>profile?.synthetic===true,isSttAvailable:()=>nativeSpeechReady,recognizerFactory:()=>createNativeSpeechRecognizer({transcribe:(audio,signal)=>api('voice-input-transcribe',{audio},true,{signal})})});
const navIcons={home:'book-open',roles:'contact-round',history:'clock-rotate-left',persona:'user-round',worlds:'book-open',media:'image',cards:'pencil',vault:'save',recents:'clock-rotate-left',tools:'image',qq:'contact-round',settings:'palette',tasks:'clock-rotate-left',space:'trash',memory:'book-open',presets:'sliders'};
const canNavigate=()=>!!profile&&!libraryLocked&&!activeEdit&&!activeTurn;
function goPage(page,{section}={}){
    if(!canNavigate())return;
    if(page==='home'){if(lastChatRoute&&currentPage!=='temporary'){const item=lastChatRoute;if(q('#courtyard-header')?.dataset.activeChat==='true'&&((currentPage==='history'&&item.roleId===selectedRole?.id&&item.historyId===selectedHistory)||(currentPage==='recents'&&!!item.groupId)))return q('#send_textarea')?.focus({preventScroll:true});return openRecent(item);}return showHome();}
    if(page==='roles')return showRoles();
    if(page==='history'&&selectedRole)return showHistory();
    if(page==='persona')return showPersona();
    if(profile.readonly)return;
    switch(page){
      case 'qq':return libraryPage('qq','QQ 会话',showNativeQQ);
      case 'tools':return libraryPage('tools','绘图',showNativeTools);
      case 'recents':return libraryPage('recents','最近与群聊',showHistoryTools);
      case 'settings':{
       const settingsSection=section??'preferences',labels={preferences:'设置',connection:'连接',parameters:'参数',format:'格式',extensions:'扩展'};
       return libraryPage('settings',labels[settingsSection]??'对话配置',ctx=>{
        if(settingsSection==='preferences')return showNativePreferences(ctx);
        if(settingsSection==='extensions'&&typeof settingsPresentation.showNativeExtensions==='function')return settingsPresentation.showNativeExtensions(ctx);
        return showNativeSettings(ctx,{initialTab:settingsSection});
       },{settingsSection});
      }
      case 'worlds':return libraryPage('worlds','世界书',showWorldEditor);
      case 'media':return openMedia();
      case 'cards':return libraryPage('cards','角色卡工作台',showCardWorkbench);
      case 'vault':return libraryPage('vault','角色备份与恢复',ctx=>showRoleVault(ctx,profile.roles));
      case 'tasks':return libraryPage('tasks','任务与运行',ctx=>showNativeTaskCenter(ctx,{isSynthetic:()=>profile?.synthetic===true}));
      case 'space':return libraryPage('space','空间清理',showNativeSpaceCleanup);
      case 'memory':return openNativeMemory();
      case 'presets':return libraryPage('presets','会话预设',showNativePresets);
    }
}
async function openRecent(item){
    if(!canNavigate()||!item)return;
    if(item.groupId)return libraryPage('recents','最近与群聊',ctx=>showHistoryTools(ctx,{groupId:item.groupId,historyId:item.historyId}));
    if(!profile.roles.some(r=>r.id===item.roleId))return say('原角色已不存在或不属于当前账号。',true);
    const ticket=sequence;
    try{const role=await api('role',{roleId:item.roleId});if(current(ticket)&&canNavigate()){selectedRole=role;return openHistory(item.historyId);}}
    catch(error){if(current(ticket))say(error.message,true);}
}
async function resolveRoleAvatar(roleId){
    if(!profile||!profile.roles.some(r=>r.id===roleId)||profile.readonly)return null;
    const card=await api('role-card-read',{roleId}),result=await api('role-card-export',{roleId,revision:card.revision,format:'png'});
    if(result.roleId!==roleId||result.format!=='png'||typeof result.data!=='string'||result.data.length>12*1024*1024)return null;
    const raw=Uint8Array.from(atob(result.data),c=>c.charCodeAt(0));return new Blob([raw],{type:'image/png'});
}
initializeFrostShell({onNavigate:goPage,openRecent,resolveAvatar:resolveRoleAvatar,onInspectorClose:()=>closeVoiceInspector(),onError:e=>say(e?.message??'无法打开原对话。',true)});
for(const button of document.querySelectorAll('[data-page]')){
    const label=button.textContent;button.replaceChildren(createIcon(navIcons[button.dataset.page]),text('span',label));
    button.disabled=true;
    button.addEventListener('click',()=>goPage(button.dataset.page));
}
q('#back-home').addEventListener('click',()=>{if(canNavigate()){lastChatRoute=null;showHome();}});
setupNativeCommands({getScope:()=>currentPage==='qq'?'qq':currentPage==='tools'?'workbench':'chat',canNavigate:()=>!!profile&&!libraryLocked&&!activeEdit&&!activeTurn,say});
setupDesktopShell({backgroundActive:false});
async function api(route,input={},auth=true,{signal}={}){
    const headers={'Content-Type':'application/json'};if(auth)headers['X-Frost-Native-Session']=proof??'';
    let response,data;
    try{
        const timeout=AbortSignal.timeout(route==='tools-lora-manage-import'?21*60000:route==='provider-admin-action'?95000:route.startsWith('tools-reference-')?60000:route.startsWith('qq-')?42000:route.startsWith('voice-profile-')||route.startsWith('maintenance-')?35000:route==='voice-input-transcribe'?30000:20000);
        response=await fetch('/native-api/'+route,{method:'POST',headers,cache:'no-store',credentials:'same-origin',signal:signal?AbortSignal.any([signal,timeout]):timeout,body:JSON.stringify({version:1,account,...input})});
        data=await response.json();
    }catch{throw Error(route==='first-run-save'?'未收到首次设置的可靠保存确认。请重试或重新读取原身份，不会重复修改已完成的资料。':'原位资料未收到可靠回复。请重新核对后重试。');}
    if(!response.ok)throw Error(data?.message??'本机授权或资料读取失败。');
    if(data?.version!==1||data.account!==account)throw Error('账号回执不匹配，禁止更新界面。');
    return auth?data.data:data.proof;
}
function nav(page){
    currentPage=page;
    for(const b of document.querySelectorAll('[data-page]')){
        b.disabled=!profile||libraryLocked||!!activeEdit||!!activeTurn||(b.dataset.page==='history'&&!selectedRole);
        const active=b.dataset.page===page;
        if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
    }
    q('#back-home').hidden=page==='home'||!profile; q('#back-home').disabled=libraryLocked||!!activeEdit||!!activeTurn;
    updateFrostShell({page,profile,locked:!canNavigate()});
}
function activeChatButtons(){return [...new Set([...content.querySelectorAll('button'),...q('#sheld').querySelectorAll('button')])];}
const autoChatScroll=()=>document.body.dataset.cwAutoScrollChat!=='false';
const enterSends=()=>document.body.dataset.cwSendOnEnter!=='-1';
let messageSound=null;
function notifyCompletedReply(){
    if(document.body.dataset.cwPlayMessageSound!=='true'||(document.body.dataset.cwPlaySoundUnfocused==='true'&&document.hasFocus()))return;
    try{messageSound??=new Audio('/native/notification-message.mp3');messageSound.currentTime=0;void messageSound.play().catch(()=>{});}catch{/* Native renderer audio unavailable, never replay a completed turn. */}
}
function moveChatToEnd(ticket=sequence){requestAnimationFrame(()=>{if(current(ticket)&&q('#chat'))q('#chat').scrollTop=q('#chat').scrollHeight;});}
function startPage(page,heading,focus=true,options={}){
    closeVoiceInspector();
    voiceUI.disposeView();disposeView?.();disposeView=null;libraryLocked=false;const ticket=++sequence;beginFrostShellPage(page,options);nav(page);title.textContent=heading;title.tabIndex=-1;content.replaceChildren();
    if(focus)title.focus({preventScroll:true});
    return ticket;
}
const current=ticket=>ticket===sequence;
async function historyAsset(input){
    const r=await fetch('/native-api/history-media-bytes',{method:'POST',headers:{'Content-Type':'application/json','X-Frost-Native-Session':proof},cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(30000),body:JSON.stringify({version:1,account,...input})});
    if(!r.ok){const e=await r.json();throw Error(e.message||'未能读取已登记的原附件。');}return r.blob();
}
async function openScopedOrigin(origin,channel='web',messageIndex=null){
    if(libraryLocked||activeTurn||activeEdit)throw Error('请先保存当前草稿或等待任务结束。');
    if(channel==='qq')return libraryPage('qq','QQ 会话',ctx=>showNativeQQ(ctx,{bindingId:origin?.bindingId,account:origin?.account}));
    const h=origin?.chatId;if(typeof h!=='string'||!h)throw Error('该素材或任务没有已登记的原会话。');const historyId=h.endsWith('.jsonl')?h:h+'.jsonl';
    const initialLine=Number.isSafeInteger(messageIndex)&&messageIndex>=0?messageIndex+1:null;
    if(typeof origin.groupId==='string'&&origin.groupId)return libraryPage('recents','最近与群聊',ctx=>showHistoryTools(ctx,{groupId:origin.groupId,historyId,initialLine}));
    const avatar=origin.avatar||origin.characterAvatar;if(typeof avatar!=='string')throw Error('该原会话没有已登记角色。');const role=profile.roles.find(r=>r.id===avatar||r.id===avatar+'.png');if(!role)throw Error('原角色已不存在或不属于当前账号。');selectedRole=await api('role',{roleId:role.id});if(initialLine){const r=await api('history-window',{roleId:role.id,historyId,limit:24});if(initialLine>r.total)throw Error('原会话存在，但该消息已经不在其中。');await openHistory(historyId,conversationFocusEnd(r.total,initialLine),r.revision);q('#chat').querySelector('[data-message-number="'+initialLine+'"]')?.scrollIntoView({block:'center'});return;}return openHistory(historyId);
}
function openNativeMemory(scope=null,sources=null){
    if(!scope&&selectedRole){scope={roleId:selectedRole.id,...(selectedHistory&&windowData?{historyId:selectedHistory,historyRevision:windowData.revision}:{})};sources=windowData?.rows??[];}
    const fixed=scope;return libraryPage('memory','记忆与本地资料',ctx=>showNativeMemoryCenter(ctx,{scope:fixed,sources:sources??[],locate:async index=>{if(!fixed?.historyId)return;if(fixed.groupId)return libraryPage('recents','最近与群聊',c=>showHistoryTools(c,{groupId:fixed.groupId,historyId:fixed.historyId,initialLine:index+1,initialRevision:fixed.historyRevision}));const role=await api('role',{roleId:fixed.roleId}),w=await api('history-window',{roleId:fixed.roleId,historyId:fixed.historyId,limit:24,...(fixed.historyRevision?{revision:fixed.historyRevision}:{})});if(index+1>w.total)throw Error('原会话存在，但该消息已不在其中。');selectedRole=role;await openHistory(fixed.historyId,conversationFocusEnd(w.total,index+1),w.revision);q('#chat').querySelector('[data-message-number="'+(index+1)+'"]')?.scrollIntoView({block:'center'});}}));
}
async function libraryPage(page,heading,render,options={}){
    if(!profile||profile.readonly)return;const previousSolo=currentPage==='history'&&selectedRole&&selectedHistory&&windowData?.roleId===selectedRole.id&&windowData?.historyId===selectedHistory?{roleId:selectedRole.id,historyId:selectedHistory,revision:windowData.revision}:null;const ticket=startPage(page,heading,true,options),host=text('div','','cw-native-library');content.append(host);say('正在读取本机资料…');
    const alive=()=>current(ticket)&&host.isConnected;
    try{
       const dispose=await render({host,api,say,alive,setHeaderActions(node){if(alive())setFrostShellHeader({actionsNode:node});},renderGroupModel(){return mountNativeChatModel({api,say,alive,isSynthetic:()=>profile?.synthetic===true,canChange:()=>!libraryLocked&&!activeTurn&&!activeEdit,lock:v=>{if(alive()){libraryLocked=v;nav(page);}}});},openGroupVoice(scope){if(alive()&&canNavigate())return openVoiceInspector(scope,alive);},renderGroupVoice(node,row,group,historyId,revision){const vc=voiceUI.messageControl(row,{scope:{groupId:group.id,groupRevision:group.revision,historyId,revision},alive});if(vc)node.append(vc);},renderGroupLatestVoice(node,group,historyId,revision){void voiceUI.bindLatest(node,{scope:{groupId:group.id,groupRevision:group.revision,historyId,revision},alive});},renderGroupAttachments(node,row,group,historyId,revision){
          renderHistoryAttachments(node,row,index=>historyAsset({groupId:group.id,groupRevision:group.revision,historyId,revision,line:row.number,index}),alive);
         },openRole(roleId){if(alive())return showRole(roleId);},openRoleList(){if(alive())return showRoles();},mountGroupChat:{mount(state){if(alive()){lastChatRoute={groupId:state.history?.groupId??state.role?.groupId,historyId:state.history?.id};setFrostShellChat(state);}},leave(){if(alive()){if(lastChatRoute?.groupId)lastChatRoute=null;beginFrostShellPage(page);}}},
         composeGroup(group,historyId,revision,onDone,regenerate=null,continuation=null){
          const memberSet=new Set(group.members.filter(id=>!(group.disabledMembers||[]).includes(id)));const members=profile.roles.filter(r=>memberSet.has(r.id));
           return makeComposer({id:members[0]?.id},historyId,revision,{group,members,onDone,regenerate,continuation,page:'recents'});
        },currentSoloPresetScope(){return previousSolo;},canChangeHistory(){return !libraryLocked&&!activeTurn;},async openRoleHistory(roleId){if(!alive())return;const data=await api('role',{roleId});if(!alive())return;selectedRole=data;await showHistory();},async openSolo(roleId,historyId){if(!alive())return;const data=await api('role',{roleId});if(!alive())return;selectedRole=data;await openHistory(historyId);},openPage(p,options={}){if(alive()&&canNavigate())return goPage(p,options);},openTaskOrigin(task){if(alive())return openScopedOrigin(task.origin,task.channel);},openMediaOrigin(origin,channel,messageIndex){if(alive())return openScopedOrigin(origin,channel,messageIndex);},openMediaRecipe(recipe,kind){if(alive()&&!libraryLocked&&!activeTurn)return libraryPage('tools','创作工具',ctx=>showNativeTools(ctx,{initialRecipe:{recipe,kind}}));},openMemory(scope,sources){if(alive()&&!libraryLocked&&!activeTurn)return openNativeMemory(scope,sources);},lock(v){if(alive()){libraryLocked=!!v;nav(page);}},async refreshRoles(){const p=await api('bootstrap');if(alive()&&p.account===account&&Array.isArray(p.roles)){profile=p;if(p.providerTheme)showNativeProvider(p.providerTheme);setNativePortraitMotion(p.portraitMotion);applyNativeAppearance(p.appearance);}}});
       if(typeof dispose==='function'){if(alive())disposeView=dispose;else dispose();}
       if(alive()&&status.textContent==='正在读取本机资料…'&&!status.hasAttribute('data-error'))say('');
    }catch(e){problem(ticket,e,()=>libraryPage(page,heading,render,options));}
}
function openMedia(){return libraryPage('media','素材库',ctx=>{ctx.say('只显示此账号已登记的 Web 素材。');
    return mountMediaLibrary({...ctx,isCurrent:ctx.alive,fetchAsset:async({id,revision})=>{
       const r=await fetch('/native-api/media-bytes',{method:'POST',headers:{'Content-Type':'application/json','X-Frost-Native-Session':proof},cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(30000),body:JSON.stringify({version:1,account,id,revision})});
       if(!r.ok){const err=await r.json();throw Error(err.message||'未读取到素材。');}return r.blob();
    }});});
}
function problem(ticket,error,retry){
    if(!current(ticket))return;
    say(error?.message??'资料读取失败。',true);
    content.replaceChildren(card('未能读取原资料',text('p','没有建立或替换任何资料。可以重新读取，或者退出合成候选后按原正常入口启动。'),action('重试读取',retry,'rotate')));
}
async function refreshRecents(){
    if(!profile||profile.readonly)return recents;
    const marker=++recentReadSequence;
    try{const result=await api('recent-list',{previewLimit:8});if(marker===recentReadSequence&&Array.isArray(result.items)){
      recents=result.items;recentPinRevision=result.pinRevision;refreshFrostRecents({recents,onOpen:openRecent});
    }}catch{/* The previous exact account list remains available; no invented recents. */}
    return recents;
}
function showHome(focus=true){
    const ticket=startPage('home','聊天工作区',focus);lastChatRoute=null;
    say(profile.readonly?'已读取当前合成账号的原位资料。':profile.synthetic?'当前为隔离资料；不会连接真实 QQ 或模型。':'已连接本机原位资料。');
    const refreshHome=async()=>{await refreshRecents();render();};
    const homeHistoryArgs=item=>({api,item,alive:()=>current(ticket),canChange:()=>canNavigate(),onChanged:refreshHome});
    const actions={roles:showRoles,settings:meta=>goPage('settings',meta),recents:()=>goPage('recents'),tools:()=>goPage('tools'),media:()=>goPage('media'),presets:()=>goPage('presets'),tasks:()=>goPage('tasks'),
      ...(!profile.readonly?{temporary:showTemporaryChat,pin:async(item,pinned)=>{
        if(!recentPinRevision)throw Error('无法读取原置顶设置，请刷新最近聊天。');
        try{await api('recent-pin',{...(item.groupId?{groupId:item.groupId,groupRevision:item.groupRevision}:{roleId:item.roleId}),historyId:item.historyId,revision:recentPinRevision,pinned});}
        finally{await refreshHome();}
      },rename:item=>renameFrostHistoryItem(homeHistoryArgs(item)),delete:item=>deleteFrostHistoryItem(homeHistoryArgs(item))}:{})};
    const render=()=>{if(current(ticket))renderFrostHome({host:content,profile,recents,actions,statusText:'连接与模型',openRecent});};
    render();
    if(!profile.readonly){
      const model=mountNativeChatModel({api,say,alive:()=>current(ticket),isSynthetic:()=>profile?.synthetic===true,canChange:()=>canNavigate(),lock:v=>{if(current(ticket)){libraryLocked=v;nav('home');}}});
      setFrostShellHeader({modelNode:model,actionsNode:action('最近的聊天',()=>goPage('recents'),'clock-rotate-left')});
      void refreshRecents().then(render);
    }
}
// Original temporary chat stays a neutral memory-only transcript. Deliberate
// opening and leaving do not create any original history, role or draft file.
async function showTemporaryChat(){
    if(!canNavigate()||profile.readonly)return;
    const page='temporary',ticket=startPage(page,'临时聊天',true,{chatIntent:true}),role={id:'frost-native-temporary-chat.png',name:'助手'};
    libraryLocked=true;nav(page);say('临时聊天不会写入角色或聊天历史。');
    let mutableSession=null;
    const alive=()=>current(ticket);
    try{
      let state=await api('temporary-open');
      mutableSession=state.sessionId;
      if(!alive()){await api('temporary-close',{sessionId:mutableSession}).catch(()=>{});return;}
      libraryLocked=false;nav(page);
      const rows=text('section','','cw-native-card'),controls=text('div','','cw-native-actions');
      const headerBack=action('返回首页',showHome,'chevron-left');
      controls.append(headerBack);
      const modelNode=mountNativeChatModel({api,say,alive,isSynthetic:()=>profile.synthetic===true,canChange:()=>canNavigate(),lock:v=>{if(alive()){libraryLocked=v;nav(page);}}});
      const label=text('label','','cw-native-search'),area=document.createElement('textarea');area.setAttribute('aria-label','临时聊天消息');area.maxLength=32768;area.disabled=!state.available;
      label.append(text('span','临时聊天消息'),area);
      const output=text('p','','cw-native-stream');output.hidden=true;
      const buttons=text('div','','cw-native-actions'),composer=card('临时聊天',label,buttons,output);
      let frame=null,pending=null;
      const avatars=createFrostChatAvatars({api,alive,role});
      const drawRows=()=>{
        for(const c of Array.from(rows.children))if(!c.hasAttribute('data-frost-pending'))c.remove();
        pending=rows.querySelector('[data-frost-pending]');
        const messages=state.messages||[];
        for(const [i,m]of messages.entries()){
          const isUser=m.role==='user',name=isUser?'用户':'助手',row={number:i+1,name,mes:m.content,isUser,isSystem:false,...(!isUser&&m.modelId?{modelId:m.modelId}:{})};
          const item=text('article','','cw-native-message');item.append(text('strong',name),text('p',m.content));
          decorateFrostMessage(item,row,{avatars,latest:i===messages.length-1,alive});
          rows.insertBefore(item,pending);
        }
        if(!messages.length){const blank=text('p','这是一场临时聊天，离开后不会保留消息。','cw-native-muted');rows.insertBefore(blank,pending);}
      };
      const generate=async()=>{
        if(!alive()||!state.available||!area.value.trim()||activeTurn||libraryLocked)return;
        const fixed={sessionId:state.sessionId,revision:state.revision,requestId:crypto.randomUUID(),userText:area.value};
        const turning={fixed,temporary:true};activeTurn=turning;nav(page);area.readOnly=true;send.disabled=true;stop.disabled=false;headerBack.disabled=true;
        output.hidden=false;output.textContent='';say(profile.synthetic?'仅使用本机合成模型通道。':'正在使用当前账号选择的模型。');
        const painter=createConversationStreamPainter({alive,paint:value=>{output.textContent=value;if(autoChatScroll())moveChatToEnd(ticket);}});
        try{
          const response=await fetch('/native-api/temporary-turn-start',{method:'POST',headers:{'Content-Type':'application/json','X-Frost-Native-Session':proof},credentials:'same-origin',body:JSON.stringify({account,version:1,...fixed})});
          if(!response.ok){const e=await response.json();throw Error(e.message||'临时聊天未开始。');}
          const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',done=null;
          while(true){
            const part=await reader.read();if(part.done)break;buffer+=decoder.decode(part.value,{stream:true});let newline;
            while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);if(!line)continue;const ev=JSON.parse(line);
              if(ev.type==='delta'&&alive())painter.push(ev.text);
              if(ev.type==='error')throw Error(ev.message||'临时回复未完成。');
              if(ev.type==='done'){painter.flush();done=ev.result;}
            }
          }
          if(!done||done.sessionId!==fixed.sessionId||done.requestId!==fixed.requestId||done.revision!==fixed.revision+1)throw Error('模型连接没有完整临时回执，不会自动重发。');
          state=await api('temporary-read',{sessionId:fixed.sessionId});
          if(!alive())return;
          if(state.revision!==done.revision)throw Error('当前临时聊天回执已变化。');
          area.value='';output.hidden=true;output.textContent='';drawRows();notifyCompletedReply();say('本轮仅保留在当前窗口。');if(autoChatScroll())moveChatToEnd(ticket);
        }catch(error){if(alive())say(error.message+' 原输入仍在，不会自动重发。',true);}
        finally{painter.close();if(activeTurn===turning)activeTurn=null;if(alive()){nav(page);area.readOnly=false;send.disabled=!state.available;stop.disabled=true;headerBack.disabled=false;}}
      };
      const send=action('发送消息',generate,'message'),stop=action('停止生成',async()=>{if(activeTurn?.temporary)try{const r=await api('temporary-cancel',{sessionId:state.sessionId,requestId:activeTurn.fixed.requestId});if(alive())say(r.cancelled?'已停止临时生成，等待回执。':'暂无正在生成的临时消息。');}catch(e){if(alive())say(e.message,true);}},'square');
      send.disabled=!state.available;stop.disabled=true;buttons.append(send,stop);
      area.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&!event.ctrlKey&&!event.altKey&&enterSends()){event.preventDefault();void generate();}});
      decorateFrostComposer(composer,{area,label,controls:buttons,send,stop,output});
      frame=mountFrostChatFrame({host:content,rows,controls,modelNode,composer,role,history:{label:'临时聊天'},avatars});
      setFrostShellChat({...frame,subtitle:'临时聊天 · 离开后不保留'});drawRows();if(state.available)area.focus({preventScroll:true});
      disposeView=()=>{frame.dispose();void api('temporary-close',{sessionId:mutableSession}).catch(()=>{});mutableSession=null;};
      say(state.available?'临时聊天不保存消息、角色或资料。':'当前没有已连接的模型；临时聊天不会保存消息。');
    }catch(error){
      if(mutableSession)void api('temporary-close',{sessionId:mutableSession}).catch(()=>{});
      if(alive()){libraryLocked=false;nav(page);problem(ticket,error,showTemporaryChat);}
    }
}
async function openDirectoryRoleChat(roleId){
    if(!canNavigate()||!profile.roles.some(r=>r.id===roleId))return;
    const ticket=sequence,prior=selectedRole?.id===roleId?selectedHistory:null;try{
        const [data,histories]=await Promise.all([api('role',{roleId}),api('history-list',{roleId})]);if(!current(ticket)||!canNavigate())return;
        if(!profile.readonly&&/^role-restored-[a-f0-9]{32}\.png$/.test(roleId)){data.selection=await api('vault-selection',{roleId});if(!current(ticket)||!canNavigate())return;}
        const preferred=[data.selection?.activeChat?data.selection.activeChat+'.jsonl':null,prior,lastChatRoute?.roleId===roleId?lastChatRoute.historyId:null].find(id=>id&&histories.some(h=>h.id===id));
        selectedRole=data;selectedHistory=null;windowData=null;const historyId=preferred??histories[0]?.id;
        if(historyId)return openHistory(historyId);if(profile.readonly)return showHistory();return createChat();
    }catch(error){if(current(ticket))say(error.message,true);}
}
function showRoles(){
    const ticket=startPage('roles','角色');say(profile.readonly?'从现有角色卡目录读取文件标识。':'从原位角色卡目录读取；可以创建独立角色或导入本机角色卡。');
    if(typeof frostManagement.mountFrostRoleDirectory==='function'){
      say('');
      const selectedRoleId=profile.roles.some(r=>r.id===selectedRole?.id)?selectedRole.id:profile.roles.length===1?profile.roles[0].id:null;
      disposeView=frostManagement.mountFrostRoleDirectory(content,{roles:profile.roles,readonly:profile.readonly,api,alive:()=>current(ticket),selectedRoleId,onDirectChat:openDirectoryRoleChat,setHeaderActions(node){if(current(ticket))setFrostShellHeader({actionsNode:node});},
       onOpen:showRole,onGroupOpen:id=>libraryPage('recents','群聊',ctx=>showHistoryTools(ctx,{groupId:id})),onCreate:()=>libraryPage('roles','新建角色',showCreateRole),
       onImport:({folderTagId=''}={})=>libraryPage('cards','角色卡工作台',ctx=>showCardWorkbench(ctx,{folderTagId})),
       onVault:()=>libraryPage('vault','角色备份与恢复',ctx=>showRoleVault(ctx,profile.roles)),
       onWorlds:()=>goPage('worlds'),onPersona:showPersona,onGroup:()=>goPage('recents')});
      return;
    }
    const search=text('label','','cw-native-search');search.append(text('span','搜索角色卡文件'));
    const input=document.createElement('input');input.type='search';input.placeholder='名称或原标识';input.setAttribute('aria-label','搜索角色卡文件');search.append(input);
    const list=text('div','','cw-native-list');
    const render=()=>{
        list.replaceChildren();const needle=input.value.toLocaleLowerCase();
        const rows=profile.roles.filter(x=>String(x.label).toLocaleLowerCase().includes(needle)||String(x.id).toLocaleLowerCase().includes(needle));
        for(const row of rows){const b=action(row.label,()=>showRole(row.id),'user-round');b.dataset.roleId=row.id;b.append(text('small',row.id));list.append(b);}
        if(!rows.length)list.append(text('p','没有匹配的原角色卡。','cw-native-muted'));
    };
    input.addEventListener('input',render);render();content.append(search,...(!profile.readonly?[action('新建角色',()=>libraryPage('roles','新建角色',showCreateRole),'plus')]:[]),list);
}
async function showRole(id){
    const ticket=startPage('roles','角色资料');selectedRole=null;selectedHistory=null;nav('roles');say('正在读取原角色卡…');
    try{
        const data=await api('role',{roleId:id});if(!current(ticket))return;
        if(!profile.readonly&&/^role-restored-[a-f0-9]{32}\.png$/.test(id)){data.selection=await api('vault-selection',{roleId:id});if(!current(ticket))return;}
        selectedRole=data;nav('roles');title.textContent=data.name;say('已读取原角色卡；本模式不会修改角色卡字段。');
        if(typeof frostManagement.renderFrostRoleDetail==='function'){
          disposeView=frostManagement.renderFrostRoleDetail(content,{role:data,readonly:profile.readonly,api,alive:()=>current(ticket),actions:{
           back:showRoles,history:showHistory,createChat,
           ...(data.selection?.activeChat?{continueChat:()=>openHistory(data.selection.activeChat+'.jsonl')}:{}),
           ...(data.worldbook?{worldbook:showWorldbook}:{}),
           edit:()=>libraryPage('roles','修改原角色卡 · '+data.name,ctx=>showStoredCardEditor(ctx,data.id)),
           primary:()=>libraryPage('roles','主世界书 · '+data.name,ctx=>showPrimaryBook(ctx,data.id)),
           auxiliary:()=>libraryPage('roles','附加世界书 · '+data.name,ctx=>showAuxiliaryBooks(ctx,data.id,data.worldbook)),
           vault:()=>libraryPage('vault','角色备份与恢复',ctx=>showRoleVault(ctx,profile.roles))
          }});return;
        }
        const fields=[['角色描述',data.description],['性格',data.personality],['场景',data.scenario],['开场白',data.greeting]];
        content.append(card('原角色标识',text('p',data.id),text('p','格式：'+data.version+' · 内嵌世界书：'+(data.embeddedWorldCount??'无')+' · 其他开场：'+(data.alternateGreetings??'无'),'cw-native-muted')),
            ...fields.filter(([,v])=>v).map(([label,v])=>card(label,text('p',v))));
        const buttons=text('div','','cw-native-actions');buttons.append(action('查看聊天记录',showHistory,'clock-rotate-left'));if(!profile.readonly)buttons.append(action('新建聊天',createChat,'plus'));
        if(data.worldbook)buttons.append(action('查看已绑定主世界书：'+data.worldbook,showWorldbook,'book-open'));
        if(!profile.readonly){
            buttons.append(action('编辑原角色卡',()=>libraryPage('roles','修改原角色卡 · '+data.name,ctx=>showStoredCardEditor(ctx,data.id)),'pencil'));
            if(data.selection?.activeChat)buttons.append(action('继续已选会话：'+data.selection.activeChat,()=>openHistory(data.selection.activeChat+'.jsonl'),'message'));
            buttons.append(action('主世界书绑定',()=>libraryPage('roles','主世界书 · '+data.name,ctx=>showPrimaryBook(ctx,data.id)),'book-open'));
            buttons.append(action('附加世界书',()=>libraryPage('roles','附加世界书 · '+data.name,ctx=>showAuxiliaryBooks(ctx,data.id,data.worldbook)),'book-open'));
        }
        buttons.append(action('返回角色列表',showRoles,'chevron-left'));content.append(buttons);
    }catch(error){problem(ticket,error,()=>showRole(id));}
}
async function showHistory(){
    if(!selectedRole)return;const role=selectedRole,ticket=startPage('history','聊天记录 · '+role.name);selectedHistory=null;windowData=null;say('正在读取这个角色的原历史文件列表…');
    try{
        const rows=await api('history-list',{roleId:role.id});if(!current(ticket)||selectedRole?.id!==role.id)return;
        say('原位历史文件 '+rows.length+' 份。');
        const search=text('label','','cw-native-search');search.append(text('span','搜索历史文件'));const input=document.createElement('input');input.type='search';search.append(input);
        const list=text('div','','cw-native-list');const render=()=>{
            list.replaceChildren();const query=input.value.toLocaleLowerCase();
            for(const row of rows.filter(x=>x.label.toLocaleLowerCase().includes(query))){
                const b=action(row.label,()=>openHistory(row.id),'message');b.dataset.historyId=row.id;b.append(text('small',new Date(row.modifiedMs).toLocaleString('zh-CN')+' · '+row.bytes+' B'));list.append(b);
            }
            if(!list.children.length)list.append(text('p','没有匹配的原历史。','cw-native-muted'));
        };input.addEventListener('input',render);render();
        content.append(search,list,...(!profile.readonly?[action('新建聊天',createChat,'plus'),action('导入与恢复角色历史',()=>libraryPage('history','导入与恢复历史',ctx=>showHistoryTools(ctx,{roleId:role.id})),'plus')]:[]),action('返回角色资料',()=>showRole(role.id),'chevron-left'));
    }catch(error){problem(ticket,error,showHistory);}
}
async function openHistory(id,end=undefined,pinnedRevision=undefined){
    if(!selectedRole)return;const role=selectedRole,prior=selectedHistory===id?windowData:null,previousScroll=q('#chat')?.scrollTop??0;
    const ticket=startPage('history','历史预览',true,{chatIntent:true});selectedHistory=id;say('正在核验原历史文件版本…');
    try{
        const data=await readConversationWindow(cursor=>api('history-window',{roleId:role.id,historyId:id,view:'conversation',...cursor}),{end,revision:end!==undefined?pinnedRevision??prior?.revision:undefined,alive:()=>current(ticket)&&selectedRole?.id===role.id&&selectedHistory===id});
        if(!data||!current(ticket)||selectedRole?.id!==role.id||selectedHistory!==id)return;
        windowData=data;lastChatRoute={roleId:role.id,historyId:id};title.textContent=id;say('读取原文件 '+data.total+' 条消息；'+(data.rows.length?'当前展示 '+(data.start+1)+'–'+data.end+'。':'暂无消息。'));
        const modelNode=!profile.readonly?mountNativeChatModel({api,say,alive:()=>current(ticket),isSynthetic:()=>profile?.synthetic===true,canChange:()=>!libraryLocked&&!activeTurn&&!activeEdit,lock:v=>{if(current(ticket)){libraryLocked=v;nav('history');}}}):null;
        const avatars=createFrostChatAvatars({api,alive:()=>current(ticket),role});
        const rows=text('section','','cw-native-card');rows.dataset.historyRows='true';
        for(const row of data.rows){const item=text('article','','cw-native-message');item.dataset.messageNumber=String(row.number);item.append(text('strong',row.name||'消息 '+row.number),text('p',row.mes+(row.shortened?'…（预览截断）':'')));if(!profile.readonly)renderHistoryAttachments(item,row,index=>historyAsset({roleId:role.id,historyId:id,revision:data.revision,line:row.number,index}),()=>current(ticket));if(!profile.readonly){const edit=action('编辑第 '+row.number+' 条',()=>openEdit(row.number),'pencil');edit.dataset.messageLine=String(row.number);item.append(edit,action('从第 '+row.number+' 条建立分支…',()=>{if(libraryLocked||activeTurn)return say('请等待当前操作或先保存草稿。');return libraryPage('history','会话文件操作',ctx=>showHistoryTools(ctx,{roleId:role.id,historyId:id,revision:data.revision,total:data.total,branchEnd:row.number}));},'copy'));const controls=candidateControls(row,{onSelect:async index=>{if(libraryLocked||activeTurn)return say('请等待当前操作或先保存草稿。');libraryLocked=true;nav('history');try{const r=await api('history-swipe',{roleId:role.id,historyId:id,revision:data.revision,line:row.number,index});if(current(ticket))await openHistory(id,data.end,r.revision);}catch(e){if(current(ticket))say(e.message,true);}finally{if(current(ticket)){libraryLocked=false;nav('history');}}}});if(controls)item.append(controls);}rows.append(item);}
        if(!profile.readonly){for(const row of data.rows){const n=rows.querySelector('[data-message-number="'+row.number+'"]');if(n){const vc=voiceUI.messageControl(row,{scope:{roleId:role.id,historyId:id,revision:data.revision},alive:()=>current(ticket)});if(vc)n.append(vc);}}}
        const latestReply=data.end===data.total?[...data.rows].reverse().find(r=>!r.isUser&&!r.isSystem)?.number:null;for(const row of data.rows){const item=rows.querySelector('[data-message-number="'+row.number+'"]');if(item)decorateFrostMessage(item,row,{avatars,latest:row.number===latestReply,alive:()=>current(ticket)});}
        if(!data.rows.length)rows.append(text('p','原记录暂无消息。'));
        const controls=text('div','','cw-native-actions');
        const older=action('更早消息',()=>openHistory(id,data.start),'chevron-left');older.disabled=data.start===0;
        const newer=action('更新消息',()=>openHistory(id,Math.min(data.total,data.end+conversationPageSize())),'chevron-right');newer.disabled=data.end>=data.total;
        controls.classList.add('cw-native-pagination');
        const historyButton=action('返回历史列表',()=>showFrostHistoryOverlay({api,alive:()=>current(ticket),role,roleId:role.id,currentId:id,onRemovedCurrent:()=>{lastChatRoute=null;return showHistory();},opener:historyButton,readOnly:profile.readonly,onOpen:openHistory,onManage:()=>libraryPage('history','会话文件操作',ctx=>showHistoryTools(ctx,{roleId:role.id,historyId:id,revision:data.revision,total:data.total})),onNew:()=>controls.querySelector('[data-frost-new-chat]')?.click(),say,canChange:()=>canNavigate()}),'clock-rotate-left');
        controls.append(older,newer,historyButton);
        const searchPanel=!profile.readonly?messageSearchPanel({api,alive:()=>current(ticket),say,scope:{roleId:role.id,historyId:id},data,openAt:async line=>{if(libraryLocked||activeTurn)return say('请等待当前操作或先保存草稿。');await openHistory(id,conversationFocusEnd(data.total,line),data.revision);q('#chat').querySelector('[data-message-number="'+line+'"]')?.scrollIntoView({block:'center'});}}):null;
        if(!profile.readonly)void voiceUI.bindLatest(rows,{scope:{roleId:role.id,historyId:id,revision:data.revision},alive:()=>current(ticket)});
        if(!profile.readonly){const openNew=createNativeNewChatAction({api,origin:{kind:'solo',ownerId:role.id,chatId:id,label:role.name,revision:data.revision},alive:()=>current(ticket)&&selectedRole?.id===role.id&&selectedHistory===id,canChange:()=>!libraryLocked&&!activeEdit&&!activeTurn,lock:v=>{if(current(ticket)){libraryLocked=v;nav('history');}},open:r=>openHistory(r.historyId),inspect:showHistory,say});const newChat=action('新建聊天',()=>void openNew(newChat),'plus');newChat.dataset.frostNewChat='';controls.prepend(newChat);}
        if(!profile.readonly&&profile.ownedGenerationEnabled)controls.append(action('为本条配图',()=>{const draw=q('#sheld').querySelector('[data-native-chat-draw]');if(draw&&!draw.disabled)draw.click();else say('请先确认当前模型、草稿与配图档位。',true);},'image'));
        if(!profile.readonly){
            controls.append(action('语音',()=>openVoiceInspector({roleId:role.id,historyId:id,revision:data.revision},()=>current(ticket)),'volume-2'));
            controls.append(action('记忆与本地资料',()=>openNativeMemory({roleId:role.id,historyId:id,historyRevision:data.revision},data.rows),'book-open'));
            controls.append(action('导出与分支',()=>libraryPage('history','会话文件操作',ctx=>showHistoryTools(ctx,{roleId:role.id,historyId:id,revision:data.revision,total:data.total})),'copy'));
        }
        if(!profile.readonly)void attachHistoryParent({api,scope:{roleId:role.id,historyId:id,revision:data.revision},host:controls,alive:()=>current(ticket),say,canChange:()=>!libraryLocked&&!activeTurn,open:parent=>openHistory(parent)});
        if(!profile.readonly)controls.append(action('当前聊天世界书绑定',()=>{if(libraryLocked||activeTurn)return say('请先保存草稿或等待现有操作。');libraryPage('history','当前聊天世界书绑定',ctx=>ctx.host.append(action('返回聊天',()=>{if(!libraryLocked)openHistory(id);},'chevron-left'),mountWorldBindingPanel(ctx,{kind:'chat',scope:{roleId:role.id,historyId:id},onChanged:()=>openHistory(id)})));},'book-open'));
        if(!profile.readonly&&role.selection&&role.selection.activeChat!==id.slice(0,-6)){
            const btn=action('设为此角色的当前会话',async()=>{btn.disabled=true;try{const data=await api('vault-select',{roleId:role.id,historyId:id.slice(0,-6),revision:role.selection.revision});if(current(ticket)){role.selection={...role.selection,...data};say('已更改此恢复角色的当前会话。');btn.remove();}}catch(e){if(current(ticket)){say(e.message,true);btn.disabled=false;}}},'save');controls.append(btn);
        }
        const last=data.rows.at(-1),previous=data.rows.at(-2),regenerate=data.end===data.total&&last?.candidate&&previous?.plainInput?{line:last.number,speakerId:role.id}:null;
        const continuation=data.end===data.total&&last?.candidate&&!last.isUser?{line:last.number,speakerId:role.id}:null;
        const composer=!profile.readonly?makeComposer(role,id,data.revision,{regenerate,continuation}):null;
        const frame=mountFrostChatFrame({host:content,rows,controls,searchPanel,modelNode,composer,role,history:{id,total:data.total},avatars,group:null});
        setFrostShellChat({role,history:{id,total:data.total},...frame});disposeView=frame.dispose;
        if(end===undefined&&(!prior||autoChatScroll()))moveChatToEnd(ticket);
        else if(end===undefined)requestAnimationFrame(()=>{if(current(ticket))q('#chat').scrollTop=previousScroll;});
        void refreshRecents();
    }catch(error){problem(ticket,error,()=>openHistory(id));}
}
let voiceInspector=null;
function closeVoiceInspector(){voiceInspector?.dispose();voiceInspector=null;const host=q('#cw-inspector-slot');if(host)host.hidden=true;}
function openVoiceInspector(scope,alive){
    const host=q('#cw-inspector-slot');if(!alive()||!host)return;
    if(voiceInspector){closeVoiceInspector();return;}
    host.hidden=false;voiceInspector=voiceUI.mountInspector(host,{scope,alive,
      openModelProfiles:()=>libraryPage('tools','创作工具',ctx=>showNativeTools(ctx,{initialKind:'voice'})),
      portraitToggle:async()=>{try{const old=await api('settings-read');const saved=await api('settings-save',{revision:old.revision,section:'format',patch:{portraitMotion:!old.portraitMotion}});if(alive())setNativePortraitMotion(saved.portraitMotion);}catch(e){if(alive())say(e.message,true);}}
    });
    if(!voiceInspector)host.hidden=true;
}
async function createChat(){
    if(profile.readonly||!selectedRole)return;
    const role=selectedRole,ticket=startPage('history','新建聊天');
    const request={roleId:role.id,operationId:crypto.randomUUID(),createdAt:new Date().toISOString()};
    const run=async()=>{if(!current(ticket))return;say('正在创建原角色的新会话，不覆盖旧文件…');content.replaceChildren();
        try{const result=await api('chat-create',request);if(!current(ticket))return;await openHistory(result.historyId);}
        catch(error){if(current(ticket))problem(ticket,error,run);}};
    await run();
}
async function openEdit(line){
    if(profile.readonly||!selectedRole||!selectedHistory||!windowData||!canNavigate())return;
    const item=q('#chat').querySelector('[data-message-number="'+line+'"]'),body=item?.querySelector('.mes_text');
    if(!item||!body)return say('当前窗口没有这条原消息，请重新打开。',true);
    const fixed={roleId:selectedRole.id,historyId:selectedHistory,revision:windowData.revision,line};
    const ticket=sequence;libraryLocked=true;nav('history');say('正在核对原消息及完整正文…');
    const surfaces=[q('#cw-chat-composer-slot'),q('#cw-header-model-slot'),q('#cw-header-actions-slot'),q('#cw-conversation-actions-slot'),q('#cw-inspector-slot')].filter(Boolean);
    const previousButtons=activeChatButtons().map(b=>[b,b.disabled]);for(const [b]of previousButtons)b.disabled=true;
    for(const n of surfaces)n.inert=true;
    const unlock=()=>{for(const [b,disabled]of previousButtons)b.disabled=disabled;for(const n of surfaces)n.inert=false;if(current(ticket)){libraryLocked=false;nav('history');}};
    try{
        const data=await api('message-edit',fixed);if(!current(ticket)||!item.isConnected)return unlock();
        const draft={...fixed,editToken:data.editToken,saveId:crypto.randomUUID(),copyId:crypto.randomUUID(),busy:false};
        activeEdit=draft;nav('history');say('正在编辑完整原文。只有保存或另存才写入。');
        const label=text('label','','cw-frost-message-edit');label.append(text('span','消息正文','cw-frost-sr'));
        const area=document.createElement('textarea');area.value=data.mes;area.rows=7;area.maxLength=100000;area.id='curEditTextarea';area.className='edit_textarea';area.setAttribute('aria-label','消息正文');label.append(area);
        const controls=text('div','','cw-native-actions cw-frost-inline-edit-actions mes_edit_buttons');label.append(controls);
        const stopEditing=()=>{if(activeEdit===draft)activeEdit=null;label.remove();body.hidden=false;item.classList.remove('mes_editing');unlock();};
        const changeBusy=busy=>{draft.busy=busy;area.readOnly=busy;for(const b of controls.children)b.disabled=busy;};
        const submit=async(saveAs)=>{
            if(draft.busy||activeEdit!==draft)return;changeBusy(true);
            say(saveAs?'正在另存独立副本…':'正在核验并保存原消息…');
            try{
                const result=await api('message-save',{roleId:draft.roleId,historyId:draft.historyId,editToken:draft.editToken,text:area.value,saveAs,operationId:saveAs?draft.copyId:draft.saveId});
                if(!current(ticket))return;stopEditing();await openHistory(result.historyId);
            }catch(error){if(current(ticket))say(error.message+' 草稿仍在，可另存或取消。',true);}
            finally{changeBusy(false);}
        };
        const done=action('保存原消息',()=>submit(false),'save'),copy=action('另存为新会话',()=>submit(true),'copy'),cancel=action('取消编辑',async()=>{
            if(draft.busy)return;changeBusy(true);
            try{await api('message-cancel',{roleId:draft.roleId,historyId:draft.historyId,editToken:draft.editToken});}
            catch(error){if(current(ticket))say(error.message,true);}
            finally{if(activeEdit===draft&&current(ticket)){stopEditing();say('已取消本条编辑，原消息未改变。');}changeBusy(false);}
        },'x');
        done.classList.add('mes_edit_done');cancel.classList.add('mes_edit_cancel');controls.append(done,copy,cancel);
        area.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();cancel.click();}else if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)&&!event.isComposing){event.preventDefault();done.click();}});
        item.classList.add('mes_editing');body.hidden=true;body.after(label);area.focus({preventScroll:true});
    }catch(error){unlock();if(current(ticket))say(error.message,true);}
}
function makeComposer(role,id,revision,options={}){
    const group=options.group??null,page=options.page??'history',groupArgs=group?{groupId:group.id,groupRevision:group.revision}:{roleId:role.id},members=options.members??[];
    const synthetic=profile.synthetic!==false,oldFixture=!group&&!!profile.fixtureGenerationEnabled&&role.id==='native-fixture.png',canSend=(oldFixture||!!profile.ownedGenerationEnabled)&&(!group||members.length>0);
    const ticket=sequence,alive=()=>current(ticket)&&area.isConnected,draftInfo=text('p','','cw-native-muted'),label=text('label','','cw-native-search');
    const inputTitle=group?'群消息':oldFixture?'合成文本请求':(synthetic?'本机合成消息':'消息');
    label.append(text('span',inputTitle+(synthetic?'（非真实模型）':'')));
    const area=document.createElement('textarea');area.rows=3;area.setAttribute('aria-label',inputTitle);area.maxLength=100000;area.disabled=true;label.append(area);const speechHost=text('div','','cw-native-speech-host');voiceUI.mountSpeechInput(speechHost,{area,alive,isBusy:()=>!!activeTurn||area.readOnly||area.disabled});
    const picker=group?text('label','','cw-native-search'):null;
    const selector=group?document.createElement('select'):null;if(group){picker.append(text('span','本轮由哪位成员回复'),selector);for(const r of members)selector.append(new Option(r.label+' · '+r.id,r.id));}
    const chosen=()=>group?selector.value:role.id;
    const personaBox=!oldFixture&&profile.ownedGenerationEnabled?text('section','','cw-native-card'):null,personaPick=personaBox?document.createElement('select'):null,personaNote=personaBox?text('p',''):null;
    let personaContext=null,personaSeq=0,personaChecking=false;
    if(personaBox){personaBox.hidden=true;personaBox.dataset.nativePersonaChoice='v1';const l=text('label','','cw-native-search');l.append(text('span','选择当前原会话的人设'),personaPick);personaPick.setAttribute('aria-label','选择当前原会话的人设');const cancel=action('取消人设选择',()=>{personaPick.value='';personaNote.textContent='未选择，不会发送消息或改变任何人设。';},'rotate');personaPick.onchange=()=>{personaNote.textContent=personaPick.value?'已明确选择；再次点击发送才会使用此人设。':'未选择，不会发送消息。';};personaBox.append(text('h3','当前原会话关联多个人设'),l,personaNote,cancel);}
    async function refreshPersona(){
      if(!personaBox)return {needsChoice:false};const seq=++personaSeq,owner=chosen();
      try{const v=await api('persona-context-read',{...groupArgs,roleId:owner,historyId:id,revision});if(!alive()||personaSeq!==seq||owner!==chosen())return null;
       const previous=personaContext?.profileRevision===v.profileRevision?personaPick.value:'';personaContext=v;
       personaBox.hidden=!v.needsChoice;personaPick.replaceChildren(new Option('明确选择已关联的人设',''));
       for(const c of v.candidates||[])personaPick.append(new Option(c.name,c.id));if((v.candidates||[]).some(c=>c.id===previous))personaPick.value=previous;
       if(v.needsChoice)personaNote.textContent=personaPick.value?'已明确选择；再次点击发送才会使用此人设。':'请先选择仅属于此原角色或群的人设；不会自动更换当前账号人设。';
       return v;
      }catch(e){if(alive()&&personaSeq===seq){personaContext=null;personaBox.hidden=false;personaPick.replaceChildren(new Option('原人设暂未确认',''));personaNote.textContent=e.message||'原人设暂未确认，请重试。';}return null;}
    }
    if(personaBox){queueMicrotask(()=>void refreshPersona());if(selector)selector.addEventListener('change',()=>{personaContext=null;personaPick.value='';void refreshPersona();});}


    let citation=null;const docs=createNativeLocalDocsPanel({api,alive,say,scope:()=>({kind:'session',...groupArgs,roleId:chosen(),historyId:id,historyRevision:revision}),onCitation:v=>{citation=v;}});if(selector)selector.addEventListener('change',()=>docs.contextChanged());
    let sendButton=null;const presets=!oldFixture&&profile.ownedGenerationEnabled?mountNativeTurnPreset({api,say,alive,lock:v=>{if(alive()){libraryLocked=v;nav(page);}}},{scope:()=>({...groupArgs,roleId:chosen(),historyId:id,revision}),onChange:()=>queueMicrotask(()=>{if(sendButton)sendButton.disabled=!canSend||!presets?.ready()||!!activeTurn;})}):null;if(selector&&presets)selector.addEventListener('change',()=>presets.refresh());
    let saved='',draftRevision=null,timer=null,queue=Promise.resolve(),draftError=null,attachments=null,heldButtons=[];
    const busy=v=>{if(alive()){libraryLocked=!!v||!!attachments?.count();nav(page);}};
    const protect=v=>{
       if(!alive())return;
        if(v&&!heldButtons.length){const form=attachments.node.closest('.cw-native-card');heldButtons=activeChatButtons().filter(b=>!form?.contains(b)).map(b=>[b,b.disabled]);for(const [b]of heldButtons)b.disabled=true;}
       if(!v){for(const [b,was]of heldButtons)if(b.isConnected)b.disabled=was;heldButtons=[];}busy(false);
    };
    if(!oldFixture&&profile.ownedGenerationEnabled)attachments=createChatImagePicker({onChange:protect,say,alive});
    const sync=()=>{const value=area.value;queue=queue.catch(()=>{}).then(async()=>{
       if(draftRevision===null)throw Error('未取得原草稿版本。');if(value===saved)return;
       const receipt=await api(group?'group-draft-put':'draft-put',{...groupArgs,historyId:id,revision:draftRevision,text:value,operationId:crypto.randomUUID()});
       if(receipt.text!==value)throw Error('未收到完整草稿回执。');saved=receipt.text;draftRevision=receipt.revision;draftError=null;
       if(alive()){draftInfo.textContent=saved?(group?'草稿保存在此群会话。':'草稿已保存到此角色的当前聊天。'):'草稿已清空。';if(saved===area.value)busy(false);}
    }).catch(e=>{draftError=e;if(alive()){draftInfo.textContent=e.message;busy(true);}throw e;});return queue;};
    const flush=()=>{clearTimeout(timer);timer=null;return sync();};
    const loadDraft=async()=>{const v=await api(group?'group-draft-get':'draft-get',{...groupArgs,historyId:id});if(!alive())return;saved=v.text;draftRevision=v.revision;area.value=saved;draftError=null;area.disabled=false;draftInfo.textContent=saved?'已恢复未发送草稿。':'输入内容仅保存为此会话草稿，不会自动发送。';busy(false);};
    queueMicrotask(()=>loadDraft().catch(e=>{if(alive()){draftInfo.textContent=e.message;area.disabled=true;}}));
    area.oninput=()=>{draftInfo.textContent='草稿待保存…';busy(true);clearTimeout(timer);timer=setTimeout(()=>void sync().catch(()=>{}),350);};
    const keep=action('保存草稿',()=>void flush().catch(()=>{}),'save');
    const creative=presets?action('使用会话预设进入创作工具',async()=>{if(activeTurn||attachments?.count()||libraryLocked||!presets.ready()){say('请先完成草稿、附件或当前任务，再进入会话创作工具。');return;}try{await flush();if(!alive())return;await libraryPage('tools','创作工具',ctx=>showNativeTools(ctx,{presetScope:{...groupArgs,roleId:chosen(),historyId:id,revision,...(presets.selection()||{})}}));}catch(e){if(alive())say(e.message,true);}},'sliders'):null;
    const reload=action('重新读取草稿',async()=>{if(activeTurn)return;clearTimeout(timer);timer=null;try{await queue.catch(()=>{});if(!alive())return;if(area.value!==saved&&!await cwConfirm({title:'重新读取草稿',message:'放弃这里尚未保存的输入，读取上一个已保存的草稿？',confirmText:'放弃并读取',danger:true})){if(alive()&&area.value!==saved)timer=setTimeout(()=>void sync().catch(()=>{}),350);return;}if(alive())await loadDraft();}catch(e){if(alive())draftInfo.textContent=e.message;}},'rotate');
    const output=text('p','','cw-native-message');output.hidden=true;const controls=text('div','','cw-native-actions');
    let requestId=crypto.randomUUID(),originalText='',originalRole='',originalImages='',originalCitation='',originalPreset='',originalPersona='';
    const canRegenerate=()=>!!options.regenerate&&!oldFixture&&!!profile.ownedGenerationEnabled&&(!group||selector.value===options.regenerate.speakerId);
    const canContinue=()=>!!options.continuation&&!oldFixture&&!!profile.ownedGenerationEnabled&&(!group||selector.value===options.continuation.speakerId);
    const generate=async(regenerating=false,explicitDraw=false,continuing=false)=>{
        if(activeTurn||activeEdit||libraryLocked||personaChecking||!canSend||area.disabled||send.disabled||!regenerating&&!continuing&&!explicitDraw&&!area.value.trim()&&!attachments?.count())return;
        if(explicitDraw&&(attachments?.count()||citation))return say('请先处理当前未发送的附件或资料引用；不会把它们用于配图。',true);
        if(presets&&!presets.ready()){say('请等待会话预设读取完成。',true);return;}
        if(regenerating&&(!canRegenerate()||attachments?.count()||citation)){say('请选择原回复成员，并先处理附件或资料引用草稿。重生成不会覆盖原消息。',true);return;}
        if(continuing&&(!canContinue()||attachments?.count()||citation)){say('请选择原回复成员，并先处理附件或资料引用草稿。续写仅附加到原回复，不发送当前草稿。',true);return;}
        let personaSelection,personaOwner=chosen();
        if(personaBox){personaChecking=true;let v;try{v=await refreshPersona();}finally{personaChecking=false;}if(!alive()||activeTurn||personaOwner!==chosen())return;
          if(!v){say('当前原会话人设尚未确认，未发送消息。',true);return;}
          if(v.needsChoice){const avatarId=personaPick.value;if(!(v.candidates||[]).some(c=>c.id===avatarId)){say('请先明确选择当前原会话关联的人设；取消不会发送。',true);personaPick.focus();return;}personaSelection={avatarId,profileRevision:v.profileRevision};}
          personaPick.disabled=true;
        }
        send.disabled=true;area.readOnly=true;attachments?.setDisabled(true);let images=[];try{await flush();if(!regenerating&&!continuing&&!explicitDraw&&attachments)images=await attachments.payload();if(personaBox&&(personaOwner!==chosen()||personaSelection&&personaPick.value!==personaSelection.avatarId))throw Error('当前原会话人设或成员在发送前改变，未发送。');}catch(e){if(alive()){say(e.message,true);send.disabled=!canSend;area.readOnly=false;attachments?.setDisabled(false);if(personaPick)personaPick.disabled=false;}return;}if(!alive())return;
        const imageId=attachments?.identity()??'',userText=explicitDraw?'/sd last':area.value.trim()?area.value:'请简要说明图片里的内容，并读出清晰可见的文字。';
        const citationToken=!regenerating&&!continuing&&!explicitDraw&&!oldFixture?citation?.token:undefined,turnPreset=presets?.selection()||{},presetIdentity=JSON.stringify(turnPreset),personaIdentity=JSON.stringify(personaSelection??null);
        if(originalText!==userText||originalRole!==chosen()||originalImages!==imageId||originalCitation!==(citationToken??'')||originalPreset!==presetIdentity||originalPersona!==personaIdentity){requestId=crypto.randomUUID();originalText=userText;originalRole=chosen();originalImages=imageId;originalCitation=citationToken??'';originalPreset=presetIdentity;originalPersona=personaIdentity;}
        const fixed=continuing?{...groupArgs,roleId:options.continuation.speakerId,historyId:id,revision,requestId:crypto.randomUUID(),continueLine:options.continuation.line,...turnPreset,...(personaSelection?{personaSelection}:{}),createdAt:new Date().toISOString()}:regenerating?{...groupArgs,roleId:options.regenerate.speakerId,historyId:id,revision,requestId:crypto.randomUUID(),regenerateLine:options.regenerate.line,...turnPreset,...(personaSelection?{personaSelection}:{}),createdAt:new Date().toISOString()}:{...groupArgs,roleId:chosen(),historyId:id,revision,requestId:explicitDraw?crypto.randomUUID():requestId,userText,...(images.length?{images}:{}),...(citationToken?{citationToken}:{}),...turnPreset,...(personaSelection?{personaSelection}:{}),createdAt:new Date().toISOString()};presets?.setDisabled(true);
        const ticket=sequence,turn={fixed};activeTurn=turn;nav(page);if(selector)selector.disabled=true;const previousButtons=activeChatButtons().filter(b=>b!==stop).map(b=>[b,b.disabled]);for(const [b] of previousButtons)b.disabled=true;send.disabled=true;stop.disabled=false;area.readOnly=true;output.hidden=false;output.textContent='';say(synthetic?'本机测试模型正在生成，不会调用真实模型。':'正在使用当前账号已保存的模型连接…');
        const painter=createConversationStreamPainter({alive:()=>current(ticket),paint:value=>{output.textContent=value;if(autoChatScroll())moveChatToEnd(ticket);}});
        try{
            const response=await fetch('/native-api/turn-start',{method:'POST',headers:{'Content-Type':'application/json','X-Frost-Native-Session':proof},credentials:'same-origin',body:JSON.stringify({account,version:1,...fixed})});
            if(!response.ok){const e=await response.json();throw Error(e.message||'生成未开始。');}
            const decoder=new TextDecoder(),reader=response.body.getReader();let pending='',done=false;
            while(true){const {done:ended,value}=await reader.read();if(ended)break;pending+=decoder.decode(value,{stream:true});let at;
                while((at=pending.indexOf('\n'))>=0){const line=pending.slice(0,at);pending=pending.slice(at+1);if(!line)continue;const ev=JSON.parse(line);
                    if(ev.type==='delta'&&current(ticket))painter.push(ev.text);
                    if(ev.type==='error')throw Error(ev.message||'没有完成回执。');
                    if(ev.type==='done'){painter.flush();done=true;if(current(ticket)){activeTurn=null;if(!ev.result?.compaction&&ev.result?.command!=='drawing-mode')notifyCompletedReply();if(!regenerating&&!continuing&&!explicitDraw){area.value='';attachments?.clear();try{await flush();}catch{/* Newer independent draft belongs to its author. */}}if(group)await options.onDone();else await openHistory(id);const notes=[];if(ev.result?.command==='drawing-mode')notes.push(ev.result.text);if(ev.result?.command==='drawing-image')notes.push(synthetic?'合成配图测试原件已加入当前聊天，并非真实绘图。':'本次明确配图已加入当前聊天。');if(ev.result?.historyVisionOmitted>0)notes.push('本轮有 '+ev.result.historyVisionOmitted+' 张较早图片未传入模型（本轮视觉容量已满），原件仍在历史，可明确重新选入。');if(ev.result?.loreOverflow)notes.push('世界书内容超过本轮设定预算，部分条目未注入；原世界书未改变。');if(notes.length)say(notes.join(' '));}}
                }
            }if(!done)throw Error('连接没有完整完成回执；未自动重新发送。');
        }catch(error){if(current(ticket))say(error.message+(continuing?' 原回复和草稿未变；不会自动续写。':regenerating?' 原回复和草稿未变；不会自动重生成。':' 原输入仍在；不会自动重发。'),true);}
        finally{painter.close();if(citationToken)docs.clearCitation();if(activeTurn===turn)activeTurn=null;nav(page);if(selector)selector.disabled=false;for(const [b,disabled] of previousButtons)b.disabled=disabled;presets?.setDisabled(false);send.disabled=!canSend||!!(presets&&!presets.ready());stop.disabled=true;area.readOnly=false;attachments?.setDisabled(false);if(personaPick)personaPick.disabled=false;}
    };
    const continueOnEmptySend=()=>document.body.dataset.cwContinueOnSend==='true'&&!group&&area.value===''&&!attachments?.count()&&!citation&&canContinue();
    const send=action(oldFixture?'发送合成请求':synthetic?'发送本机测试消息':'发送消息',()=>generate(false,false,continueOnEmptySend()),'message');sendButton=send;
    const drawPanel=canSend&&!oldFixture?text('div','','cw-native-actions'):null;
    if(drawPanel){const label=text('label','聊天配图档位 ','cw-native-search'),mode=document.createElement('select');mode.setAttribute('aria-label','聊天配图档位');mode.append(new Option('尚未选择',''),new Option('快速 Anima 2B','preview'),new Option('精画 Anima 2B','quality'));label.append(mode);let lastMode='';const refreshMode=async()=>{const state=await api('settings-read');if(alive()){lastMode=state.chatImageMode||'';mode.value=lastMode;}return state;};queueMicrotask(()=>void refreshMode().catch(e=>{if(alive())say(e.message,true);}));
        mode.onchange=async()=>{if(activeTurn||area.disabled||!mode.value){mode.value=lastMode;return;}const choice=mode.value;mode.disabled=true;try{const old=await api('settings-read');const next=await api('settings-save',{revision:old.revision,section:'chatMedia',patch:{chatImageMode:choice}});if(alive()&&next.chatImageMode===choice){lastMode=choice;mode.value=choice;say('已保存聊天配图档，不会启动自动工具或绘图。');}}catch(e){if(alive()){mode.value=lastMode;say(e.message,true);}}finally{if(alive())mode.disabled=false;}};
        const draw=action('确认配图',async()=>{if(activeTurn||area.disabled||attachments?.count()||citation)return say('请先处理未发送的附件、引用或当前生成；不使用这些草稿配图。',true);try{const state=await refreshMode();if(!alive())return;if(!state.chatImageMode)return say('请先在聊天配图档位选择快速或精画。',true);const yes=await cwConfirm({title:'为本条配图',message:'将使用当前会话的最近场景与已选择的主模型编写提示词，调用 '+(state.chatImageMode==='quality'?'精画':'快速')+' Anima 2B。未发送的输入草稿会保留。'+(synthetic?'本次为隔离合成测试，不启动实际模型或显卡。':''),confirmText:'确认配图',danger:false});if(yes&&alive())await generate(false,true);}catch(e){if(alive())say(e.message,true);}},'image');draw.dataset.nativeChatDraw='';drawPanel.append(label,draw);}
    const regen=action('重生成最后一条回复',()=>generate(true),'rotate');regen.disabled=!canRegenerate();if(selector)selector.addEventListener('change',()=>{regen.disabled=!canRegenerate();});
    const continueButton=action('续写',()=>generate(false,false,true),'arrow-right');continueButton.disabled=!canContinue();if(selector)selector.addEventListener('change',()=>{continueButton.disabled=!canContinue();});
    const stop=action(oldFixture?'停止合成生成':'停止生成',async()=>{if(!activeTurn)return;const requested=activeTurn;try{const result=await api('turn-cancel',{...(group?{groupId:group.id}:{}),roleId:requested.fixed.roleId,historyId:id,requestId:requested.fixed.requestId});if(activeTurn===requested)say(result.cancelled?'已发出停止，等待原请求终态。':'没有当前生成；请核对原历史。');}catch(error){if(activeTurn===requested)say(error.message,true);}},'square');
    let searchToggle=null;
    if(canSend&&!oldFixture){
        searchToggle=text('section','','cw-web-search');searchToggle.id='cw-web-search';searchToggle.setAttribute('aria-label','联网搜索');
        const row=text('div','','cw-search-row'),switchLabel=text('label','','cw-search-switch cw-switch'),sw=document.createElement('input');sw.id='cw-search-enabled';sw.type='checkbox';sw.setAttribute('role','switch');sw.setAttribute('aria-label','联网搜索');sw.disabled=true;
        const track=text('span','','cw-switch-track');track.setAttribute('aria-hidden','true');switchLabel.append(sw,track,document.createTextNode('联网搜索'));
        const note=text('span','正在读取搜索配置');note.id='cw-search-status';note.setAttribute('role','status');
        const details=text('div','','cw-search-body');details.id='cw-search-body';details.hidden=true;
        const detailButton=action('连接与来源',()=>{details.hidden=!details.hidden;detailButton.setAttribute('aria-expanded',String(!details.hidden));},null);detailButton.id='cw-search-details';detailButton.classList.add('cw-text-button');detailButton.setAttribute('aria-controls','cw-search-body');detailButton.setAttribute('aria-expanded','false');
        details.append(text('p','搜索使用当前账号保存的受管工具和模型；这里不会自动启动外部搜索。'),action('连接设置',()=>goPage('settings',{section:'connection'}),'plug'));
        row.append(switchLabel,note,detailButton);searchToggle.append(row,details);
        const read=async()=>{try{const s=await api('settings-read');if(alive()){sw.checked=s.tools?.webSearch===true;sw.disabled=false;note.textContent=sw.checked?'搜索已启用':'搜索已关闭';}}catch(e){if(alive()){sw.disabled=true;note.textContent=e.message;}}};
        sw.onchange=async()=>{if(activeTurn||area.disabled){await read();return;}const wanted=sw.checked;sw.disabled=true;try{const old=await api('settings-read');const next=await api('settings-save',{revision:old.revision,section:'searchToggle',patch:{webSearch:wanted}});if(alive()){sw.checked=next.tools?.webSearch===true;note.textContent=sw.checked?'搜索已启用':'搜索已关闭';}}catch(e){if(alive()){say(e.message,true);await read();}}finally{if(alive())sw.disabled=false;}};
        queueMicrotask(read);
    }
    area.addEventListener('keydown',e=>{if(enterSends()&&e.key==='Enter'&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.isComposing&&e.keyCode!==229&&canSend&&!send.disabled&&!activeTurn&&!area.readOnly){e.preventDefault();if(area.value.trim()||attachments?.count()||continueOnEmptySend())send.click();}});
    send.disabled=!canSend||!!(presets&&!presets.ready());stop.disabled=true;controls.append(...(canSend?[send,...(options.continuation&&!oldFixture?[continueButton]:[]),...(options.regenerate&&!oldFixture?[regen]:[]),stop]:[]),keep,reload,...(creative?[creative]:[]));const composer=card(canSend?(synthetic?'本机合成聊天':'霜庭对话'):'会话草稿',...(picker?[picker]:[]),...(personaBox?[personaBox]:[]),...(presets?[presets.node]:[]),...(drawPanel?[drawPanel]:[]),label,speechHost,...(attachments?[attachments.node]:[]),docs.root,draftInfo,output,controls,
        ...(canSend?[]:[text('p',synthetic?'当前没有本机测试模型；草稿可以保留，但不会使用真实连接。':'模型连接尚未配置。','cw-native-muted')]));
    composer.dataset.cwComposer='';
    return decorateFrostComposer(composer,{area,label,speechHost,attachmentsNode:attachments?.node,docsNode:docs.root,controls,send,stop,regen,keep,reload,creative,drawPanel,picker,personaBox,presetsNode:presets?.node,draftInfo,output,group:!!group,continueButton:options.continuation&&!oldFixture&&document.body.dataset.cwQuickContinue==='true'?continueButton:null,searchToggle});
    
}
async function showPersona(){
    if(!profile.readonly)return libraryPage('persona','我的设定',showPersonaEditor);
    const ticket=startPage('persona','我的设定');say('正在读取当前原身份…');
    try{
        const row=await api('persona');if(!current(ticket))return;
        say('当前已保存的人设，仅预览。');
        content.append(card(row.name,text('p','原头像标识：'+row.id),text('p',row.values.description??''),text('p','世界书：'+(row.lorebook||'未绑定'))));
    }catch(error){problem(ticket,error,showPersona);}
}
async function showWorldbook(){
    if(!selectedRole)return;const role=selectedRole,ticket=startPage('roles','已绑定主世界书');say('正在读取该角色实际绑定的书…');
    try{
        const book=await api('worldbook',{roleId:role.id});if(!current(ticket)||selectedRole?.id!==role.id)return;
        title.textContent=book.name;say('已读取 '+book.total+' 个原条目；展示 '+book.entries.length+' 项。此处只预览，不改变启用或关键词。');
        for(const row of book.entries){const v=row.values;content.append(card('#'+row.id+' '+(v.comment||'未命名'),text('p',v.content??''),text('p',(v.disable?'禁用':'启用')+' · 关键词：'+(v.key??[]).join('、'),'cw-native-muted')));}
        content.append(action('返回角色资料',()=>showRole(role.id),'chevron-left'));
    }catch(error){problem(ticket,error,showWorldbook);}
}
async function boot(){
    if(bootBusy)return;bootBusy=true;const ticket=startPage('home','正在读取本机资料',false);say('正在建立本次启动的本机只读会话…');
    try{
        if(launch){
            try{proof=await api('session',{ticket:launch},false);sessionStorage.setItem(sessionKey,proof);}
            catch(e){proof=sessionStorage.getItem(sessionKey);if(!proof)throw e;}
        }else proof=sessionStorage.getItem(sessionKey);
        if(!proof)throw Error('没有本次宿主启动授权。请退出并重新启动合成候选。');
        profile=await api('bootstrap');if(!current(ticket))return;
        if(profile.onboarding){
            const first=profile.onboarding;profile=null;nav('home');
            if(!first||!Array.isArray(first.languages)||typeof first.avatarId!=='string'||!/^[0-9a-f]{64}$/.test(first.revision))throw Error('原位首次设置回执无效。');
            const savedLocale=first.language??localStorage.getItem('language')??'',language=first.languages.some(x=>x.id===savedLocale)?savedLocale:'';
            say('原位账号须先确认聊天称呼；未完成前不会开放资料或模型请求。');
            await openFirstRun({initialName:first.initialName,locked:first.locked,languages:first.languages,language,externalStyles:true,
                languageLabel:'原版兼容语言偏好（霜庭界面为中文）',
                save:async(name,language)=>{const result=await api('first-run-save',{avatarId:first.avatarId,revision:first.revision,name,language});
                    if(result.state==='already-complete')return {reloadRequired:true};
                    if(result.state!=='saved'||result.avatarId!==first.avatarId||typeof result.username!=='string'||result.language!==language)throw Error('未核对到原位身份与语言保存回执。');
                    return {reloadRequired:false};},
                setLanguage:next=>{if(!first.languages.some(x=>x.id===next))throw Error('不可用的语言偏好');if(next)localStorage.setItem('language',next);else localStorage.removeItem('language');},
                reload:()=>location.reload()});
            if(!current(ticket))return;profile=await api('bootstrap');
            if(profile.onboarding)throw Error('首次设置未完成，请重新读取原身份。');
        }
        if(profile.account!==account||!Array.isArray(profile.roles))throw Error('原位身份回执无效。');
        for(const el of document.querySelectorAll('[data-library]'))el.hidden=!!profile.readonly;
        if(profile.providerTheme)showNativeProvider(profile.providerTheme);setNativePortraitMotion(profile.portraitMotion);applyNativeAppearance(profile.appearance);
         applyNativeLanguagePreference(profile.language??'');
         if(!profile.readonly){q('.cw-native-badge').textContent=profile.synthetic?'合成写入候选':'本地工作区';document.title='霜庭酒馆 · '+(profile.synthetic?'合成工作区':'本地工作区');}
        showHome(false);void notifyDesktopReady();
        nativeSpeechReady=false;if(!profile.readonly)void api('voice-input-status').then(s=>{nativeSpeechReady=s?.available===true&&s.local===true&&s.engine==='windows-desktop-sapi-zh-CN';voiceUI.refreshStt();},()=>{nativeSpeechReady=false;voiceUI.refreshStt();});
    }catch(error){profile=null;problem(ticket,error,boot);}
    finally{bootBusy=false;nav(currentPage);}
}
window.addEventListener('hashchange',()=>{const ticket=takeLaunch();if(ticket&&!profile){launch=ticket;void boot();}});
boot();
