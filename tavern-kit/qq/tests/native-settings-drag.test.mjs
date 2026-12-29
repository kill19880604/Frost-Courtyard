import test from 'node:test';import assert from 'node:assert/strict';
import {bindNativeTabDrag} from '../../../extensions/courtyard-workspace/native-workspace/settings-tab-drag.js';
function fake({width=225,scrollWidth=225}={}){
 const labels=['connection','parameters','format','worlds','persona'];
 const tabs=labels.map((id,i)=>({dataset:{settingTab:id},disabled:false,closest(){return this;},getBoundingClientRect(){return {left:i*45,right:i*45+44,width:44};}}));
 const listeners=new Map(),attrs=new Set(),picked=[],nav={clientWidth:width,scrollWidth,
  querySelectorAll:()=>tabs,contains:b=>tabs.includes(b),getBoundingClientRect:()=>({left:0,right:width,top:0,bottom:44}),
  toggleAttribute:(key,value)=>value?attrs.add(key):attrs.delete(key),
  addEventListener:(kind,fn)=>{if(!listeners.has(kind))listeners.set(kind,new Set());listeners.get(kind).add(fn);},
  removeEventListener:(kind,fn)=>listeners.get(kind)?.delete(fn),setPointerCapture:()=>{}
 };
 let blocked=false;const dispose=bindNativeTabDrag(nav,id=>picked.push(id),()=>blocked);
 function event(kind,{x=22,y=22,target=tabs[0],...extra}={}){
  const ev={target,pointerType:'touch',pointerId:1,isPrimary:true,button:0,clientX:x,clientY:y,cancelable:true,detail:1,prevented:false,stopped:false,
   preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;},...extra};
  for(const fn of listeners.get(kind)||[])fn(ev);return ev;
 }
 return {nav,tabs,attrs,picked,event,dispose,block:()=>blocked=true};
}
test('native five-tab rail touch drag selects the release tab exactly once; synthesized click cannot double select',()=>{
 const a=fake();a.event('pointerdown');assert.equal(a.event('pointermove',{x:112}).prevented,true);assert.equal(a.event('pointerup',{x:112}).prevented,true);assert.deepEqual(a.picked,['format']);
 const click=a.event('click');assert.equal(click.stopped,true);assert.equal(a.event('click',{detail:0}).prevented,false);a.event('pointerdown',{pointerType:'mouse'});assert.equal(a.event('click').prevented,false);
 a.dispose();a.event('pointerdown');a.event('pointermove',{x:112});a.event('pointerup',{x:112});assert.deepEqual(a.picked,['format']);
});
test('vertical scrolling, physical native overflow and ordinary taps/mouse stay browser-owned',()=>{
 const a=fake();a.event('pointerdown');assert.equal(a.event('pointermove',{x:24,y:50}).prevented,false);assert.equal(a.event('pointerup',{x:112}).prevented,false);assert.deepEqual(a.picked,[]);
 a.event('pointerdown');assert.equal(a.event('pointerup').prevented,false);assert.equal(a.event('click').prevented,false);
 const b=fake({width:100,scrollWidth:225});assert.equal(b.attrs.has('data-native-scroll'),true);b.event('pointerdown');assert.equal(b.event('pointermove',{x:80}).prevented,false);b.event('pointerup',{x:80});assert.deepEqual(b.picked,[]);
});
test('cancellation, dirty or busy page, second pointer and out-of-rail release never choose a tab',()=>{
 const a=fake();a.event('pointerdown');a.event('pointermove',{x:112});a.event('pointercancel');a.event('pointerup',{x:112});assert.deepEqual(a.picked,[]);
 a.event('pointerdown');a.event('pointermove',{x:112,pointerId:2});a.event('pointerup',{x:112,pointerId:2});a.event('pointercancel');assert.deepEqual(a.picked,[]);
 a.event('pointerdown');a.event('pointermove',{x:112});a.event('pointerup',{x:300});assert.deepEqual(a.picked,[]);
 const b=fake();b.block();b.event('pointerdown');b.event('pointermove',{x:112});b.event('pointerup',{x:112});assert.deepEqual(b.picked,[]);
});
