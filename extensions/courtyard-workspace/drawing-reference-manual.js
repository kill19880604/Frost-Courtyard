// One shared legacy reference filter vocabulary/layout. The native mount only
// receives a scoped typed transport; it cannot access the old ST context,
// browser session, or use an external URL as an image source.
export const referenceSiteLabels=Object.freeze({pixiv:'Pixiv',danbooru:'Danbooru',safebooru:'Safebooru',artstation:'ArtStation',local:'本地图'});
export const referenceTagSiteIds=Object.freeze(['danbooru','safebooru']);
export const referenceTagFields=Object.freeze([['character','角色标签'],['artist','画师标签'],['outfit','服装标签'],['pose','姿势标签']]);
export function referenceFilterMarkup({maxLength=180}={}){return `<label>角色、作品或作品链接<input type="text" class="cw-drawing-ref-query" maxlength="${maxLength===240?240:180}" placeholder="输入角色名、作品名、英文名或粘贴图站作品链接"></label>
 <div class="cw-drawing-ref-sites" role="group" aria-label="参考图网站">${Object.entries(referenceSiteLabels).filter(([key])=>key!=='local').map(([key,name])=>'<label class="cw-check"><input type="checkbox" value="'+key+'" checked><span class="cw-check-mark" aria-hidden="true"></span>'+name+'</label>').join('')}</div>
 <details class="cw-drawing-ref-tags"><summary>Danbooru / Safebooru 交叉标签</summary><div>${referenceTagFields.map(([key,label])=>'<label>'+label+'<input type="text" data-tag="'+key+'" maxlength="95"></label>').join('')}</div></details>`;}
export const referenceThumbnail=row=>!!row?.thumbnailOnly||Math.max(row?.width||0,row?.height||0)<360;
const e=(tag,text='',attrs={})=>{const n=document.createElement(tag);if(text)n.textContent=text;for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);return n;};
function photo(receipt){if(!['image/png','image/jpeg','image/webp'].includes(receipt?.mimeType)||!Number.isInteger(receipt.bytes)||receipt.bytes<=0||receipt.bytes>6*1024*1024)throw Error('参考图回执无效。');
 const s=atob(receipt.base64||'');if(s.length!==receipt.bytes)throw Error('参考图原件不完整。');return new Blob([Uint8Array.from(s,c=>c.charCodeAt(0))],{type:receipt.mimeType});}
export function mountNativeDrawingReferenceManual({host,api,alive=()=>true,say=()=>{},onSelect,canSelect=()=>true}){
 if(!host||typeof api!=='function'||typeof onSelect!=='function')throw Error('本次公开参考图面板未得到选图合同。');
 const details=e('details','',{class:'cw-drawing-ref-fold native-reference-manual'}),summary=e('summary','搜索公开参考图');
 const container=e('div','',{class:'cw-drawing-ref-search'});container.innerHTML=referenceFilterMarkup();
 const note=e('p','仅在明确点击搜索后，将你在此填写的词条发往勾选的公开图站/原公开搜索服务。只接受有全年龄公开证据的图片，不读取登录浏览器、不自动检索、不发送写词或聊天内容。');
 const status=e('p','',{class:'cw-drawing-ref-search-status',role:'status','aria-live':'polite'}),results=e('div','',{class:'cw-drawing-ref-results','aria-label':'参考图搜索结果'}),actions=e('div','',{class:'tool-nav'});
 const search=e('button','搜索公开网站',{type:'button'}),cancel=e('button','取消搜索',{type:'button'});cancel.disabled=true;actions.append(search,cancel);container.append(note,actions,status,results);details.append(summary,container);host.append(details);
 const q=s=>container.querySelector(s);let disposed=false,disabled=false,working=null,selecting=false,selectCtl=null,epoch=0,urls=[];
 const fresh=(n,ctl)=>!disposed&&alive()&&details.isConnected&&epoch===n&&!ctl.signal.aborted;
 function display(text){if(!disposed&&alive()){status.textContent=text;say(text);}}
 function revoke(){for(const url of urls)URL.revokeObjectURL(url);urls=[];results.replaceChildren();}
 function controls(){search.disabled=disabled||!!working||selecting;cancel.disabled=!working;
  for(const field of container.querySelectorAll('input'))field.disabled=disabled||!!working||selecting;
  for(const b of results.querySelectorAll('button[data-reference-select]'))b.disabled=disabled||selecting||!!working||b.dataset.referenceReady!=='yes';
 }
 function stop(){if(working){working.abort();working=null;epoch++;controls();display('已取消本次搜索，不会选图或提交写词。');}}
 cancel.onclick=stop;
 function sourceLink(label,url){const n=e('span',label);if(!/^https:\/\//i.test(url||''))return n;
  // Source URL is an explicit user-facing link only. No remote img/src or
  // background page opening is allowed by this view.
  const a=e('a',label,{href:url,target:'_blank',rel:'noopener noreferrer'});return a;
 }
 async function showGroup(g,n,ctl){
  if(!fresh(n,ctl))return;const section=e('section'),head=e('strong',(referenceSiteLabels[g.site]||g.site)+' · '+g.provider);section.append(head);
  if(g.terms)section.append(e('p','词条 · '+g.terms));if(g.issue)section.append(e('p',g.issue));
  if(g.found>g.results.length)section.append(e('p','已验证 '+g.results.length+' 张 · '+g.found+' 个候选'));
  const grid=e('div','',{class:'cw-drawing-ref-candidates'});section.append(grid);results.append(section);
  for(const row of g.results){
   if(!fresh(n,ctl))return;let previewHash,previewBytes;const card=e('article'),thumb=e('div','正在读取已核验预览…',{class:'cw-drawing-ref-thumb'}),add=e('button','加入识图参考',{type:'button','data-reference-select':'yes'});
   const meta=e('span',row.width+' × '+row.height+(referenceThumbnail(row)?' · 低清/封面':'')+(row.via?' · '+row.via:''),{class:'cw-drawing-ref-meta'});
   card.append(thumb,sourceLink(row.title,row.url),meta,add);grid.append(card);controls();
   try{const r=await api('tools-reference-preview',{key:row.key},ctl.signal);if(!fresh(n,ctl))return;const url=URL.createObjectURL(photo(r));urls.push(url);const img=e('img','',{src:url,alt:row.title,loading:'eager',decoding:'async'});thumb.replaceChildren(img);await img.decode();
    if(fresh(n,ctl)&&img.naturalWidth>0&&/^[a-f0-9]{64}$/.test(r.sha256||'')){previewHash=r.sha256;previewBytes=r.bytes;add.dataset.referenceReady='yes';}}
   catch(err){if(fresh(n,ctl))thumb.textContent='本次预览不可用。';}
   add.onclick=async()=>{
    if(disposed||disabled||working||selecting||!alive()||!previewHash)return;
    try{if(canSelect(previewBytes,previewHash)===false)throw Error('本次选图已满、超出字节限制或已选择相同图，请先调整选图。');}catch(err){display(err.message);return;}
    const actionEpoch=epoch,ctl=selectCtl=new AbortController();selecting=true;controls();
    try{const r=await api('tools-reference-select',{key:row.key,previewSha256:previewHash,confirmed:true},ctl.signal);if(!disposed&&alive()&&actionEpoch===epoch&&!ctl.signal.aborted){await onSelect(r);if(!disposed&&alive()&&!ctl.signal.aborted)display('已明确加入本次识图参考，尚未发送给模型。');}}
    catch(err){if(!disposed&&alive()&&!ctl.signal.aborted)display(err.message||'参考图未加入本次选图。');}
    finally{if(selectCtl===ctl){selectCtl=null;selecting=false;controls();}}
   };
  }
 }
 async function start(){
  if(disabled||working||selecting||disposed||!alive())return;
  const query=q('.cw-drawing-ref-query').value.trim(),sites=[...container.querySelectorAll('.cw-drawing-ref-sites input:checked')].map(x=>x.value),tags=Object.fromEntries(referenceTagFields.map(([k])=>[k,q('[data-tag="'+k+'"]').value.trim()]));
  if(!sites.length||(!query&&!Object.values(tags).some(Boolean))){display('请填写角色名、作品、公开作品链接或交叉标签并勾选网站。');return;}
  const ctl=working=new AbortController(),n=++epoch;revoke();controls();display('正在查找公开全年龄参考图…');
  try{const r=await api('tools-reference-find',{query,sites,...tags,confirmed:true},ctl.signal);if(!fresh(n,ctl))return;
   for(const g of r.groups)await showGroup(g,n,ctl);
   if(fresh(n,ctl))display('找到 '+r.groups.reduce((a,g)=>a+g.results.length,0)+' 张已核验候选；只有你点加入，才进入本次选图。');
  }catch(err){if(fresh(n,ctl))display(err.message||'公开参考图未找到。');}
  finally{if(working===ctl){working=null;controls();}}
 }
 search.onclick=()=>void start();q('.cw-drawing-ref-query').addEventListener('keydown',ev=>{if(ev.key==='Enter'&&!ev.isComposing){ev.preventDefault();void start();}});
 let attached=details.isConnected;const watcher=new MutationObserver(()=>{if(details.isConnected)attached=true;else if(attached)dispose();});watcher.observe(document.body,{childList:true,subtree:true});
 function dispose(){if(disposed)return;disposed=true;epoch++;working?.abort();working=null;selectCtl?.abort();selectCtl=null;selecting=false;watcher.disconnect();revoke();}
 return {dispose,setDisabled(v){disabled=!!v;if(disabled&&working)stop();if(disabled&&selecting){epoch++;selectCtl?.abort();selectCtl=null;selecting=false;display('已中止尚未加入的参考图；不会提交写词。');}controls();}};
}
