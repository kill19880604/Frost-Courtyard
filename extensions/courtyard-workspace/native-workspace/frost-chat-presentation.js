// Frost native chat presentation. Reuses the original ST 1.19 message-template
// shape (SillyTavern/public/index.html:7354ff, AGPL-3.0) and Frost's original
// app.js reply metrics/header/composer and desktop.css classes. Business nodes
// are moved, never recreated or rebound; data still comes from the native API.
import {createIcon} from './icons.js';
import {portraitProvider,agySelection} from './model-catalog.js';
import {createEmblemElement,getProviderMeta,registerProviderOrb} from './provider-emblem.js';
import {renderFrostMarkdown} from './frost-markdown.js';
export {showFrostHistoryOverlay,renameFrostHistoryItem,deleteFrostHistoryItem} from './frost-history-manager.js';
import {getFrostRoleAvatarUrl} from './frost-shell.js';

const node=(tag,cls='',value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n;};
const iconButton=(label,icon,fn)=>{const b=node('button','cw-frost-icon-button');b.type='button';b.title=label;b.setAttribute('aria-label',label);b.append(createIcon(icon),node('span','cw-frost-sr',label));if(fn)b.addEventListener('click',fn);return b;};
const labelOf=b=>(b?.getAttribute('aria-label')||b?.textContent||'').trim();
const isNode=v=>v instanceof HTMLElement;
const safeRoleId=v=>typeof v==='string'&&v.length<=128&&v.toLowerCase().endsWith('.png')&&!/[\\/:*?"<>|\x00-\x1f]/.test(v);
const pad=v=>String(v).padStart(2,'0');
const quiet=matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
const short=v=>Array.from(String(v||'？').trim())[0]||'？';
const any=(v)=>v!==null&&v!==undefined&&v!=='';
const dataImage=(mime,base64)=>typeof base64==='string'&&base64.length>0&&base64.length<=24*1024*1024&&/^(?:image\/(?:png|jpeg|webp|gif))$/.test(mime)&&/^[A-Za-z0-9+/=\r\n]+$/.test(base64)?'data:'+mime+';base64,'+base64:null;

function iconify(button,icon,visible=''){
 if(!isNode(button))return button;const old=labelOf(button);
 if(old){button.setAttribute('aria-label',old);button.title=old;}
 button.classList.add('cw-frost-chat-action');
 // Keep the original native button (listeners, disabled state, command attrs).
 // Only its label subtree is replaced with the established Frost icon/label.
 button.replaceChildren(createIcon(icon),node('span',visible?'cw-frost-action-label':'cw-frost-sr',visible||old));
 return button;
}
function disclosure(label,icon,content){
 const d=node('details','cw-frost-disclosure'),summary=node('summary','cw-frost-disclosure-toggle');
 summary.title=label;summary.setAttribute('aria-label',label);summary.append(createIcon(icon),node('span','cw-frost-sr',label));
 const menu=node('div','cw-frost-disclosure-panel');menu.append(content);d.append(summary,menu);
 d.addEventListener('keydown',e=>{if(e.key==='Escape'&&d.open){e.preventDefault();d.open=false;summary.focus({preventScroll:true});}});
 d.addEventListener('toggle',()=>{if(!d.open)return;for(const x of document.querySelectorAll('#sheld .cw-frost-disclosure[open]'))if(x!==d&&!x.contains(d)&&!d.contains(x))x.open=false;});
 return d;
}
function timestamp(raw){
 if(!any(raw))return '';const parsed=new Date(raw);
 if(Number.isNaN(parsed.getTime()))return typeof raw==='string'?raw.slice(0,120):'';
 return parsed.getFullYear()+'年'+(parsed.getMonth()+1)+'月'+parsed.getDate()+'日 '+pad(parsed.getHours())+':'+pad(parsed.getMinutes());
}
// Original Frost app.js formatDurationSec/countVisibleChars, adapted to the
// bounded, authenticated native history display DTO rather than ST globals.
function duration(start,end){
 if(!any(start)||!any(end))return '';const ms=new Date(end).getTime()-new Date(start).getTime();
 if(!Number.isFinite(ms)||ms<50||ms>3600_000)return '';return ms<10_000?(ms/1000).toFixed(1)+'s':Math.round(ms/1000)+'s';
}
function countChars(raw=''){
 return Array.from(String(raw||'').replace(/<[^>]*>/g,' ').replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60/g,m=>m.replace(/\x60\x60\x60/g,'')).replace(/\s+/g,'')).length;
}

export function createFrostChatAvatars({api,alive=()=>true,role=null,group=null,resolveAvatar=getFrostRoleAvatarUrl}={}){
 const cache=new Map(),allowed=new Set(group?.members??(safeRoleId(role?.id)?[role.id]:[]));let personas;
 const live=()=>alive()&&typeof api==='function';
 function remember(key,load){if(!live())return Promise.resolve(null);if(!cache.has(key))cache.set(key,Promise.resolve().then(load).catch(()=>null));return cache.get(key);}
 const readRole=id=>{
  if(!safeRoleId(id)||!allowed.has(id))return Promise.resolve(null);
  return remember('role:'+id,async()=>{
   if(typeof resolveAvatar==='function'){const url=await resolveAvatar(id);if(live()&&typeof url==='string'&&url.startsWith('blob:'+location.origin+'/'))return url;}
   const info=role?.id===id&&/^[a-f0-9]{64}$/.test(role?.revision??'')?role:await api('role',{roleId:id});
   if(!live()||info?.id!==id||!/^[a-f0-9]{64}$/.test(info.revision??''))return null;
   const r=await api('role-card-export',{roleId:id,revision:info.revision,format:'png'});
   if(!live())return null;return dataImage('image/png',r?.data);
  });
 };
 function roster(){return personas??=api('persona-list').catch(()=>null);}
 const readUser=row=>remember('persona:'+String(row?.userAvatarId??row?.name??''),async()=>{
  const snap=await roster();if(!live()||!Array.isArray(snap?.items))return null;
  // Do not guess a former persona, and do not lend a private account avatar
  // to a group without a specifically authenticated recorded persona id.
  const explicit=row?.userAvatarId;
  const item=explicit?snap.items.find(x=>x.id===explicit):group?null:snap.items.find(x=>x.id===snap.activeId&&String(x.name)===String(row?.name));
  if(!item?.avatarAvailable||typeof item.id!=='string')return null;
  const p=await api('persona-avatar-read',{avatarId:item.id});
  return live()?dataImage(p?.mime,p?.image):null;
 });
 const apply=(holder,promise,name)=>{
  promise.then(url=>{if(!url||!live()||!holder.isConnected)return;const img=node('img','cw-frost-original-avatar');img.alt=(name||'')+'头像';img.decoding='async';img.src=url;
    img.onerror=()=>{if(img.isConnected)img.replaceWith(node('span','cw-frost-avatar-fallback',short(name)));};holder.replaceChildren(img);}).catch(()=>{});
 };
 return Object.freeze({forRole:readRole,forUser:readUser,attach(holder,row){
  if(!live()||row?.isSystem===true)return;
  if(row?.isUser===true)return apply(holder,readUser(row),row.name);
  const id=safeRoleId(row?.speakerId)?row.speakerId:group?null:role?.id;
  if(id)return apply(holder,readRole(id),row?.name);
 },attachRole(holder,r){if(r?.id)return apply(holder,readRole(r.id),r.name??r.label);}});
}

function recordedProvider(row){
 const provider=String(row.provider??''),model=String(row.modelId??'');
 if(/deepseek|claude|anthropic|gemini|google|gpt|openai|codex|(?:^|[-_])o[134](?:[-_]|$)/i.test(model)||/^(?:deepseek|claude|anthropic|makersuite|vertexai|gemini|google|openai|codex|work)$/i.test(provider))return portraitProvider(provider.toLowerCase(),model);
 return null;
}
function addReplyMeta(block,row,latest,alive){
 if(row.isSystem===true||row.isUser===true)return;
 const model=typeof row.modelId==='string'?row.modelId.trim().slice(0,160):'';
 const meta=node('footer','cw-reply-meta-bar');meta.setAttribute('aria-label','原回复信息');
 const id=node('div','cw-reply-meta-id'),stats=node('div','cw-reply-meta-stats');
 let orb=null;
 if(model){
  const provider=recordedProvider(row),providerMeta=provider?getProviderMeta(provider):null;
  const display=String(row.provider??'').startsWith('agy')?(agySelection(model)?.name||model):model;
  const emblem=createEmblemElement('message'),name=node('span','cw-reply-meta-model',display);
  name.title=(providerMeta?.company||String(row.provider||'原消息未记录厂商'))+' · '+model;if(provider)id.append(emblem.wrap);id.append(name);
  if(providerMeta?.markSvg){const mark=node('span','cw-reply-meta-mark');mark.setAttribute('aria-hidden','true');mark.dataset.company=provider;mark.innerHTML=providerMeta.markSvg;id.append(mark);}
  if(provider&&latest&&!quiet.matches){
   requestAnimationFrame(()=>{
    if(!meta.isConnected||!alive())return;
    try{orb=registerProviderOrb({canvas:emblem.canvas,host:meta,getProvider:()=>provider,isVisible:()=>meta.isConnected&&alive()&&!document.hidden,isBusy:()=>false,phaseOffset:.45});}
    catch{/* A renderer unavailable on this machine does not change a recorded model. */}
   });
   const observer=new MutationObserver(()=>{if(!meta.isConnected||!alive()){observer.disconnect();orb?.dispose();}});
   observer.observe(document.body,{childList:true,subtree:true});
  }else{emblem.wrap.hidden=true;}
 }else if(latest){id.append(node('span','cw-reply-meta-model','原消息未记录模型'));}
 const metric=(kind,value)=>{if(any(value))stats.append(node('span','cw-reply-stat cw-reply-stat--'+kind,value));};
 const length=Number.isSafeInteger(row.messageLength)&&row.messageLength>=0?row.messageLength:!row.shortened?countChars(row.mes):null;
 if(length!==null)metric('chars',length+' 字');
 else if(row.shortened)metric('status','正文预览');
 metric('dur',duration(row.genStarted,row.genFinished));
 if(Number.isSafeInteger(row.tokenCount)&&row.tokenCount>=0)metric('tokens',row.tokenCount+' tokens');
 if(row.candidate?.total>1)metric('swipes','版本 '+(row.candidate.index+1)+'/'+row.candidate.total);
 if(Number.isSafeInteger(row.number))metric('turn','#'+row.number);
 if(id.childElementCount)meta.append(id);if(stats.childElementCount)meta.append(stats);
 if(meta.childElementCount)block.append(meta);
}
function bodyText(raw){
 const result=node('div','mes_text');const value=String(raw??'');
 // Text nodes preserve the exact original content; never insert role/model HTML
 // or use an untrusted message URL. The old Markdown renderer can be injected by
 // a caller with the same trusted native presentation contract.
 const p=node('p','',value);result.append(p);return result;
}
export function decorateFrostMessage(item,row,{avatars=null,latest=false,alive=()=>true,renderBody=null}={}){
 if(!isNode(item)||!row||item.dataset.frostMessage==='1')return item;
 item.dataset.frostMessage='1';item.classList.add('mes','cw-frost-message');
 const original=Array.from(item.children),name=original.find(n=>n.tagName==='STRONG'),paragraph=original.find(n=>n.tagName==='P');
 item.setAttribute('mesid',String(Number(row.number)-1));item.setAttribute('ch_name',String(row.name||''));
 item.setAttribute('is_user',String(row.isUser===true));item.setAttribute('is_system',String(row.isSystem===true));
 if(latest&&row.isUser!==true&&row.isSystem!==true)item.classList.add('cw-latest-reply');
 const avatarWrap=node('div','mesAvatarWrapper'),avatar=node('div','avatar');avatar.append(node('span','cw-frost-avatar-fallback',short(row.name)));avatarWrap.append(avatar);avatars?.attach(avatar,row);
 const block=node('div','mes_block'),header=node('div','ch_name flex-container justifySpaceBetween'),cluster=node('div','flex-container flex1 alignitemscenter'),line=node('div','flex-container alignItemsBaseline');
 const title=name||node('span','',row.name||('消息 '+row.number));title.classList.add('name_text');
 const time=node('small','timestamp',timestamp(row.sentAt));if(!time.textContent)time.hidden=true;
  line.append(title,time);
 const provider=recordedProvider(row);if(provider&&row.isUser!==true&&row.isSystem!==true&&typeof row.modelId==='string'){
  const mark=getProviderMeta(provider)?.markSvg;if(mark){const badge=node('span','cw-frost-timestamp-model');badge.title=row.modelId;badge.setAttribute('aria-label','原回复模型 '+row.modelId);badge.innerHTML=mark;line.append(badge);}
 }
 cluster.append(line);header.append(cluster);
 const actions=node('div','mes_buttons'),overflow=node('div','cw-frost-extra-message-actions');let candidate=null,editButton=null;
 for(const child of original){
  if(child===name||child===paragraph)continue;
  if(child.matches('.cw-native-history-media,.cw-native-voice-message'))continue;
  if(child.matches('.cw-native-actions')&&Array.from(child.querySelectorAll('button')).some(b=>/^上一候选|^下一候选/.test(labelOf(b)))){candidate=child;continue;}
  if(child.tagName==='BUTTON'){
   if(/^编辑/.test(labelOf(child))){editButton=child;actions.append(iconify(child,'pencil'));}
   else overflow.append(child);
  }
 }
 if(typeof row.mes==='string'&&!row.shortened&&navigator.clipboard?.writeText){
  const copy=node('button','','复制');copy.type='button';copy.onclick=()=>{if(!alive())return;void navigator.clipboard.writeText(row.mes).then(()=>{if(copy.isConnected)copy.textContent='已复制';}).catch(()=>{if(copy.isConnected)copy.textContent='复制未完成';});};overflow.append(copy);
 }
 if(overflow.childElementCount)actions.prepend(disclosure('消息操作','ellipsis',overflow));
 if(actions.childElementCount)header.append(actions);
 block.append(header);
 const reasoning=typeof row.reasoning==='string'?row.reasoning:'';
 if(reasoning){const d=node('details','mes_reasoning_details cw-frost-reasoning'),s=node('summary','mes_reasoning_summary','思考过程'+(any(row.reasoningDuration)?' · '+String(row.reasoningDuration):''));d.append(s,node('p','mes_reasoning',reasoning));block.append(d);}
 const shown=typeof row.displayText==='string'?row.displayText:paragraph?.textContent??row.mes??'';
 let text=typeof renderBody==='function'?renderBody(shown,row):null;
 if(!isNode(text))text=renderFrostMarkdown(shown);else text.classList.add('mes_text');
 // The original click-to-edit reading preference invokes only the existing
 // native row's editor; selected text, links, controls and active operations
 // retain their normal behaviour. The original keyboard/button remains.
 if(editButton)text.addEventListener('click',event=>{if(document.body.dataset.cwClickEdit!=='true'||!alive()||!editButton.isConnected||editButton.disabled||item.closest('[inert]')||event.defaultPrevented||event.target.closest?.('a,button,input,textarea,select,summary,details,[contenteditable=true]')||!getSelection()?.isCollapsed)return;editButton.click();});
 block.append(text);
 const media=node('div','mes_media_wrapper'),voice=node('div','cw-frost-row-voice');
 for(const child of original){
  if(child.matches('.cw-native-history-media'))media.append(child);
  else if(child.matches('.cw-native-voice-message'))voice.append(child);
  else if(child!==name&&child!==paragraph&&child!==candidate&&child.tagName!=='BUTTON')block.append(child);
 }
 if(media.childElementCount)block.append(media);
 if(voice.childElementCount)block.append(voice);
 if(latest||row.modelId||row.genStarted||row.genFinished)addReplyMeta(block,row,latest,alive);
 if(candidate){
  candidate.classList.add('cw-frost-swipe');
  const [prev,next]=Array.from(candidate.querySelectorAll('button'));if(prev){prev.classList.add('swipe_left');iconify(prev,'chevron-left');}if(next){next.classList.add('swipe_right');iconify(next,'chevron-right');}
  for(const span of candidate.querySelectorAll('span:not(.cw-frost-sr)'))span.classList.add('swipes-counter');
  block.append(candidate);
 }else if(row.candidate?.total===1&&!row.isUser){const counter=node('div','cw-frost-single-swipe');counter.append(node('span','swipes-counter','1/1'));block.append(counter);}
 item.replaceChildren(avatarWrap,block);
 return item;
}

function configurePicker(attachmentsNode){
 if(!isNode(attachmentsNode))return null;
 const input=attachmentsNode.querySelector('input[type=file]');if(!input)return null;
 attachmentsNode.classList.add('cw-frost-image-draft');const label=input.closest('label');label?.classList.add('cw-frost-sr');
 const b=iconButton('发图片','image',()=>{if(!input.disabled)input.click();});
 b.classList.add('cw-chat-image-action');b.replaceChildren(createIcon('image'),node('span','cw-frost-action-label','发图片'));
 b.disabled=input.disabled;b.title='发图片 · 每条最多4张，单张6 MiB，合计12 MiB';
 const observer=new MutationObserver(()=>{b.disabled=input.disabled;if(!attachmentsNode.isConnected&&!b.isConnected)observer.disconnect();});
 observer.observe(input,{attributes:true,attributeFilter:['disabled']});
 const lifetime=new MutationObserver(()=>{if(!attachmentsNode.isConnected&&!b.isConnected){observer.disconnect();lifetime.disconnect();}});
 lifetime.observe(document.body,{childList:true,subtree:true});
 return b;
}
export function decorateFrostComposer(composer,{area,label,speechHost,attachmentsNode,docsNode,controls,send,stop,regen,keep,reload,creative,drawPanel,picker,personaBox,presetsNode,draftInfo,output,group=false,extraTools=[],searchToggle=null,searchToggleNode=null,continueButton=null}={}){
 if(!isNode(composer)||!isNode(area)||composer.dataset.frostComposer==='1')return composer;
 composer.dataset.frostComposer='1';composer.classList.add('cw-frost-composer');
 // Preserve current composer identity and .cw-native-card: attachment/voice/
 // send state checks continue holding this exact live node and listeners.
 area.id='send_textarea';area.classList.add('cw-frost-send-textarea');area.rows=1;area.autocomplete='off';
 area.placeholder='输入想发送的消息，或输入 /? 获取帮助';
 if(label){label.classList.add('cw-frost-send-label');for(const c of label.children)if(c!==area)c.classList.add('cw-frost-sr');}
 const ownControls=controls&&Array.from(controls.children),heading=Array.from(composer.children).find(c=>c.tagName==='H2');if(heading)heading.classList.add('cw-frost-sr');
 const tools=node('div','cw-frost-conversation-tools cw-conversation-actions'),upper=node('div','cw-frost-composer-upper');
 if(group&&picker){picker.classList.add('cw-frost-actor-choice');tools.append(picker);}
 if(creative&&ownControls?.includes(creative))tools.append(iconify(creative,'image','绘图工作台'));
 if(isNode(continueButton))tools.append(iconify(continueButton,'chevron-right','续写'));
 for(const x of extraTools)if(isNode(x)&&x!==continueButton)tools.append(/续写/.test(labelOf(x))?iconify(x,'chevron-right','续写'):x);
 if(regen&&ownControls?.includes(regen))tools.append(iconify(regen,'rotate','重写回复'));
 if(isNode(searchToggleNode??searchToggle))upper.append(searchToggleNode??searchToggle);
 if(personaBox){personaBox.classList.add('cw-frost-persona-choice');upper.append(personaBox);}
 const bar=node('div','cw-frost-send-bar');bar.id='nonQRFormItems';
 const left=node('div','cw-frost-send-left alignContentCenter');left.id='leftSendForm';
 const right=node('div','cw-frost-send-right alignContentCenter');right.id='rightSendForm';
 const image=configurePicker(attachmentsNode);if(image)left.append(image);
 const menu=node('div','cw-frost-composer-menu');
 for(const c of [presetsNode,drawPanel,docsNode])if(isNode(c))menu.append(c);
 for(const c of [keep,reload])if(isNode(c)&&ownControls?.includes(c))menu.append(c);
 if(controls)for(const c of Array.from(controls.children))if(c!==send&&c!==stop&&c!==regen&&c!==creative&&c!==continueButton&&!extraTools.includes(c))menu.append(c);
 if(menu.childElementCount){const details=disclosure('聊天工具','menu',menu);details.classList.add('cw-frost-composer-options');details.querySelector('summary').id='options_button';left.append(details);}
 if(speechHost){speechHost.classList.add('cw-frost-speech-control');const details=disclosure('语音输入','volume-2',speechHost);details.classList.add('cw-frost-speech-menu');let opened=false;details.addEventListener('toggle',()=>{if(details.open){opened=true;return;}if(opened){opened=false;speechHost.querySelector('.cw-speech-cancel')?.click();}});left.append(details);}
 if(send&&ownControls?.includes(send)){send.id='send_but';iconify(send,'arrow-up');right.append(send);}
 if(stop&&ownControls?.includes(stop)){stop.id='mes_stop';iconify(stop,'square');right.append(stop);}
 bar.append(left,label??area,right);const sendShell=node('div','cw-frost-send-shell');sendShell.id='send_form';sendShell.append(bar);
 if(draftInfo){draftInfo.classList.add('cw-frost-draft-information');draftInfo.setAttribute('role','status');draftInfo.setAttribute('aria-live','polite');const attention=()=>{const quiet=/^(?:|输入内容仅保存为此会话草稿，不会自动发送。|草稿待保存…|草稿保存在此群会话。|草稿已保存到此角色的当前聊天。|草稿已清空。|已恢复未发送草稿。)$/;draftInfo.toggleAttribute('data-frost-draft-attention',!quiet.test(draftInfo.textContent));};new MutationObserver(attention).observe(draftInfo,{childList:true,characterData:true,subtree:true});attention();}
 if(output){output.classList.add('cw-frost-streamed-reply');output.setAttribute('aria-live','polite');}
 const remainder=Array.from(composer.children).filter(c=>![heading,picker,personaBox,presetsNode,drawPanel,label,area,speechHost,attachmentsNode,docsNode,draftInfo,output,controls].includes(c));
 composer.replaceChildren(...(heading?[heading]:[]),...(output?[output]:[]),tools,upper,...(attachmentsNode?[attachmentsNode]:[]),sendShell,...(draftInfo?[draftInfo]:[]),...remainder);
 return composer;
}

export function mountFrostChatFrame({host,rows,controls,searchPanel=null,modelNode=null,composer=null,role=null,history=null,avatars=null,group=false,inspectorNode=null}={}){
 if(!isNode(host)||!isNode(rows))return {modelNode,actionsNode:controls,composerNode:composer,controlsNode:null,inspectorNode};
 host.classList.add('cw-frost-chat-view');rows.classList.add('cw-frost-message-list');rows.dataset.historyRows='true';
  if(rows.parentElement!==host)host.append(rows);
 // The very same live native SSE display node moves into the old chat stream.
 // It is not a new stored row: only the native terminal receipt can commit data.
 const stream=isNode(composer)?composer.querySelector('.cw-frost-streamed-reply'):null;let streamObserver=null;
 if(stream){
  const pending=node('article','mes cw-frost-message cw-frost-streaming'),avatarWrap=node('div','mesAvatarWrapper'),avatar=node('div','avatar'),block=node('div','mes_block'),head=node('div','ch_name flex-container justifySpaceBetween'),name=node('strong','name_text'),phase=node('small','cw-frost-stream-phase');
  pending.hidden=true;pending.setAttribute('is_user','false');pending.dataset.frostPending='';avatarWrap.append(avatar);head.append(name,phase);stream.classList.add('mes_text');block.append(head,stream);pending.append(avatarWrap,block);rows.append(pending);
  const stop=composer.querySelector('#mes_stop'),picker=composer.querySelector('.cw-frost-actor-choice select');let lastActor='';
  const update=()=>{pending.hidden=stream.hidden;if(stream.hidden)return;const actor=group&&picker?{id:picker.value,name:picker.selectedOptions[0]?.textContent||'角色'}:role??{name:'角色'};if(actor.id!==lastActor||!avatar.childElementCount){lastActor=actor.id;avatar.replaceChildren(node('span','cw-frost-avatar-fallback',short(actor.name)));avatars?.attachRole(avatar,actor);}name.textContent=actor.name||'角色';phase.textContent=stop&&!stop.disabled?'正在生成…':'未完成预览 · 未保存';};
  streamObserver=new MutationObserver(update);streamObserver.observe(stream,{attributes:true,attributeFilter:['hidden']});if(stop)streamObserver.observe(stop,{attributes:true,attributeFilter:['disabled']});if(picker)picker.addEventListener('change',update);update();
 }
 const actions=node('div','cw-frost-header-tools'),bottom=node('div','cw-frost-history-pager'),extra=node('div','cw-frost-extra-conversation-actions'),capsule=node('div','cw-inspector-actions cw-frost-inspector-action-group'),primary=node('div','cw-frost-header-primary');
 const menuContent=node('div','cw-frost-conversation-menu-stack');menuContent.append(extra);if(inspectorNode)menuContent.append(inspectorNode);
 const overflow=disclosure('更多会话操作','ellipsis',menuContent);if(inspectorNode)overflow.dataset.frostConversationInspector='';
 let headerObserver=null;
 const moveButtons=()=>{
  if(isNode(controls))for(const b of Array.from(controls.children)){
   if(b.tagName!=='BUTTON'||b.dataset.frostHeaderDecorated==='1')continue;const n=labelOf(b);b.dataset.frostHeaderDecorated='1';
   if(/^(更早|更新)/.test(n)){bottom.append(iconify(b,/更早/.test(n)?'chevron-left':'chevron-right',n));continue;}
   const icon=/新建/.test(n)?'plus':/返回.*列表/.test(n)?'clock-rotate-left':/配图/.test(n)?'image':/语音/.test(n)?'volume-2':/世界书/.test(n)?'book-open':/记忆/.test(n)?'book-open':/导出|分支/.test(n)?'copy':/当前会话|当前群/.test(n)?'save':/父聊天|返回首页/.test(n)?'chevron-left':'menu';
   const core=/新建|返回.*列表|为本条配图|语音|记忆与本地资料|返回首页/.test(n);
   if(!core){extra.append(iconify(b,icon,n));continue;}
   const visible=/为本条配图|记忆与本地资料|语音/.test(n)?(/配图/.test(n)?'为本条配图':/语音/.test(n)?'语音':'记忆'):'';
   iconify(b,icon,visible);b.classList.add('cw-button');if(visible){b.classList.add('cw-inspector-tab');capsule.append(b);}else{b.classList.add('cw-frost-header-icon');if(/新建/.test(n))b.dataset.frostHeaderOrder='new';else if(/返回.*列表/.test(n))b.dataset.frostHeaderOrder='history';primary.append(b);}
  }
  overflow.hidden=!extra.childElementCount&&!inspectorNode;
 };
 if(isNode(controls)){controls.classList.add('cw-frost-header-live-actions');actions.append(controls);controls.append(capsule,primary);moveButtons();headerObserver=new MutationObserver(moveButtons);headerObserver.observe(controls,{childList:true});}
 if(searchPanel){searchPanel.classList.add('cw-frost-search-pane');actions.append(disclosure('搜索当前会话正文','search',searchPanel));}
 actions.append(overflow);
 // Existing asynchronous parent-history controls append into their original
 // controls element. Its live connection and original event closures survive.
 return {role,history,modelNode,actionsNode:actions,composerNode:composer,controlsNode:bottom,inspectorNode:null,avatars,group,
  dispose(){streamObserver?.disconnect();headerObserver?.disconnect();host.classList.remove('cw-frost-chat-view');for(const d of actions.querySelectorAll('details'))d.open=false;}};
}
