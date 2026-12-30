import {mountConnectionAdmin} from './connection-admin-panel.js';
import {showNativeProvider,setNativePortraitMotion} from './native-material.js';
import {applyNativeAppearance,mountNativeAppearanceControls} from './native-appearance.js';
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
export async function showNativeSettings(ctx){
 const {host,api,say,alive,lock,openPage}=ctx;
 let state=await api('settings-read'),tab='connection',dirty=false,busy=false,disposed=false,clearDrag=()=>{};
 if(!alive())return;const setDirty=v=>{dirty=v;lock(dirty||busy);};
 const apply=()=>{if(themes[state.theme])showNativeProvider(state.theme);setNativePortraitMotion(state.portraitMotion);applyNativeAppearance(state.appearance);};
 const controls=()=>{for(const n of host.querySelectorAll('[role=tab]')){n.disabled=busy||dirty;n.tabIndex=n.dataset.settingTab===tab?0:-1;}};
 async function select(key){if(busy||dirty||!alive())return;tab=key;render();host.querySelector('[aria-selected="true"]')?.focus();}
 function render(){
  if(!alive()||disposed)return;clearDrag();apply();const component=e('div');component.className='cw-native-settings';
  const nav=e('div');nav.className='cw-native-config-tabs';nav.setAttribute('role','tablist');nav.setAttribute('aria-label','对话配置');
  for(const [id,label]of Object.entries(names)){
   const button=b(label,()=>select(id));button.dataset.settingTab=id;button.id='cw-native-tab-'+id;button.setAttribute('role','tab');button.setAttribute('aria-selected',String(id===tab));button.setAttribute('aria-controls','cw-native-settings-page');
   button.onkeydown=ev=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(ev.key)||dirty||busy)return;ev.preventDefault();const ids=Object.keys(names),i=ids.indexOf(id);select(ev.key==='Home'?ids[0]:ev.key==='End'?ids.at(-1):ids[(i+(ev.key==='ArrowRight'?1:ids.length-1))%ids.length]);};
   nav.append(button);
  }
  const pane=e('section');pane.id='cw-native-settings-page';pane.className='cw-native-card';pane.setAttribute('role','tabpanel');pane.setAttribute('aria-labelledby','cw-native-tab-'+tab);
  component.append(nav,pane);host.replaceChildren(component);controls();clearDrag=bindNativeTabDrag(nav,select,()=>busy||dirty||!alive()||disposed);
  pane.append(e('h2',names[tab]));
  if(tab==='worlds'||tab==='persona'){pane.append(e('p',tab==='worlds'?'搜索、编辑世界书，管理角色绑定。':'查看与编辑本账号已有的人设和身份。'),b('打开'+names[tab],()=>openPage(tab)));return;}
  const form=e('form'),v={};form.autocomplete='off';pane.append(form);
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
  const status=e('p');status.setAttribute('role','status');const actions=e('div');actions.className='cw-native-actions';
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
