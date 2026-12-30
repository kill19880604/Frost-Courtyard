// Native voice entry points share original speech-input and voice text cleanup,
// managed voice jobs, and authenticated sample bytes. No browser STT fallback.
import {setupSpeechInput} from './speech-input.js';
import {speechText} from './voice-requests.js';
import {createIcon} from './icons.js';
const el=(tag,label='',klass='')=>Object.assign(document.createElement(tag),{textContent:label,className:klass});
function button(label,icon,fn,klass=''){const b=el('button','','cw-button '+klass);b.type='button';if(icon)b.append(createIcon(icon),el('span',label));else b.append(el('span',label));if(fn)b.addEventListener('click',fn);return b;}
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
async function verifiedAudio(m){
 if(m?.type!=='audio/wav'||typeof m.base64!=='string'||!Number.isSafeInteger(m.bytes)||m.bytes<44||m.bytes>32*1024*1024||m.base64.length>45*1024*1024||!/^[a-f0-9]{64}$/.test(m.sha256||''))throw Error('未收到完整的本机 WAV 回执。');
 const raw=Uint8Array.from(atob(m.base64),c=>c.charCodeAt(0));
 if(raw.length!==m.bytes||hex(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)))!==m.sha256||String.fromCharCode(...raw.subarray(0,4))!=='RIFF'||String.fromCharCode(...raw.subarray(8,12))!=='WAVE')throw Error('WAV 字节与本机回执不一致。');
 return URL.createObjectURL(new Blob([raw],{type:'audio/wav'}));
}
export function createNativeVoiceAudioSource(api){return async id=>verifiedAudio(await api('voice-profile-audio',{id}));}
const unavailable='尚无独立批准的本机语音转写服务。不会自动开启麦克风或改用网络语音识别。';
const running=s=>['queued','running','cancelling'].includes(s);
/**
 * isSttAvailable and recognizerFactory are explicit dependency injection for an
 * admitted local STT adapter (or isolated tests). Default has no recognizer,
 * and it never chooses Web Speech or an arbitrary endpoint.
 */
export function createNativeVoiceUI({api,say,confirm,isSynthetic=()=>false,recognizerFactory=null,isSttAvailable=()=>false}){
 let view=0,availability=null,query=null,job=null,speech=null,audio=null;const rows=new Set();
 const current=entry=>entry?.node.isConnected&&entry.alive();
 function report(entry,message,error=false){if(current(entry)){entry.note.textContent=message;entry.note.toggleAttribute('data-error',error);say?.(message,error);}}
 function releaseAudio(){if(!audio)return;const a=audio;audio=null;a.player.pause();a.player.removeAttribute('src');a.player.load();a.player.remove();if(a.entry.resultHost)a.entry.resultHost.hidden=true;URL.revokeObjectURL(a.url);}
 function update(entry){
  if(!current(entry))return;const can=availability?.synthetic===true||availability?.resources?.capabilities?.voice===true;
  entry.play.disabled=!can||!!job;entry.play.title=can?'朗读当前已选消息正文':'本机语音引擎尚未取得批准，不使用浏览器或云端替代。';
  if(entry.inspector){entry.customPlay.disabled=!can||!!job;const span=entry.play.querySelector('span');if(span.textContent!=='朗读上一条回复')span.textContent='朗读上一条回复';}
  else {const label=(availability?.synthetic===true?'合成试听第 ':'朗读第 ')+entry.line+' 条',span=entry.play.querySelector('span');if(span.textContent!==label)span.textContent=label;}
  entry.stop.hidden=job?.entry!==entry&&audio?.entry!==entry;
 }
 function refreshRows(){for(const e of rows){if(!e.node.isConnected){rows.delete(e);continue;}update(e);}}
 async function refresh(){const scope=view;
  if(!query){const fetched=api('tools-state',{}).then(x=>{if(scope!==view||x?.synthetic!==Boolean(isSynthetic()))return null;availability=x;refreshRows();return x;},()=>null);
    query=fetched;fetched.finally(()=>{if(query===fetched)query=null;});}return query;
 }
 async function cancelTask(j){if(!j||!j.attempted||j.cancelSent)return;j.cancelSent=true;
  try{const value=await api('tools-cancel',{requestId:j.id});if(current(j.entry)&&j.stopped)report(j.entry,value.cancelled?'已经请求停止，等待原媒体任务终态。':'本次播放已停止；未取得取消生成回执，检查创作工具任务。');}
  catch{if(current(j.entry)&&j.stopped)report(j.entry,'播放已停止；本机任务未确认取消，请查看创作工具任务。',true);}
 }
 function stopPlayback(){const a=audio;if(a){releaseAudio();if(current(a.entry))report(a.entry,'已停止播放。');refreshRows();}}
 function stopJob(){if(job){job.stopped=true;void cancelTask(job);}stopPlayback();}
 function alive(j){return job===j&&!j.stopped&&j.view===view&&current(j.entry);}
 async function start(entry,options={}){
  if(job||!current(entry))return;stopPlayback();const j={id:crypto.randomUUID(),entry,view,attempted:false,cancelSent:false,stopped:false};job=j;refreshRows();report(entry,'正在核对本机语音及这条原记录…');
  try{
   const state=await refresh();if(!alive(j))return;
   if(!state||state.synthetic!==Boolean(isSynthetic())||!state.synthetic&&!state.resources?.capabilities?.voice)throw Error('原本地语音引擎不可用；没有发起合成。');
   let original;
   if(Object.hasOwn(options,'customText')){original=String(options.customText||'').trim();if(!original||original.length>3000)throw Error('请填写不超过 3000 字的朗读文字。');}
   else {const line=options.latest?await api('voice-latest',entry.scope):{line:entry.line,revision:entry.scope.revision};if(!alive(j))return;
    if(line.revision!==entry.scope.revision||!Number.isSafeInteger(line.line)||line.line<1)throw Error('当前会话没有已经核对的角色回复。');
    const v=await api('voice-message-text',{...entry.scope,line:line.line});if(!alive(j))return;
    if(v.line!==line.line||v.revision!==entry.scope.revision||typeof v.text!=='string'||v.text.length>3000||!Number.isSafeInteger(v.originalLength)||v.originalLength<v.text.length)throw Error('未收到对应原消息正文。');
    if(v.truncated){if(!confirm)throw Error('原消息超过单次 3000 字长度；请分段选择。');
     const ok=await confirm({title:'长消息朗读',message:'原消息共 '+v.originalLength+' 字，本机单次语音最多处理前 '+v.text.length+' 字。后续内容不会生成。继续仅朗读前段？',confirmText:'仅朗读前段',danger:false});if(!ok){report(entry,'已取消；没有合成或改变消息。');return;}if(!alive(j))return;}original=v.text;}
   const cleaned=speechText(original,options.skipActions!==false);if(!cleaned)throw Error('原消息过滤动作或格式后没有朗读正文。');
   const saved=state.drafts?.voice?.recipe,wantedMode=options.mode??saved?.mode,wantedSpeed=options.speed??saved?.speed,recipe={mode:['preview','quality'].includes(wantedMode)?wantedMode:'preview',speed:Number.isFinite(wantedSpeed)&&wantedSpeed>=.5&&wantedSpeed<=2?wantedSpeed:1,text:cleaned};
   const mode=state.synthetic?'fixture':'generate';j.attempted=true;
   const started=await api('tools-run',{kind:'voice',recipe,mode,requestId:j.id});if(!alive(j)){j.cancelSent=false;void cancelTask(j);return;}
   if(started?.id!==j.id||started.kind!=='voice'||started.mode!==mode)throw Error('本机媒体任务没有匹配当前消息。');
   report(entry,state.synthetic?'已提交静音合成测试（并非朗读）。':'正在使用原本机音色生成，未修改消息。');
   let task=started;const deadline=Date.now()+120000;
   while(running(task.status)&&Date.now()<deadline){await sleep(600);if(!alive(j))return;const x=await api('tools-state',{});if(!alive(j))return;task=x.recent?.find(t=>t.id===j.id);if(!task)throw Error('本机语音任务状态未确认；可在创作工具核对。');}
   if(!alive(j))return;if(task.status!=='done'){if(running(task.status)){void cancelTask(j);throw Error('等待语音终态超时，已请求停止；未自动重发。');}throw Error(task.phase||'本机语音任务未完成。');}
   const r=await api('tools-result',{requestId:j.id});if(!alive(j))return;
   if(r.task?.id!==j.id||r.task?.kind!=='voice'||r.task?.mode!==mode||r.result?.inference!==!state.synthetic)throw Error('语音结果不是这次明确的媒体任务。');
   const url=await verifiedAudio(r.result.media);if(!alive(j)){URL.revokeObjectURL(url);return;}
   const player=el('audio');player.controls=true;player.preload='metadata';player.src=url;player.setAttribute('aria-label',state.synthetic?'静音合成测试片段（非语音合成）':'该原消息的本机语音');
   (entry.resultHost||entry.node).append(player);if(entry.resultHost)entry.resultHost.hidden=false;audio={player,url,entry};report(entry,state.synthetic?'合成静音验收片段已准备；没有真实引擎合成。':'本机语音已生成；可以播放或停止。');
   try{await player.play();}catch{/* actual controls remain for explicit playback */}
  }catch(e){if(alive(j))report(entry,e.message||'语音没有完成，未自动重发。',true);if(j.attempted&&!j.stopped)void cancelTask(j);}
  finally{if(job===j){job=null;refreshRows();}}
 }
 function messageControl(row,{scope,alive:pageAlive=()=>true}){
  if(!Number.isSafeInteger(row?.number)||row?.voiceEligible!==true||typeof scope?.historyId!=='string'||!scope?.revision)return null;
  const node=el('div','','cw-native-voice-message'),note=el('span','','cw-native-muted');note.setAttribute('role','status');
  const entry={node,note,line:row.number,scope:{...scope},alive:pageAlive};
  const play=button('朗读第 '+row.number+' 条','volume-2',()=>void start(entry));play.disabled=true;
  const stop=button('停止语音','square',()=>{if(job?.entry===entry)stopJob();else if(audio?.entry===entry)stopPlayback();});stop.hidden=true;
  Object.assign(entry,{play,stop});node.append(play,stop,note);rows.add(entry);queueMicrotask(()=>{if(current(entry)){if(availability)update(entry);void refresh();}});return node;
 }
 async function bindLatest(container,{scope,alive:pageAlive=()=>true}){
  const currentView=view,alive=()=>currentView===view&&container.isConnected&&pageAlive();
  if(!alive())return;
  try{
   const v=await api('voice-latest',scope);if(!alive())return;
   if(v?.revision!==scope.revision||v.line!==null&&(!Number.isSafeInteger(v.line)||v.line<1))throw Error('未核定当前历史的最近角色回复。');
   if(v.line===null)return;
   const visible=container.querySelector('[data-message-number="'+v.line+'"] .cw-native-voice-message button');
   if(visible){visible.dataset.nativeCommand='voice-last';return;}
   const node=messageControl({number:v.line,voiceEligible:true},{scope,alive});if(!node||!alive())return;
   const notice=el('section','','cw-native-card cw-native-latest-voice');notice.append(el('strong','最近角色回复（第 '+v.line+' 条，不在当前页）'),node);
   node.querySelector('button').dataset.nativeCommand='voice-last';container.prepend(notice);
  }catch(e){if(alive())say?.(e.message||'未能核对最近角色回复。',true);}
 }
 // Original voice.js inspector markup/interaction, without ST context,
 // external endpoint entry or global mutable profile shortcuts. The selected
 // native authenticated history is supplied by main; opening alone performs
 // no generation, recording, profile upload, or network action.
 function mountInspector(container,{scope,alive:pageAlive=()=>true,openModelProfiles,portraitToggle}={}){
  if(!scope?.historyId||!scope?.revision||!container?.isConnected)return null;
  const nativeView=view,here=()=>nativeView===view&&container.isConnected&&pageAlive(),root=el('aside','','cw-native-voice-inspector'),content=el('div','','cw-voice-content');root.setAttribute('aria-label','语音');root.append(content);container.replaceChildren(root);
  const modeGroup=el('div','','cw-mode-group'),modeSwitch=el('div','','cw-mode-switch');modeSwitch.setAttribute('role','group');modeSwitch.setAttribute('aria-label','语音档位');modeGroup.append(el('span','语音','cw-label'),modeSwitch);
  const connectionNote=el('p','正在核对本机语音…','cw-voice-note'),actions=el('div','','cw-voice-actions'),custom=el('details','','cw-voice-custom'),summary=el('summary','自定义朗读文本'),input=el('textarea');input.rows=4;input.maxLength=3000;input.placeholder='写下想让角色说的话…';input.setAttribute('aria-label','朗读文字');const customField=el('label','','cw-voice-field');customField.append(el('span','朗读文字'),input);custom.append(summary,customField);
  const settings=el('div','','cw-voice-settings'),speedField=el('label','','cw-voice-field'),speed=el('select');speed.setAttribute('aria-label','语速');for(const [label,value] of [['舒缓 · 0.8 倍','.8'],['正常 · 1 倍','1'],['轻快 · 1.2 倍','1.2'],['快速 · 1.5 倍','1.5']])speed.add(new Option(label,value));speed.value='1';speedField.append(el('span','语速'),speed);const skip=el('input');skip.type='checkbox';skip.checked=true;const skipField=el('label','','cw-voice-check cw-check');skipField.append(skip,el('span','略过动作描写'));settings.append(speedField,skipField);
  if(typeof portraitToggle==='function'){const motion=button('立绘轻动效','wand-sparkles',()=>portraitToggle());settings.append(motion);}
  const ref=el('details','','cw-voice-reference'),refTitle=el('summary','参考音色'),refStatus=el('p','上传 3–10 秒中文 WAV 与对应原文。','cw-voice-note'),profileSelect=el('select'),profileField=el('label','','cw-voice-field');profileSelect.setAttribute('aria-label','参考音色');profileField.append(el('span','已有参考音色'),profileSelect);
  const file=el('input');file.type='file';file.accept='.wav,audio/wav';file.setAttribute('aria-label','参考音频');const refText=el('textarea');refText.rows=3;refText.maxLength=3000;refText.placeholder='逐字填写音频中的话';refText.setAttribute('aria-label','音频原文');const fileField=el('label','','cw-voice-field'),textField=el('label','','cw-voice-field');fileField.append(el('span','参考音频'),file);textField.append(el('span','音频原文'),refText);
  const connection=el('div','','cw-voice-connection'),note=el('p','','cw-voice-note'),resultHost=el('div','','cw-voice-result');note.setAttribute('role','status');resultHost.hidden=true;resultHost.append(el('label','最近语音'));
  let selectedMode='preview',voiceDraft=null,profileBusy=false,loadedProfiles=false,profileUrl=null;const modeButtons=[];
  const entry={node:root,note,scope:{...scope},alive:here,inspector:true,resultHost,line:null};
  const localOpts=()=>({mode:selectedMode,speed:Number(speed.value),skipActions:skip.checked});
  const play=button('朗读上一条回复','volume-2',()=>void start(entry,{...localOpts(),latest:true}),'cw-primary'),customPlay=button('朗读自定义文字','volume-2',()=>{custom.open=true;void start(entry,{...localOpts(),customText:input.value});}),stop=button('停止语音','square',()=>{if(job?.entry===entry)stopJob();else if(audio?.entry===entry)stopPlayback();});stop.hidden=true;play.disabled=customPlay.disabled=true;
  Object.assign(entry,{play,customPlay,stop});actions.append(play,customPlay,stop);rows.add(entry);
  function renderMode(){for(const [id,b] of modeButtons)b.setAttribute('aria-pressed',String(id===selectedMode));}
  for(const [id,label] of [['preview','快速'],['quality','高质量']]){const b=button(label,'',()=>{selectedMode=id;renderMode();},'cw-mode');modeButtons.push([id,b]);modeSwitch.append(b);}renderMode();
  const syncState=async()=>{const state=await refresh();if(!here()||!state)return;voiceDraft=state.drafts?.voice||null;const saved=voiceDraft?.recipe;if(saved){selectedMode=['preview','quality'].includes(saved.mode)?saved.mode:'preview';const val=Number(saved.speed);if(Number.isFinite(val)&&val>=.5&&val<=2){if(!Array.from(speed.options).some(x=>Number(x.value)===val))speed.add(new Option(val+' 倍（原保存值）',String(val)));speed.value=Array.from(speed.options).find(x=>Number(x.value)===val).value;}renderMode();}connectionNote.textContent=(state.synthetic?'隔离合成验收 · 非真实音色':state.resources.capabilities?.voice?'GPT-SoVITS 已核准':'GPT-SoVITS 未启动（按需唤醒）')+' · '+state.resources.reason;};
  const save=button('保存语音参数','save',async()=>{try{if(!voiceDraft)await syncState();if(!here()||!voiceDraft)return;const r=await api('tools-draft',{kind:'voice',recipe:{...voiceDraft.recipe,mode:selectedMode,speed:Number(speed.value)},revision:voiceDraft.revision});if(here()){voiceDraft=r;report(entry,'已保存本机语音档位、语速。');}}catch(e){report(entry,e.message,true);}});
  settings.append(save);
  function clearReferenceAudio(){if(profileUrl){URL.revokeObjectURL(profileUrl);profileUrl=null;}sample.pause();sample.removeAttribute('src');sample.load();sample.hidden=true;}
  async function loadProfiles(){if(!here()||profileBusy)return;const r=await api('voice-profile-list',{});if(!here())return;const profiles=Array.isArray(r?.profiles)?r.profiles:[];profileSelect.replaceChildren(new Option('请选择原位音色',''));for(const p of profiles)profileSelect.add(new Option(p.name,p.id));const active=r.appliedId??r.desiredId??r.activeId??'';if(Array.from(profileSelect.options).some(o=>o.value===active))profileSelect.value=active;refStatus.textContent=profiles.length?'已保存 '+profiles.length+' 份参考音色；未核准引擎时仅为待应用状态。':'尚无已核对的参考音色。上传 3–10 秒中文 WAV 与对应原文。';loadedProfiles=true;}
  const sample=el('audio');sample.controls=true;sample.preload='none';sample.hidden=true;sample.setAttribute('aria-label','参考音色试听');
  const listen=button('试听','volume-2',async()=>{try{if(!profileSelect.value)throw Error('请先选择已保存音色。');clearReferenceAudio();const picked=profileSelect.value,value=await createNativeVoiceAudioSource(api)(picked);if(!here()||profileSelect.value!==picked){URL.revokeObjectURL(value);return;}profileUrl=value;sample.src=value;sample.hidden=false;await sample.play();}catch(e){report(entry,e.message,true);}});
  const apply=button('启用此音色','save',async()=>{if(profileBusy)return;try{if(!profileSelect.value)throw Error('请先选择已保存音色。');profileBusy=true;const r=await api('voice-profile-activate',{id:profileSelect.value,allowOffline:true});if(here())report(entry,r.pending||r.activated===false?'音色已保存，待原引擎确认。':'所选音色已确认应用。');}catch(e){report(entry,e.message,true);}finally{profileBusy=false;if(here())await loadProfiles().catch(e=>report(entry,e.message,true));}});
  const upload=button('使用这个音色','save',async()=>{if(profileBusy)return;try{const selected=file.files?.[0],text=refText.value.trim();if(!(selected instanceof File)||!selected.size||selected.size>15*1024*1024||!text||!(/\.wav$/i).test(selected.name))throw Error('请选择原始 WAV 音频并逐字填写原文。');profileBusy=true;
   const b64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(reader.error||Error('读取音频失败'));reader.onload=()=>resolve(String(reader.result||'').split(',').at(-1));reader.readAsDataURL(selected);});if(!here()||file.files?.[0]!==selected||refText.value.trim()!==text)return;
   const value=await api('voice-profile-add',{name:selected.name.replace(/\.wav$/i,'').slice(0,60)||'参考音色',text,audio:b64,activate:true});if(here()){file.value='';refText.value='';report(entry,value.pending||value.activated===false?'音色已保存，待原引擎确认。':'音色已保存并确认应用。');}
  }catch(e){report(entry,e.message,true);}finally{profileBusy=false;if(here())await loadProfiles().catch(e=>report(entry,e.message,true));}});
  const modelButton=typeof openModelProfiles==='function'?button('打开音色管理','sliders',()=>openModelProfiles()):null;ref.append(refTitle,refStatus,profileField,listen,apply,sample,fileField,textField,upload);if(modelButton)ref.append(modelButton);ref.addEventListener('toggle',()=>{if(ref.open&&!loadedProfiles)void loadProfiles().catch(e=>report(entry,e.message,true));});profileSelect.addEventListener('change',clearReferenceAudio);
  connection.append(button('检查语音','rotate',()=>syncState().catch(e=>report(entry,e.message,true))),button('诊断原因','sliders',()=>report(entry,availability?.resources?.reason||unavailable)));
  content.append(modeGroup,connectionNote,actions,custom,settings,ref,connection,note,resultHost);void syncState().catch(e=>report(entry,e.message,true));
  const watcher=new MutationObserver(()=>{if(!here()){watcher.disconnect();clearReferenceAudio();rows.delete(entry);if(job?.entry===entry)stopJob();else if(audio?.entry===entry)stopPlayback();}});watcher.observe(document.body,{childList:true,subtree:true});
  return {root,dispose(){watcher.disconnect();clearReferenceAudio();rows.delete(entry);if(job?.entry===entry)stopJob();else if(audio?.entry===entry)stopPlayback();root.remove();}};
 }
 function disposeSpeech(){const old=speech;speech=null;old?.ui.dispose();old?.observer.disconnect();}
 function mountSpeechInput(container,{area,alive:scopeAlive=()=>true,isBusy=()=>false}){
  disposeSpeech();
  const enabled=()=>!!recognizerFactory&&isSttAvailable()&&scopeAlive()&&area.isConnected&&!area.disabled&&!area.readOnly;
  const state=el('p',unavailable,'cw-native-muted');state.setAttribute('role','status');const status=(s,error=false)=>{if(container.isConnected&&scopeAlive()){state.textContent=s;state.toggleAttribute('data-error',error);say?.(s,error);}};
  const ui=setupSpeechInput({container,button,onStatus:status,isBusy:()=>isBusy()||!!job,isPlaybackActive:()=>!!audio&&!audio.player.paused,stopPlayback,
     createRecognizer:()=>{if(!enabled())return null;return recognizerFactory();},isEnabled:enabled,unavailableReason:unavailable,showCancel:true,
     insertIntoComposer:value=>{if(!enabled())return false;const msg=String(value||'').trim();if(!msg)return false;const next=area.value?area.value.trimEnd()+' '+msg:msg;if(next.length>area.maxLength&&area.maxLength>0){status('转写超过当前输入框上限，未覆盖原草稿。',true);return false;}area.value=next;area.dispatchEvent(new Event('input',{bubbles:true}));area.focus({preventScroll:true});return true;}});
  container.append(state);const watcher=new MutationObserver(()=>{if(speech?.ui!==ui)return;if(!container.isConnected){disposeSpeech();return;}ui.refreshAvailability();});
  // Observe this specific composer, not other application data. Removal is
  // handled by the view lifecycle/manager observer below.
  watcher.observe(area,{attributes:true,attributeFilter:['disabled','readonly']});speech={ui,observer:watcher,container,state};queueMicrotask(()=>{if(speech?.ui===ui&&container.isConnected){const available=ui.refreshAvailability();if(available)state.textContent='按住说话；松开转写到当前输入框，编辑确认后才发送。';}});return ui;
 }
 const observer=new MutationObserver(()=>{
  if(job&&!current(job.entry))stopJob();if(audio&&!current(audio.entry))stopPlayback();if(speech&&!speech.container.isConnected)disposeSpeech();refreshRows();
 });
 observer.observe(document.body,{childList:true,subtree:true});
 function disposeView(){view++;availability=null;query=null;stopJob();job=null;disposeSpeech();rows.clear();}
 return Object.freeze({messageControl,bindLatest,mountInspector,mountSpeechInput,disposeView,stopPlayback,refreshStt(){if(speech?.container.isConnected){const available=speech.ui.refreshAvailability();speech.state.textContent=available?'按住说话；本机中文离线转写，编辑确认后才发送。':unavailable;}},dispose(){disposeView();observer.disconnect();}});
}
