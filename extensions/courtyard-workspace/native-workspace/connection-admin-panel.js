import {openExternalUrl} from './desktop-shell.js';
// Owned local connection UI. Uses the authenticated account routes and never
// displays or automatically sends the full key back to any browser or provider.
const e=(t,s)=>{const x=document.createElement(t);if(s!==undefined)x.textContent=s;return x;};
const button=(s,fn)=>{const x=e('button',s);x.type='button';x.className='cw-button';x.onclick=fn;return x;};
function field(title,type,value=''){const l=e('label');l.className='cw-native-search';l.append(e('span',title));const x=e('input');x.type=type;x.value=value;x.autocomplete='off';l.append(x);return {l,x};}
export async function mountConnectionAdmin(host,{api,alive,say,source,lock,onChanged}){
 if(['work','agy'].includes(source))return mountProviderAccount(host,{api,alive,say,source,lock,onChanged});
 if(!['custom','deepseek'].includes(source)){host.append(e('p','先保存明确的连接类型。'));return;}
 const root=e('section');root.className='cw-management-block cw-management-form cw-connection-fields';host.append(root);let state,busy=false;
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
   const li=e('li'),controls=e('div');controls.className='cw-management-actions';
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


// Shared original AGY policy controls for QQ and connection settings. No provider refresh occurs on read/save.
export function mountAgyPolicyControls(host,{api,alive=()=>true,say=()=>{}}){
 const root=e('section');root.className='cw-management-block cw-management-form cw-connection-fields';root.setAttribute('aria-label','AGY 全局额度与QQ群策略');host.append(root);
 const title=e('h3','AGY 全局额度与QQ群策略'),note=e('p','本机AGY连接共用：自动/手动熔断及阈值影响所有AGY请求；QQ群开关只影响QQ群聊。不会修改任何当前会话模型、QQ绑定或供应商实际配额。'),status=e('p','正在核对原本机配置…');status.setAttribute('role','status');
 const controls={},form=e('div'),pending=e('div');let saved=null,busy=false;
 const definitions=[['fuseEnabled','启用 AGY 双窗口额度熔断','checkbox'],['manualFuse','手动 AGY 熔断','checkbox'],['groupEnabled','允许 AGY 用于QQ群聊','checkbox'],['fiveHourMinRemainingPct','AGY 5h 剩余额度阈值（%）','number'],['weeklyMinRemainingPct','AGY 周剩余额度阈值（%）','number']];
 for(const [key,label,type]of definitions){const f=field(label,type);if(type==='number'){f.x.min='0';f.x.max='99';f.x.step='1';f.x.required=true;}controls[key]=f.x;f.x.oninput=()=>{pending.replaceChildren();sync();};f.x.onchange=f.x.oninput;form.append(f.l);}
 const current=()=>alive()&&root.isConnected;
 const draft=()=>Object.fromEntries(definitions.map(([k,_,t])=>[k,t==='checkbox'?controls[k].checked:controls[k].valueAsNumber]));
 const valid=v=>typeof v.fuseEnabled==='boolean'&&typeof v.manualFuse==='boolean'&&typeof v.groupEnabled==='boolean'&&['fiveHourMinRemainingPct','weeklyMinRemainingPct'].every(k=>Number.isInteger(v[k])&&v[k]>=0&&v[k]<=99);
 const same=(a,b)=>a&&b&&definitions.every(([k])=>a[k]===b[k]);
 const sync=()=>{for(const x of Object.values(controls))x.disabled=busy||!saved;reload.disabled=busy;save.disabled=busy||!saved||!valid(draft())||same(draft(),saved.policy);};
 const render=r=>{if(!r||typeof r.revision!=='string'||!/^[a-f0-9]{64}$/.test(r.revision)||!valid(r.policy))throw Error('未取得当前AGY原配置，未填入猜测值。');saved=r;for(const [k,_,type]of definitions){if(type==='checkbox')controls[k].checked=r.policy[k];else controls[k].value=String(r.policy[k]);}pending.replaceChildren();status.textContent='已读取本机原策略；修改后须明确保存。未查询远程额度。';sync();};
 async function load(){if(busy||!current())return;busy=true;sync();try{const r=await api('provider-quota-policy',{provider:'agy'});if(current())render(r);}catch(error){if(current()){saved=null;status.textContent=error.message||'原本机策略尚不可用。';}}finally{busy=false;if(current())sync();}}
 const reload=button('重新读取 AGY 原策略',()=>void load()),save=button('保存 AGY 额度策略',()=>{if(!current()||busy||!saved)return;const policy=draft(),revision=saved.revision;if(!valid(policy)||same(policy,saved.policy))return;
  pending.replaceChildren(e('p','确认保存这份AGY全局熔断与QQ群设置；只写本机配置，不查询额度、不登录、不改模型。'),button('取消保存',()=>pending.replaceChildren()),button('确认保存 AGY 全局额度策略',async()=>{if(!current()||busy||!saved||saved.revision!==revision||!same(draft(),policy))return;busy=true;sync();status.textContent='正在核对原版本并保存…';try{const r=await api('provider-quota-policy-save',{provider:'agy',revision,policy,confirmed:true});if(current()){render(r);status.textContent='AGY全局额度策略已保存。没有向外部服务发送请求。';say('AGY本机额度策略已保存。');}}catch(error){if(current()){status.textContent=error.message||'AGY设置未确认，请重新读取。';pending.replaceChildren();say(status.textContent,true);}}finally{busy=false;if(current())sync();}}));});
 root.append(title,note,status,form,reload,save,pending);sync();queueMicrotask(()=>void load());return root;
}

async function mountProviderAccount(host,{api,alive,say,source,lock,onChanged}){
 const provider=source,root=e('section');root.className='cw-management-block cw-management-form cw-connection-fields';host.append(root);let state,busy=false,authorizationUrl=null;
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
  const commands=e('div');commands.className='cw-management-actions';
  const actions=[button('明确登录授权',()=>void run('login')),button('刷新连接状态与额度',()=>void run('refresh'))];
  for(const b of actions)b.disabled=!!state.synthetic;commands.append(...actions);root.append(commands);
  if(authorizationUrl){
   const link=button('打开 OpenAI 官方授权页面',async()=>{try{if(!await openExternalUrl(authorizationUrl))say('请在桌面正式工作区打开官方授权页面。',true);}catch(error){say(error.message,true);}});
   root.append(link,e('p','此按钮不会读取、回传密码或账号令牌。'));
  }
  if(provider==='work'&&Array.isArray(state.profiles)){
   const list=e('ul');for(const row of state.profiles){const li=e('li'),buttons=e('div');buttons.className='cw-management-actions';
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
  if(provider==='agy')mountAgyPolicyControls(root,{api,alive:current,say});
 }
 await load();
}
