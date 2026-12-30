// Original task, model and space panels use the same owner services through a
// narrow native adapter. They neither import a ST runtime nor receive a bridge token.
import {createIcon} from './icons.js';import {cwConfirm} from './modal.js';import {openExternalUrl} from './desktop-shell.js';
import {createTaskRuntimePanel} from './task-runtime-panel.js';import {createModelManagerPanel} from './model-manager-panel.js';import {setupSpaceCleanupPanel} from './space-cleanup-panel.js';
import {createNativeVoiceAudioSource} from './voice-panel.js';
const e=(t,v='')=>Object.assign(document.createElement(t),{textContent:v});
const button=(label,icon,fn,cls='')=>{const b=e('button');b.type='button';b.className='cw-button '+cls;if(icon)b.append(createIcon(icon));b.append(e('span',label));b.addEventListener('click',fn);return b;};
function adapter(api){return (route,body={})=>{const map={'/api/tasks':'task-list','/api/tasks/cancel':'task-cancel','/api/tasks/retry-step':'task-retry','/api/desktop?main=':'runtime-info','/api/diagnostics/check':'diagnose','/api/resources/gpu/reconcile':'gpu-reconcile','/api/models/overview':'model-overview','/api/models/download':'model-download','/api/models/download/status':'model-download-status','/api/models/download/cancel':'model-download-cancel','/api/models/unload-vram':'model-unload','/api/cleanup':'space-list'};
 const voice={'/api/voice/profiles':'list','/api/voice/profiles/add':'add','/api/voice/profiles/activate':'activate','/api/voice/profiles/delete':'delete'};
 if(voice[route])return api('voice-profile-'+voice[route],route.endsWith('/activate')?{id:body.id,allowOffline:true}:body||{});
 const op=route==='/api/cleanup'&&body?.ids?'space-remove':route.startsWith('/api/desktop?')?'runtime-info':map[route];if(!op)throw Error('当前窗口不支持此旧维护路径。');
 const payload=op==='gpu-reconcile'?{confirmed:true}:['task-cancel','task-retry','model-download','model-download-cancel','model-unload','space-remove'].includes(op)?{...(body||{}),confirmed:true}:body||{};
 return api('maintenance-'+op,payload);};}
// Exactly one transient in-window native navigation intent; never persisted.
// Observe the native nav state so Home/other pages clear it even when changed
// programmatically, rather than waiting for a legacy, absent cw:panel-open.
let modelReturn=null;
function clearModelReturn(expected=modelReturn){if(!expected||modelReturn!==expected)return;expected.observer.disconnect();modelReturn=null;}
function armModelReturn(key){
 clearModelReturn();
 const nav=document.querySelector('nav.cw-native-nav');if(!nav)return null;
 const intent={key,observer:null};
 intent.observer=new MutationObserver(()=>{const page=nav.querySelector('[data-page][aria-current="page"]')?.dataset.page;if(page&&page!=='settings'&&page!=='tasks')clearModelReturn(intent);});
 modelReturn=intent;intent.observer.observe(nav,{subtree:true,attributes:true,attributeFilter:['aria-current']});return intent;
}
function takeModelReturn(){const key=modelReturn?.key??null;clearModelReturn();return key;}
export async function showNativeTaskCenter(ctx,{initialTab='runtime',isSynthetic=()=>true}={}){
 const root=e('section');root.className='cw-frost-management cw-frost-maintenance cw-native-maintenance';const tabs=e('div');tabs.className='cw-task-tabs';tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','任务与模型视图');const pane=e('div');root.append(tabs,pane);ctx.host.replaceChildren(root);
 const bridge=adapter(ctx.api);let tab='runtime',active=null,stopped=false,timer=null,prior;const alive=()=>ctx.alive()&&!stopped;
 const goQQ=()=>ctx.openPage('qq'),goSettings=()=>ctx.openPage('settings',{section:'connection'});
 const navigateConnections=key=>{if(!alive()||tab!=='models')return;const intent=armModelReturn(key);goSettings();if(alive())clearModelReturn(intent);};
 const subscribe=(topic,fn)=>{if(topic!=='model-download')return ()=>{};const run=async()=>{try{const next=await bridge('/api/models/download/status');if(!alive()||tab!=='models')return;const sig=JSON.stringify(next);if(sig!==prior){prior=sig;fn(next);}}catch(err){if(alive()&&tab==='models')ctx.say(err.message,true);}};timer=setInterval(run,1500);return ()=>{clearInterval(timer);timer=null;};};
 async function select(value){if(!alive())return;active?.dispose?.();clearInterval(timer);timer=null;prior=null;tab=value;pane.replaceChildren();for(const b of tabs.children)b.setAttribute('aria-selected',String(b.dataset.tab===value));
   const diagnosticActions={open_models:()=>select('models'),open_qq:goQQ,open_connections:goSettings,reconcile_gpu:()=>bridge('/api/resources/gpu/reconcile'),check_drawing:()=>ctx.openPage('tools'),check_voice:()=>select('models')};
   if(tab==='runtime')active=createTaskRuntimePanel({body:pane,button,bridge,alive:()=>alive()&&tab==='runtime',say:ctx.say,openOrigin:ctx.openTaskOrigin,diagnosticActions,goQQ});
   else{active=createModelManagerPanel({button,tell:ctx.say,bridge,subscribe,goSettings,goQQ,navigateConnections,voiceAudioSource:createNativeVoiceAudioSource(ctx.api),openExternalUrl:url=>{if(isSynthetic())return ctx.say('合成验收不打开外部程序或网页。');return openExternalUrl(url);}});pane.append(active.root);}
   try{await active.load();}catch(e){if(alive())ctx.say(e.message,true);}
 }
 for(const [key,label] of [['runtime','运行任务'],['models','模型与模块']]){const b=button(label,'',()=>void select(key),'cw-task-tab');b.dataset.tab=key;b.setAttribute('role','tab');b.onkeydown=ev=>{if(['ArrowLeft','ArrowRight'].includes(ev.key)){ev.preventDefault();void select(key==='runtime'?'models':'runtime');}};tabs.append(b);}
 const returnKey=takeModelReturn(),startingFocus=document.activeElement;
 await select(returnKey||initialTab==='models'?'models':'runtime');
 if(returnKey&&alive()&&tab==='models'&&(document.activeElement===startingFocus||document.activeElement===document.body)){
   const targets=[...pane.querySelectorAll('[data-cw-model-return]')];
   const target=targets.find(b=>b.dataset.cwModelReturn===returnKey)||targets.find(b=>b.dataset.cwModelReturn==='connections');
   target?.focus({preventScroll:true});
 }
 return ()=>{stopped=true;active?.dispose?.();clearInterval(timer);};
}
export async function showNativeSpaceCleanup(ctx){const body=e('section');body.className='cw-frost-management cw-frost-maintenance cw-native-maintenance';ctx.host.replaceChildren(body);const load=setupSpaceCleanupPanel({page:{body,tell:ctx.say},button,bridge:adapter(ctx.api),confirm:(title,message)=>cwConfirm({title,message,confirmText:'删除',danger:true})});await load();}
