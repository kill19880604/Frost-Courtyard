import {openExternalUrl} from './desktop-shell.js';
// Owned local connection UI. Uses the authenticated account routes and never
// displays or automatically sends the full key back to any browser or provider.
const e=(t,s)=>{const x=document.createElement(t);if(s!==undefined)x.textContent=s;return x;};
const button=(s,fn)=>{const x=e('button',s);x.type='button';x.onclick=fn;return x;};
function field(title,type,value=''){const l=e('label');l.className='cw-native-search';l.append(e('span',title));const x=e('input');x.type=type;x.value=value;x.autocomplete='off';l.append(x);return {l,x};}
export async function mountConnectionAdmin(host,{api,alive,say,source,lock,onChanged}){
 if(['work','agy'].includes(source))return mountProviderAccount(host,{api,alive,say,source,lock,onChanged});
 if(!['custom','deepseek'].includes(source)){host.append(e('p','先保存明确的连接类型。'));return;}
 const root=e('section');root.className='cw-native-card';host.append(root);let state,busy=false;
 const current=()=>alive()&&root.isConnected;
 async function load(){state=await api('connection-admin-read',{source});if(current())render();}
 const run=async patch=>{if(busy||!current())return;busy=true;root.inert=true;lock(true);
  try{state=await api('connection-admin-update',{source,revision:state.revision,...patch});if(current()){render();await onChanged?.();say('已保存本账号连接配置，尚未请求模型。');}}
  catch(error){if(current())say(error.message||'未保存。',true);}
  finally{busy=false;root.inert=false;if(current())lock(false);}
 };
 function render(){
  if(!current())return;
  const title=e('h3',source==='custom'?'本机兼容连接':'DeepSeek API 密钥');
  root.replaceChildren(title,e('p',state.ambiguous?'当前存在多个未唯一选择的密钥。':state.configured?'已选本账号的密钥。':'本账号尚未配置可选密钥。'));
  if(source==='custom'){
   const url=field('兼容 API 地址','url',state.url||'');url.x.maxLength=2048;
   root.append(url.l,button('保存连接地址',()=>void run({action:'set-url',url:url.x.value})));
  }
  const list=e('ul');
  for(const row of state.keys){
   const li=e('li'),controls=e('div');controls.className='cw-native-actions';
   li.append(e('span',row.label+(row.selected?'（当前使用）':'')));
   if(row.configured&&!row.selected)controls.append(button('使用此密钥',()=>void run({action:'select-key',id:row.id})));
   controls.append(button('移除此密钥…',()=>{
    controls.replaceChildren(e('span','只移除这个已保存的本地密钥；不会登录其他账号。'),button('取消',render),button('确认移除此密钥',()=>void run({action:'remove-key',id:row.id,confirm:true})));
   }));li.append(controls);list.append(li);
  }
  root.append(list);
  const label=field('密钥备注（仅当前电脑）','text'),key=field('新增连接密钥','password');
  label.x.maxLength=120;key.x.maxLength=16384;root.append(label.l,key.l,button('添加并使用',()=>{const value=key.x.value;key.x.value='';void run({action:'add-key',label:label.x.value,value});}),button('刷新状态',()=>void load().catch(error=>say(error.message,true))));
  root.append(e('p','仅显示选中状态与本地备注，不返回密钥内容。保存不会调用模型。'));
 }
 await load();
}


async function mountProviderAccount(host,{api,alive,say,source,lock,onChanged}){
 const provider=source,root=e('section');root.className='cw-native-card';host.append(root);let state,busy=false,authorizationUrl=null;
 const current=()=>alive()&&root.isConnected;
 async function load(){state=await api('provider-admin-status',{provider});if(current())render();}
 const run=async(action,options={})=>{
  if(busy||!current())return;busy=true;root.inert=true;lock(true);
  try{const out=await api('provider-admin-action',{provider,action,confirmed:true,...options});
   if(!current())return;if(out?.authorizationUrl){const u=new URL(out.authorizationUrl);if(u.protocol!=='https:'||u.hostname!=='auth.openai.com'||u.username||u.password)throw Error('未返回官方授权地址。');authorizationUrl=u.href;}
   await load();await onChanged?.();say(action==='login'?'授权操作已准备，请在官方页面完成。':'本机账户操作已完成；未发送模型请求。');
  }catch(error){if(current())say(error.message||'未执行此操作。',true);}finally{busy=false;root.inert=false;if(current())lock(false);}
 };
 function render(){
  if(!current())return;root.replaceChildren(e('h3',provider==='work'?'ChatGPT Work 账号与套餐连接':'Antigravity ACP 账号与模型'));
  root.append(e('p',state.synthetic?'本机隔离资料：不登录真实账号、不调用外部引擎。':state.online?(state.authenticated||state.acpAlive?'已核准连接在线。':'服务在线，仍需账号授权。'):'实际服务尚未取得受管批准或未运行。'));
  const commands=e('div');commands.className='cw-native-actions';
  const actions=[button('明确登录授权',()=>void run('login')),button('刷新连接状态与额度',()=>void run('refresh'))];
  for(const b of actions)b.disabled=!!state.synthetic;commands.append(...actions);root.append(commands);
  if(authorizationUrl){
   const link=button('打开 OpenAI 官方授权页面',async()=>{try{if(!await openExternalUrl(authorizationUrl))say('请在桌面正式工作区打开官方授权页面。',true);}catch(error){say(error.message,true);}});
   root.append(link,e('p','此按钮不会读取、回传密码或账号令牌。'));
  }
  if(provider==='work'&&Array.isArray(state.profiles)){
   const list=e('ul');for(const row of state.profiles){const li=e('li'),buttons=e('div');buttons.className='cw-native-actions';
    li.append(e('span',(row.email||row.client_id)+(row.active?'（当前账号）':row.authorized?'（已授权）':'（未授权）')));
    if(row.authorized&&!row.active&&!state.synthetic)buttons.append(button('选择此账号',()=>void run('select',{clientId:row.client_id})));
    if(row.authorized&&!state.synthetic)buttons.append(button('退出此账号…',()=>{buttons.replaceChildren(e('span','仅退出该连接的本地授权。'),button('取消',render),button('确认退出',()=>void run('logout',{clientId:row.client_id})));}));
    li.append(buttons);list.append(li);
   }
   root.append(list);
  }
  if(provider==='agy'&&Array.isArray(state.models)){
   const l=e('label'),models=e('select');l.className='cw-native-search';l.append(e('span','已经受管验证的模型'),models);
   for(const m of state.models){const o=e('option',m.name||m.modelId);o.value=m.modelId;models.append(o);}
   const effort=e('select');for(const id of ['auto','low','medium','high','max','ultra']){const o=e('option',id);o.value=id;effort.append(o);}
   const pick=button('明确选择该 ACP 模型',()=>void run('select',{modelId:models.value,effort:effort.value}));pick.disabled=state.synthetic||!models.options.length||!state.modelsVerified;
   root.append(l,effort,pick,e('p','只有经受管引擎验证的模型与档位才可使用；切回对话设置可确认当前模型。'));
  }
  if(state.quota&&typeof state.quota==='object')root.append(e('p','额度已由当前账号服务提供；本窗口不会主动轮询真实账号。'));
 }
 await load();
}
