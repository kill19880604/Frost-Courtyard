// Native wrapper around the complete older graphical LoRA controls; the existing
// three workbench slots and this region share one recipe. No legacy Bridge URL.
import {setupDrawingLoraPanelCore} from './drawing-lora-panel-core.js';
export function mountNativeLoraManagement({host,api,alive=()=>true,say=()=>{},getEngine,getSelected=()=>[],onSelected=()=>{},onCatalogChanged=()=>{},getActiveChatCharacter=()=>null,inline=false}){
 const details=document.createElement(inline?'div':'details');details.className='cw-native-lora-management';details.dataset.nativeLoraManagement='v1';
 if(!inline){const summary=document.createElement('summary');summary.textContent='本机 LoRA 管理 / 聊天配图绑定 / 魔搭导入';details.append(summary);}
 const body=document.createElement('div');details.append(body);host.append(details);
 let manager,disposed=false,last=null;const urls=new Map(),pending=new Map();
 const current=()=>!disposed&&alive()&&details.isConnected;
 function role(){const v=getActiveChatCharacter();return v&&typeof v.avatar==='string'?{avatar:v.avatar,name:v.name||v.avatar}:null;}
 function changed(){if(current())Promise.resolve().then(onCatalogChanged).catch(e=>say(e.message||'LoRA 目录暂未刷新。'));}
 function clearImages(){for(const u of urls.values())URL.revokeObjectURL(u);urls.clear();pending.clear();}
 async function bridgeApi(route,b={}){
   const selected=role(),roleId=selected?.avatar,scope=roleId?{roleId}:{};
   if(route==='/api/drawing/loras'){clearImages();last=await api('tools-lora-manage-list',scope);return last;}
   if(!last?.revision)throw Error('请先刷新已经核对的 LoRA 目录。');
   const base={...scope,revision:last.revision};
   if(route==='/api/drawing/loras/meta'){const r=await api('tools-lora-manage-meta',{...base,name:b.key||b.name,kind:b.kind,trigger:b.trigger,defaultStrength:b.defaultStrength});last.revision=r.revision;changed();return r.lora;}
   if(route==='/api/drawing/loras/chat-binding'){if(!selected||b.avatar!==selected.avatar)throw Error('当前角色已经改变，请重新打开聊天 LoRA 绑定。');const r=await api('tools-lora-manage-bind',{...base,name:b.name,strength:b.strength});last.revision=r.revision;return r;}
   if(route==='/api/drawing/loras/import'){const r=await api('tools-lora-manage-import',{...base,url:b.url,family:b.family,alias:b.alias,kind:b.kind,trigger:b.trigger,confirmed:true});last.revision=r.revision;changed();return r.lora;}
   throw Error('未知 LoRA 管理操作。');
 }
 async function paintThumb(img,item){
  const name=item.name;if(urls.has(name)){img.src=urls.get(name);return;}
  try{
   let promise=pending.get(name);
   if(!promise){promise=(async()=>{
      const m=await api('tools-lora-manage-thumb',{...(role()?.avatar?{roleId:role().avatar}:{}),name}),bytes=Uint8Array.from(atob(m.base64),x=>x.charCodeAt(0));
      if(!['image/png','image/jpeg','image/webp'].includes(m.type)||bytes.length!==m.bytes||Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')!==m.sha256)throw Error('缩略图原件回执不完整。');
      if(!current()||pending.get(name)!==promise)return null;
      const u=URL.createObjectURL(new Blob([bytes],{type:m.type}));urls.set(name,u);return u;
   })();pending.set(name,promise);}
   const url=await promise;if(url&&current()&&img.isConnected)img.src=url;
  }catch{/* a preview does not silently change the active recipe */}finally{if(pending.has(name)&&urls.has(name))pending.delete(name);}
 }
 const button=(label,_icon,fn)=>{const b=document.createElement('button');b.type='button';b.className='cw-button';b.textContent=label;b.addEventListener('click',()=>{if(!current()||b.disabled)return;Promise.resolve(fn()).catch(e=>say(e.message||'LoRA 操作未完成。'));});return b;};
 manager=setupDrawingLoraPanelCore({host:body,button,getEngine,getActiveChatCharacter:role,bridgeApi,paintThumb,canSelect:(item,engine)=>Array.isArray(item.compatibleEngines)&&item.compatibleEngines.includes(engine),canChatSelect:item=>item.compatibleEngines?.some(x=>x==='anima-turbo'||x==='anima-aesthetic'),listenBridge:false,retainUnresolved:true,nativeMode:true,onError:say,onChange:()=>{if(current())onSelected(manager.selected().map(x=>({name:x.name.replaceAll('\\','/'),strength:x.strength,trigger:x.trigger})));}});
 manager.setSelected(getSelected());
 return Object.freeze({load:o=>manager.load(o),setEngine:()=>manager.setEngine(),setSelected:rows=>manager.setSelected(rows),selected:()=>manager.selected().map(x=>({name:x.name.replaceAll('\\','/'),strength:x.strength,trigger:x.trigger})),leave(){disposed=true;manager.dispose();clearImages();}});
}
