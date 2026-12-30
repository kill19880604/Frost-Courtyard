// Native presentation only. All user actions and provider authority remain in the
// native workspace. Reuses the original shared optical shaders, masks and palette.
import {setupLiquidControls} from './liquid-controls.js';
import {createEmblemElement,getProviderMeta,registerProviderOrb} from './provider-emblem.js';

const keys=new Set(['openai','gemini','deepseek','claude']);
const quiet=matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active), (prefers-reduced-transparency: reduce)');
let started=false, committed=false, target, transition, portraitEnabled=false, orb, providerLabel;
const controls=':is(#courtyard-header,.cw-native-nav,#cw-native-main,dialog.cw-confirm-overlay) button:not(.cw-danger):not([data-danger]),.cw-tauri-controls button';
function currentProvider(){const key=document.body.dataset.cwProvider;return keys.has(key)?key:'openai';}
function reduced(){return quiet.matches||document.hidden||document.body.classList.contains('reduced-motion');}
function syncPortrait(){
 const playing=portraitEnabled&&[...document.querySelectorAll('audio')].some(a=>a.isConnected&&!a.paused&&!a.ended);
 document.body.dataset.cwPortraitMotion=portraitEnabled&&!reduced()?(playing?'speaking':'idle'):'off';
}
export function setNativePortraitMotion(value){portraitEnabled=value===true;syncPortrait();}
function syncProvider(){
 const meta=getProviderMeta(currentProvider());
 if(providerLabel)providerLabel.textContent=meta.name;
 orb?.refresh();
}
function apply(key){if(target!==key)return;document.body.dataset.cwProvider=key;syncProvider();}
export function showNativeProvider(key){
 if(!keys.has(key))return false;
 if(target===key&&document.body.dataset.cwProvider===key)return true;
 target=key;transition?.skipTransition();const first=!committed;committed=true;
 if(first||reduced()||!document.startViewTransition||document.body.dataset.cwProvider===key){
  apply(key);return true;
 }
 const root=document.documentElement;root.classList.add('cw-theme-changing');
 const t=transition=document.startViewTransition(()=>{
  apply(key);root.style.setProperty('--cw-sweep',getComputedStyle(document.body).getPropertyValue('--cw-pair'));
 });
 t.ready.catch(()=>{});t.finished.catch(()=>{}).finally(()=>{
  if(transition!==t)return;transition=null;root.style.removeProperty('--cw-sweep');root.classList.remove('cw-theme-changing');
 });
 return true;
}
export function setupNativeMaterial({legacyShell=false}={}){
 if(started)return;started=true;
 const body=document.body, header=document.getElementById('courtyard-header');
 if(!legacyShell)body.classList.add('cw-native-material');
 // Provider identity is decorative UI, not a role avatar or account/model claim.
 if(header&&!legacyShell){
  const band=document.createElement('span');band.className='cw-native-provider-band';
  band.setAttribute('aria-label','当前配色与厂商标志');
  const portrait=document.createElement('span');portrait.className='cw-portrait cw-native-provider-portrait';portrait.setAttribute('aria-hidden','true');
  const emblem=createEmblemElement('pill');
  providerLabel=document.createElement('span');providerLabel.className='cw-native-provider-name';
  band.append(portrait,emblem.wrap,providerLabel);
  const brand=header.querySelector('.cw-native-brand');if(brand)brand.after(band);else header.prepend(band);
  syncProvider();
  const initializeOptics=()=>{
   if(!band.isConnected)return;
   orb=registerProviderOrb({canvas:emblem.canvas,host:emblem.wrap,getProvider:currentProvider,
    isVisible:()=>band.isConnected&&!document.hidden,isBusy:()=>false});
   syncProvider();
  };
  // Let the native DOM/layout and first profile read begin before issuing GL
  // compilation, including on software adapters. CSS stays immediately usable.
  requestAnimationFrame(()=>setTimeout(initializeOptics,0));
 }
 // Do not attach old segmented selection handlers to native tabs; native actions
 // own pointer/keyboard/scroll. Only independent visual canvas decoration mounts.
 if(!legacyShell)requestAnimationFrame(()=>setTimeout(()=>setupLiquidControls({buttonSelector:controls,segmentSelector:'.cw-native-unused-segment',
  markerSelector:'.cw-native-nav > .cw-nav-selection',dynamicHostSelectors:['body'],nativeControls:true}),0));
 const observers=new MutationObserver(records=>{if(records.some(r=>r.attributeName==='data-cw-provider'))syncProvider();syncPortrait();});
 observers.observe(body,{attributes:true,attributeFilter:['data-cw-provider','class']});
 for(const name of ['play','pause','ended','emptied'])document.addEventListener(name,syncPortrait,true);
 document.addEventListener('visibilitychange',syncPortrait);quiet.addEventListener('change',syncPortrait);
 window.addEventListener('pagehide',()=>{observers.disconnect();orb?.dispose();for(const name of ['play','pause','ended','emptied'])document.removeEventListener(name,syncPortrait,true);quiet.removeEventListener('change',syncPortrait);document.removeEventListener('visibilitychange',syncPortrait);},{once:true});
 syncPortrait();
}
