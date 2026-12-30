// Picker reads only explicitly chosen local files. Scope is the composer instance.
// Historical previews use an authenticated route tied to the JSONL record/revision.
const e=(t,s='')=>Object.assign(document.createElement(t),{textContent:s});
const types={'image/jpeg':[255,216,255],'image/png':[137,80,78,71,13,10,26,10]};
const signature=(mime,b)=>{
 if(types[mime])return types[mime].every((v,i)=>b[i]===v);
 if(mime==='image/webp')return String.fromCharCode(...b.slice(0,4))==='RIFF'&&String.fromCharCode(...b.slice(8,12))==='WEBP';
 if(mime==='image/gif')return ['GIF87a','GIF89a'].includes(String.fromCharCode(...b.slice(0,6)));
 return false;
};
const read64=f=>new Promise((yes,no)=>{const r=new FileReader();r.onload=()=>yes(String(r.result).split(',')[1]);r.onerror=()=>no(Error('本机选图读取失败。'));r.readAsDataURL(f);});
export function createChatImagePicker({onChange=()=>{},say,alive,deduplicate=false,labelText='选择发送图片',noteText='每条最多4张、单张6 MiB、合计12 MiB；只发图时使用默认图片说明提示。图片在本次窗口暂存，未生成完成不会写入历史。'}){
 const host=e('section');host.className='cw-native-chat-picker';const label=e('label',labelText);label.className='cw-native-search';const input=e('input');input.type='file';input.multiple=true;input.accept='image/png,image/jpeg,image/webp,image/gif';label.append(input);
 const list=e('div'),note=e('p',noteText);list.className='cw-native-chat-previews';note.className='cw-native-muted';host.append(label,note,list);
 let selected=[],reading=0,disabled=false;
 function render(){list.replaceChildren();for(let i=0;i<selected.length;i++){const item=selected[i],wrap=e('div'),im=e('img'),remove=e('button','移除第 '+(i+1)+' 张图片');im.src=item.url;im.alt='待发图片 '+(i+1);remove.type='button';remove.disabled=disabled;remove.onclick=()=>{if(disabled)return;reading++;URL.revokeObjectURL(item.url);selected.splice(selected.indexOf(item),1);render();onChange(selected.length>0);};wrap.append(im,remove);list.append(wrap);}input.disabled=disabled;}
 function clear(){reading++;for(const i of selected)URL.revokeObjectURL(i.url);selected=[];input.value='';render();onChange(false);}
 input.onchange=async()=>{const epoch=++reading,f=[...input.files];input.value='';if(!f.length)return;
   try{
    if(f.length+selected.length>4||f.some(x=>x.size<=0||x.size>6*1024*1024)||[...selected.map(x=>x.file),...f].reduce((a,x)=>a+x.size,0)>12*1024*1024)throw Error('每条最多4张，单张6 MiB，合计12 MiB。');
    const ready=[];for(const file of f){const first=new Uint8Array(await file.slice(0,16).arrayBuffer()),mime=Object.keys(types).concat(['image/webp','image/gif']).find(m=>signature(m,first));if(!mime)throw Error('请选择有效的 PNG、JPEG、WebP 或 GIF 图片。');let referenceSha;if(deduplicate){referenceSha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');if([...selected,...ready].some(x=>x.referenceSha===referenceSha))continue;}ready.push({file,mime,...(referenceSha?{referenceSha}:{})});}
    if(epoch!==reading||disabled||!alive())return;if(!ready.length){say('相同参考图已选择，未重复添加。');return;}selected.push(...ready.map(x=>({...x,url:URL.createObjectURL(x.file)})));render();onChange(true);say('已明确选取 '+selected.length+' 张图片，尚未发送。');
   }catch(err){if(alive()&&epoch===reading)say(err.message,true);}
 };
 // An explicit public-reference selection enters the very same temporary
 // reference collection as the original local file picker. No auto attach.
 const canAddReference=(bytes,sha)=>!disabled&&alive()&&Number.isSafeInteger(bytes)&&bytes>0&&bytes<=6*1024*1024&&selected.length<4&&(!sha||!selected.some(i=>i.referenceSha===sha))&&selected.reduce((a,x)=>a+x.file.size,0)+bytes<=12*1024*1024;
 async function addVerifiedReference(r){
  if(disabled||!alive())throw Error('当前选图窗口已关闭或正在提交。');
  const epoch=++reading;
  if(!r||!['image/png','image/jpeg','image/webp','image/gif'].includes(r.mimeType)||typeof r.base64!=='string'||r.base64.length>8*1024*1024||!/^[a-f0-9]{64}$/.test(r.sha256||'')||!canAddReference(r.bytes,r.sha256))throw Error('参考图已选择，或类型/数量超出本次4张/6 MiB/12 MiB限制。');
  const raw=Uint8Array.from(atob(r.base64),c=>c.charCodeAt(0)),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),b=>b.toString(16).padStart(2,'0')).join('');
  if(raw.length!==r.bytes||hash!==r.sha256||!signature(r.mimeType,raw.slice(0,16)))throw Error('已选参考图未收到完整核验的原件。');
  if(epoch!==reading||disabled||!alive())throw Error('参考图选择在核验期间已改变，未添加。');
  const file=new Blob([raw],{type:r.mimeType});selected.push({file,mime:r.mimeType,referenceSha:r.sha256,url:URL.createObjectURL(file)});render();onChange(true);say('已明确选取 '+selected.length+' 张参考图，尚未发送。');
 }
 let attached=false;const observer=new MutationObserver(()=>{if(host.isConnected)attached=true;else if(attached){observer.disconnect();reading++;for(const item of selected)URL.revokeObjectURL(item.url);selected=[];}});observer.observe(document.body,{childList:true,subtree:true});
 return {node:host,count:()=>selected.length,identity:()=>selected.map(x=>x.url).join('|'),async payload(){const epoch=reading;const data=await Promise.all(selected.map(async i=>({mimeType:i.mime,data:await read64(i.file)})));if(epoch!==reading)throw Error('选图在发送期间改变，未请求模型。');return data;},canAddReference,addVerifiedReference,clear,setDisabled(v){disabled=!!v;render();}};
}
export function renderHistoryAttachments(host,row,fetcher,alive){
 if(!Array.isArray(row.attachments)||!row.attachments.length)return;
 const list=e('div');list.className='cw-native-history-media';host.append(list);let urls=[],attached=false;
 const observer=new MutationObserver(()=>{if(list.isConnected)attached=true;else if(attached){observer.disconnect();for(const u of urls)URL.revokeObjectURL(u);urls=[];}});observer.observe(document.body,{childList:true,subtree:true});
 for(const a of row.attachments){
  const label=e('p',a.title||'原附件');list.append(label);
  const preview=e('button',a.kind==='image'?'查看原图片':'播放/查看原音频');preview.type='button';list.append(preview);
  const state=e('span');list.append(state);
  if(!a.local){preview.disabled=true;state.textContent=' 原记录不属于受支持的本机附件；不会访问外部 URL。';continue;}
  preview.onclick=async()=>{preview.disabled=true;state.textContent='正在核验原附件…';try{const blob=await fetcher(a.index);if(!alive()||!list.isConnected)return;
    if(!(blob instanceof Blob)||!blob.type.startsWith(a.kind+'/'))throw Error('附件格式与原记录不匹配。');
    const u=URL.createObjectURL(blob);urls.push(u);const media=a.kind==='image'?e('img'):e('audio');media.src=u;media.setAttribute('aria-label',a.title||'原附件');
    if(a.kind==='image')media.alt=a.title||'原附件图片';else{media.controls=true;media.preload='metadata';}
    media.onerror=()=>{if(list.isConnected)state.textContent='浏览器无法解码该原件。';};state.textContent='';preview.after(media);
   }catch(e){if(list.isConnected){state.textContent=e.message;preview.disabled=false;}}};
 }
}

