// Standalone views over the account-bound native HTTP adapter; no legacy DOM/global or third-party runtime.
import {encodeWorldKeywords,decodeWorldKeywords} from './worldbook-keywords.js';
import {mountWorldBindingPanel} from './world-binding-panel.js';
import {mountWorldManagement,worldEntryManagement} from './world-management-panel.js';
const el=(tag,content='')=>{const x=document.createElement(tag);x.textContent=content;return x;};
const row=(...nodes)=>{const x=el('div');x.className='cw-inline-actions cw-management-actions';x.append(...nodes);return x;};
const section=(title,...children)=>{const x=el('section');x.className='cw-management-block cw-management-form';x.append(el('h2',title),...children);return x;};
const button=(label,fn)=>{const x=el('button',label);x.type='button';x.className='cw-button';x.onclick=fn;return x;};
const surface=(host,cls,...nodes)=>{const p=el('div');p.className='cw-frost-management '+cls;p.append(...nodes);host.replaceChildren(p);return p;};
const field=(label,value,tag='input',options=null)=>{const l=el('label'),x=el(tag);l.className='cw-native-search';l.append(el('span',label),x);
 if(options)for(const [id,name] of options)x.append(new Option(name,id));x.value=value??'';return {l,x};};
const blob64=data=>{const bin=atob(data),bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);return bytes;};
const read64=file=>new Promise((yes,no)=>{const r=new FileReader();r.onload=()=>yes(String(r.result).split(',')[1]);r.onerror=()=>no(Error('无法读取选择的文件。'));r.readAsDataURL(file);});
async function prepareAvatar(file){
 if(!file||file.size===0||file.size>12*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error('请选择不超过12 MiB的PNG、JPEG或WebP头像。');
 let art;try{art=await createImageBitmap(file);}catch{throw Error('无法解码选择的头像。');}
 try{const preserve=document.body.dataset.cwNeverResizeAvatars==='true';if(preserve&&(art.width>2048||art.height>2048))throw Error('已开启永不调整头像大小；原头像超过本机支持的2048像素边界，请选择合适原件或明确关闭设置。');const canvas=document.createElement('canvas');for(const max of preserve?[2048]:[2048,1536,1024]){const scale=preserve?1:Math.min(1,max/art.width,max/art.height);canvas.width=Math.max(1,Math.round(art.width*scale));canvas.height=Math.max(1,Math.round(art.height*scale));canvas.getContext('2d').drawImage(art,0,0,canvas.width,canvas.height);
   const image=canvas.toDataURL('image/png').split(',')[1];if(image&&Math.ceil(image.length*3/4)<=6*1024*1024)return image;}throw Error('头像转换后仍然过大。');}finally{art.close();}
}
const roleLabels={name:'角色名',description:'角色描述',personality:'性格',scenario:'场景',first_mes:'开场白',mes_example:'对话示例',system_prompt:'系统提示',post_history_instructions:'历史后指令',creator_notes:'创作者备注'};
function roleInputs(values={},editable=true){const fields={};for(const [k,label]of Object.entries(roleLabels)){fields[k]=field(label,values[k]??'',k==='name'?'input':'textarea');fields[k].x.readOnly=!editable;}const greetings=field('其他开场白（JSON 文本列表，可留空列表 []）',JSON.stringify(values.alternate_greetings??[],null,2),'textarea');greetings.x.readOnly=!editable;return {fields,greetings};}
function readRoleInputs(fields,greetings){let list;try{list=JSON.parse(greetings.x.value);}catch{throw Error('其他开场白需为 JSON 字符串列表，例如 ["你好"]。');}if(!Array.isArray(list)||list.some(x=>typeof x!=='string'))throw Error('其他开场白需为字符串列表。');const values=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.x.value]));values.alternate_greetings=list;return values;}
function avatarPicker(run,alive,baseline=null){const pick=field('选择新头像（PNG、JPEG、WebP，可选）','');pick.x.type='file';pick.x.accept='image/png,image/jpeg,image/webp';const box=el('div'),preview=el('img');preview.alt='角色头像预览';preview.width=128;preview.height=128;preview.className='cw-native-role-avatar';let selected;
 const update=()=>{const src=selected??baseline;if(src){preview.src='data:image/png;base64,'+src;box.replaceChildren(preview);}else box.replaceChildren(el('p','未选择时使用发行包默认头像。'));};update();
 pick.x.onchange=run(async()=>{const file=pick.x.files[0];if(!file)return;const image=await prepareAvatar(file);if(!alive())return;selected=image;update();});
 const reset=button('放弃头像选择',()=>{selected=undefined;pick.x.value='';update();});return {node:section('角色头像',box,pick.l,reset),get image(){return selected;}};
}
const download=(bytes,name,mime)=>{const url=URL.createObjectURL(new Blob([bytes],{type:mime})),link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);};
function lifecycle(ctx){
 let busy=false,dirty=false;
 function setDraft(v){dirty=v;ctx.lock(v||busy);}
 const run=(f)=>async()=>{if(busy||!ctx.alive())return;busy=true;ctx.lock(true);ctx.host.setAttribute('inert','');try{await f();}catch(e){if(ctx.alive())ctx.say(e.message||'操作未完成。',true);}finally{busy=false;ctx.host.removeAttribute('inert');ctx.lock(dirty);}};
 return {setDraft,run};
}
export async function showPersonaEditor(ctx){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);let snap,selected,targets=[],targetError='',chatLock=null;const chatScope=ctx.currentSoloPresetScope?.()??null;
 const notice=e=>({'profile-changed':'原人设资料发生变化，请刷新后重试。','persona-target-already-associated':'此角色/群已关联另一个人设，请确认替换。','avatar-changed':'原头像已变化，请重新加载。','avatar-unavailable':'原头像缺失或无法核验，未修改。','persona-target-unavailable':'原关联目标不存在。'})[e.message]||e.message;
 async function load(){snap=await api('persona-list');try{targets=await api('persona-targets');targetError='';}catch(e){targets=[];targetError=e.message;}if(chatScope)try{chatLock=await api('persona-chat-read',{roleId:chatScope.roleId,historyId:chatScope.historyId});}catch{chatLock=null;}if(alive())render();}
 async function manage(item,action,extra={}){try{const saved=await api('persona-manage',{action,avatarId:item.id,revision:snap.revision,requestId:crypto.randomUUID(),...extra});if(!alive())return;snap=saved;selected=saved.savedId;setDraft(false);render();if(action==='activate'||action==='rename')await ctx.refreshRoles?.();if(action==='activate'&&snap.autoLock&&chatLock){try{await lockChat(item);say('人设已切换，并按原设置锁定当前单聊。');}catch(e){say('当前人设已切换；自动锁定原单聊未完成：'+e.message,true);}return;}say('原人设设置已保存。');}catch(e){throw Error(notice(e));}}
 const targetLabel=t=>targets.find(x=>x.type===t.type&&x.id===t.id)?.label||t.id;
 async function lockChat(item,clear=false){
   if(!chatScope||!chatLock)return;const v=await api('persona-chat-save',{roleId:chatScope.roleId,historyId:chatScope.historyId,revision:chatLock.revision,profileRevision:snap.revision,avatarId:clear?'':item.id});if(!alive())return;chatLock={...chatLock,...v};render();say(clear?'已解除此原单聊的人设锁。':'此原单聊已明确锁定所选人设。');
 }
 function render(){
   setDraft(false);selected=snap.items.some(i=>i.id===selected)?selected:(snap.activeId??snap.items[0]?.id);
   const pick=field('选择人设',selected,'select',snap.items.map(i=>[i.id,i.name+(i.id===snap.activeId?'（当前）':'')+(i.id===snap.defaultId?'（默认）':'')]));pick.x.onchange=()=>{selected=pick.x.value;render();};
   const item=snap.items.find(i=>i.id===selected),side=el('aside'),detail=el('article'),entries=el('div');side.className='cw-persona-sidebar';detail.className='cw-persona-detail';entries.className='cw-persona-list';for(const persona of snap.items){const b=button(persona.name+(persona.id===snap.activeId?' · 当前':'')+(persona.id===snap.defaultId?' · 默认':''),()=>{selected=persona.id;render();});b.setAttribute('aria-current',persona.id===selected?'true':'false');entries.append(b);}side.append(section('账号人设',pick.l,entries,row(button('新建人设',()=>edit(null)),button('刷新人设',run(load)),button('人设行为设置',()=>preferences()))));surface(host,'cw-frost-persona-page',side,detail);
   if(item){const picture=el('div');picture.className='cw-persona-avatar-preview';picture.append(el('p','读取原头像…'));const activate=button('设为当前人设',run(()=>manage(item,'activate')));activate.disabled=item.id===snap.activeId;
     const changeDefault=button(item.id===snap.defaultId?'取消默认人设':'设为默认人设',run(()=>manage(item,item.id===snap.defaultId?'clear-default':'set-default')));
     detail.append(section(item.name,picture,el('p',item.values.description),el('p',(item.values.title||'无标题')+' · 已关联 '+(item.connectionCount??0)+' 项 · 世界书：'+(item.lorebook||'未绑定')),row(activate,changeDefault,button('改名',()=>rename(item)),button('编辑设定',()=>edit(item)),button('更换头像',()=>avatar(item))),button('管理此人设世界书',()=>{setDraft(false);host.replaceChildren(button('返回人设',run(load)),mountWorldBindingPanel(ctx,{kind:'persona',scope:{avatarId:item.id},onChanged:()=>load()}));})));
     void api('persona-avatar-read',{avatarId:item.id}).then(v=>{if(!alive()||!picture.isConnected)return;const img=el('img');img.alt=item.name+'的原头像';img.width=96;img.height=96;img.src='data:'+v.mime+';base64,'+v.image;picture.replaceChildren(img);}).catch(()=>{if(alive()&&picture.isConnected)picture.replaceChildren(el('p','原头像不可读取；其他人设资料保留。'));});
     const list=el('div');for(const c of item.connections||[])list.append(row(el('span',(c.type==='group'?'群聊 · ':'角色 · ')+targetLabel(c)),button('解除关联 '+targetLabel(c),run(()=>manage(item,'detach',{target:c})))));
     if(!(item.connections||[]).length)list.append(el('p','没有已登记关联。'));const rel=button('关联角色或群聊',()=>associate(item));rel.disabled=!targets.length;
     detail.append(section('关联角色与群聊',list,el('p',targetError?'无法读取当前关联目标：'+targetError:'单聊按会话锁、角色关联、默认和当前人设；网页群只使用明确绑定本群的人设名称及描述，不继承私人世界书和作者注。'),rel));     if(chatLock){const locked=snap.items.find(x=>x.id===chatLock.avatarId),lockButton=button('锁定当前原会话',run(()=>lockChat(item)));lockButton.disabled=chatLock.avatarId===item.id;
       const clear=button('解除当前原会话人设锁',run(()=>lockChat(item,true)));clear.disabled=!chatLock.avatarId;
       detail.append(section('当前原单聊的人设锁',el('p',chatScope.roleId+' / '+chatScope.historyId+' · '+(locked?.name||chatLock.avatarId||'未锁定')),row(lockButton,clear)));}
   }
   say('从此账号的原始设置读取；新建不会切换当前人设。');
 }
 function preferences(){setDraft(true);const multi=el('input'),auto=el('input');multi.type=auto.type='checkbox';multi.checked=snap.multiConnections;auto.checked=snap.autoLock;
   const ml=el('label'),al=el('label');ml.append(multi,document.createTextNode(' 允许同一角色或群聊关联多个人设'));al.append(auto,document.createTextNode(' 切换人设时自动锁定当前原单聊'));
   const save=run(async()=>{try{snap=await api('persona-preferences-save',{revision:snap.revision,requestId:crypto.randomUUID(),preferences:{multiConnections:multi.checked,autoLock:auto.checked}});if(alive()){render();say('原人设行为设置已保存；没有移除已有关系。');}}catch(e){throw Error(notice(e));}});
   host.replaceChildren(section('人设行为设置',ml,el('p','允许多重关联时可保留不同人设；当前单聊多个人设候选时可选择并锁定明确的人设。取消允许不会删除旧关系，仅影响后续新的关联操作。'),al,el('p','仅已明确打开的当前网页单聊可随用户主动切换人设而自动锁定；不自动影响群聊或 QQ。'),row(button('保存人设行为',save),button('取消行为设置',render))));
 }
 function rename(item){setDraft(true);const n=field('新的称呼',item.name);n.x.maxLength=128;host.replaceChildren(section('人设改名',n.l,row(button('保存称呼',run(()=>manage(item,'rename',{name:n.x.value}))),button('取消改名',render))));n.x.focus();}
 function associate(item){setDraft(true);const available=targets.filter(t=>!(item.connections||[]).some(c=>c.type===t.type&&c.id===t.id)),key=t=>JSON.stringify([t.type,t.id]);const f=field('关联目标',available[0]?key(available[0]):'','select',available.map(t=>[key(t),(t.type==='group'?'群聊 · ':'角色 · ')+t.label]));const warning=el('p'),ack=el('input');ack.type='checkbox';const confirm=el('label');confirm.append(ack,document.createTextNode(' 确认解除该目标与其他人设的关联'));
   const target=()=>available.find(t=>key(t)===f.x.value);const conflicting=t=>t?snap.items.filter(i=>i.id!==item.id&&(i.connections||[]).some(c=>c.type===t.type&&c.id===t.id)):[];const refresh=()=>{const overlap=conflicting(target());confirm.hidden=snap.multiConnections||!overlap.length;ack.checked=false;warning.textContent=confirm.hidden?(target()?.type==='group'?'明确允许本群使用此人设的名称和描述；不向其他群或 QQ 分享。':'保留其他角色/群聊的关联。'):'原关联：'+overlap.map(i=>i.name).join('、')+'；本账号原策略只允许一个人设，明确确认后才替换。';};f.x.onchange=refresh;refresh();
   const save=button('保存关联',run(()=>{const t=target();if(!t)throw Error('请选择原角色或群聊。');if(!confirm.hidden&&!ack.checked)throw Error('请确认替换现有关联。');return manage(item,'associate',{target:{id:t.id,type:t.type},confirmReplace:ack.checked});}));save.disabled=!available.length;host.replaceChildren(section('关联角色与群聊',f.l,warning,confirm,row(save,button('取消关联',render))));
 }
 function avatar(item){setDraft(true);const pick=field('选择新头像（PNG、JPEG、WebP）','');pick.x.type='file';pick.x.accept='image/png,image/jpeg,image/webp';const preview=el('img');preview.alt='人设头像预览';preview.width=128;preview.height=128;const state=el('p');let original,next;
   const save=button('确认替换头像',run(async()=>{if(!original||!next)return;const v=await api('persona-avatar-save',{avatarId:item.id,revision:snap.revision,requestId:crypto.randomUUID(),avatarRevision:original.sha256,image:next});if(!alive())return;snap=v;render();say('头像已替换；原人设编号及旧头像原始字节均保留。');}));save.disabled=true;
   host.replaceChildren(section('更换原人设头像',preview,pick.l,el('p','只替换该人设图像，不改变称呼、描述、关联或编号；保留旧头像原始字节。'),state,row(save,button('取消换头像',render))));
   void api('persona-avatar-read',{avatarId:item.id}).then(v=>{if(!alive()||!preview.isConnected)return;original=v;preview.src='data:'+v.mime+';base64,'+v.image;save.disabled=!next;}).catch(e=>{if(alive()&&preview.isConnected){state.textContent=notice(e);pick.x.disabled=true;}});
   pick.x.onchange=run(async()=>{next=undefined;save.disabled=true;const file=pick.x.files[0];if(!file)return;next=await prepareAvatar(file);if(!alive())return;preview.src='data:image/png;base64,'+next;save.disabled=!original;state.textContent='待确认，尚未写入。';});
 }
 function edit(item){
    const v=item?.values??{description:'',title:'',position:0,depth:2,role:0},f={};setDraft(true);
    f.name=field('称呼',item?.name);f.name.x.readOnly=!!item;f.name.x.maxLength=128;
    f.title=field('标题',v.title);f.description=field('人设描述',v.description,'textarea');
    const positions=[[0,'故事或系统提示'],[2,'作者注释开头'],[3,'作者注释末尾'],[4,'指定聊天深度'],[9,'不插入']];
    if(!positions.some(([val])=>val===v.position))positions.push([v.position,'保留原值']);
    f.position=field('提示词位置',v.position,'select',positions);f.depth=field('深度',v.depth);f.depth.x.type='number';f.depth.x.min='0';f.depth.x.max='9999';
    f.role=field('消息角色',v.role,'select',[[0,'系统'],[1,'用户'],[2,'助手'],...([0,1,2].includes(v.role)?[]:[[v.role,'保留原值']])]);
    const edits=()=>{const patch={};for(const k of ['title','description','position','depth','role']){const next=['position','depth','role'].includes(k)?Number(f[k].x.value):f[k].x.value;if(next!==v[k])patch[k]=next;}return patch;};
    const requestId=crypto.randomUUID();
    const save=run(async()=>{const patch=edits();if(item&&!Object.keys(patch).length){render();return;}
      const saved=await api('persona-save',{action:item?'edit':'create',...(item?{avatarId:item.id}:{name:f.name.x.value}),patch,revision:snap.revision,requestId});
      if(!alive())return;snap=saved;selected=saved.savedId;render();say('人设已保存。');});
    host.replaceChildren(section(item?'编辑人设':'新建人设',...Object.values(f).map(x=>x.l),row(button('保存人设',save),button('取消编辑',render))));f.description.x.focus();
 }
 await run(load)();
}

export async function showWorldEditor(ctx,initialName=null){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);let names=[],book=null,selection=initialName,filterOptions={roles:[],tags:[]},filterError='',worldSide=null,worldDetail=null;
 async function load(name=selection){const res=await api('world-list');names=res.books;selection=names.includes(name)?name:(names[0]??null);book=selection?await api('world-read',{name:selection}):null;try{filterOptions=await api('world-filter-options');filterError='';}catch(e){filterError=e.message;}if(alive())render();}
 function createBook(){setDraft(true);const name=field('新世界书名称','');name.x.maxLength=200;
   const save=run(async()=>{if(!name.x.value.trim())throw Error('请输入新世界书名称。');const result=await api('world-create',{name:name.x.value.trim()});if(!alive())return;setDraft(false);await load(result.name);say('已建立空世界书，可以继续新增条目或绑定角色。');});
   host.replaceChildren(section('新建独立世界书',name.l,row(button('创建世界书',save),button('取消创建',render))));name.x.focus();}
 function render(){setDraft(false);const picker=field('选择世界书',selection,'select',names.map(n=>[n,n]));picker.x.onchange=run(()=>load(picker.x.value));
   const list=el('div');list.className='cw-native-list';const search=field('筛选条目','');let max=50;
   function display(){list.replaceChildren();if(!book)return;const q=search.x.value.toLocaleLowerCase(),rows=book.entries.filter(x=>(x.id+' '+x.values.comment+' '+x.values.content+' '+x.values.key.join(' ')).toLocaleLowerCase().includes(q));
    for(const entry of rows.slice(0,max)){const b=button((entry.values.disable?'○ ':'● ')+'#'+entry.id+' '+(entry.values.comment||entry.values.content.slice(0,50)||'空白条目'),()=>edit(entry));list.append(b);}
    if(rows.length>max)list.append(button('更多条目',()=>{max+=50;display();}));if(!rows.length)list.append(el('p','没有匹配的条目。'));}
   search.x.oninput=()=>{max=50;display();};const bar=row(button('新建世界书',createBook),button('重新读取',run(()=>load())),button('管理账号全局世界书',()=>{setDraft(false);host.replaceChildren(button('返回世界书',run(()=>load())),mountWorldBindingPanel(ctx,{kind:'global',onChanged:()=>load()}));}));if(book?.nextId!=null)bar.append(button('新建条目',()=>edit(null)));
   worldSide=el('aside');worldSide.className='cw-world-sidebar';worldDetail=el('article');worldDetail.className='cw-world-detail';worldSide.append(section('世界书管理',picker.l,bar),section('条目',search.l,list));worldDetail.append(mountWorldManagement(ctx,{selection,book,names,onChanged:name=>load(name)}),el('p','从左侧选择条目以编辑内容、关键词及高级规则。'));surface(host,'cw-frost-world-page',worldSide,worldDetail);display();say('只修改选中的条目；高级字段与原始数值保持不动。');
 }
 function edit(entry){
   const v=entry?.values??{comment:'',content:'',key:[],keysecondary:[],disable:false};setDraft(true);
   const primaryKeys=encodeWorldKeywords(v.key),secondaryKeys=encodeWorldKeywords(v.keysecondary);
   const keyLabel=primaryKeys.mode==='json'?'触发词（JSON 字符串数组）':'触发词（每行一个）',secondaryLabel=secondaryKeys.mode==='json'?'次级触发词（JSON 字符串数组）':'次级触发词（每行一个）';
   const comment=field('条目标题',v.comment),content=field('条目内容',v.content,'textarea'),key=field(keyLabel,primaryKeys.text,'textarea'),sec=field(secondaryLabel,secondaryKeys.text,'textarea'),disable=field('是否停用',v.disable?'1':'0','select',[['0','启用'],['1','停用']]);
   const adv=el('details');adv.append(el('summary','高级触发与注入规则'));const defaults={constant:false,vectorized:false,selective:true,selectiveLogic:0,order:100,position:0,depth:4,role:0,ignoreBudget:false,excludeRecursion:false,preventRecursion:false,delayUntilRecursion:0,probability:100,useProbability:true,scanDepth:null,sticky:null,cooldown:null,delay:null,caseSensitive:null,matchWholeWords:null,useGroupScoring:null,group:'',groupOverride:false,groupWeight:100,outletName:'',automationId:'',addMemo:false,matchPersonaDescription:false,matchCharacterDescription:false,matchCharacterPersonality:false,matchCharacterDepthPrompt:false,matchScenario:false,matchCreatorNotes:false,characterFilter:null,triggers:[]};const choices={constant:'恒定触发',vectorized:'向量策略（使用本地可用扩展）',selective:'使用次级触发条件',ignoreBudget:'不计世界书预算',excludeRecursion:'不在递归扫描中触发',preventRecursion:'不触发其他条目',useProbability:'启用概率限制',groupOverride:'包含分组：优先于其他条目',matchPersonaDescription:'匹配人设描述',matchCharacterDescription:'匹配角色描述',matchCharacterPersonality:'匹配角色性格',matchCharacterDepthPrompt:'匹配角色深度指令',matchScenario:'匹配场景',matchCreatorNotes:'匹配创作者备注',addMemo:'显示条目标题/备注'};
   const advanced={...defaults,...entry?.advancedValues},unsupported=new Set(entry?.advancedUnavailable??[]),params={};
   function add(k,label,options=null,nullable=false,kind='number'){if(unsupported.has(k))return;const old=advanced[k],display=typeof old==='boolean'?(options?String(old):String(Number(old))):old??'';
     const f=field(label,display,options?'select':'input',options);if(!options){f.x.type=kind;if(kind==='number'){f.x.step=k==='probability'?'any':'1';if(k!=='order')f.x.min=k==='groupWeight'?'1':'0';if(k==='probability')f.x.max='100';if(k==='groupWeight')f.x.max='10000';}}if(entry&&!entry.editable)f.x.disabled=true;
     params[k]={f,display:String(display),options,nullable,old,kind};adv.append(f.l);}
   for(const [k,label] of Object.entries(choices))add(k,label,[['false','否'],['true','是']]);
   if(params.constant&&params.vectorized){params.constant.f.x.onchange=()=>{if(params.constant.f.x.value==='true')params.vectorized.f.x.value='false';};params.vectorized.f.x.onchange=()=>{if(params.vectorized.f.x.value==='true')params.constant.f.x.value='false';};}
   add('selectiveLogic','次级关键词组合',[[0,'AND 任一：主触发且至少一个次级'],[1,'NOT 全部：主触发且并非全部次级'],[2,'NOT 任一：主触发且无次级'],[3,'AND 全部：主触发且全部次级']]);
   add('order','注入排序');add('position','注入位置',[[0,'角色提示之前'],[1,'角色提示之后'],[2,'作者注释顶部'],[3,'作者注释底部'],[4,'指定消息深度'],[5,'对话示例之前'],[6,'对话示例之后'],[7,'命名出口']]);add('outletName','命名出口名称（模板 outlet::名称）',null,false,'text');add('depth','注入深度（消息数）');add('role','深度消息角色',[[0,'系统'],[1,'用户'],[2,'助手']]);
   add('delayUntilRecursion','递归层级（0为关闭）');add('probability','触发概率（0–100%）');add('scanDepth','关键词扫描深度（空为默认）',null,true);add('sticky','黏性保留（空为关闭）',null,true);add('cooldown','冷却（空为关闭）',null,true);add('delay','延迟至消息数（空为关闭）',null,true);
   const tri=[['','沿用全局设置'],['false','否'],['true','是']];
   add('caseSensitive','区分大小写',tri,true);add('matchWholeWords','匹配完整单词',tri,true);add('useGroupScoring','使用包含分组评分',tri,true);
   add('group','包含分组名称（逗号分隔）',null,false,'text');add('groupWeight','包含分组权重（1–10000）');
   add('automationId','自动化 ID（仅已具备的扩展可触发）',null,false,'text');
   const listField=(label,available,selected)=>{const f=field(label,'','select');f.x.multiple=true;f.x.size=Math.min(6,Math.max(2,available.length));const ids=new Set();for(const q of available){if(ids.has(q.id))continue;ids.add(q.id);f.x.add(new Option(q.label,q.id,false,selected.includes(q.id)));}for(const id of selected)if(!ids.has(id))f.x.add(new Option(id+'（原值）',id,false,true));f.x.disabled=entry&&!entry.editable;adv.append(f.l);return f.x;};
   let triggerControl=null,filterControls=null;if(!unsupported.has('triggers'))triggerControl=listField('生成类型（不选则全部）',[['normal','普通'],['continue','继续'],['impersonate','扮演用户'],['swipe','切换候选'],['regenerate','重生成'],['quiet','静默生成']].map(([id,label])=>({id,label})),advanced.triggers);
   if(!unsupported.has('characterFilter')){const old=advanced.characterFilter??{isExclude:false,names:[],tags:[]},mode=field('角色与标签过滤方式',old.isExclude?'exclude':'include','select',[['include','仅包含'],['exclude','排除']]);mode.x.disabled=entry&&!entry.editable;adv.append(mode.l);filterControls={mode:mode.x,names:listField('按角色文件标识过滤',filterOptions.roles??[],old.names),tags:listField('按账号标签过滤',filterOptions.tags??[],old.tags),old};if(filterError)adv.append(el('p','角色与标签目录暂不可读，现有选项保留：'+filterError));}
   adv.append(el('p','向量与自动化沿用原世界书字段；未安装对应扩展时不会伪造向量命中或运行脚本。'));
   if(unsupported.size)adv.append(el('p','原文件存在未支持的高级字段值，保持原样：'+[...unsupported].join('、')));
   const save=run(async()=>{const changed={comment:comment.x.value,content:content.x.value,key:decodeWorldKeywords(key.x.value,primaryKeys.mode),keysecondary:decodeWorldKeywords(sec.x.value,secondaryKeys.mode),disable:disable.x.value==='1'};
    const patch=Object.fromEntries(Object.entries(changed).filter(([k,val])=>!entry||JSON.stringify(v[k])!==JSON.stringify(val)));
    for(const [k,item] of Object.entries(params)){const val=item.f.x.value;if(val===item.display)continue;if(item.kind==='text'&&!item.options){patch[k]=['outletName','group'].includes(k)?val.trim():val;continue;}if(!item.options&&val===''&&!item.nullable)throw Error('请填写高级参数或保留原值。');patch[k]=['false','true'].includes(val)?val==='true':val===''?null:Number(val);}
    const chosen=x=>[...x.selectedOptions].map(o=>o.value),sameSelection=(a,b)=>a.length===b.length&&a.every(x=>b.includes(x));
    if(triggerControl){const values=chosen(triggerControl);if(!sameSelection(values,advanced.triggers))patch.triggers=values;}
    if(filterControls){const {mode,names,tags,old}=filterControls;const next={isExclude:mode.value==='exclude',names:chosen(names),tags:chosen(tags)};if(next.isExclude!==old.isExclude||!sameSelection(next.names,old.names)||!sameSelection(next.tags,old.tags))patch.characterFilter=!next.isExclude&&!next.names.length&&!next.tags.length?null:next;}
    if(!Object.keys(patch).length){render();return;}
    const saved=await api('world-save',{name:selection,id:entry?Number(entry.id):book.nextId,action:entry?'edit':'create',revision:book.revision,patch});
    if(!alive())return;book=saved;render();say('世界书条目已保存。');});
   const controls=row(button('取消编辑',render));if(!entry||entry.editable)controls.prepend(button('保存条目',save));else{for(const f of [comment,content,key,sec,disable])f.x.disabled=true;say('当前条目格式未知，仅展示，不改写。');}
   const entryActions=worldEntryManagement(ctx,{name:selection,book,entry,onChanged:()=>load(selection)});if(entryActions)controls.append(entryActions);
   const panel=section(entry?'条目 #'+entry.id:'新建条目',...[comment,content,key,sec,disable].map(x=>x.l),adv,controls);if(worldSide?.isConnected&&worldDetail?.isConnected){worldSide.inert=true;worldDetail.replaceChildren(panel);}else surface(host,'cw-frost-management-editor',panel);content.x.focus();
 }
 await run(load)();
}
export function showCardWorkbench(ctx,{folderTagId=''}={}){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);
 const f=field('选择 PNG 或 JSON 角色卡','');f.x.type='file';f.x.accept='.png,.json';let selected=null;
 const detail=el('div');host.replaceChildren(section('角色卡工作台',el('p','在本机预览、修改、导出副本，或明确导入为独立新角色。原文件不会被覆盖；JSON 使用默认头像。'),f.l),detail);
 f.x.onchange=run(async()=>{const file=f.x.files[0];if(!file)return;selected=null;detail.replaceChildren();setDraft(false);if(file.size===0||file.size>12*1024*1024)throw Error('空文件或超过 12 MiB。');
   const format=/\.png$/i.test(file.name)?'png':/\.json$/i.test(file.name)?'json':'';if(!format)throw Error('请选择 PNG 或 JSON。');
   const data=await read64(file),v=await api('card-preview',{format,data});if(!alive())return;selected={file,data,format,v,operationId:crypto.randomUUID(),tagMode:1,tagNames:[],rememberTags:false,folderTagId:'',tagRevision:null,tagError:null};
   if(v.editable){try{const [settings,directory]=await Promise.all([api('settings-read'),api('role-directory-read')]);if(!alive())return;const pref=settings.appearance?.tag_import_setting;selected.tagMode=[1,2,3,4].includes(pref)?pref:1;selected.tagDefault=selected.tagMode;selected.tagRevision=directory.revision;const folder=directory.tags.find(x=>x.id===folderTagId&&x.folderType!=='NONE');selected.folderTagId=folder?.id||'';const raw=(v.cardTags||[]).map(x=>x.trim()).filter(x=>x&&x.length<=255&&!/[\x00-\x1f]/.test(x)&&!['ROOT','TAVERN'].includes(x)).slice(0,50);if(folder)raw.push(folder.name);const seen=new Set();selected.tagCandidates=raw.filter(x=>{const k=x.toLowerCase();if(seen.has(k))return false;seen.add(k);return true;});selected.existingTags=new Set(directory.tags.map(x=>x.name.toLowerCase()));selected.tagNames=[...selected.tagCandidates];}catch(error){selected.tagError=error.message||'原账号标签不可读。';}}
   if(alive())render();});
 function render(editing=false){if(!selected)return;const {v,file,data,format}=selected;
  setDraft(editing);f.x.disabled=editing;const labels={name:'角色名',description:'角色描述',personality:'性格',scenario:'场景',first_mes:'开场白',mes_example:'对话示例',system_prompt:'系统提示',post_history_instructions:'历史后指令',creator_notes:'创作者备注'},fields={};
  for(const [k,label] of Object.entries(labels)){fields[k]=field(label,v.fields[k],k==='name'?'input':'textarea');fields[k].x.readOnly=!editing;}
  const changes=()=>editing?Object.fromEntries(Object.keys(fields).filter(k=>v.fields[k]!==fields[k].x.value).map(k=>[k,fields[k].x.value])):{};
  const controls=row(),tagBox=el('section');tagBox.className='cw-management-block cw-card-tag-import';const tagTitle=el('h3','导入卡片标签');tagBox.append(tagTitle);
  if(v.editable&&selected.tagError){tagBox.append(el('p','未取得原标签目录：'+selected.tagError+'。只能明确选择仅导入原卡、不改账号标签。'));const allow=field('仅导入角色卡，不修改原标签',false);allow.x.type='checkbox';allow.x.checked=!!selected.noTagsConfirmed;allow.x.onchange=()=>{selected.noTagsConfirmed=allow.x.checked;};tagBox.append(allow.l);
  }else if(v.editable){const candidates=selected.tagCandidates||[],pref=selected.tagDefault??1;
   if(pref===1&&candidates.length){
    const mode=field('标签导入方式',String(selected.tagMode),'select',[['1','导入所选'],['2','不导入'],['3','全部导入'],['4','仅已有标签']]);const tagChecks=[];mode.x.onchange=()=>{selected.tagMode=Number(mode.x.value);for(const [name,check]of tagChecks){check.checked=selected.tagMode===3||selected.tagMode===4&&selected.existingTags.has(name.toLowerCase())||selected.tagMode===1&&selected.tagNames.includes(name);check.disabled=selected.tagMode!==1;}};tagBox.append(mode.l);
    for(const [title,rows]of [['已有标签',candidates.filter(x=>selected.existingTags.has(x.toLowerCase()))],['新增标签',candidates.filter(x=>!selected.existingTags.has(x.toLowerCase()))]]){if(!rows.length)continue;tagBox.append(el('strong',title));for(const name of rows){const label=el('label'),check=el('input');check.type='checkbox';check.checked=selected.tagMode===3||selected.tagMode===4&&selected.existingTags.has(name.toLowerCase())||selected.tagMode===1&&selected.tagNames.includes(name);check.disabled=selected.tagMode!==1;tagChecks.push([name,check]);check.onchange=()=>{selected.tagNames=check.checked?[...selected.tagNames,name]:selected.tagNames.filter(x=>x!==name);};label.append(check,document.createTextNode(' '+name));tagBox.append(label);}}
    const remember=el('label'),check=el('input');check.type='checkbox';check.checked=selected.rememberTags;check.onchange=()=>{selected.rememberTags=check.checked;};remember.append(check,document.createTextNode(' 记住我的选择'));tagBox.append(remember);
   }else{const label=pref===2?'不导入':pref===3?'全部导入':pref===4?'仅已有标签':'询问';tagBox.append(el('p','当前原偏好：'+label+(candidates.length?' · '+candidates.join('、'):' · 此卡没有可导入标签。')));}
  }
  if(v.editable)controls.append(button('导入为独立新角色',run(async()=>{
   if(selected.tagError&&!selected.noTagsConfirmed)throw Error('请明确确认仅导入角色卡、不修改原标签。');const ret=await api('role-card-import',{format,data,originalSha256:v.sha256,patch:changes(),operationId:selected.operationId});if(!alive())return;if(typeof ret?.roleId!=='string')throw Error('角色导入回执没有明确的原位角色身份。');
   if(!selected.tagError&&selected.tagRevision&&((selected.tagCandidates.length&&selected.tagMode!==2)||selected.rememberTags)){
    try{await api('role-tag-save',{revision:selected.tagRevision,action:'import',targetKind:'role',targetId:ret.roleId,importMode:selected.tagMode,tagNames:selected.tagMode===1?selected.tagNames:[],remember:selected.rememberTags,folderTagId:selected.folderTagId});}
    catch(error){await ctx.refreshRoles();setDraft(false);const message='角色卡已独立导入；标签未写入（'+error.message+'）。请在该角色目录明确编辑标签。';say(message,true);detail.replaceChildren(section('角色已导入，标签待核对',el('p',message),button('查看已导入角色',()=>ctx.openRole(ret.roleId))));selected=null;f.x.disabled=false;f.x.value='';return;}
   }
   await ctx.refreshRoles();setDraft(false);say('已导入独立角色；原件未改。');await ctx.openRole(ret.roleId);
  })));if(v.editable&&!editing)controls.append(button('编辑副本',()=>render(true)));if(editing)controls.append(button('放弃修改',()=>render(false)));
  controls.append(button('导出角色卡副本',run(async()=>{const ret=await api('card-export',{format,data,changes:changes(),originalSha256:v.sha256});if(!alive())return;download(blob64(ret.data),file.name.replace(/\.(png|json)$/i,'')+'-副本.'+format,format==='png'?'image/png':'application/json');say('已导出角色卡副本，原件未改动。');render(false);})));
  detail.replaceChildren(section(v.fields.name||file.name,el('p',v.version+(v.editable?'':' · 未知格式，仅原样导出')),...Object.values(fields).map(x=>x.l),...(v.editable?[tagBox]:[]),controls));}
}

export function showCreateRole(ctx){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx),operationId=crypto.randomUUID();
 const {fields,greetings}=roleInputs(),avatar=avatarPicker(run,alive);setDraft(true);
 const save=run(async()=>{const values=readRoleInputs(fields,greetings);if(!values.name.trim())throw Error('请输入角色名称。');
   const ret=await api('role-card-create',{operationId,fields:values,...(avatar.image?{image:avatar.image}:{})});if(!alive())return;
   if(!ret.created||typeof ret.roleId!=='string')throw Error('新角色回执不可靠，请核对原列表。');setDraft(false);await ctx.refreshRoles();say('新角色卡已保存；没有修改其他角色或会话。');await ctx.openRole(ret.roleId);});
 const cancel=button('取消新建角色',()=>{setDraft(false);ctx.openRoleList();});
 const portrait=el('aside');portrait.className='cw-role-detail-side';portrait.append(avatar.node);const form=section('从零新建角色',el('p','仅明确保存时创建独立角色卡，不生成或覆盖任何聊天。'),...Object.values(fields).map(v=>v.l),greetings.l,row(button('保存新角色',save),cancel));const layout=el('div');layout.className='cw-role-detail-layout';layout.append(portrait,form);surface(host,'cw-frost-role-editor',layout);fields.name.x.focus();
}
export function showRoleVault(ctx,roles){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);let archive=null,plan=null;
 const pick=field('要导出的角色',roles[0]?.id,'select',roles.map(r=>[r.id,r.label+' · '+r.id]));
 const file=field('选择本机整角色归档','');file.x.type='file';file.x.accept='application/json,.json';const summary=el('p');
 const exportBtn=button('下载整角色归档',run(async()=>{const a=await api('vault-export',{roleId:pick.x.value});if(!alive())return;
   if(a.actor?.avatar!==pick.x.value||!a.digest)throw Error('导出回执不完整。');download(JSON.stringify(a),a.actor.avatar.replace(/\.png$/i,'')+'-角色归档.json','application/json');say('归档已交给下载管理器，未改动角色。');}));
 exportBtn.disabled=!roles.length;
 const confirm=button('确认恢复为独立新角色',run(async()=>{if(!plan?.canRestore)return;const p=plan;
    const result=await api('vault-restore',{archive,nonce:p.nonce,planSha:p.planSha});if(!alive())return;
    if(result.ok!==true||result.avatar!==p.targetAvatar||result.archiveDigest!==p.digest)throw Error('恢复回执不一致，请先核对列表。');
    confirm.disabled=true;plan=archive=null;setDraft(false);file.x.value='';summary.textContent='已创建 '+result.display+'（'+result.avatar+'），原角色未改。';await ctx.refreshRoles();say('已刷新角色列表。');}));
 confirm.disabled=true;
 file.x.onchange=run(async()=>{const f=file.x.files[0];if(!f)return;archive=plan=null;confirm.disabled=true;setDraft(false);summary.textContent='';
   if(!f.size||f.size>48*1024*1024)throw Error('归档为空或超过 48 MiB。');
   const a=JSON.parse(await f.text()),p=await api('vault-preview',{archive:a});if(!alive())return;
   if(!p.nonce||!p.planSha||!Array.isArray(p.blockers))throw Error('预览回执不完整。');
   archive=a;plan=p;confirm.disabled=!p.canRestore;summary.textContent='原角色 '+p.display+'；新身份 '+p.targetAvatar+'；聊天 '+p.counts.chat+' 份。'+[...p.blockers,...p.warnings].join('；');say('预览完成，尚未写入。');});
 const columns=el('div');columns.className='vault-columns';columns.append(section('备份现有角色',pick.l,exportBtn),section('从归档恢复',file.l,summary,confirm));surface(host,'cw-frost-role-vault',el('h2','角色归档与恢复'),columns);
}


export async function showAuxiliaryBooks(ctx,roleId,main){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);
 async function load(){const [s,w]=await Promise.all([api('role-aux',{roleId}),api('world-list')]);if(!alive())return;
  const selected=new Set(s.additional),group=el('fieldset');group.append(el('legend','勾选附加世界书'));const names=[...new Set([...w.books,...s.additional])];
  for(const name of names){const label=el('label'),input=el('input');input.type='checkbox';input.checked=selected.has(name);input.onchange=()=>{if(input.checked)selected.add(name);else selected.delete(name);setDraft(true);};label.append(input,document.createTextNode(' '+name+(w.books.includes(name)?'':'（文件已移走）')));group.append(label);}
  const save=button('保存附加绑定',run(async()=>{await api('role-aux-save',{roleId,revision:s.revision,additional:[...selected]});if(!alive())return;await load();say('附加世界书已保存，主世界书不变。');}));
  setDraft(false);host.replaceChildren(section('角色世界书绑定',el('p','主世界书：'+(main||'未绑定')),el('p','目前来源：'+(s.source==='legacy'?'旧设置；只读不会迁移':'角色独立存储')),group,row(save,button('放弃更改',run(load)))));say('附加世界书只对这个角色生效。');
 }
 await run(load)();
}

export async function showStoredCardEditor(ctx,roleId){
 const {host,api,say,alive}=ctx,{setDraft,run}=lifecycle(ctx);const seen=await api('role-card-read',{roleId});if(!alive())return;
 const raw=await api('role-card-export',{roleId,revision:seen.revision,format:'png'});if(!alive())return;
 const {fields:values,greetings}=roleInputs(seen.fields,seen.editable),avatar=seen.editable?avatarPicker(run,alive,raw.data):null;
 const cancel=button('放弃角色修改',()=>{setDraft(false);ctx.openRole(roleId);}),controls=row(cancel);
 for(const format of ['png','json'])controls.append(button('导出当前已保存 '+format.toUpperCase(),run(async()=>{const ret=await api('role-card-export',{roleId,revision:seen.revision,format});if(!alive())return;download(blob64(ret.data),roleId.replace(/\.png$/i,'')+'.'+format,format==='png'?'image/png':'application/json');say('已导出原位已保存角色；未保存的编辑不写入副本。');})));
 if(seen.editable){
   setDraft(true);controls.prepend(button('保存到原角色卡',run(async()=>{const now=readRoleInputs(values,greetings),patch=Object.fromEntries(Object.entries(now).filter(([k,v])=>JSON.stringify(v)!==JSON.stringify(seen.fields[k])));
    const r=await api('role-card-save',{roleId,revision:seen.revision,patch,...(avatar.image?{image:avatar.image}:{})});if(!alive())return;if(r.roleId!==roleId)throw Error('原角色保存回执不匹配。');setDraft(false);const changedImage=!!avatar.image;await ctx.refreshRoles();await ctx.openRole(roleId);say(changedImage?'已更新头像及明确编辑的字段；原角色及聊天身份未改变。':'已保存原角色字段，身份和其他资料未改变。');})));
 }
 const portrait=el('aside');portrait.className='cw-role-detail-side';if(avatar)portrait.append(avatar.node);else{const img=el('img');img.alt='原角色头像';img.width=128;img.height=128;img.src='data:image/png;base64,'+raw.data;portrait.append(img);}const form=section('原角色文件 '+roleId,el('p','默认保留原头像，只有显式选新图后保存才替换。聊天、群成员关联及其他卡字段不覆盖。'),...Object.values(values).map(v=>v.l),greetings.l,controls);const layout=el('div');layout.className='cw-role-detail-layout';layout.append(portrait,form);surface(host,'cw-frost-role-editor',layout);say(seen.editable?'编辑结束后请明确保存或放弃。':'未知卡格式不允许覆盖。');
}

export async function showPrimaryBook(ctx,roleId){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);
 async function load(){const s=await api('role-primary-read',{roleId});if(!alive())return;
   if(s.conflicted||!s.editable){host.replaceChildren(section('原角色主世界书',el('p',s.conflicted?'角色卡的主世界书镜像不一致，需核对原卡，不自动覆盖。':'当前卡格式只读。'),button('返回角色资料',()=>ctx.openRole(roleId))));say('未改动原角色或世界书。');return;}
   const choices=[['','不绑定主世界书'],...s.names.map(n=>[n,n])];if(s.primary&&!s.names.includes(s.primary))choices.push([s.primary,s.primary+'（原文件缺失）']);
   const select=field('主世界书',s.primary,'select',choices);select.x.onchange=()=>setDraft(select.x.value!==s.primary);
   const save=button('保存主世界书绑定',run(async()=>{await api('role-primary-save',{roleId,revision:s.revision,name:select.x.value});if(!alive())return;await load();say('主世界书绑定已保存；附加世界书和原条目未修改。');}));
   const reset=button('放弃主世界书修改',()=>{setDraft(false);ctx.openRole(roleId);});
   setDraft(false);host.replaceChildren(section('原角色主世界书',el('p','选择当前账号中已有的一份主世界书，或取消绑定。不修改其他角色和世界书文件。'),select.l,row(save,reset)));say('原绑定：'+(s.primary||'未绑定'));
 }
 await run(load)();
}
