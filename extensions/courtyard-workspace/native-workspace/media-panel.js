// Same-origin authenticated index/bytes. Destructive-looking actions are explicit and reversible;
// only the owned Bridge handles media moves, never a browser path or raw URL.
export function mountMediaLibrary({host,api,fetchAsset,openMediaOrigin,openMediaRecipe,openPage,isCurrent=()=>true}){
 const elem=(tag,attrs={},label='')=>{const n=document.createElement(tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);if(label)n.textContent=label;return n;};
 const shell=elem('section',{'aria-label':'原生素材库','class':'cw-native-media'});host.replaceChildren(shell);
 // The original library.js card/filter anatomy, with only typed native
 // catalog/blob/transaction adapters replacing the old raw Bridge URLs.
 const tabs=elem('div',{'aria-label':'素材视图','class':'cw-media-tabs'}),activeTab=elem('button',{type:'button','aria-pressed':'true'},'已保存素材'),trashTab=elem('button',{type:'button','aria-pressed':'false'},'回收区');tabs.append(activeTab,trashTab);
 const form=elem('form',{'class':'cw-library-filters'}),q=elem('input',{type:'search','aria-label':'搜索素材',placeholder:'搜索角色、标签、会话或生成内容',maxlength:'120'}),filter=elem('select',{'aria-label':'素材类型'});
 for(const [val,label] of [['','全部素材'],['image','图片'],['audio','音频']])filter.append(elem('option',{value:val},label));
  const channel=elem('select',{'aria-label':'素材渠道'}),character=elem('select',{'aria-label':'按角色筛选'}),model=elem('select',{'aria-label':'按模型筛选'}),tag=elem('select',{'aria-label':'按标签筛选'}),from=elem('input',{type:'date','aria-label':'开始日期'}),to=elem('input',{type:'date','aria-label':'结束日期'});
 const facets=[channel,character,model,tag,from,to],facet=(n,all,values=[])=>{const prev=n.value;n.replaceChildren(elem('option',{value:''},all));for(const [v,l] of values)n.append(elem('option',{value:v},l));if(values.some(x=>x[0]===prev))n.value=prev;};
 facet(channel,'全部已授权渠道',[['web','酒馆']]);facet(character,'全部角色');facet(model,'全部模型');facet(tag,'全部标签');
 const dateLabel=(label,input)=>{const span=elem('label',{},label);span.append(input);return span;};
 const submit=elem('button',{type:'submit',class:'cw-button'},'查找'),refresh=elem('button',{type:'button',class:'cw-button'},'刷新'),sync=elem('button',{type:'button',class:'cw-button'},'同步历史素材'),cleanup=elem('button',{type:'button',class:'cw-button'},'去清理缓存');
 form.append(q,filter,channel,character,model,tag,dateLabel('开始日期',from),dateLabel('结束日期',to),submit,sync,refresh);if(typeof openPage==='function'){cleanup.onclick=()=>openPage('space');form.append(cleanup);}
 const state=elem('p',{role:'status','aria-live':'polite','class':'cw-library-meta'}),list=elem('ul',{'aria-label':'素材列表','class':'cw-library-grid'}),more=elem('button',{type:'button',class:'cw-button cw-library-more'},'加载更多'),viewer=elem('section',{'aria-label':'素材预览与操作','class':'cw-library-viewer'});more.hidden=true;
 shell.append(tabs,form,state,list,more,viewer);let rev=null,next=null,reading=0,selection=0,url=null,closed=false,lastSelected=null,mode='active',mutating=false,cardEpoch=0,loadingCards=0;
 const cardRecords=new Map(),pendingCards=[];
 const alive=()=>!closed&&isCurrent()&&host.contains(shell);
 const discard=()=>{selection++;const a=viewer.querySelector('audio');if(a){a.pause();a.removeAttribute('src');a.load();}viewer.replaceChildren();if(url){URL.revokeObjectURL(url);url=null;}};
 function shutdown(){closed=true;discard();clearCards();observer.disconnect();}
 const observer=new MutationObserver(()=>{if(!host.contains(shell))shutdown();});observer.observe(host,{childList:true});
 const say=s=>{if(alive())state.textContent=s;};
 // Browser-native lazy loading equivalent to the original img loading=lazy.
 // Only current-account, revision-bound media reads; object URLs are always
 // revoked on filter/page change. Audio remains explicit play, not preload.
 const thumbWatcher=typeof IntersectionObserver==='function'?new IntersectionObserver(items=>{for(const x of items)if(x.isIntersecting){const card=cardRecords.get(x.target);if(card){thumbWatcher.unobserve(x.target);queueCard(card);}}},{rootMargin:'160px'}):null;
 function clearCards(){cardEpoch++;thumbWatcher?.disconnect();pendingCards.length=0;for(const c of cardRecords.values()){const a=c.audio;if(a){a.pause();a.removeAttribute('src');a.load();}if(c.url)URL.revokeObjectURL(c.url);}cardRecords.clear();}
 function queueCard(c){if(c.loading||c.url||c.epoch!==cardEpoch)return;c.loading=true;pendingCards.push(c);drainCards();}
 function drainCards(){while(loadingCards<3&&pendingCards.length){const c=pendingCards.shift();if(c.epoch!==cardEpoch||!alive()||mode!=='active')continue;loadingCards++;void loadCard(c).finally(()=>{loadingCards--;drainCards();});}}
 async function loadCard(c){
  try{const blob=await fetchAsset({id:c.row.id,revision:c.revision});if(!alive()||c.epoch!==cardEpoch||rev!==c.revision||!c.stage.isConnected)return;
   if(!(blob instanceof Blob)||!blob.type.startsWith(c.row.type+'/'))throw Error('素材类型回执不匹配。');if(blob.size>40*1024*1024)throw Error('素材较大，请通过明确预览读取原件。');
   c.url=URL.createObjectURL(blob);if(c.audio){c.audio.src=c.url;c.audio.hidden=false;c.action.hidden=true;try{await c.audio.play();}catch{/* actual player stays available for explicit playback */}}
   else{const img=elem('img',{alt:c.row.title+' 缩略图',loading:'lazy'});img.onerror=()=>{if(c.stage.isConnected)c.stage.replaceChildren(elem('p',{},'素材无法解码，请打开原文件核对。'));};img.src=c.url;c.stage.replaceChildren(img);}
  }catch(e){if(c.stage.isConnected&&c.epoch===cardEpoch&&alive()){if(c.audio){c.action.disabled=false;c.action.textContent='重新读取音频';}else c.stage.replaceChildren(elem('p',{},'素材文件暂不可用，请打开原文件。'));}}
  finally{c.loading=false;}
 }
 function cardStage(row){const stage=elem('div',{class:row.type==='image'?'cw-library-thumb':'cw-library-audio-stage'}),c={row,stage,epoch:cardEpoch,revision:rev,loading:false,url:null};cardRecords.set(stage,c);
  if(row.type==='image'){stage.append(elem('p',{},'正在准备缩略图…'));if(thumbWatcher)thumbWatcher.observe(stage);else queueMicrotask(()=>queueCard(c));}
  else{const badge=elem('span',{class:'cw-library-audio-badge'},(row.recipe?.voice||'本机音色')+' · '+(row.recipe?.mode==='quality'?'高质量':'快速')),wave=elem('div',{class:'cw-library-waveform','aria-hidden':'true'});for(let i=0;i<12;i++)wave.append(elem('span'));const action=elem('button',{type:'button',class:'cw-button','aria-label':'播放素材 '+row.title},'播放音频'),audio=elem('audio',{controls:'',preload:'none','aria-label':row.title+' 音频',hidden:''});c.audio=audio;c.action=action;action.onclick=()=>{if(!mutating){action.disabled=true;queueCard(c);}};stage.append(badge,wave,action,audio);}
  return stage;}
 function lock(value){mutating=value;for(const n of [activeTab,trashTab,q,filter,...facets,submit,refresh,sync,cleanup,...list.querySelectorAll('button'),...viewer.querySelectorAll('button')])n.disabled=value;more.disabled=value;for(const n of [...facets,sync])n.disabled=value||mode==='trash';}
 async function preview(row,opener){
  if(mutating||mode!=='active')return;
  discard();lastSelected=opener;const request=selection;const r=rev;say('正在读取 '+row.title+'…');
  try{const blob=await fetchAsset({id:row.id,revision:r});if(!alive()||request!==selection||rev!==r)return;
    if(!(blob instanceof Blob)||!blob.type.startsWith(row.type+'/'))throw Error('未收到可预览的素材。');url=URL.createObjectURL(blob);
    const heading=elem('h2',{tabindex:'-1'},row.title),close=elem('button',{type:'button'},'关闭预览');
    close.onclick=()=>{discard();say('预览已关闭。');if(lastSelected?.isConnected)lastSelected.focus();};
    const media=row.type==='image'?elem('img',{alt:row.title}):elem('audio',{controls:'',preload:'metadata','aria-label':row.title});
    media.onerror=()=>{if(request===selection&&alive())say('文件已读取，但这个浏览器不能解码该格式。原件未改动。');};media.src=url; const download=elem('a',{href:url,download:row.filename||row.title},'下载原文件');
    const details=elem('details'),summary=elem('summary',{},'文字来源与参数'),source=elem('p',{},row.sourceText||'原记录未保存提示词。');details.append(summary,source);
    if(row.recipe)details.append(elem('pre',{},JSON.stringify(row.recipe,null,2)));else details.append(elem('p',{},'历史素材未记录完整生成参数。'));
    if(row.origin?.chatId)details.append(elem('p',{},'原会话：'+row.origin.chatId));
     viewer.append(heading,close,media,download,details);
    if(row.origin?.chatId&&typeof openMediaOrigin==='function'){const b=elem('button',{type:'button'},'定位原会话');b.onclick=async()=>{try{await openMediaOrigin(row.origin,row.channel,row.messageIndex);}catch(e){say(e.message||'原会话不可用；素材仍可查看。');}};viewer.append(b);}
    if(row.recipe){
     if(row.channel==='web'&&typeof openMediaRecipe==='function'){const b=elem('button',{type:'button'},'再次生成（使用原配方）');b.onclick=async()=>{try{await openMediaRecipe(row.recipe,row.type==='image'?'image':'voice');}catch(e){say(e.message||'原配方无法重建。');}};viewer.append(b);}
     else if(row.channel==='qq'){
       const b=elem('button',{type:'button'},'本机重新生成');b.onclick=async()=>{
        if(!alive()||mutating||seqInvalid(request))return;lock(true);
        try{
         const pre=await api('media-catalog-regenerate-preview',{id:row.id,revision:r});if(!alive()||seqInvalid(request))return;
         if(typeof pre?.approval!=='string'||!/^[a-f0-9]{64}$/.test(pre.approval)||!Array.isArray(pre.warnings)||pre.warnings.some(x=>typeof x!=='string'))throw Error('未取得当前原配方预览确认。');
         const yes=elem('button',{type:'button'},'确认本机重新生成'),no=elem('button',{type:'button'},'取消重新生成'),box=elem('section',{'aria-label':'确认 QQ 素材本机重新生成'}),requestId=crypto.randomUUID();
         box.append(elem('p',{},'按当前已核 QQ 会话的原素材配方进行本机重新生成；不会向 QQ 发送。'),elem('p',{},'档位：'+(pre.engine||'语音')+' · '+(pre.mode||'')));
         for(const x of pre.warnings)box.append(elem('p',{},x));if(pre.settings&&typeof pre.settings==='object'){const detail=elem('details');detail.append(elem('summary',{},'确认本次实际参数'),elem('pre',{},JSON.stringify(pre.settings,null,2)));box.append(detail);}box.append(yes,no);viewer.append(box);
         no.onclick=()=>{box.remove();b.disabled=false;say('已取消本机重新生成。');};
         yes.onclick=async()=>{if(mutating||seqInvalid(request))return;lock(true);
          try{const x=await api('media-catalog-regenerate',{id:row.id,revision:r,requestId,approval:pre.approval,confirmed:true});if(alive()){box.remove();say(x?.message||'本机任务已加入当前账号队列。没有发送 QQ。');}}
          catch(e){if(alive())say(e.message||'本机重新生成未受理；再次确认仍使用同一任务编号。');}
          finally{if(alive()){lock(false);b.disabled=box.isConnected;}}
         };
        }catch(e){if(alive()&&!seqInvalid(request))say(e.message||'原配方未通过预览，未加入队列。');}
        finally{if(alive()){lock(false);b.disabled=viewer.querySelector('[aria-label="确认 QQ 素材本机重新生成"]')!==null;}}
       };viewer.append(b);
      }
    }heading.focus({preventScroll:true});viewer.scrollIntoView({block:'nearest'});say('已打开 '+row.title+'。');
  }catch(err){if(alive()&&request===selection)say(err?.message||'素材读取失败，原件未改动。');}
 }
 const seqInvalid=s=>selection!==s||mode!=='active';
 function confirmAction(row,opener){
  if(mutating||!rev)return;discard();lastSelected=opener;
  const currentMode=mode,r=rev,seq=selection,restore=currentMode==='trash';
  const title=elem('h2',{tabindex:'-1'},restore?'恢复素材：'+row.title:'移到回收区：'+row.title);
  const description=elem('p',{},restore?'恢复到这份素材的原位置；若该位置已有其他文件，绝不会覆盖。':row.channel==='qq'?'仅将当前已核 QQ 账号与绑定的这份原件移到回收区，可在同一绑定恢复。若会话、其他素材或未核共享历史可能引用它，将拒绝移动。':'仅将当前酒馆账号的这份原件移到回收区，可在回收区恢复。会话、历史备份或其他素材仍引用它时，操作会被拒绝。');
  const yes=elem('button',{type:'button'},restore?'确认恢复':'确认移到回收区'),no=elem('button',{type:'button'},'取消');
  viewer.append(title,description,yes,no);title.focus({preventScroll:true});viewer.scrollIntoView({block:'nearest'});
  no.onclick=()=>{discard();say('已取消，原件未改动。');if(lastSelected?.isConnected)lastSelected.focus();};
  yes.onclick=async()=>{
   if(!alive()||mutating||seq!==selection||mode!==currentMode||rev!==r)return;
   if(typeof globalThis.crypto?.randomUUID!=='function'){say('当前环境无法建立明确请求编号，原件未改动。');return;}
   lock(true);say(restore?'正在核对原位置并恢复…':'正在核对引用并移到回收区…');
   try{
    const requestId=globalThis.crypto.randomUUID(),ret=await api(restore?'media-trash-restore':'media-trash-remove',restore?{trashId:row.trashId,revision:r,requestId,confirmed:true}:{id:row.id,revision:r,requestId,confirmed:true});
    if(!alive()||seq!==selection)return;
    discard();lock(false);await fetchPage(false);
    if(alive())say(ret?.warning||(restore?'素材已恢复或原位置已核对。':'素材已进入回收区；如有需要可以恢复。'));
   }catch(err){if(alive()&&seq===selection){lock(false);say(err?.message||'操作未确认，原件或回收副本已保留；请刷新。');}}
   finally{if(alive()&&mutating)lock(false);}
  };
 }
  function editTags(row,opener){
  if(mutating||mode!=='active'||!rev)return;discard();lastSelected=opener;const r=rev,seq=selection;
  const h=elem('h2',{tabindex:'-1'},'编辑素材标签：'+row.title),input=elem('textarea',{'aria-label':'编辑素材标签',maxlength:'4096',rows:'3'});input.value=(row.tags||[]).join(', ');
  const ok=elem('button',{type:'button'},'保存标签'),no=elem('button',{type:'button'},'取消');viewer.append(h,elem('p',{},'多个标签用逗号分隔；只修改当前素材索引，不修改原文件。'),input,ok,no);h.focus();
  no.onclick=()=>{discard();if(opener.isConnected)opener.focus();say('标签未更改。');};
  ok.onclick=async()=>{if(mutating||!alive()||seq!==selection||rev!==r)return;input.disabled=true;lock(true);
   try{await api('media-catalog-tags',{id:row.id,revision:r,tags:input.value});if(!alive()||seq!==selection)return;discard();lock(false);await fetchPage();say('标签已保存，原文件未改动。');}
   catch(e){if(alive()&&seq===selection)say(e?.message||'标签未确认保存，请刷新。');}
   finally{if(alive()){input.disabled=false;if(mutating)lock(false);}}
  };
 }
 function stateLabel(row){return row.cleanupPending?'已恢复，待清理回收副本':row.state==='moving'?'移动待核对':row.state==='restoring'?'恢复待核对':'已移到回收区';}
 function cardParameters(row){const details=elem('details'),summary=elem('summary',{},'文字来源与参数'),recipe=row.recipe;details.append(summary,elem('p',{},row.sourceText||'原记录未保存提示词。'));if(recipe){const dl=elem('dl',{class:'cw-media-parameters'}),entries=row.type==='image'?[['档位',row.model||recipe.engine||recipe.workflow],['尺寸',recipe.width&&recipe.height?recipe.width+' × '+recipe.height:'未记录'],['步数',recipe.steps],['CFG',recipe.cfg],['随机种子',recipe.seed]]:[['音色',recipe.voice||'未记录'],['档位',recipe.mode==='quality'?'高质量':'快速'],['语速',(recipe.speed||1)+' 倍']];for(const [k,v] of entries)if(v!==undefined&&v!=='')dl.append(elem('dt',{},k),elem('dd',{},String(v)));const raw=elem('details');raw.append(elem('summary',{},'完整参数'),elem('pre',{},JSON.stringify(recipe,null,2)));details.append(dl,raw);}else details.append(elem('p',{},'历史素材未记录完整生成参数。'));return details;}
 function cardTags(row,editor){const tags=elem('div',{class:'cw-library-tags'});for(const value of row.tags||[]){const chip=elem('span',{class:'cw-library-tag'}),pick=elem('button',{type:'button',class:'cw-library-tag-pick','aria-label':'按标签筛选 '+value},'#'+value),rem=elem('button',{type:'button',class:'cw-library-tag-remove','aria-label':'移除标签 '+value+' · '+row.title},'×');pick.onclick=()=>{if(!mutating){tag.value=value;void fetchPage();}};rem.onclick=async()=>{if(mutating||mode!=='active'||!rev)return;const r=rev;lock(true);try{await api('media-catalog-tags',{id:row.id,revision:r,tags:(row.tags||[]).filter(t=>t!==value)});if(!alive())return;lock(false);await fetchPage();say('已移除标签「'+value+'」，原文件保留。');}catch(e){say(e.message||'标签未确认移除。');}finally{if(alive()&&mutating)lock(false);}};chip.append(pick,rem);tags.append(chip);}tags.append(editor);return tags;}
 function cardActions(row,opener){const actions=elem('div',{class:'cw-inline-actions'});if(row.origin?.chatId&&typeof openMediaOrigin==='function'){const origin=elem('button',{type:'button',class:'cw-button','aria-label':'定位原会话 '+row.title},'定位原会话');origin.onclick=async()=>{try{await openMediaOrigin(row.origin,row.channel,row.messageIndex);}catch(e){say(e.message||'原会话不可用；素材仍可查看。');}};actions.append(origin);}
  const raw=elem('button',{type:'button',class:'cw-button','aria-label':'打开原文件 '+row.title},'打开原文件');raw.onclick=()=>preview(row,raw);actions.append(raw);
  if(row.recipe&&row.channel==='web'&&typeof openMediaRecipe==='function'){const b=elem('button',{type:'button',class:'cw-button','aria-label':'再次生成 '+row.title},'再次生成');b.onclick=async()=>{try{await openMediaRecipe(row.recipe,row.type==='image'?'image':'voice');}catch(e){say(e.message||'原配方无法重建。');}};actions.append(b);}
  else if(row.recipe&&row.channel==='qq'){const b=elem('button',{type:'button',class:'cw-button','aria-label':'本机重新生成 '+row.title},'本机重新生成');b.onclick=async()=>{await preview(row,b);if(alive()&&mode==='active')Array.from(viewer.querySelectorAll('button')).find(x=>x.textContent==='本机重新生成')?.click();};actions.append(b);}
  return actions;}
 async function fetchPage(append=false){
  if(mutating)return;const req=++reading,currentMode=mode;if(!append){discard();clearCards();list.replaceChildren();next=null;more.hidden=true;}const offset=append?next:0;if(offset===null)return;more.disabled=true;say(currentMode==='trash'?'正在读取回收区…':'正在读取素材索引…');
  try{const ret=await api(currentMode==='trash'?'media-trash-list':'media-list',{q:q.value.trim(),type:filter.value,offset,...(currentMode==='active'?{channel:channel.value,character:character.value,model:model.value,tag:tag.value,from:from.value,to:to.value}:{})});if(!alive()||req!==reading||mode!==currentMode)return;
   if(append&&ret.revision!==rev){await fetchPage(false);return;}rev=ret.revision;next=ret.next;more.hidden=next===null;
   if(currentMode==='active'&&ret.facets){const f=ret.facets,opts=v=>(v||[]).map(x=>[x,x]);facet(channel,'全部已授权渠道',(f.channels||['web']).map(x=>[x,x==='web'?'酒馆':'QQ']));facet(character,'全部角色',opts(f.characters));facet(model,'全部模型',opts(f.models));facet(tag,'全部标签',opts(f.tags));}
   for(const row of ret.items){const li=elem('li',{class:'cw-library-item'});
    if(currentMode==='trash'){
     li.append(elem('h3',{},row.title),elem('p',{class:'cw-library-meta'},[row.type==='image'?'图像':'音频',row.channel==='qq'?'QQ':'酒馆',stateLabel(row)].join(' · ')));
     if(row.canRestore){const b=elem('button',{type:'button',class:'cw-button','aria-label':'恢复素材 '+row.title},row.cleanupPending?'完成恢复':'恢复');b.onclick=()=>confirmAction(row,b);li.append(b);}
    }else{
     const b=elem('button',{type:'button','data-media-type':row.type,'aria-label':row.title,title:row.title},row.character||row.title);b.onclick=()=>preview(row,b);const title=elem('h3');title.append(b);
     const edit=elem('button',{type:'button',class:'cw-button cw-library-tag-add','aria-label':'编辑标签 '+row.title},'+ 标签');edit.onclick=()=>editTags(row,edit);
     const del=elem('button',{type:'button',class:'cw-button cw-media-delete','aria-label':'移到回收区 '+row.title},'移到回收区');del.onclick=()=>confirmAction(row,del);
     const meta=elem('p',{class:'cw-library-meta'},[row.channel==='qq'?'QQ':'酒馆',row.character,row.model,Number.isFinite(row.created)?new Date(row.created).toLocaleString('zh-CN'):''].filter(Boolean).join(' · ')),actions=cardActions(row,b);if(row.canTrash!==false)actions.append(del);
     li.append(cardStage(row),title,meta,cardTags(row,edit),actions,cardParameters(row));
    }list.append(li);
   }
   say(ret.total?'共 '+ret.total+' 份'+(currentMode==='trash'?'回收记录':'素材')+'，已显示 '+list.childElementCount+' 份。':currentMode==='trash'?'当前酒馆及已核 QQ 账号的回收区为空。':'当前已核账号没有匹配的已登记素材。');more.disabled=false;
  }catch(e){if(alive()&&req===reading){more.disabled=false;say(e?.message||'素材索引读取失败，请刷新。');}}
 }
 function switchMode(value){if(mutating||mode===value)return;mode=value;rev=null;activeTab.setAttribute('aria-pressed',String(mode==='active'));trashTab.setAttribute('aria-pressed',String(mode==='trash'));list.setAttribute('aria-label',mode==='trash'?'回收区列表':'素材列表');q.placeholder=mode==='trash'?'搜索回收区标题':'搜索标题、角色或标签';for(const n of [...facets,sync])n.disabled=mode==='trash';void fetchPage();}
 activeTab.onclick=()=>switchMode('active');trashTab.onclick=()=>switchMode('trash');
 form.addEventListener('submit',e=>{e.preventDefault();void fetchPage();});filter.onchange=()=>void fetchPage();for(const n of facets)n.onchange=()=>void fetchPage();refresh.onclick=()=>void fetchPage();sync.onclick=async()=>{if(mutating||mode!=='active')return;lock(true);say('正在核对本机历史附件，不联网获取…');try{const x=await api('media-catalog-sync',{confirmed:true});if(!alive())return;lock(false);await fetchPage();say('历史素材同步完成：新增 '+x.added+'、更新 '+x.updated+'；'+(x.skipped?'有 '+x.skipped+' 份资料未完整核对，请查看后重试。':'原文件没有改动。')+(x.ambiguous?' 已隔离 '+x.ambiguous+' 个账号冲突。':''));}catch(e){if(alive())say(e.message||'历史素材同步未完成。');}finally{if(alive()&&mutating)lock(false);}};more.onclick=()=>void fetchPage(true);
 void fetchPage();return shutdown;
}
