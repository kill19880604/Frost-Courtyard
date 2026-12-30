// Reuse original glass perimeter maps, navigation spring and native range
// fraction. No SillyTavern drawer/pointer initialization or secondary actions.
import {setupGlass} from './glass-optics.js';
import {trackSidebarPill,syncRangeFraction} from './motion.js';

let installed=false;
function wireRanges(){
 const items=new Map();
 function remove(input){const v=items.get(input);if(!v)return;v.life.abort();v.range.remove();items.delete(input);}
 function bounds(input){
  const min=Number(input.min),max=Number(input.max),step=Number(input.dataset.cwRangeStep||input.step);
  return input.min&&input.max&&Number.isFinite(min)&&Number.isFinite(max)&&max>min&&Number.isFinite(step)&&step>0?{min,max,step}:null;
 }
 function attach(input){
  const b=bounds(input);if(!b)return;const {min,max,step}=b;
  const range=document.createElement('input');range.type='range';range.min=String(min);range.max=String(max);range.step=String(step);
  range.className='cw-native-range';range.setAttribute('aria-label',(input.dataset.cwRange||'数值')+'（滑块）');
  // Keep the real number field, its label, and the existing form save handler.
  // The slider has no name; only the authored number is ever serialized.
  const life=new AbortController(),opt={signal:life.signal};
  const sync=()=>{const b=bounds(input);range.disabled=!b||input.disabled||input.readOnly;if(!b)return;range.min=String(b.min);range.max=String(b.max);range.step=String(b.step);range.value=String(Number.isFinite(input.valueAsNumber)?input.valueAsNumber:b.min);syncRangeFraction(range);};
  for(const ev of ['input','change'])input.addEventListener(ev,sync,opt);
  range.addEventListener('input',ev=>{
   ev.stopPropagation();if(input.disabled||input.readOnly||input.closest('[inert]')){sync();return;}
   if(input.value!==range.value){input.value=range.value;input.dispatchEvent(new Event('input',{bubbles:true}));}
   syncRangeFraction(range);
  },opt);
  range.addEventListener('change',ev=>{ev.stopPropagation();if(!input.disabled&&!input.readOnly&&!input.closest('[inert]'))input.dispatchEvent(new Event('change',{bubbles:true}));},opt);
  input.after(range);items.set(input,{range,life,sync});sync();
 }
 const selector='input[type=number][data-cw-range]';
 let frame=0;
 function collect(){
  frame=0;
  for(const input of items.keys())if(!input.isConnected||!input.matches(selector))remove(input);
  for(const input of document.querySelectorAll(selector)){if(!items.has(input))attach(input);else items.get(input).sync();}
 }
 const observer=new MutationObserver(records=>{
  if(!records.some(r=>r.type==='attributes'?(r.target.matches?.(selector)||items.has(r.target)):[...r.addedNodes,...r.removedNodes].some(n=>n instanceof Element&&(n.matches(selector)||n.querySelector(selector)))))return;
  if(!frame)frame=requestAnimationFrame(collect);
 });
 observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-cw-range','data-cw-range-step','disabled','readonly','min','max','step','value']});
 // Existing legacy slider visuals also apply to any direct native range inputs.
 const nativeInput=e=>{if(e.target instanceof HTMLInputElement&&e.target.type==='range')syncRangeFraction(e.target);};
 const nativeChange=e=>{nativeInput(e);if(e.target instanceof HTMLSelectElement&&!frame)frame=requestAnimationFrame(collect);};
 document.addEventListener('input',nativeInput);document.addEventListener('change',nativeChange);collect();
 window.addEventListener('pagehide',()=>{observer.disconnect();if(frame)cancelAnimationFrame(frame);for(const input of items.keys())remove(input);document.removeEventListener('input',nativeInput);document.removeEventListener('change',nativeChange);},{once:true});
}
export function setupNativeSurfaceMotion({legacyShell=false}={}){
 if(installed) return;installed=true;
 const nav=document.querySelector(legacyShell?'#top-settings-holder':'.cw-native-nav');
 trackSidebarPill(nav,{activeSelector:legacyShell?'.cw-nav-entry[aria-current="page"],.cw-nav-config.cw-nav-config-active > summary':'button[data-page][aria-current="page"]',native:!legacyShell});
 wireRanges();
 // Original shell uses the original optical anchors; no second listener set.
 requestAnimationFrame(()=>setTimeout(()=>setupGlass({selector:legacyShell?'#top-settings-holder,#courtyard-header,#send_form':'#courtyard-header,.cw-native-nav,[data-cw-composer]',dynamic:true,workerUrl:new URL('./glass-optics-worker.js',import.meta.url)}),0));
}
