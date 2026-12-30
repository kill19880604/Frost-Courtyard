// Use existing SillyTavern power_user reading keys, not a second preference
// store. Pure read/merge is used by the native CAS route and the same bounded
// browser values drive the original native glass/reading tokens.
const ranges=Object.freeze({
 chat_width:Object.freeze({label:'消息阅读宽度',min:25,max:100,step:1,default:50,unit:'从窄到宽'}),
 font_scale:Object.freeze({label:'阅读字号',min:.5,max:1.5,step:.01,default:1,unit:'倍'}),
 blur_strength:Object.freeze({label:'玻璃模糊强度',min:0,max:30,step:1,default:10,unit:'级'}),
 shadow_width:Object.freeze({label:'界面阴影强度',min:0,max:5,step:1,default:2,unit:'级'}),
 chat_truncation:Object.freeze({label:'要加载 # 条消息',min:0,max:1000,step:5,default:100,unit:'0 为全部'}),
 streaming_fps:Object.freeze({label:'流式传输帧速率',min:5,max:100,step:5,default:30,unit:'FPS'}),
});
const toggles=Object.freeze({
 fast_ui_mode:Object.freeze({label:'快速界面（关闭玻璃模糊与实时光学效果）',default:false}),
 reduced_motion:Object.freeze({label:'减少动态效果',default:false}),
 timer_enabled:Object.freeze({label:'显示生成计时',default:true}),
 timestamps_enabled:Object.freeze({label:'显示消息时间',default:true}),
 timestamp_model_icon:Object.freeze({label:'时间旁显示模型图标',default:false}),
 mesIDDisplay_enabled:Object.freeze({label:'显示消息编号',default:false}),
 hideChatAvatars_enabled:Object.freeze({label:'隐藏聊天头像',default:false}),
 message_token_count_enabled:Object.freeze({label:'显示消息 Token 数（仅实际保存的计数）',default:false}),
 expand_message_actions:Object.freeze({label:'展开消息操作按钮',default:false}),
 show_swipe_num_all_messages:Object.freeze({label:'所有消息显示候选版本编号',default:false}),
 click_to_edit:Object.freeze({label:'点击消息正文进行编辑',default:false}),
 auto_scroll_chat_to_bottom:Object.freeze({label:'新消息自动滚动到底部',default:true}),
 play_message_sound:Object.freeze({label:'播放新消息提示音',default:false}),
 play_sound_unfocused:Object.freeze({label:'仅当窗口未聚焦时播放提示音',default:true}),
 continue_on_send:Object.freeze({label:'按发送键以续写',default:false}),
 quick_continue:Object.freeze({label:'快速“续写”按钮',default:false}),
 fuzzy_search:Object.freeze({label:'高级角色搜索',default:false}),
 prefer_character_prompt:Object.freeze({label:'角色卡提示词优先',default:true}),
 prefer_character_jailbreak:Object.freeze({label:'首选角色卡指令',default:true}),
 never_resize_avatars:Object.freeze({label:'永不调整头像大小',default:false}),
 show_card_avatar_urls:Object.freeze({label:'显示头像文件名',default:false}),
 spoiler_free_mode:Object.freeze({label:'无剧透模式',default:false}),
 noShadowsmode:Object.freeze({label:'禁用文本阴影',default:false}),
 compact_input_area:Object.freeze({label:'紧凑输入区域（移动端）',default:true}),
});
// Exact old ST power-user enums: avatar_styles/chat_styles, MEDIA_DISPLAY.
// Unknown old values are displayed as defaults but preserved unless the
// user explicitly changes this individual field through the account CAS.
const choices=Object.freeze({
 avatar_style:Object.freeze({label:'头像样式',default:0,options:[[0,'圆形'],[2,'方形'],[3,'圆角'],[1,'长方形']]}),
 chat_display:Object.freeze({label:'聊天风格',default:0,options:[[0,'扁平'],[1,'气泡'],[2,'文档']]}),
 media_display:Object.freeze({label:'媒体样式',default:'list',options:[['list','列表'],['gallery','画廊']]}),
 send_on_enter:Object.freeze({label:'按 Enter 发送消息',default:0,options:[[-1,'关闭'],[0,'自动（PC）'],[1,'启用']]}),
 aux_field:Object.freeze({label:'角色列表子标题',default:'character_version',options:[['character_version','角色版本'],['creator','创建者']]}),
 tag_import_setting:Object.freeze({label:'导入卡片标签',default:1,options:[[1,'询问'],[2,'不导入'],[3,'全部'],[4,'仅已有标签']]}),
});
const fields=Object.freeze({...ranges,...toggles,...choices});
const groups=Object.freeze({
 reading:new Set(['chat_width','font_scale','blur_strength','shadow_width','avatar_style','chat_display','media_display','timer_enabled','timestamps_enabled','timestamp_model_icon','mesIDDisplay_enabled','hideChatAvatars_enabled','message_token_count_enabled','expand_message_actions','show_swipe_num_all_messages','click_to_edit']),
 chat:new Set(['chat_truncation','streaming_fps','send_on_enter','continue_on_send','quick_continue','auto_scroll_chat_to_bottom']),
 roles:new Set(['aux_field','tag_import_setting','fuzzy_search','prefer_character_prompt','prefer_character_jailbreak','never_resize_avatars','show_card_avatar_urls','spoiler_free_mode']),
 sounds:new Set(['play_message_sound','play_sound_unfocused']),
 advanced:new Set(['fast_ui_mode','reduced_motion','noShadowsmode','compact_input_area'])
});
export function nativePreferenceSearchTerms(group){return [...(groups[group]??[])].map(k=>fields[k]?.label).filter(Boolean);}
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
function valid(key,value){
 if(Object.hasOwn(toggles,key))return typeof value==='boolean';
 if(Object.hasOwn(choices,key))return choices[key].options.some(([id])=>value===id);
 const r=ranges[key];if(!r||typeof value!=='number'||!Number.isFinite(value)||value<r.min||value>r.max)return false;
 const count=(value-r.min)/r.step;return Math.abs(count-Math.round(count))<1e-7;
}
function normalize(input){const out={};for(const [key,row] of Object.entries(fields))out[key]=valid(key,input?.[key])?input[key]:row.default;return out;}
export function readNativeAppearance(settings){return normalize(settings?.power_user);}
export function mergeNativeAppearance(settings,patch){
 const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-settings'});};
 if(!object(settings)||!object(patch)||!Object.keys(patch).length||Object.entries(patch).some(([k,v])=>!Object.hasOwn(fields,k)||!valid(k,v)))fail(400,'阅读与布局设置超出旧版控件范围，未写入。');
 if(Object.hasOwn(settings,'power_user')&&!object(settings.power_user))fail(422,'已有阅读与布局资料结构不能安全合并，原件未改。');
 settings.power_user??={};for(const [k,v] of Object.entries(patch))settings.power_user[k]=v;
}
export function applyNativeAppearance(value,doc=globalThis.document){
 if(!doc?.body)return;const a=normalize(value),root=doc.documentElement,body=doc.body;
 root.style.setProperty('--sheldWidth',a.chat_width+'vw');root.style.setProperty('--fontScale',String(a.font_scale));root.style.setProperty('--blurStrength',String(a.blur_strength));root.style.setProperty('--shadowWidth',String(a.shadow_width));
 body.classList.toggle('cw-native-reading-custom',a.chat_width!==50);body.classList.toggle('cw-native-font-custom',a.font_scale!==1);
 body.classList.toggle('cw-native-blur-custom',a.blur_strength!==10);body.classList.toggle('cw-native-shadow-custom',a.shadow_width!==2);
 // Existing original optical, nav and portrait engines already honor these
 // classes, and OS reduce-motion/forced-color rules remain a higher priority.
 body.classList.toggle('no-blur',a.fast_ui_mode);body.classList.toggle('reduced-motion',a.reduced_motion);body.classList.toggle('noShadows',a.noShadowsmode);body.classList.toggle('cw-native-compact-input',a.compact_input_area);
 // Same original ST body classes; current native surfaces also consume these.
 body.classList.toggle('big-avatars',a.avatar_style===1);body.classList.toggle('square-avatars',a.avatar_style===2);body.classList.toggle('rounded-avatars',a.avatar_style===3);
 body.classList.toggle('bubblechat',a.chat_display===1);body.classList.toggle('documentstyle',a.chat_display===2);body.dataset.cwMediaDisplay=a.media_display;
 for(const [key,name]of Object.entries({timer_enabled:'cwMessageTimer',timestamps_enabled:'cwMessageTimestamps',timestamp_model_icon:'cwTimestampModelIcon',mesIDDisplay_enabled:'cwMessageIds',hideChatAvatars_enabled:'cwHideChatAvatars',message_token_count_enabled:'cwMessageTokenCount',expand_message_actions:'cwExpandMessageActions',show_swipe_num_all_messages:'cwShowAllSwipes',click_to_edit:'cwClickEdit',send_on_enter:'cwSendOnEnter',auto_scroll_chat_to_bottom:'cwAutoScrollChat',play_message_sound:'cwPlayMessageSound',play_sound_unfocused:'cwPlaySoundUnfocused',chat_truncation:'cwChatTruncation',streaming_fps:'cwStreamingFps',quick_continue:'cwQuickContinue',continue_on_send:'cwContinueOnSend',aux_field:'cwRoleSubtitle',show_card_avatar_urls:'cwShowAvatarFilename',spoiler_free_mode:'cwSpoilerFree',fuzzy_search:'cwFuzzyRoleSearch',never_resize_avatars:'cwNeverResizeAvatars',tag_import_setting:'cwTagImportSetting'}))body.dataset[name]=String(a[key]);
}
export function applyNativeLanguagePreference(value,doc=globalThis.document){if(!doc?.documentElement)return;const language=typeof value==='string'&&/^[a-z]{2}(?:-[a-z]{2})?$/.test(value)?value:'';doc.documentElement.dataset.cwUiLanguage=language;doc.documentElement.lang=language||'zh-CN';}
function e(tag,text){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;}
export function mountNativeAppearanceControls(form,values,{group='all'}={}){
 const initial=normalize(values),inputs=new Map(),sliders=new Map(),section=e('fieldset'),include=key=>group==='all'||groups[group]?.has(key);section.className='cw-native-appearance';section.dataset.appearanceGroup=group;
 const legend=e('legend',group==='chat'?'聊天/消息处理':group==='roles'?'角色处理':group==='sounds'?'声音与通知':group==='advanced'?'界面交互与效果':'阅读与布局');if(group==='all'||group==='chat'||group==='roles')section.append(legend);
 const choiceBlock=e('div'),rangeBlock=e('div'),toggleBlock=e('div');choiceBlock.className='cw-native-appearance-choices';rangeBlock.className='cw-native-appearance-ranges';toggleBlock.className='cw-native-appearance-toggles';
 if(group==='reading')choiceBlock.setAttribute('name','AvatarAndChatDisplay');if(group==='chat')section.setAttribute('name','ChatMessageHandlingToggles');if(group==='roles')section.setAttribute('name','CharacterHandlingToggles');
 const visibleLabels={font_scale:'字体比例',blur_strength:'模糊强度',shadow_width:'文本阴影宽度',send_on_enter:'按 Enter 发送',play_message_sound:'消息声音',play_sound_unfocused:'仅背景声音',fast_ui_mode:'禁用模糊效果'};
 for(const [key,r] of Object.entries(choices)){if(!include(key))continue;
  const label=e('label');label.className='cw-native-search cw-native-appearance-choice';label.append(e('span',visibleLabels[key]||r.label));const n=e('select');n.id=key;n.name=key;n.setAttribute('aria-label',r.label);for(const [id,text]of r.options)n.add(new Option(text,String(id)));n.value=String(initial[key]);inputs.set(key,n);label.append(n);choiceBlock.append(label);
 }
 for(const [key,r] of Object.entries(ranges)){if(!include(key))continue;
  const label=e('div');label.className='range-block cw-native-range-block';const title=e('div',visibleLabels[key]||r.label);title.className='range-block-title';label.append(title);const n=e('input');n.type='number';n.name=key;n.id=key+'_counter';n.setAttribute('aria-label',r.label);n.required=true;n.min=String(r.min);n.max=String(r.max);n.step=String(r.step);n.value=String(initial[key]);n.className='neo-range-input';inputs.set(key,n);const range=e('input');range.type='range';range.id=key;range.className='neo-range-slider';range.min=n.min;range.max=n.max;range.step=n.step;range.value=n.value;range.setAttribute('aria-label',r.label+'滑条');const paint=()=>range.style.setProperty('--cw-range-progress',((Number(range.value)-r.min)/(r.max-r.min)*100)+'%');paint();range.addEventListener('input',()=>{n.value=range.value;paint();});n.addEventListener('input',()=>{if(valid(key,n.valueAsNumber)){range.value=n.value;paint();}});sliders.set(key,range);const pair=e('div');pair.className='cw-appearance-range-pair';pair.append(range,n);label.append(pair);if(key==='chat_truncation')label.append(e('small','（“0”为全部）'));rangeBlock.append(label);
 }
 for(const [key,r] of Object.entries(toggles)){if(!include(key))continue;const label=e('label');label.className='checkbox_label cw-native-appearance-toggle';const n=e('input');n.type='checkbox';n.name=key;n.id=key;n.setAttribute('aria-label',r.label);n.checked=initial[key];inputs.set(key,n);label.append(n,e('span',visibleLabels[key]||r.label));toggleBlock.append(label);}
 if(group==='chat'){if(rangeBlock.children.length)section.append(rangeBlock);if(choiceBlock.children.length)section.append(choiceBlock);}else{if(choiceBlock.children.length)section.append(choiceBlock);if(rangeBlock.children.length)section.append(rangeBlock);}
 if(toggleBlock.children.length){if(group==='reading'){const fold=e('details');fold.className='cw-setting-fold cw-settings-fold';fold.append(e('summary','消息标记与编辑'),toggleBlock);section.append(fold);}else if(group==='advanced'){const fold=e('details');fold.className='cw-setting-fold cw-settings-fold';fold.append(e('summary','界面交互与效果'),toggleBlock);section.append(fold);}else section.append(toggleBlock);}
 const line=e('p');line.className='cw-native-appearance-note';line.setAttribute('role','status');if(group==='all')section.append(line);
 const sample=e('article');sample.className='cw-native-message cw-native-appearance-example';sample.dataset.readExample='true';sample.append(e('strong','阅读预览 · 示例（不是真实聊天）'),e('p','清晰的文字、适合当前窗口的阅读宽度，以及不过度妨碍内容的界面光影。'));if(group==='all')section.append(sample);form.append(section);
 function get(){const next={...initial};for(const [key,n]of inputs){const val=n.type==='checkbox'?n.checked:Object.hasOwn(choices,key)?(typeof choices[key].default==='number'?Number(n.value):n.value):n.valueAsNumber;if(!valid(key,val))throw Error('请完整填写阅读与布局控件中的有效数值。');next[key]=val;}return next;}
 function preview(){let next;try{next=get();}catch{return;}applyNativeAppearance(next);for(const k of ['blur_strength']){if(inputs.has(k))inputs.get(k).disabled=next.fast_ui_mode;if(sliders.has(k))sliders.get(k).disabled=next.fast_ui_mode;}line.textContent=next.fast_ui_mode?'快速界面已预览：保留模糊档位，暂不使用实时光学效果。':next.reduced_motion?'已预览减少动态效果；系统减少动态效果仍优先。':'已预览实际阅读、配色玻璃与阴影。';}
 section.addEventListener('input',preview);section.addEventListener('change',preview);
 // Do not apply a different state while mounting; the caller already applied
 // the acknowledged account values. Disable blur control only while fast mode.
 preview();
 return Object.freeze({patch(){const next=get(),delta={};for(const [k,v]of Object.entries(next))if(v!==initial[k])delta[k]=v;return delta;},restore(){applyNativeAppearance(initial);}});
}

