// Native old workbench discussion: ephemeral current view, explicit send and
// adopt. Every model call uses the same managed writer, current selection and refs.
const el=(tag,text='')=>{const n=document.createElement(tag);if(text)n.textContent=text;return n;};
export function mountNativeDrawingDiscussion({host,api,alive,button,start,adopt,canSend,getDescription,model,say,onState=()=>{}}){
 const box=el('details');box.className='cw-native-card';box.dataset.nativeDrawingDiscussion='v1';
 const caption=el('p'),log=el('div'),label=el('label'),input=el('textarea'),status=el('p'),actions=el('div');caption.setAttribute('aria-live','polite');log.setAttribute('role','log');log.setAttribute('aria-label','画面讨论记录');log.tabIndex=0;input.maxLength=1800;input.rows=2;input.setAttribute('aria-label','补充画面要求');label.append(el('span','补充画面要求'),input);status.setAttribute('role','status');actions.className='cw-native-actions';
 box.append(el('summary','与主模型讨论画面'),caption,log,label,actions,status,el('p','本窗口讨论不落盘；明确采用建议才请求主模型写词，且结果待您确认应用。不会自动联网、换模型或启动绘图。'));host.append(box);
 let id=null,requestId=null,revision=null,turns=[],pending=false,timer=null,closed=false,epoch=0;
 const current=()=>!closed&&box.isConnected&&alive(),tell=t=>{if(current())status.textContent=t;};
 const action=(label,fn)=>{const b=el('button',label);b.type='button';b.onclick=()=>void fn();return b;};const send=action('发送给主模型',ask),use=action('用建议写提示词',apply),restart=action('新讨论',reset),cancel=action('停止本轮讨论',stop);
 actions.append(send,use,restart,cancel);
 function render(){if(!current())return;const selected=model?.();caption.textContent=selected?.modelId?'当前主模型 · '+selected.modelId+' / '+selected.effort:'当前主模型未明确确认';send.disabled=pending||!canSend()||!(input.value.trim()||getDescription().trim());use.disabled=pending||!canSend()||!revision||!turns.length;use.hidden=!turns.length;restart.disabled=pending;restart.hidden=!id;cancel.hidden=!pending;input.readOnly=pending;log.hidden=!turns.length;}
 function busy(v){pending=v;render();onState();}
 function paint(value){revision=value.revision;turns=value.turns||[];log.replaceChildren();for(const t of turns){const u=el('div'),a=el('div');u.dataset.role='user';a.dataset.role='assistant';u.append(el('strong','你'),el('p',t.user));a.append(el('strong','主模型'),el('p',t.reply));log.append(u,a);}log.scrollTop=log.scrollHeight;render();}
 async function poll(token){if(!current()||token!==epoch||!id||!requestId)return;try{const v=await api('tools-discussion-status',{sessionId:id,requestId});if(!current()||token!==epoch)return;tell(v.phase);if(['done','failed','cancelled'].includes(v.status)){requestId=null;paint(v);if(v.status==='done')input.value='';busy(false);return;}timer=setTimeout(()=>void poll(token),220);}catch(e){if(current()&&token===epoch){tell(e.message);busy(false);}}}
 async function ask(){if(!current()||pending||!canSend()||!(input.value.trim()||getDescription().trim()))return;id??=crypto.randomUUID();const token=++epoch;busy(true);
   try{const v=await start({sessionId:id,message:input.value.trim()});if(!current()||token!==epoch)return;requestId=v.requestId;tell(v.phase);if(v.status==='done'){paint(v);input.value='';busy(false);}else void poll(token);}
   catch(e){if(current()&&token===epoch){tell(e.message);busy(false);}}
 }
 async function stop(){if(!id||!requestId||!pending)return;try{const v=await api('tools-discussion-cancel',{sessionId:id,requestId});tell(v.phase);}catch(e){tell(e.message);}}
 async function reset(){if(pending)return;const prior=id;++epoch;if(timer!==null)clearTimeout(timer);try{if(prior)await api('tools-discussion-reset',{sessionId:prior});}catch(e){if(current())tell(e.message);}
   if(!current())return;id=requestId=revision=null;turns=[];input.value='';log.replaceChildren();tell('已新建本窗口讨论。');render();input.focus();}
 async function apply(){if(pending||!id||!revision||!turns.length||!canSend())return;try{await adopt({sessionId:id,revision});tell('已明确采用建议请求定稿；正负词仍未覆盖。');}catch(e){tell(e.message);}}
 input.addEventListener('input',render);input.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.ctrlKey&&!e.isComposing){e.preventDefault();void ask();}});box.addEventListener('toggle',render);render();
 return {render,get busy(){return pending;},dispose(){closed=true;epoch++;if(timer!==null)clearTimeout(timer);const prior=id;id=null;if(prior)void api('tools-discussion-reset',{sessionId:prior}).catch(()=>{});}};
}

