import {setupK2Panels} from './drawing-k2-view.js';
// Old catalogue browser, same controls and original semantics, but all requests
// now enter the native window's authenticated/local account route.
export function mountNativeK2({host,api,alive,say,button,getEngine,getSize,setSize,getDescription,setPrompt,onChange,getArchiveSelection=()=>null}){
 const motifHost=document.createElement('div'),charHost=document.createElement('div');
 motifHost.className='cw-k2-motif-host';charHost.className='cw-k2-char-host';host.append(motifHost,charHost);
 let revision='',available=false,disposed=false,panel=null;
 const current=()=>!disposed&&host.isConnected&&alive();
 const routes={meta:[],motifs:['q','genre','series','aspect','limit','offset'],motif:['id'],outfits:['q','cat','limit'],characters:['q','work','limit','offset']};
 async function request(url){
  const u=new URL(url,'https://local.invalid');const name=u.pathname.split('/').at(-1);
  if(u.origin!=='https://local.invalid'||u.pathname!=='/api/drawing/k2/'+name||!Object.hasOwn(routes,name)||[...u.searchParams.keys()].some(k=>!routes[name].includes(k)))throw Error('本地图鉴路由不匹配。');
  const b=Object.fromEntries([...u.searchParams].map(([k,v])=>[k,k==='limit'||k==='offset'?Number(v):v])),r=await api('tools-k2-'+name,b);
  if(!current())throw Error('本地图鉴窗口已离开。');if(name==='meta'){revision=r.revision||'';available=r.available===true;}return r;
 }
 function selected(){
  if(!revision||!available)return null;const {width,height}=getSize(),aspect=width>height?'landscape':height>width?'portrait':'square';
  return {motifId:panel?.getSelectedMotif()?.id||'',characterIds:(panel?.getPinnedCharacters()||[]).map(c=>c.id),outfitId:panel?.getSelectedOutfit()?.id||'',revision,aspect};
 }
 function wrappedButton(label,_icon,fn){const b=button(label,fn);b.classList.add('cw-button');return b;}
 panel=setupK2Panels({motifHost,charHost,button:wrappedButton,getEngine,request,allowExternalSearch:false,onChange:()=>onChange?.(selected()),setThumbnail:async(img,kind,id)=>{
  try{const v=await api('tools-k2-thumb',{kind,id});if(current()&&v?.type==='image/webp'&&typeof v.base64==='string')img.src='data:image/webp;base64,'+v.base64;}catch{/* thumbnail unavailable; catalogue text stays visible */}
 },onRecommendAspect:async aspect=>{
  const engine=getEngine(),v=await api('tools-k2-aspect',{engine,aspect});if(current()&&engine===getEngine())setSize(v);
 },onAssemble:async density=>{
  const v=selected(),engine=getEngine(),description=getDescription(),archiveSelection=getArchiveSelection();if(!v?.motifId)return say('先选择一个白垩光母题。');
  const r=await api('tools-k2-assemble',{selection:v,description,density,...(archiveSelection?{archiveSelection}:{})});
  if(!current()||engine!==getEngine()||JSON.stringify(v)!==JSON.stringify(selected())||description!==getDescription()||JSON.stringify(archiveSelection)!==JSON.stringify(getArchiveSelection()))throw Error('图鉴选择或需求已改变；没有覆盖新草稿。');
  if(typeof r.prompt!=='string'||!r.prompt.trim())throw Error('本地长文回执无效。');setPrompt(r.prompt);say('本地长文已生成 · '+r.wordCount+' 词'+(r.hasChineseNote?' · 中文剧情如需融合请选主模型写词。':'')+' · 未保存或运行。');
 }});
 void panel.loadMeta();
 return {selected,setEngine:engine=>panel.setEngine(engine),clearMotif:()=>panel.clearMotif(),dispose(){disposed=true;panel.dispose();}};
}
