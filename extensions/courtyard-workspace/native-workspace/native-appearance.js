// Use existing SillyTavern power_user reading keys, not a second preference
// store. Pure read/merge is used by the native CAS route and the same bounded
// browser values drive the original native glass/reading tokens.
const ranges=Object.freeze({
 chat_width:Object.freeze({label:'消息阅读宽度',min:25,max:100,step:1,default:50,unit:'从窄到宽'}),
 font_scale:Object.freeze({label:'阅读字号',min:.5,max:1.5,step:.01,default:1,unit:'倍'}),
 blur_strength:Object.freeze({label:'玻璃模糊强度',min:0,max:30,step:1,default:10,unit:'级'}),
 shadow_width:Object.freeze({label:'界面阴影强度',min:0,max:5,step:1,default:2,unit:'级'}),
});
const toggles=Object.freeze({
 fast_ui_mode:Object.freeze({label:'快速界面（关闭玻璃模糊与实时光学效果）',default:false}),
 reduced_motion:Object.freeze({label:'减少动态效果',default:false}),
});
const fields=Object.freeze({...ranges,...toggles});
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
function valid(key,value){
 if(Object.hasOwn(toggles,key))return typeof value==='boolean';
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
 body.classList.toggle('no-blur',a.fast_ui_mode);body.classList.toggle('reduced-motion',a.reduced_motion);
}
function e(tag,text){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;}
export function mountNativeAppearanceControls(form,values){
 const initial=normalize(values),inputs=new Map(),section=e('fieldset');section.className='cw-native-appearance';
 section.append(e('legend','阅读与布局'),e('p','沿用旧版阅读设置。下列变化立即预览；保存后恢复使用，放弃草稿则还原。无需修改角色、聊天或模型。'));
 for(const [key,r] of Object.entries(ranges)){
  const label=e('label');label.className='cw-native-search';label.append(e('span',r.label));const n=e('input');n.type='number';n.name=key;n.setAttribute('aria-label',r.label);n.required=true;n.min=String(r.min);n.max=String(r.max);n.step=String(r.step);n.value=String(initial[key]);n.dataset.cwRange=r.label;n.dataset.cwRangeStep=String(r.step);inputs.set(key,n);label.append(n,e('small',r.min+' – '+r.max+'（'+r.unit+'）'));section.append(label);
 }
 for(const [key,r] of Object.entries(toggles)){const label=e('label');label.className='cw-native-appearance-toggle';const n=e('input');n.type='checkbox';n.name=key;n.setAttribute('aria-label',r.label);n.checked=initial[key];inputs.set(key,n);label.append(n,e('span',r.label));section.append(label);}
 const line=e('p');line.className='cw-native-appearance-note';section.append(line);
 const sample=e('article');sample.className='cw-native-message cw-native-appearance-example';sample.dataset.readExample='true';sample.append(e('strong','阅读预览 · 示例（不是真实聊天）'),e('p','清晰的文字、适合当前窗口的阅读宽度，以及不过度妨碍内容的界面光影。'));section.append(sample);form.append(section);
 function get(){const next={};for(const [key,n]of inputs){const val=n.type==='checkbox'?n.checked:n.valueAsNumber;if(!valid(key,val))throw Error('请完整填写阅读与布局控件中的有效数值。');next[key]=val;}return next;}
 function preview(){let next;try{next=get();}catch{return;}applyNativeAppearance(next);for(const k of ['blur_strength'])inputs.get(k).disabled=next.fast_ui_mode;line.textContent=next.fast_ui_mode?'快速界面已预览：保留模糊档位，暂不使用实时光学效果。':next.reduced_motion?'已预览减少动态效果；系统减少动态效果仍优先。':'已预览实际阅读、配色玻璃与阴影。';}
 section.addEventListener('input',preview);section.addEventListener('change',preview);
 // Do not apply a different state while mounting; the caller already applied
 // the acknowledged account values. Disable blur control only while fast mode.
 preview();
 return Object.freeze({patch(){const next=get(),delta={};for(const [k,v]of Object.entries(next))if(v!==initial[k])delta[k]=v;return delta;},restore(){applyNativeAppearance(initial);}});
}
