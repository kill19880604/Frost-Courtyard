// Model quick entry remains in the current chat and writes the exact same
// account setting revision as the full connection panel. The menu never logs in,
// probes a provider or sends a model message just because it was opened.
import {groupModels,agySelection,agyBase,portraitProvider} from './model-catalog.js';
import {createEmblemElement,registerProviderOrb} from './provider-emblem.js';
import {showNativeProvider} from './native-material.js';
const el=(t,s='')=>Object.assign(document.createElement(t),{textContent:s});
const btn=(s,fn)=>{const b=el('button',s);b.type='button';b.onclick=fn;return b;};
const providers=[['work','ChatGPT Work'],['custom','兼容 API'],['deepseek','DeepSeek'],['agy','Antigravity ACP']];
const efforts=['auto','none','minimal','low','medium','high','xhigh','max','ultra'];
const field=(label,input)=>{const node=el('label');node.className='cw-native-search';input.setAttribute('aria-label',label);node.append(el('span',label),input);return node;};
const fill=(x,options,chosen)=>{x.replaceChildren(...options.map(([v,l])=>new Option(l,v)));x.value=chosen;};

export function mountNativeChatModel({api,alive,canChange=()=>true,lock=()=>{},say,isSynthetic=()=>false}){
 const host=el('section');host.className='cw-native-card cw-native-chat-model cw-frost-model-pill';const caption=el('p','正在核对已选模型…');let state=null,dialog=null,busy=false,orb=null,provider='openai';
 // Original Frost app.js::createHeader compact pill structure; keep the native dialog and its exact settings CAS.
 const opener=btn('模型与思考强度',()=>void open()),emblem=createEmblemElement('pill'),modelName=el('span','选择聊天模型'),effortName=el('small','默认');
 opener.id='cw-model-toggle';opener.dataset.nativeCommand='quick-model';opener.setAttribute('aria-label','模型与思考强度');opener.setAttribute('aria-haspopup','dialog');opener.setAttribute('aria-expanded','false');
 modelName.id='cw-model-name';effortName.id='cw-model-effort';opener.replaceChildren(emblem.wrap,modelName,effortName);host.append(caption,opener);
 const current=()=>alive()&&host.isConnected;
 // Reuse the original display-only reasoning labels; no model fallback or rewrite.
 const labels={auto:'默认',none:'关闭',minimal:'最少',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高',ultra:'极限'};
 function paint(){if(!current())return;caption.textContent=state?.modelId?'当前主模型：'+state.modelId+' / '+state.effort+'（保存选择，不代表连接已验证）':'当前主模型尚未明确选择。';
   modelName.textContent=state?.modelId||'选择聊天模型';effortName.textContent=state?.modelId?(labels[state.effort]??state.effort??'默认'):'默认';
   opener.title=state?.modelId?state.modelId+' · '+effortName.textContent:'模型与思考强度';emblem.wrap.hidden=!state?.modelId;
   if(state?.modelId){provider=portraitProvider(state.source,state.modelId);if(!orb){requestAnimationFrame(()=>{if(current()&&!orb&&state?.modelId){try{orb=registerProviderOrb({canvas:emblem.canvas,host:emblem.wrap,getProvider:()=>provider,isVisible:()=>current()&&!emblem.wrap.hidden&&!document.hidden,isBusy:()=>false});}catch{}}});}else orb.refresh();}
 }
 let attached=false;const pillObserver=new MutationObserver(()=>{if(host.isConnected)attached=true;else if(attached){pillObserver.disconnect();orb?.dispose();}});pillObserver.observe(document.body,{childList:true,subtree:true});
 async function refresh(){const next=await api('settings-read');if(current()){state=next;paint();}return next;}
 async function open(){if(!current()||!canChange()||dialog)return;const d=dialog=el('dialog');d.id='cw-model-menu';d.className='cw-flyout cw-frost-model-dialog';d.setAttribute('aria-label','模型与思考强度');const form=el('form');form.className='cw-confirm-sheet';form.append(el('h2','模型与思考强度'));const body=el('div');body.className='cw-confirm-body';const status=el('p','正在读取当前账号模型设置…');status.setAttribute('role','status');const actions=el('div');actions.className='cw-confirm-actions';const cancel=btn('取消',()=>close()),submit=el('button','保存并返回聊天');submit.type='submit';submit.disabled=true;actions.append(cancel,submit);form.append(body,status,actions);d.append(form);document.body.append(d);
  const live=()=>current()&&dialog===d&&d.isConnected;
  function position(){const r=opener.getBoundingClientRect();d.style.setProperty('--cw-flyout-top',Math.max(8,Math.min(r.bottom+8,window.innerHeight-156))+'px');d.style.setProperty('--cw-flyout-right',Math.min(Math.max(14,window.innerWidth-r.right),Math.max(14,window.innerWidth-364-14))+'px');}
  function close(){if(busy)return;window.removeEventListener('resize',position);d.close();d.remove();opener.setAttribute('aria-expanded','false');if(dialog===d)dialog=null;if(opener.isConnected)opener.focus({preventScroll:true});}
  d.oncancel=e=>{e.preventDefault();close();};d.onclick=e=>{if(e.target===d)close();};d.onkeydown=e=>{e.stopPropagation();if(e.key==='Escape'&&!e.isComposing){e.preventDefault();close();}};
  try{position();d.showModal();opener.setAttribute('aria-expanded','true');window.addEventListener('resize',position);cancel.focus({preventScroll:true});const loaded=await refresh();if(!live())return;
   const source=el('select'),model=el('input'),effort=el('select'),known=el('select'),catalogBtn=btn('读取已核验的 ACP 模型',()=>void discover());model.type='text';model.required=true;model.maxLength=128;model.autocomplete='off';known.hidden=true;known.setAttribute('aria-label','本机已知模型列表');catalogBtn.hidden=true;
   const labels=providers.concat(loaded.source?[]:[['','选择连接']]);fill(source,labels,loaded.source);let groups=null;
   const saved=(s,id)=>loaded.savedEfforts?.[id]||(loaded.modelId===id?loaded.effort:'auto');
   function levels(picked){const agy=source.value==='agy'&&groups?.get(agyBase(model.value));if(agy){const sel=agySelection(model.value,picked,groups);fill(effort,sel.levels.map(v=>[v,v]),sel.effort);model.value=sel.modelId;}else fill(effort,efforts.map(v=>[v,v]),efforts.includes(picked)?picked:'auto');}
   function options(){catalogBtn.hidden=source.value!=='agy';known.hidden=!(source.value==='agy'&&groups?.size||source.value==='deepseek');if(source.value==='deepseek'){const choices=['deepseek-flash','deepseek-v4-pro',model.value].filter(Boolean);fill(known,[['','选择已知型号或填写下方 ID'],...[...new Set(choices)].map(x=>[x,x])],choices.includes(model.value)?model.value:'');}else if(!known.hidden){fill(known,[['','选择已核验 ACP 家族'],...[...groups.values()].map(x=>[x.id,x.name])],groups.has(agyBase(model.value))?agyBase(model.value):'');}}
   function update(chooseSource=false){if(chooseSource)model.value=loaded.savedSelections?.[source.value]||(loaded.source===source.value?loaded.modelId:'');options();levels(saved(source.value,model.value));}
   source.onchange=()=>update(true);model.oninput=()=>update();known.onchange=()=>{if(!known.value)return;model.value=source.value==='agy'?agySelection(known.value,undefined,groups).modelId:known.value;levels(saved(source.value,model.value));};effort.onchange=()=>{if(source.value==='agy'&&groups?.has(agyBase(model.value)))model.value=agySelection(model.value,effort.value,groups).modelId;};
   async function discover(){if(!live()||busy||source.value!=='agy')return;catalogBtn.disabled=true;try{const r=await api('provider-admin-status',{provider:'agy'});if(!live()||source.value!=='agy')return;if(r?.modelsVerified!==true||!Array.isArray(r.models)||!r.models.length)throw Error('暂无已核验的 ACP 型号；原选择未改变。');groups=groupModels(r.models);options();status.textContent='已读取本机核验的型号与档位。';}catch(e){if(live())status.textContent=e.message;}finally{catalogBtn.disabled=false;}}
   const result=el('p','当前连接未经本次检查。');result.setAttribute('role','status');const quota=el('p','额度：尚未主动刷新。');quota.setAttribute('role','status');const checkBtn=btn('检查连接',()=>void check(false)),refreshBtn=btn('刷新额度',()=>void check(true));refreshBtn.hidden=!['work','agy'].includes(loaded.source);let checking=false;
   const sameSelection=()=>source.value===loaded.source&&model.value===loaded.modelId&&effort.value===loaded.effort;
   function amount(n){return typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=100?Math.round(n)+'%':'未知';}
   const clock=value=>{if(value==null)return '';const t=new Date(value);return Number.isFinite(t.getTime())?t.toLocaleString('zh-CN'):'';};
   function showQuota(r){const q=r?.quota,g=q?.[loaded.source==='work'?'codex':/claude|gpt|^3p-/i.test(loaded.modelId)?'thirdParty':'gemini'],h=clock(g?.fiveHourReset),w=clock(g?.weeklyReset),at=clock(q?.checkedAt);quota.textContent='5h 剩余 '+amount(g?.fiveHourPct)+(h?'（重置 '+h+'）':'')+'；周剩余 '+amount(g?.weeklyPct)+(w?'（重置 '+w+'）':'')+(at?'；上次核对 '+at:'')+(q?.refreshFailed||q?.stale||g?.stale||g?.refreshFailed?'（上次数据或刷新未确认）':'')+(g?.tripped?'；额度熔断中':'')+(g?.fiveHourExpired||g?.weeklyExpired?'；有窗口过期，待刷新':'');}
   async function check(refreshQuota){if(!live()||checking||busy)return;if(!sameSelection()){result.textContent='请先保存当前选择，再检查已保存的连接。';return;}checking=true;checkBtn.disabled=refreshBtn.disabled=submit.disabled=true;result.textContent=refreshQuota?'正在按当前账号刷新额度…':'正在核对当前已保存的连接，不发送聊天内容…';
    try{let r;if(['work','agy'].includes(loaded.source)){
      if(isSynthetic()){r={synthetic:true};}else if(refreshQuota){r=await api('provider-admin-action',{provider:loaded.source,action:'refresh',confirmed:true});}else if(loaded.source==='agy'){r=await api('provider-admin-action',{provider:'agy',action:'select',confirmed:true,modelId:loaded.modelId,effort:loaded.effort});}else r=await api('provider-admin-status',{provider:'work'});
      if(!live()||!sameSelection())return;
      if(r.synthetic){result.textContent='隔离资料不查询真实供应商或额度。';return;}
      if(refreshQuota){showQuota(r);result.textContent='已收到当前服务额度状态；未知或旧值不会显示为实时成功。';}
      else if(loaded.source==='agy'){result.textContent=r.modelId===loaded.modelId&&r.modelsVerified===true?'当前 ACP 型号已核验：'+loaded.modelId:'当前 ACP 型号未取得完整核验回执。';if(r.quota)showQuota(r);}
      else{result.textContent=r.online&&r.authenticated?'本机 Work 网关及当前授权在线；没有发送模型请求。':'本机 Work 网关未就绪或未授权。';if(r.quota)showQuota(r);}
     }else{if(refreshQuota)return;r=await api('connection-check',{settingsRevision:loaded.revision,confirmed:true});if(!live()||!sameSelection())return;result.textContent=r.synthetic?'隔离资料不查询真实供应商。':r.state==='model-directory-confirmed'?'连接及已选模型目录已核验；未发起生成测试。':r.state==='model-unlisted'?'连接在线，但目录未确认当前准确型号。':'连接未核验成功。';}
    }catch(error){if(live()&&sameSelection()){result.textContent=error.message||'当前连接未核验。';if(refreshQuota)quota.textContent+='（此次刷新失败）';}}finally{checking=false;checkBtn.disabled=refreshBtn.disabled=submit.disabled=false;}}
   const connectionActions=el('div');connectionActions.className='cw-native-actions';connectionActions.append(checkBtn,refreshBtn);body.append(field('连接',source),known,field('准确模型 ID',model),field('思考强度',effort),catalogBtn,connectionActions,result,quota,el('p','只改变本账号下一轮所选模型和档位。检查或刷新仅在明确点击后进行，不发聊天、不自动登录，也不替换为其他模型。'));model.value=loaded.modelId;update();status.textContent='当前聊天保持原样，取消不改设置。';submit.disabled=false;
   form.onsubmit=async e=>{e.preventDefault();if(!live()||busy||checking||!canChange()||!form.reportValidity())return;busy=true;lock(true);body.inert=true;submit.disabled=cancel.disabled=true;status.textContent='正在核对并保存同一份连接设置…';
    try{const next=await api('settings-save',{revision:loaded.revision,section:'connection',patch:{source:source.value,modelId:model.value,effort:effort.value}});if(!live())return;if(next.modelId!==model.value||next.source!==source.value||next.effort!==effort.value)throw Error('未收到相同模型及档位回执。');state=next;paint();showNativeProvider(next.theme);busy=false;lock(false);close();say?.('已保存 '+state.modelId+' / '+state.effort+'；没有发送消息。');}
    catch(error){if(live()){status.textContent=error.message||'模型选择未保存。';say?.(status.textContent,true);}}
    finally{busy=false;if(live()){body.inert=false;submit.disabled=cancel.disabled=false;lock(false);}}};
  }catch(e){if(live())status.textContent=e.message||'未读到原设置。';}
 }
 queueMicrotask(()=>{if(current())void refresh().catch(e=>{if(current())caption.textContent=e.message||'未读取原模型选择。';});});return host;
}
