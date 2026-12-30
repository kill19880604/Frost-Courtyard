import {mountConnectionAdmin} from './connection-admin-panel.js';
import {showWorldEditor,showPersonaEditor} from './library-panel.js';
import {frostButton,frostActions,frostSettingsFrame,element as ui} from './frost-management-presentation.js';
import {showNativeProvider,setNativePortraitMotion} from './native-material.js';
import {applyNativeAppearance,mountNativeAppearanceControls,applyNativeLanguagePreference,nativePreferenceSearchTerms} from './native-appearance.js';
// Five real account pages. No legacy DOM, UI-only dummy values, implicit network calls, or automatic saves.
const e=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const b=(label,fn)=>{const n=e('button',label);n.type='button';n.onclick=fn;return n;};
const names={connection:'连接',parameters:'参数',format:'格式',worlds:'世界书',persona:'我的设定'};
const themes={openai:'OpenAI',deepseek:'DeepSeek',claude:'Claude',gemini:'Gemini'};
const efforts=['auto','none','minimal','low','medium','high','xhigh','max','ultra'];
function field(form,key,label,v,kind='text',opt=null){
 const wrap=e('label');wrap.className='cw-native-search';wrap.append(e('span',label));let n;
 if(opt){n=e('select');for(const [id,label]of opt)n.append(new Option(label,id));}
 else{n=e(kind==='textarea'?'textarea':'input');if(kind!=='textarea')n.type=kind;if(kind==='number')n.step='any';}
 n.name=key;n.value=v??'';wrap.append(n);form.append(wrap);return n;
}
import {bindNativeTabDrag} from './settings-tab-drag.js';
export async function showNativeSettings(ctx,{initialTab='connection'}={}){
 const {host,api,say,alive,lock,openPage}=ctx;
 let state=await api('settings-read'),tab=Object.hasOwn(names,initialTab)?initialTab:'connection',dirty=false,busy=false,disposed=false,nestedLocked=false,clearDrag=()=>{};
 if(!alive())return;const nestedTab=key=>key==='worlds'||key==='persona',syncLock=()=>lock(dirty||busy||nestedLocked);const setDirty=v=>{dirty=v;syncLock();};
 const apply=()=>{if(themes[state.theme])showNativeProvider(state.theme);setNativePortraitMotion(state.portraitMotion);applyNativeAppearance(state.appearance);};
 const controls=()=>{for(const n of host.querySelectorAll('.cw-native-config-tabs>[role=tab]')){n.disabled=busy||dirty||nestedLocked;n.tabIndex=n.dataset.settingTab===tab?0:-1;}};
 async function select(key){if(busy||dirty||nestedLocked||!alive()||disposed||key===tab)return;
  if(nestedTab(tab)&&!nestedTab(key)){busy=true;syncLock();controls();try{const next=await api('settings-read');if(!alive()||disposed)return;state=next;}catch(error){if(alive())say(error.message||'不能读取最新账号设置。',true);return;}finally{busy=false;if(alive()&&!disposed){syncLock();controls();}}}
  if(!alive()||disposed)return;tab=key;render();host.querySelector('.cw-native-config-tabs>[aria-selected="true"]')?.focus();}
 function render(){
  if(!alive()||disposed)return;clearDrag();apply();const component=e('div');component.className='cw-native-settings cw-frost-management cw-frost-config';
  const nav=e('div');nav.className='cw-native-config-tabs';nav.setAttribute('role','tablist');nav.setAttribute('aria-label','对话配置');
  for(const [id,label]of Object.entries(names)){
   const button=b(label,()=>select(id));button.dataset.settingTab=id;button.id='cw-native-tab-'+id;button.setAttribute('role','tab');button.setAttribute('aria-selected',String(id===tab));button.setAttribute('aria-controls','cw-native-settings-page');
   button.onkeydown=ev=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(ev.key)||dirty||busy||nestedLocked)return;ev.preventDefault();const ids=Object.keys(names),i=ids.indexOf(id);select(ev.key==='Home'?ids[0]:ev.key==='End'?ids.at(-1):ids[(i+(ev.key==='ArrowRight'?1:ids.length-1))%ids.length]);};
   nav.append(button);
  }
  const pane=e('section');pane.id='cw-native-settings-page';pane.className='cw-settings-pane cw-management-block';pane.setAttribute('role','tabpanel');pane.setAttribute('aria-labelledby','cw-native-tab-'+tab);
  component.append(nav,pane);host.replaceChildren(component);controls();clearDrag=bindNativeTabDrag(nav,select,()=>busy||dirty||nestedLocked||!alive()||disposed);
  pane.append(e('h2',names[tab]));
  if(nestedTab(tab)){const key=tab,inner=e('div');inner.className='cw-config-embedded-management';pane.append(inner);
    const childAlive=()=>alive()&&!disposed&&tab===key&&inner.isConnected;const child={...ctx,host:inner,alive:childAlive,lock:value=>{if(!childAlive())return;nestedLocked=!!value;syncLock();controls();}};
    const mount=key==='worlds'?showWorldEditor:showPersonaEditor;void mount(child).catch(error=>{if(childAlive()){nestedLocked=false;syncLock();controls();inner.replaceChildren(e('p',error.message||'原管理资料未能读取。'));say(error.message||'原管理资料未能读取。',true);}});return;}
  const form=e('form'),v={};form.className='cw-management-form';if(tab==='connection')form.classList.add('cw-connection-fields');form.autocomplete='off';pane.append(form);
  let sampling=false,appearance=null;
  if(tab==='connection'){
   pane.insertBefore(e('p','此处选择下次对话使用的现有连接与模型。保存不会登录、试发消息或产生费用。'),form);
   v.source=field(form,'source','连接',state.source,'text',[['','选择连接'],['work','ChatGPT Work（本机受管网关）'],['custom','已配置的兼容 API'],['deepseek','DeepSeek API'],['agy','Antigravity ACP']]);
   v.modelId=field(form,'modelId','模型 ID（保持供应商的原名）',state.modelId);
   v.modelId.placeholder='如 gpt-6.2-sol';v.modelId.required=true;v.modelId.maxLength=128;
   v.effort=field(form,'effort','该模型的思考档位',state.effort,'text',efforts.map(id=>[id,id==='auto'?'自动':id]));
   pane.append(e('p','已保存的模型：'+(state.modelId||'尚未选择')+'。已选不等于已登录；连接能否生成需单独验证。'));
   const figure=e('div');figure.className='cw-native-theme-swatches';figure.setAttribute('aria-label','四个原厂模型配色');
   for(const [id,label] of Object.entries(themes)){const f=e('figure'),img=e('img');img.src='/native/portraits/'+id+'.webp';img.alt=label+' 原厂立绘';img.width=46;img.height=46;f.append(img,e('figcaption',label+(id===state.theme?' · 当前':'')));figure.append(f);}
   pane.append(figure,e('p','整页配色跟随保存的模型；预览盘不会代替你切换模型。'));
  }else if(tab==='parameters'){
   v.context=field(form,'context','上下文长度（token）',state.context,'number');v.context.required=true;v.context.min='65';v.context.max='2000000';v.context.step='1';
   v.output=field(form,'output','预留输出（token）',state.output,'number');v.output.required=true;v.output.min='1';v.output.step='1';
   sampling=state.supportsSampling;
   if(sampling){v.temperature=field(form,'temperature','温度 (0–2)',state.temperature,'number');v.topP=field(form,'topP','Top P (0–1)',state.topP,'number');v.temperature.min='0';v.temperature.max='2';v.temperature.dataset.cwRange='温度';v.temperature.dataset.cwRangeStep='.01';v.topP.min='0';v.topP.max='1';v.topP.dataset.cwRange='Top P';v.topP.dataset.cwRangeStep='.01';}
   form.append(e('p',sampling?'已填写的采样值随下一次 DeepSeek 请求发送。':'当前连接自行管理采样，本页只更改本机编排的输入／输出预算。'));
   form.append(e('h3','当前账号的对话工具'));
   v.webSearch=field(form,'webSearch','联网搜索',state.tools?.webSearch?'true':'false','text',[['false','关闭'],['true','允许受管安全搜索']]);
   const mediaModes=[['off','关闭'],['preview','快速预览'],['quality','质量优先']];
   v.imageMode=field(form,'imageMode','消息中的配图工具',state.tools?.imageMode||'off','text',mediaModes);
   v.voiceMode=field(form,'voiceMode','消息中的语音工具',state.tools?.voiceMode||'off','text',mediaModes);
   form.append(e('p','默认全关。仅向支持且已批准的模型提供对应受限工具；不会自行启动未知程序或借用真实账户。'));

  }else{
   v.systemPrompt=field(form,'systemPrompt','系统提示词',state.systemPrompt,'textarea');
   v.systemTemplate=field(form,'systemTemplate','上下文模板（空白使用默认拼接）',state.systemTemplate,'textarea');
   form.append(e('p','可用占位符：{{character}}、{{persona}}、{{system}}、{{user}}、{{char}}、{{outlet::世界书出口名称}}。不执行脚本或条件语句。旧版高级指令模板不会被改写。'));
   v.exampleSeparator=field(form,'exampleSeparator','角色示例起始标记',state.exampleSeparator,'textarea');
   v.portraitMotion=field(form,'portraitMotion','厂商立绘轻微动效',state.portraitMotion?'true':'false','text',[['false','关闭（保持静止）'],['true','启用']]);
   appearance=mountNativeAppearanceControls(form,state.appearance);
  }
  if(tab==='connection'){
    const admin=e('div');pane.append(admin);
    void mountConnectionAdmin(admin,{api,alive,say,source:state.source,lock:v=>{busy=!!v;lock(dirty||busy);controls();},onChanged:async()=>{if(!dirty&&alive())state=await api('settings-read');}}).catch(error=>{if(alive()&&admin.isConnected){admin.textContent=error.message||'不能读取本账号连接状态。';say(admin.textContent,true);}});
  }
  const status=e('p');status.setAttribute('role','status');const actions=e('div');actions.className='cw-native-actions cw-inline-actions cw-management-actions';
  const submit=e('button','保存'+names[tab]);submit.type='submit';
  const cancel=b('放弃草稿并重新读取',async()=>{if(busy)return;busy=true;lock(true);try{const next=await api('settings-read');if(!alive())return;state=next;setDirty(false);render();say('已重新读取，未保存草稿。');}catch(error){if(alive())say(error.message,true);}finally{busy=false;if(alive()){lock(dirty);controls();}}});
  actions.append(submit,cancel);form.append(actions,status);
  form.oninput=()=>{setDirty(true);controls();const admin=pane.querySelector(':scope > div:last-child');if(tab==='connection'&&admin)admin.inert=true;status.textContent='尚未保存；离开前请保存或放弃草稿。';};
  form.onsubmit=async ev=>{ev.preventDefault();if(busy||!alive())return;const patch={};
   for(const [key,n] of Object.entries(v)){if(n.type==='number'){if(n.value===''){if(n.required){say('请填写数值。',true);return;}continue;}patch[key]=Number(n.value);}else if(key==='portraitMotion'){if((n.value==='true')!==state.portraitMotion)patch[key]=n.value==='true';}else patch[key]=key==='webSearch'?n.value==='true':n.value;}
   if(tab==='format'){for(const key of ['systemPrompt','systemTemplate','exampleSeparator'])if(patch[key]===(state[key]??''))delete patch[key];}
   if(appearance){try{const changes=appearance.patch();if(Object.keys(changes).length)patch.appearance=changes;}catch(error){say(error.message,true);return;}}
   if(!Object.keys(patch).length){setDirty(false);controls();say('没有需要保存的修改。');return;}
   busy=true;lock(true);form.inert=true;controls();try{const next=await api('settings-save',{revision:state.revision,section:tab,patch});if(!alive())return;
    state=next;busy=false;setDirty(false);render();say('已保存'+names[tab]+'；下次打开仍使用此版本。');
   }catch(error){if(alive()){status.textContent=error.message||'未保存，草稿仍在。';say(status.textContent,true);}}finally{busy=false;if(alive()){form.inert=false;lock(dirty);controls();}}};
 }
 render();return ()=>{disposed=true;clearDrag();applyNativeAppearance(state.appearance);};
}


// Original preference page's five-section sidebar + search. The native CAS
// owner writes only the existing supported reading/portrait fields; the
// other sections lead to their actual account-native panels rather than
// rendering pretend ST-only persisted controls.
const preferenceSections=[
 ['reading','阅读与布局','字体、阅读宽度、玻璃模糊与消息显示。'],
 ['chat','聊天与回复','发送、流式显示与聊天记录的处理方式。'],
 ['roles','角色与导入','角色卡、头像与导入偏好。'],
 ['sounds','声音与通知','通知的位置与消息提示音。'],
 ['maintenance','高级与维护','不常用的实验选项按需展开。'],
];
export async function showNativePreferences(ctx,{initial='reading'}={}){
 const {host,api,say,alive,lock,openPage}=ctx;
 let state=await api('settings-read'),tab=preferenceSections.some(x=>x[0]===initial)?initial:'reading',dirty=false,busy=false,disposed=false,query='',clearPreferenceDrag=()=>{};
 if(!alive())return;
 const go=(page,section)=>{if(!dirty&&!busy&&alive())openPage(page,section?{section}:undefined);};
 function sync(){lock(dirty||busy);for(const b of host.querySelectorAll('[data-preference-nav], [data-pref-language]'))b.disabled=dirty||busy;}
 function render(){
  if(disposed||!alive())return;clearPreferenceDrag();applyNativeAppearance(state.appearance);applyNativeLanguagePreference(state.uiLanguage);
  const search=ui('input');search.type='search';search.placeholder='搜索设置';search.setAttribute('aria-label','搜索设置');search.value=query;
  const filterNote=ui('div','','cw-management-note cw-pref-search-results'),nav=ui('div'),pane=ui('section','','cw-settings-pane');pane.id='cw-native-preferences-pane';pane.setAttribute('role','tabpanel');
  nav.setAttribute('role','tablist');nav.setAttribute('aria-label','偏好设置分类');nav.setAttribute('aria-orientation','horizontal');
  const head=frostButton('账户',()=>go('persona'),{icon:'user-round'});const localeLabel=ui('label','语言','cw-preference-locale'),locale=ui('select');locale.setAttribute('aria-label','语言');locale.dataset.prefLanguage='true';localeLabel.title='原版兼容语言偏好；霜庭自有中文文字保持原样。';for(const {id,label} of state.uiLanguages||[])locale.append(new Option(label,id));locale.value=state.uiLanguage??'';localeLabel.append(locale);const controls=[head,search,localeLabel,filterNote];
  locale.onchange=async()=>{if(busy||dirty||!alive())return;busy=true;sync();try{state=await api('settings-save',{revision:state.revision,section:'format',patch:{uiLanguage:locale.value}});if(alive()){applyNativeLanguagePreference(state.uiLanguage);render();say('已保存原版语言偏好。');}}catch(error){if(alive()){locale.value=state.uiLanguage??'';say(error.message,true);}}finally{busy=false;sync();}};
  for(const [key,label,description] of preferenceSections){
   const b=frostButton(label,()=>select(key));b.dataset.preferenceNav=key;b.dataset.settingTab=key;b.classList.add('cw-subtab');b.id='cw-native-pref-'+key;b.setAttribute('role','tab');b.setAttribute('aria-controls',pane.id);b.setAttribute('aria-selected',String(tab===key));b.tabIndex=tab===key?0:-1;b.title=description;
   b.onkeydown=ev=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(ev.key)||dirty||busy)return;ev.preventDefault();const i=preferenceSections.findIndex(x=>x[0]===key);select(ev.key==='Home'?preferenceSections[0][0]:ev.key==='End'?preferenceSections.at(-1)[0]:preferenceSections[(i+(['ArrowDown','ArrowRight'].includes(ev.key)?1:preferenceSections.length-1))%preferenceSections.length][0]);};nav.append(b);
  }
  const root=frostSettingsFrame({title:'设置',nav,pane,head:controls});root.classList.add('cw-frost-preferences');host.replaceChildren(root);clearPreferenceDrag=bindNativeTabDrag(nav,select,()=>dirty||busy||disposed||!alive());
  const selected=preferenceSections.find(x=>x[0]===tab);pane.setAttribute('aria-labelledby','cw-native-pref-'+tab);pane.append(ui('h3',selected[1]),ui('p',selected[2],'cw-management-note'));
  function filter(){query=search.value.trim();const n=query.toLocaleLowerCase(),found=preferenceSections.filter(row=>!n||[...row.slice(1),...nativePreferenceSearchTerms(row[0]==='maintenance'?'advanced':row[0])].join(' ').toLocaleLowerCase().includes(n));for(const b of nav.children)b.toggleAttribute('data-search-match',!!n&&found.some(x=>x[0]===b.dataset.preferenceNav));filterNote.replaceChildren();filterNote.hidden=!n;if(n){filterNote.append(ui('span','找到 '+found.length+' 个相关分类。'));for(const [key,label]of found)filterNote.append(frostButton(label,()=>select(key)));}}
  search.oninput=filter;filter();sync();
  const form=ui('form','','cw-management-form cw-preference-form');const status=ui('p','','cw-management-note');status.setAttribute('role','status');
  let appearance=null,portrait=null;const details=(title,...nodes)=>{const d=ui('details','','cw-setting-fold cw-settings-fold');d.append(ui('summary',title),...nodes);return d;};
  appearance=mountNativeAppearanceControls(form,state.appearance,{group:tab==='maintenance'?'advanced':tab});
  if(tab==='chat')form.append(details('对话配置',frostActions(frostButton('对话参数',()=>go('settings','parameters'),{icon:'settings'}),frostButton('连接与模型',()=>go('settings','connection'),{icon:'settings'}))));
  if(tab==='roles')form.append(details('角色卡与导入',ui('p','独立霜庭沿用原位角色卡、原图及标签，不在查看过程自动重写头像或卡片。','cw-management-note'),frostActions(frostButton('角色',()=>go('roles'),{icon:'user-round'}),frostButton('导入角色卡',()=>go('cards'),{icon:'upload'}),frostButton('我的设定',()=>go('persona'),{icon:'user-round'}),frostButton('世界书',()=>go('worlds'),{icon:'book-open'}))));
  if(tab==='sounds')form.append(details('语音工作台',frostActions(frostButton('语音工作台',()=>go('tools')))));
  if(tab==='maintenance'){
    const effects=form.querySelector('details');const label=ui('label','','checkbox_label cw-native-appearance-toggle'),check=ui('input');check.type='checkbox';check.checked=state.portraitMotion===true;check.setAttribute('aria-label','厂商立绘轻微动效');label.append(check,ui('span','厂商立绘轻微动效'));effects?.append(label);portrait=check;
    form.append(details('维护与实验选项',frostActions(frostButton('任务与运行',()=>go('tasks'),{icon:'clock-rotate-left'}),frostButton('空间清理',()=>go('space'),{icon:'trash'}))),
      details('自动补全与脚本',ui('p','旧酒馆 STscript 专属脚本不在独立霜庭中自动加载。原设置保留；原生受管工具使用实际对话配置。','cw-management-note'),frostActions(frostButton('对话格式',()=>go('settings','format')))),
      details('自定义样式',ui('p','原阅读宽度、模糊、字号与阴影在阅读与布局中直接应用。旧酒馆自定义脚本样式仍保留原字段。','cw-management-note'),frostActions(frostButton('阅读与布局',()=>select('reading')))));
  }
  const submit=ui('button','保存设置','cw-button cw-primary');submit.type='submit';const reset=frostButton('放弃草稿并重新读取',async()=>{if(busy)return;busy=true;sync();try{state=await api('settings-read');if(!alive())return;dirty=false;render();say('已重新读取，未保存草稿。');}catch(error){say(error.message,true);}finally{busy=false;sync();}});
  form.append(frostActions(submit,reset),status);pane.append(form);
  form.oninput=()=>{dirty=true;status.textContent='尚未保存';sync();if(portrait)setNativePortraitMotion(portrait.checked);};
  form.onsubmit=async event=>{event.preventDefault();if(busy||!alive())return;const patch={};try{if(appearance){const a=appearance.patch();if(Object.keys(a).length)patch.appearance=a;}if(portrait&&portrait.checked!==state.portraitMotion)patch.portraitMotion=portrait.checked;}catch(error){say(error.message,true);return;}
   if(!Object.keys(patch).length){dirty=false;sync();say('没有需要保存的修改。');return;}
   busy=true;form.inert=true;sync();try{const next=await api('settings-save',{revision:state.revision,section:'format',patch});if(!alive())return;state=next;dirty=false;render();say('已保存原位偏好设置。');}catch(error){say(error.message,true);status.textContent=error.message;}finally{busy=false;form.inert=false;sync();}};
 }
 function select(key){if(dirty||busy||disposed||!alive())return;tab=key;render();host.querySelector('[data-preference-nav="'+key+'"]')?.focus();}
 render();say('');return ()=>{disposed=true;clearPreferenceDrag();applyNativeAppearance(state.appearance);setNativePortraitMotion(state.portraitMotion);};
}


// Original extension groups from workspace.js::organizeExtensions. Native
// operations remain on their reviewed owner endpoints; this is a real
// navigation/control hub, not a third-party ST plugin loader.
const extensionGroups=[
 ['picture','绘图与图片','本机生图、图片描述和图像识别。',[['绘图工作台','tools'],['原素材与配图记录','media'],['对话中的配图与模型参数','settings','parameters']]],
 ['voice','语音与角色','语音输入输出与角色表情。',[['语音工作台','tools'],['角色人设','persona'],['对话中的语音工具','settings','parameters']]],
 ['memory','记忆与文本','摘要、检索、翻译和文本处理。',[['记忆中心与本机资料','memory'],['世界书','worlds'],['对话格式','settings','format']]],
 ['resource','资源与快捷操作','资源下载与聊天快捷回复。',[['模型、模块与任务','tasks'],['会话预设','presets'],['空间清理','space']]],
 ['other','其他扩展','原酒馆第三方脚本扩展与霜庭自有模块不是同一运行环境。',[]],
];
export function showNativeExtensions(ctx,{initial='picture'}={}){
 const {host,alive,openPage}=ctx;let tab=extensionGroups.some(x=>x[0]===initial)?initial:'picture',closed=false,clearExtensionDrag=()=>{};
 function render(focus=false){if(closed||!alive())return;clearExtensionDrag();const nav=ui('div'),pane=ui('section','','cw-settings-pane');nav.setAttribute('role','tablist');nav.setAttribute('aria-label','扩展分类');nav.setAttribute('aria-orientation','vertical');pane.id='cw-native-extensions-pane';pane.setAttribute('role','tabpanel');
  for(const [key,label]of extensionGroups){const b=frostButton(label,()=>{tab=key;render(true);});b.dataset.extTab=key;b.dataset.settingTab=key;b.classList.add('cw-subtab');b.id='cw-native-ext-'+key;b.setAttribute('aria-controls',pane.id);b.setAttribute('role','tab');b.setAttribute('aria-selected',String(tab===key));b.tabIndex=tab===key?0:-1;b.onkeydown=ev=>{if(!['ArrowUp','ArrowDown','Home','End'].includes(ev.key))return;ev.preventDefault();const i=extensionGroups.findIndex(x=>x[0]===key);tab=extensionGroups[ev.key==='Home'?0:ev.key==='End'?extensionGroups.length-1:(i+(ev.key==='ArrowDown'?1:extensionGroups.length-1))%extensionGroups.length][0];render(true);};nav.append(b);}
  const selected=extensionGroups.find(x=>x[0]===tab);pane.setAttribute('aria-labelledby','cw-native-ext-'+tab);pane.append(ui('h3',selected[1]),ui('p',selected[2],'cw-management-note'));
  if(tab==='other'){pane.append(ui('p','旧酒馆专属的 Live2D、VRM、翻译、正则、向量库等第三方脚本扩展，需要各自的酒馆运行环境。当前独立霜庭不会载入或安装这些脚本；已有 Frost 专属绘图、语音、世界书、记忆、会话与任务入口在其他分类。','cw-management-note'));}
  for(const [label,page,section]of selected[3]){const row=ui('section','','cw-management-block');row.append(ui('h3',label),frostButton('打开'+label,()=>openPage(page,section?{section}:undefined),{icon:'settings'}));pane.append(row);}
  const root=frostSettingsFrame({title:'扩展',nav,pane});root.classList.add('cw-frost-extensions');host.replaceChildren(root);clearExtensionDrag=bindNativeTabDrag(nav,key=>{tab=key;render(true);},()=>closed||!alive()||matchMedia('(min-width:821px)').matches);if(focus)host.querySelector('[data-ext-tab="'+tab+'"]')?.focus();}
 render();return ()=>{closed=true;clearExtensionDrag();};
}
