// Same-origin authenticated bytes only. Do not put credentials in a URL, or create a media
// element for a removed/unselected row. Native controls work by keyboard and keep explicit play.
export function mountMediaLibrary({host,api,fetchAsset,isCurrent=()=>true}){
 const elem=(tag,attrs={},label='')=>{const n=document.createElement(tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);if(label)n.textContent=label;return n;};
 const shell=elem('section',{'aria-label':'原生素材库','class':'cw-native-media'});host.replaceChildren(shell);
 const form=elem('form'),q=elem('input',{type:'search','aria-label':'搜索素材',placeholder:'搜索标题、角色或标签',maxlength:'120'}),filter=elem('select',{'aria-label':'素材类型'});
 for(const [val,label] of [['','全部素材'],['image','图片'],['audio','音频']])filter.append(elem('option',{value:val},label));
 const submit=elem('button',{type:'submit'},'查找'),refresh=elem('button',{type:'button'},'刷新');form.append(q,filter,submit,refresh);
 const state=elem('p',{role:'status','aria-live':'polite'}),list=elem('ul',{'aria-label':'素材列表'}),more=elem('button',{type:'button'},'加载更多'),viewer=elem('section',{'aria-label':'素材预览'});more.hidden=true;
 shell.append(form,state,list,more,viewer);let rev=null,next=null,reading=0,selection=0,url=null,closed=false,lastSelected=null;
 const alive=()=>!closed&&isCurrent()&&host.contains(shell);
 const discard=()=>{selection++;const a=viewer.querySelector('audio');if(a){a.pause();a.removeAttribute('src');a.load();}viewer.replaceChildren();if(url){URL.revokeObjectURL(url);url=null;}};
 function shutdown(){closed=true;discard();observer.disconnect();}
 const observer=new MutationObserver(()=>{if(!host.contains(shell))shutdown();});observer.observe(host,{childList:true});
 const say=s=>{if(alive())state.textContent=s;};
 async function preview(row,opener){
  discard();lastSelected=opener;const request=selection;const r=rev;say('正在读取 '+row.title+'…');
  try{const blob=await fetchAsset({id:row.id,revision:r});if(!alive()||request!==selection||rev!==r)return;
    if(!(blob instanceof Blob)||!blob.type.startsWith(row.type+'/'))throw Error('未收到可预览的素材。');url=URL.createObjectURL(blob);
    const heading=elem('h2',{tabindex:'-1'},row.title),close=elem('button',{type:'button'},'关闭预览');
    close.onclick=()=>{discard();say('预览已关闭。');if(lastSelected?.isConnected)lastSelected.focus();};
    const media=row.type==='image'?elem('img',{alt:row.title}):elem('audio',{controls:'',preload:'metadata','aria-label':row.title});
    media.onerror=()=>{if(request===selection&&alive())say('文件已读取，但这个浏览器不能解码该格式。原件未改动。');};media.src=url;viewer.append(heading,close,media);heading.focus({preventScroll:true});say('已打开 '+row.title+'。');
  }catch(err){if(alive()&&request===selection)say(err?.message||'素材读取失败，原件未改动。');}
 }
 async function fetchPage(append=false){
  const req=++reading;if(!append){discard();list.replaceChildren();next=null;more.hidden=true;}const offset=append?next:0;if(offset===null)return;more.disabled=true;say('正在读取素材索引…');
  try{const ret=await api('media-list',{q:q.value.trim(),type:filter.value,offset});if(!alive()||req!==reading)return;
   if(append&&ret.revision!==rev){await fetchPage(false);return;}rev=ret.revision;next=ret.next;more.hidden=next===null;
   for(const row of ret.items){const li=elem('li'),b=elem('button',{type:'button','data-media-type':row.type},row.title);b.onclick=()=>preview(row,b);li.append(b,document.createTextNode(' · '+[row.type==='image'?'图像':'音频',row.character,...row.tags.map(x=>'#'+x)].filter(Boolean).join(' · ')));list.append(li);}
   say(ret.total?'共 '+ret.total+' 份素材，已显示 '+list.childElementCount+' 份。':'这个酒馆账号没有匹配的已登记素材。');more.disabled=false;
  }catch(e){if(alive()&&req===reading){more.disabled=false;say(e?.message||'素材索引读取失败，请刷新。');}}
 }
 form.addEventListener('submit',e=>{e.preventDefault();void fetchPage();});filter.onchange=()=>void fetchPage();refresh.onclick=()=>void fetchPage();more.onclick=()=>void fetchPage(true);
 void fetchPage();return shutdown;
}
