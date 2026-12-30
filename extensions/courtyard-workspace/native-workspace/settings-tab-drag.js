// Native settings rail: touch horizontal drags select only when the rail is not overflowing.
// Vertical touch scrolling and native horizontal overflow scrolling retain browser ownership.
export function bindNativeTabDrag(nav,choose,blocked=()=>false){
 const minDrag=10,listeners=[];let active=null,suppressClick=false;
 const tabs=()=>Array.from(nav.querySelectorAll('[role=tab]'));
 const overflowing=()=>nav.scrollWidth>nav.clientWidth+1;
 const sync=()=>nav.toggleAttribute('data-native-scroll',overflowing());
 const listen=(type,fn,options)=>{nav.addEventListener(type,fn,options);listeners.push([type,fn,options]);};
 const targetAt=(x,y)=>{
  const rail=nav.getBoundingClientRect();if(x<rail.left||x>rail.right||y<rail.top-12||y>rail.bottom+12)return null;
  let nearest=null,distance=Infinity;
  for(const b of tabs()){if(b.disabled)continue;const r=b.getBoundingClientRect();if(!r.width)continue;
   const d=x<r.left?r.left-x:x>r.right?x-r.right:0;
   if(d<distance){nearest=b;distance=d;}}
  return nearest;
 };
 listen('pointerdown',ev=>{
  suppressClick=false;active=null;sync();
  const button=ev.target?.closest?.('[role=tab]');
  if(ev.pointerType!=='touch'||ev.isPrimary===false||ev.button!==0||blocked()||overflowing()||!button||button.disabled||!nav.contains(button))return;
  active={id:ev.pointerId,x:ev.clientX,y:ev.clientY,axis:null};
 });
 listen('pointermove',ev=>{
  if(!active||active.id!==ev.pointerId)return;
  if(blocked()||overflowing()){active=null;return;}
  const x=Math.abs(ev.clientX-active.x),y=Math.abs(ev.clientY-active.y);
  if(!active.axis){
   if(y>=minDrag&&y>=x){active=null;return;}
   if(x<minDrag||x<=y*1.15)return;
   active.axis='horizontal';
   try{nav.setPointerCapture?.(ev.pointerId);}catch{/* Touch still has its implicit capture. */}
  }
  if(ev.cancelable)ev.preventDefault();
 });
 listen('pointerup',ev=>{
  if(!active||active.id!==ev.pointerId)return;
  const drag=active.axis==='horizontal';active=null;
  if(!drag)return;
  suppressClick=true;if(ev.cancelable)ev.preventDefault();
  const next=!blocked()&&!overflowing()?targetAt(ev.clientX,ev.clientY):null;
  if(next?.dataset.settingTab)void choose(next.dataset.settingTab);
 });
 const cancel=ev=>{if(active?.id===ev.pointerId){suppressClick=active.axis==='horizontal';active=null;}};
 listen('pointercancel',cancel);
 listen('lostpointercapture',ev=>{if(ev.target===nav)cancel(ev);});
 // A completed drag must not also activate the original button via a synthesized click.
 // A later real pointerdown or keyboard click remains available.
 listen('click',ev=>{if(suppressClick&&ev.detail>0){suppressClick=false;ev.preventDefault();ev.stopImmediatePropagation();}},true);
 const observer=typeof ResizeObserver==='function'?new ResizeObserver(sync):null;
 observer?.observe(nav);for(const b of tabs())observer?.observe(b);sync();
 return ()=>{active=null;observer?.disconnect();for(const [type,fn,options] of listeners)nav.removeEventListener(type,fn,options);};
}
