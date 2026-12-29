import {createIcon} from './icons.js';
import {cwConfirm} from './modal.js';
import {setupDesktopShell,notifyDesktopReady} from './desktop-shell.js';

import {createChatImagePicker,renderHistoryAttachments} from './chat-image-panel.js';
import {showNativeQQ} from './qq-panel.js';
import {showNativeTools} from './tools-panel.js';
import {showHistoryTools} from './history-panel.js';
import {showNativeSettings} from './settings-panel.js';
import {mountMediaLibrary} from './media-panel.js';
import {showPersonaEditor,showWorldEditor,showCardWorkbench,showRoleVault,showAuxiliaryBooks,showStoredCardEditor,showPrimaryBook} from './library-panel.js';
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
q('#brand-icon').append(createIcon('book-open'));
const navIcons={home:'book-open',roles:'user-round',history:'clock-rotate-left',persona:'user-round',worlds:'book-open',media:'volume-2',cards:'pencil',vault:'save',recents:'clock-rotate-left',tools:'pencil',qq:'message',settings:'settings'};
for(const button of document.querySelectorAll('[data-page]')){
    const label=button.textContent;button.replaceChildren(createIcon(navIcons[button.dataset.page]),text('span',label));
    button.disabled=true;
    button.addEventListener('click',()=>{if(!profile)return;const page=button.dataset.page;if(page==='home')showHome();if(page==='roles')showRoles();if(page==='history'&&selectedRole)showHistory();if(page==='persona')showPersona();if(page==='qq')libraryPage('qq','QQ 机器人',showNativeQQ);if(page==='tools')libraryPage('tools','创作工具',showNativeTools);if(page==='recents')libraryPage('recents','最近与群聊',showHistoryTools);if(page==='settings')libraryPage('settings','配置',showNativeSettings);if(page==='worlds')libraryPage('worlds','世界书',showWorldEditor);if(page==='media')openMedia();if(page==='cards')libraryPage('cards','角色卡工作台',showCardWorkbench);if(page==='vault')libraryPage('vault','角色备份与恢复',ctx=>showRoleVault(ctx,profile.roles));});
}
q('#back-home').addEventListener('click',()=>{if(profile)showHome();});
setupDesktopShell({backgroundActive:false});
async function api(route,input={},auth=true){
    const headers={'Content-Type':'application/json'};if(auth)headers['X-Frost-Native-Session']=proof??'';
    let response,data;
    try{
        response=await fetch('/native-api/'+route,{method:'POST',headers,cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(route.startsWith('qq-')?42000:20000),body:JSON.stringify({version:1,account,...input})});
        data=await response.json();
    }catch{throw Error('原位资料未收到可靠回复。请重试；不会写入资料。');}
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
}
function startPage(page,heading,focus=true){
    disposeView?.();disposeView=null;libraryLocked=false;const ticket=++sequence;nav(page);title.textContent=heading;title.tabIndex=-1;content.replaceChildren();
    if(focus)title.focus({preventScroll:true});
    return ticket;
}
const current=ticket=>ticket===sequence;
async function historyAsset(input){
    const r=await fetch('/native-api/history-media-bytes',{method:'POST',headers:{'Content-Type':'application/json','X-Frost-Native-Session':proof},cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(30000),body:JSON.stringify({version:1,account,...input})});
    if(!r.ok){const e=await r.json();throw Error(e.message||'未能读取已登记的原附件。');}return r.blob();
}
async function libraryPage(page,heading,render){
    if(!profile||profile.readonly)return;const ticket=startPage(page,heading),host=text('div','','cw-native-library');content.append(host);say('正在读取本机资料…');
    const alive=()=>current(ticket)&&host.isConnected;
    try{
       const dispose=await render({host,api,say,alive,renderGroupAttachments(node,row,group,historyId,revision){
          renderHistoryAttachments(node,row,index=>historyAsset({groupId:group.id,groupRevision:group.revision,historyId,revision,line:row.number,index}),alive);
        },openRole(roleId){if(alive())return showRole(roleId);},composeGroup(group,historyId,revision,onDone){
          const memberSet=new Set(group.members.filter(id=>!(group.disabledMembers||[]).includes(id)));const members=profile.roles.filter(r=>memberSet.has(r.id));
          return makeComposer({id:members[0]?.id},historyId,revision,{group,members,onDone,page:'recents'});
        },async openRoleHistory(roleId){if(!alive())return;const data=await api('role',{roleId});if(!alive())return;selectedRole=data;await showHistory();},async openSolo(roleId,historyId){if(!alive())return;const data=await api('role',{roleId});if(!alive())return;selectedRole=data;await openHistory(historyId);},openPage(p){if(!alive())return;if(p==='worlds')return libraryPage('worlds','世界书',showWorldEditor);if(p==='persona')return showPersona();},lock(v){if(alive()){libraryLocked=!!v;nav(page);}},async refreshRoles(){const p=await api('bootstrap');if(alive()&&p.account===account&&Array.isArray(p.roles)){profile=p;if(p.providerTheme)document.body.dataset.cwProvider=p.providerTheme;}}});
       if(typeof dispose==='function'){if(alive())disposeView=dispose;else dispose();}
    }catch(e){problem(ticket,e,()=>libraryPage(page,heading,render));}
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
function showHome(focus=true){
    startPage('home','工作区',focus);
    if(!profile.readonly&&profile.synthetic===false){say('已连接本机原位资料。');content.append(card('你好，'+profile.username,text('p','选择角色继续上次的聊天，或从左侧管理人设、世界书和素材。'),action('选择角色',showRoles,'user-round')));return;}
    say(profile.readonly?'已读取当前合成账号的原位资料。':'合成写候选：操作仅写入当前已核定的合成原位资料。');
    content.append(card('你好，'+profile.username,text('p',profile.readonly?'当前是霜庭酒馆同一桌面外壳的本地只读试运行。原角色资料和历史直接读取，尚未接管的日常能力留在正常入口。':'当前是独立合成写候选：新聊天、普通消息编辑/取消/另存、角色归档和资料管理；仅合成账号可测试。正式账户和普通启动不变。'),
        action('查看角色资料（'+profile.roles.length+'）',showRoles,'user-round')),
        card('本次能够使用',text('p',profile.readonly?'角色资料、原聊天历史预览、当前人设只读、角色主世界书只读。':'角色资料、历史、文本编辑、人设、世界书、角色卡副本与备份、已登记素材。'),
            text('p',profile.readonly?'不能在此发送消息、进入 QQ、绘图、播放/保存媒体、编辑或删除原资料。':'真实模型和 QQ 外发不会在合成候选使用；单角和显式群成员的本机测试可用。原正常入口保留。','cw-native-muted')));
}
function showRoles(){
    startPage('roles','角色资料');say('从现有角色卡目录读取文件标识，不创建新的角色。');
    const search=text('label','','cw-native-search');search.append(text('span','搜索角色卡文件'));
    const input=document.createElement('input');input.type='search';input.placeholder='名称或原标识';input.setAttribute('aria-label','搜索角色卡文件');search.append(input);
    const list=text('div','','cw-native-list');
    const render=()=>{
        list.replaceChildren();const needle=input.value.toLocaleLowerCase();
        const rows=profile.roles.filter(x=>String(x.label).toLocaleLowerCase().includes(needle)||String(x.id).toLocaleLowerCase().includes(needle));
        for(const row of rows){const b=action(row.label,()=>showRole(row.id),'user-round');b.dataset.roleId=row.id;b.append(text('small',row.id));list.append(b);}
        if(!rows.length)list.append(text('p','没有匹配的原角色卡。','cw-native-muted'));
    };
    input.addEventListener('input',render);render();content.append(search,list);
}
async function showRole(id){
    const ticket=startPage('roles','角色资料');selectedRole=null;selectedHistory=null;nav('roles');say('正在读取原角色卡…');
    try{
        const data=await api('role',{roleId:id});if(!current(ticket))return;
        if(!profile.readonly&&/^role-restored-[a-f0-9]{32}\.png$/.test(id)){data.selection=await api('vault-selection',{roleId:id});if(!current(ticket))return;}
        selectedRole=data;nav('roles');title.textContent=data.name;say('已读取原角色卡；本模式不会修改角色卡字段。');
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
        content.append(search,list,...(!profile.readonly?[action('新建聊天',createChat,'plus'),action('导入角色历史',()=>libraryPage('history','导入历史',ctx=>showHistoryTools(ctx,{roleId:role.id})),'plus')]:[]),action('返回角色资料',()=>showRole(role.id),'chevron-left'));
    }catch(error){problem(ticket,error,showHistory);}
}
async function openHistory(id,end=undefined){
    if(!selectedRole)return;const role=selectedRole,prior=selectedHistory===id?windowData:null;
    const ticket=startPage('history','历史预览');selectedHistory=id;say('正在核验原历史文件版本…');
    try{
        const data=await api('history-window',{roleId:role.id,historyId:id,limit:24,...(end!==undefined?{revision:prior?.revision,end}: {})});
        if(!current(ticket)||selectedRole?.id!==role.id||selectedHistory!==id)return;
        windowData=data;title.textContent=id;say('读取原文件 '+data.total+' 条消息；'+(data.rows.length?'当前展示 '+(data.start+1)+'–'+data.end+'。':'暂无消息。'));
        const rows=text('section','','cw-native-card');rows.dataset.historyRows='true';
        for(const row of data.rows){const item=text('article','','cw-native-message');item.append(text('strong',row.name||'消息 '+row.number),text('p',row.mes+(row.shortened?'…（预览截断）':'')));if(!profile.readonly)renderHistoryAttachments(item,row,index=>historyAsset({roleId:role.id,historyId:id,revision:data.revision,line:row.number,index}),()=>current(ticket));if(!profile.readonly){const edit=action('编辑第 '+row.number+' 条',()=>openEdit(row.number),'pencil');edit.dataset.messageLine=String(row.number);item.append(edit);}rows.append(item);}
        if(!data.rows.length)rows.append(text('p','原记录暂无消息。'));
        const controls=text('div','','cw-native-actions');
        const older=action('更早消息',()=>openHistory(id,data.start),'chevron-left');older.disabled=data.start===0;
        const newer=action('更新消息',()=>openHistory(id,Math.min(data.total,data.end+24)),'chevron-right');newer.disabled=data.end>=data.total;
        controls.classList.add('cw-native-pagination');controls.append(older,newer,action('返回历史列表',showHistory,'chevron-left'));content.append(controls,rows);
        if(!profile.readonly)controls.append(action('导出与分支',()=>libraryPage('history','会话文件操作',ctx=>showHistoryTools(ctx,{roleId:role.id,historyId:id,revision:data.revision,total:data.total})),'copy'));
        if(!profile.readonly&&role.selection&&role.selection.activeChat!==id.slice(0,-6)){
            const btn=action('设为此角色的当前会话',async()=>{btn.disabled=true;try{const data=await api('vault-select',{roleId:role.id,historyId:id.slice(0,-6),revision:role.selection.revision});if(current(ticket)){role.selection={...role.selection,...data};say('已更改此恢复角色的当前会话。');btn.remove();}}catch(e){if(current(ticket)){say(e.message,true);btn.disabled=false;}}},'save');controls.append(btn);
        }
        if(!profile.readonly)content.append(makeComposer(role,id,data.revision));
    }catch(error){problem(ticket,error,()=>openHistory(id));}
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
    if(profile.readonly||!selectedRole||!selectedHistory||!windowData)return;
    const fixed={roleId:selectedRole.id,historyId:selectedHistory,revision:windowData.revision,line};
    const ticket=startPage('history','编辑原消息');say('正在核对原消息及完整正文…');
    try{
        const data=await api('message-edit',fixed);if(!current(ticket))return;
        const draft={...fixed,editToken:data.editToken,saveId:crypto.randomUUID(),copyId:crypto.randomUUID(),busy:false};
        activeEdit=draft;nav('history');say('正在编辑完整原文。只有保存或另存才写入。');
        const label=text('label','','cw-native-search');label.append(text('span','消息正文'));
        const area=document.createElement('textarea');area.value=data.mes;area.rows=7;area.maxLength=100000;area.setAttribute('aria-label','消息正文');label.append(area);
        const controls=text('div','','cw-native-actions');
        const submit=async(saveAs)=>{
            if(draft.busy||activeEdit!==draft)return;draft.busy=true;area.readOnly=true;for(const b of controls.children)b.disabled=true;
            say(saveAs?'正在另存独立副本…':'正在核验并保存原消息…');
            try{
                const result=await api('message-save',{roleId:draft.roleId,historyId:draft.historyId,editToken:draft.editToken,text:area.value,saveAs,operationId:saveAs?draft.copyId:draft.saveId});
                if(!current(ticket))return;activeEdit=null;await openHistory(result.historyId);
            }catch(error){if(current(ticket))say(error.message+' 草稿仍在，可另存或取消。',true);}
            finally{draft.busy=false;area.readOnly=false;for(const b of controls.children)b.disabled=false;}
        };
        controls.append(action('保存原消息',()=>submit(false),'save'),action('另存为新会话',()=>submit(true),'copy'),action('取消编辑',async()=>{
            if(draft.busy)return;try{await api('message-cancel',{roleId:draft.roleId,historyId:draft.historyId,editToken:draft.editToken});}catch{}
            if(activeEdit===draft){activeEdit=null;await openHistory(draft.historyId);}
        },'x'));
        content.append(card('原消息第 '+line+' 条',label,controls));area.focus();
    }catch(error){problem(ticket,error,()=>openEdit(line));}
}
function makeComposer(role,id,revision,options={}){
    const group=options.group??null,page=options.page??'history',groupArgs=group?{groupId:group.id,groupRevision:group.revision}:{roleId:role.id},members=options.members??[];
    const synthetic=profile.synthetic!==false,oldFixture=!group&&!!profile.fixtureGenerationEnabled&&role.id==='native-fixture.png',canSend=(oldFixture||!!profile.ownedGenerationEnabled)&&(!group||members.length>0);
    const ticket=sequence,alive=()=>current(ticket)&&area.isConnected,draftInfo=text('p','','cw-native-muted'),label=text('label','','cw-native-search');
    const inputTitle=group?'群消息':oldFixture?'合成文本请求':(synthetic?'本机合成消息':'消息');
    label.append(text('span',inputTitle+(synthetic?'（非真实模型）':'')));
    const area=document.createElement('textarea');area.rows=3;area.setAttribute('aria-label',inputTitle);area.maxLength=100000;area.disabled=true;label.append(area);
    const picker=group?text('label','','cw-native-search'):null;
    const selector=group?document.createElement('select'):null;if(group){picker.append(text('span','本轮由哪位成员回复'),selector);for(const r of members)selector.append(new Option(r.label+' · '+r.id,r.id));}
    const chosen=()=>group?selector.value:role.id;
    let saved='',draftRevision=null,timer=null,queue=Promise.resolve(),draftError=null,attachments=null,heldButtons=[];
    const busy=v=>{if(alive()){libraryLocked=!!v||!!attachments?.count();nav(page);}};
    const protect=v=>{
       if(!alive())return;
       if(v&&!heldButtons.length){const form=attachments.node.closest('.cw-native-card');heldButtons=[...content.querySelectorAll('button')].filter(b=>!form?.contains(b)).map(b=>[b,b.disabled]);for(const [b]of heldButtons)b.disabled=true;}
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
    const reload=action('重新读取草稿',async()=>{if(activeTurn)return;clearTimeout(timer);timer=null;try{await queue.catch(()=>{});if(!alive())return;if(area.value!==saved&&!await cwConfirm({title:'重新读取草稿',message:'放弃这里尚未保存的输入，读取上一个已保存的草稿？',confirmText:'放弃并读取',danger:true})){if(alive()&&area.value!==saved)timer=setTimeout(()=>void sync().catch(()=>{}),350);return;}if(alive())await loadDraft();}catch(e){if(alive())draftInfo.textContent=e.message;}},'rotate');
    const output=text('p','','cw-native-message');output.hidden=true;const controls=text('div','','cw-native-actions');
    let requestId=crypto.randomUUID(),originalText='',originalRole='',originalImages='';
    const send=action(oldFixture?'发送合成请求':synthetic?'发送本机测试消息':'发送消息',async()=>{
        if(activeTurn||!canSend||(!area.value.trim()&&!attachments?.count())||area.disabled||send.disabled)return;
        send.disabled=true;area.readOnly=true;attachments?.setDisabled(true);let images=[];try{await flush();if(attachments)images=await attachments.payload();}catch(e){if(alive()){say(e.message,true);send.disabled=!canSend;area.readOnly=false;attachments?.setDisabled(false);}return;}if(!alive())return;
        const imageId=attachments?.identity()??'',userText=area.value.trim()?area.value:'请简要说明图片里的内容，并读出清晰可见的文字。';
        if(originalText!==userText||originalRole!==chosen()||originalImages!==imageId){requestId=crypto.randomUUID();originalText=userText;originalRole=chosen();originalImages=imageId;}
        const fixed={...groupArgs,roleId:chosen(),historyId:id,revision,requestId,userText,...(images.length?{images}:{}),createdAt:new Date().toISOString()};
        const ticket=sequence,turn={fixed};activeTurn=turn;nav(page);if(selector)selector.disabled=true;const previousButtons=[...content.querySelectorAll('button')].filter(b=>b!==stop).map(b=>[b,b.disabled]);for(const [b] of previousButtons)b.disabled=true;send.disabled=true;stop.disabled=false;area.readOnly=true;output.hidden=false;output.textContent='';say(synthetic?'本机测试模型正在生成，不会调用真实模型。':'正在使用当前账号已保存的模型连接…');
        try{
            const response=await fetch('/native-api/turn-start',{method:'POST',headers:{'Content-Type':'application/json','X-Frost-Native-Session':proof},credentials:'same-origin',body:JSON.stringify({account,version:1,...fixed})});
            if(!response.ok){const e=await response.json();throw Error(e.message||'生成未开始。');}
            const decoder=new TextDecoder(),reader=response.body.getReader();let pending='',done=false;
            while(true){const {done:ended,value}=await reader.read();if(ended)break;pending+=decoder.decode(value,{stream:true});let at;
                while((at=pending.indexOf('\n'))>=0){const line=pending.slice(0,at);pending=pending.slice(at+1);if(!line)continue;const ev=JSON.parse(line);
                    if(ev.type==='delta'&&current(ticket))output.textContent=ev.text??output.textContent;
                    if(ev.type==='error')throw Error(ev.message||'没有完成回执。');
                    if(ev.type==='done'){done=true;if(current(ticket)){activeTurn=null;area.value='';attachments?.clear();try{await flush();}catch{/* Newer independent draft belongs to its author. */}if(group)await options.onDone();else await openHistory(id);if(ev.result?.historyVisionOmitted>0)say('本轮有 '+ev.result.historyVisionOmitted+' 张较早图片未传入模型（本轮视觉容量已满），原件仍在历史，可明确重新选入。');}}
                }
            }if(!done)throw Error('连接没有完整完成回执；未自动重新发送。');
        }catch(error){if(current(ticket))say(error.message+' 原输入仍在；不会自动重发。',true);}
        finally{if(activeTurn===turn)activeTurn=null;nav(page);if(selector)selector.disabled=false;for(const [b,disabled] of previousButtons)b.disabled=disabled;send.disabled=!canSend;stop.disabled=true;area.readOnly=false;attachments?.setDisabled(false);}
    },'message');
    const stop=action(oldFixture?'停止合成生成':'停止生成',async()=>{if(!activeTurn)return;const requested=activeTurn;try{const result=await api('turn-cancel',{...(group?{groupId:group.id}:{}),roleId:requested.fixed.roleId,historyId:id,requestId:requested.fixed.requestId});if(activeTurn===requested)say(result.cancelled?'已发出停止，等待原请求终态。':'没有当前生成；请核对原历史。');}catch(error){if(activeTurn===requested)say(error.message,true);}},'square');
    send.disabled=!canSend;stop.disabled=true;controls.append(...(canSend?[send,stop]:[]),keep,reload);return card(canSend?(synthetic?'本机合成聊天':'霜庭对话'):'会话草稿',...(picker?[picker]:[]),label,...(attachments?[attachments.node]:[]),draftInfo,output,controls,
        ...(canSend?[]:[text('p',synthetic?'当前没有本机测试模型；草稿可以保留，但不会使用真实连接。':'模型连接尚未配置。','cw-native-muted')]));
    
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
        if(profile.account!==account||!Array.isArray(profile.roles))throw Error('原位身份回执无效。');
        for(const el of document.querySelectorAll('[data-library]'))el.hidden=!!profile.readonly;
        if(profile.providerTheme)document.body.dataset.cwProvider=profile.providerTheme;
        if(!profile.readonly){q('.cw-native-badge').textContent=profile.synthetic?'合成写入候选':'本地工作区';q('.cw-native-nav p').textContent=profile.synthetic?'当前为隔离资料；不会连接真实 QQ 或模型。':'霜庭自有工作区，直接使用当前账号的角色、会话及素材。';document.title='霜庭酒馆 · '+(profile.synthetic?'合成工作区':'本地工作区');}
        showHome(false);void notifyDesktopReady();
    }catch(error){profile=null;problem(ticket,error,boot);}
    finally{bootBusy=false;nav(currentPage);}
}
window.addEventListener('hashchange',()=>{const ticket=takeLaunch();if(ticket&&!profile){launch=ticket;void boot();}});
boot();
