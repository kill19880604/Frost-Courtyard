// Native voice entry points share original speech-input and voice text cleanup,
// managed voice jobs, and authenticated sample bytes. No browser STT fallback.
import {setupSpeechInput} from './speech-input.js';
import {speechText} from './voice-requests.js';
import {createIcon} from './icons.js';
const el=(tag,label='',klass='')=>Object.assign(document.createElement(tag),{textContent:label,className:klass});
function button(label,icon,fn,klass=''){const b=el('button','',klass);b.type='button';if(icon)b.append(createIcon(icon),el('span',label));else b.append(el('span',label));if(fn)b.addEventListener('click',fn);return b;}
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
 function releaseAudio(){if(!audio)return;const a=audio;audio=null;a.player.pause();a.player.removeAttribute('src');a.player.load();a.player.remove();URL.revokeObjectURL(a.url);}
 function update(entry){
  if(!current(entry))return;const can=availability?.synthetic===true||availability?.resources?.capabilities?.voice===true;
  entry.play.disabled=!can||!!job;entry.play.title=can?'朗读当前已选消息正文':'本机语音引擎尚未取得批准，不使用浏览器或云端替代。';
  const label=(availability?.synthetic===true?'合成试听第 ':'朗读第 ')+entry.line+' 条',span=entry.play.querySelector('span');if(span.textContent!==label)span.textContent=label;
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
 async function start(entry){
  if(job||!current(entry))return;stopPlayback();const j={id:crypto.randomUUID(),entry,view,attempted:false,cancelSent:false,stopped:false};job=j;refreshRows();report(entry,'正在核对本机语音及这条原记录…');
  try{
   const state=await refresh();if(!alive(j))return;
   if(!state||state.synthetic!==Boolean(isSynthetic())||!state.synthetic&&!state.resources?.capabilities?.voice)throw Error('原本地语音引擎不可用；没有发起合成。');
   const v=await api('voice-message-text',{...entry.scope,line:entry.line});if(!alive(j))return;
   if(v.line!==entry.line||v.revision!==entry.scope.revision||typeof v.text!=='string'||v.text.length>3000||!Number.isSafeInteger(v.originalLength)||v.originalLength<v.text.length)throw Error('未收到对应原消息正文。');
   if(v.truncated){if(!confirm)throw Error('原消息超过单次 3000 字长度；请分段选择。');
    const ok=await confirm({title:'长消息朗读',message:'原消息共 '+v.originalLength+' 字，本机单次语音最多处理前 '+v.text.length+' 字。后续内容不会生成。继续仅朗读前段？',confirmText:'仅朗读前段',danger:false});if(!ok){report(entry,'已取消；没有合成或改变消息。');return;}if(!alive(j))return;}
   const cleaned=speechText(v.text,true);if(!cleaned)throw Error('原消息过滤动作或格式后没有朗读正文。');
   const saved=state.drafts?.voice?.recipe,recipe={mode:['preview','quality'].includes(saved?.mode)?saved.mode:'preview',speed:Number.isFinite(saved?.speed)&&saved.speed>=.5&&saved.speed<=2?saved.speed:1,text:cleaned};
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
   entry.node.append(player);audio={player,url,entry};report(entry,state.synthetic?'合成静音验收片段已准备；没有真实引擎合成。':'本机语音已生成；可以播放或停止。');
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
 return Object.freeze({messageControl,bindLatest,mountSpeechInput,disposeView,stopPlayback,refreshStt(){if(speech?.container.isConnected){const available=speech.ui.refreshAvailability();speech.state.textContent=available?'按住说话；本机中文离线转写，编辑确认后才发送。':unavailable;}},dispose(){disposeView();observer.disconnect();}});
}
