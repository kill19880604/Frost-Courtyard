// The old workbench's custom appearance archive: named matching, explicit
// pinned records, and six appearance slots. No network search or image reads.
const names={name:['中文角色名',80],englishName:['英文角色名',100],japaneseName:['日文角色名',100],work:['作品',100],englishWork:['英文作品名',100],booruTag:['绘图标签',100],worldHint:['世界观／外观补充',360]};
const slots={identity:'身份与体型',hairEyes:'发型、发色与眼睛',upper:'上身服装',lower:'下身服装',legsShoes:'腿部与鞋靴',accessories:'饰品及辨识物'};
const el=(tag,s)=>{const n=document.createElement(tag);if(s!==undefined)n.textContent=s;return n;};
function labeled(label,n){const w=el('label');w.className='cw-native-search';n.setAttribute('aria-label',label);w.append(el('span',label),n);return w;}
export function mountNativeDrawingArchive({host,api,alive=()=>true,say=()=>{},button,getDescription=()=>'',onChange=()=>{}}={}){
 const root=el('details');root.className='cw-native-card';root.dataset.nativeDrawingArchive='v1';root.append(el('summary','自建角色档案 · 名称自动匹配'));
 const search=el('input');search.type='search';search.maxLength=120;const list=el('div'),matches=el('p'),status=el('p'),edit=el('div'),confirmHost=el('div');
 matches.setAttribute('role','status');status.setAttribute('role','status');list.setAttribute('aria-label','自建角色档案列表');
 let state=null,ids=[],closed=false,busy=false,mutationBusy=false,draft=null,undo=null,generation=0,matchTimer=null,matchSeq=0;
 const current=()=>!closed&&root.isConnected&&alive();
 const tell=(s,error=false)=>{if(current()){status.textContent=s;status.toggleAttribute('data-error',error);say(s,error);}};
 function b(label,fn,mutation=false){const n=el('button',label);n.type='button';n.addEventListener('click',()=>{void run(fn,mutation);});return n;}
 async function run(fn,mutation=false){
  if(busy||!current())return;busy=true;mutationBusy=mutation;
  // Passive initial read must never block opening the details summary. Suspend
  // only its authored controls and invalidate any stale automatic preview when
  // a write changes the underlying CAS version.
  const controls=[...root.querySelectorAll('button,input,textarea')].map(n=>[n,n.disabled]);for(const [n]of controls)n.disabled=true;
  root.inert=mutation;if(mutation){++matchSeq;if(matchTimer!==null)clearTimeout(matchTimer);matches.textContent='正在核对本次档案版本…';}
  try{await fn();}catch(e){tell(e.message||'角色档案操作未完成，未覆盖资料。',true);}finally{busy=false;mutationBusy=false;root.inert=false;for(const [n,was]of controls)if(n.isConnected)n.disabled=was;if(mutation)previewMatches();}
 }
 function selected(){if(draft)throw Error('请先保存或取消自建角色档案的编辑；尚未将草稿应用到写词。');if(mutationBusy)throw Error('请等待当前自建角色档案写入完成。');return state?{revision:state.revision,ids:[...ids]}:null;}
 const signalChange=()=>onChange(state?{revision:state.revision,ids:[...ids]}:null);
 function previewMatches(){if(matchTimer!==null)clearTimeout(matchTimer);const n=++matchSeq;if(!state||!current())return;
  const snapshot=state,selectedIds=[...ids],text=String(getDescription()||'').slice(0,12000);
  matchTimer=setTimeout(async()=>{try{const r=await api('tools-drawing-archive-match',{revision:snapshot.revision,text,ids:selectedIds});if(!current()||n!==matchSeq||state!==snapshot)return;
    matches.textContent=r.characters.length?'本次自动／主动带入：'+r.characters.map(row=>(selectedIds.includes(row.id)?'主动选择 · ':'自动命中 · ')+(row.name||row.englishName)).join('、'):'当前画面需求尚未自动命中自建角色；可主动选择。';
   }catch(e){if(current()&&n===matchSeq&&state===snapshot)matches.textContent=e.message||'当前匹配未确认，请刷新原档案。';}},160);
 }
 function renderRows(){
  list.replaceChildren();if(!state)return;
  const q=search.value.trim().toLocaleLowerCase(),records=state.characters.filter(row=>[row.name,row.englishName,row.japaneseName,row.work,row.englishWork,row.booruTag].some(v=>String(v||'').toLocaleLowerCase().includes(q)));
  if(!records.length)list.append(el('p',q?'没有匹配的自建角色。':'尚未新增自建角色档案。'));
  for(const row of records){const card=el('section');card.className='cw-native-card';card.dataset.archiveId=row.id;const pick=el('input');pick.type='checkbox';pick.checked=ids.includes(row.id);
   const title=(row.name||row.englishName)+(row.work?' · '+row.work:'');const label=el('label');pick.setAttribute('aria-label','主动选择 '+title);label.append(pick,el('strong',title));card.append(label,el('p',[row.slots.hairEyes,row.slots.upper,row.slots.accessories].filter(Boolean).join(' / ')||row.englishName||row.booruTag||'原位外观档案'));
   pick.addEventListener('change',()=>{if(!current()||busy)return;if(pick.checked){if(ids.length>=4){pick.checked=false;tell('主动选择最多四位角色。',true);return;}ids.push(row.id);}else ids=ids.filter(k=>k!==row.id);signalChange();previewMatches();});
   const bar=el('div');bar.className='cw-native-actions';bar.append(b('编辑档案',()=>openEditor(row)),b('删除档案…',()=>confirmDelete(row)));card.append(bar);list.append(card);
  }
 }
 async function load(){const n=++generation,r=await api('tools-drawing-archive-list');if(!current()||n!==generation)return;
  const before=ids;state=r;ids=ids.filter(id=>r.characters.some(row=>row.id===id));renderRows();previewMatches();signalChange();
  if(before.length!==ids.length)tell('部分主动选择已不存在，请重新选择。',true);else {status.textContent='已读取 '+r.characters.length+' 份原位自建角色档案。';status.removeAttribute('data-error');}
 }
 function clearEditor(){draft=null;edit.replaceChildren();}
 function openEditor(row=null){
  if(!state)throw Error('请先读取原位角色档案。');if(draft)throw Error('请先保存或取消正在编辑的档案。');confirmHost.replaceChildren();
  const original=state.revision,group=el('section');group.className='cw-native-card';group.setAttribute('aria-label',row?'编辑自建角色档案':'新建自建角色档案');group.append(el('h3',row?'编辑 · '+(row.name||row.englishName):'新建自建角色档案'));
  const fields={},appearance={};for(const [key,[title,max]]of Object.entries(names)){const n=el(key==='worldHint'?'textarea':'input');n.value=row?.[key]||'';n.maxLength=max;if(key==='worldHint')n.rows=2;fields[key]=n;group.append(labeled(title,n));}
  group.append(el('h4','六个原外观槽'));for(const [key,title]of Object.entries(slots)){const n=el('textarea');n.rows=2;n.maxLength=420;n.value=row?.slots?.[key]||'';appearance[key]=n;group.append(labeled(title,n));}
  if(row?.sources?.length){const provenance=el('details');provenance.append(el('summary','已有来源（只展示文字，不打开外网）'));for(const s of row.sources)provenance.append(el('p',s.title+' · '+s.url));group.append(provenance);}
  group.append(el('p','所有原有非显示字段及来源只保留，不会因为打开或编辑丢失。保存前不会修改本机档案。'));
  const actions=el('div');actions.className='cw-native-actions';
  actions.append(b('保存角色档案',async()=>{const record=Object.fromEntries(Object.entries(fields).map(([k,n])=>[k,n.value]));record.slots=Object.fromEntries(Object.entries(appearance).map(([k,n])=>[k,n.value]));if(row)record.id=row.id;
   if(!record.name.trim()&&!record.englishName.trim())throw Error('至少需要中文或英文角色名。');
   await api('tools-drawing-archive-save',{revision:original,mode:row?'edit':'create',character:record});clearEditor();await load();tell('已保存原位角色档案。');},true),b('取消档案编辑',()=>{clearEditor();tell('已取消档案草稿，未写入。');}));
  group.append(actions);draft={original,row};edit.replaceChildren(group);fields.name.focus();
 }
 function confirmDelete(row){if(!state||draft)throw Error('请先取消或保存编辑。');const version=state.revision,block=el('section');block.className='cw-native-card';block.append(el('h3','确认删除原位自建档案'),el('p','只删除这份外观档案：'+(row.name||row.englishName)+'；不会删除角色卡、绘图或历史。当前窗口十分钟内可撤销最近删除。'));
  const buttons=el('div');buttons.className='cw-native-actions';buttons.append(b('确认删除该角色档案',async()=>{const r=await api('tools-drawing-archive-delete',{revision:version,id:row.id,confirmed:true});undo=r.undoToken;ids=ids.filter(id=>id!==row.id);confirmHost.replaceChildren();await load();tell('已明确移除角色档案。');},true),b('取消删除',()=>confirmHost.replaceChildren()));block.append(buttons);confirmHost.replaceChildren(block);
 }
 const actions=el('div');actions.className='cw-native-actions';actions.append(b('新建角色档案',()=>openEditor()),b('刷新原位档案',load),b('清除主动选择',()=>{ids=[];renderRows();signalChange();previewMatches();}),b('撤销最近删除…',()=>{
  if(!undo||!state)throw Error('没有当前窗口仍可撤销的删除。');if(draft)throw Error('请先保存或取消编辑。');const token=undo,version=state.revision,p=el('section');p.className='cw-native-card';p.append(el('p','确认恢复此前删除的原完整档案？不会覆盖同名或同 ID 条目。'),b('确认恢复已删除档案',async()=>{await api('tools-drawing-archive-undo',{revision:version,undoToken:token,confirmed:true});undo=null;confirmHost.replaceChildren();await load();tell('已恢复原完整角色档案。');},true),b('取消恢复',()=>confirmHost.replaceChildren()));confirmHost.replaceChildren(p);
 }));
 status.textContent='正在读取原位自建角色档案…';root.append(el('p','按画面需求中的角色名和作品自动匹配，也可主动选定，最多带入四份。自建档案原位存储，资料仅在明确写词或组装配方时使用。'),labeled('搜索自建角色档案',search),actions,matches,list,edit,confirmHost,status);host.append(root);
 search.addEventListener('input',renderRows);
 root.addEventListener('input',ev=>ev.stopPropagation());root.addEventListener('change',ev=>ev.stopPropagation());root.addEventListener('keydown',ev=>{if(ev.key==='Enter'&&ev.target.matches('input:not([type=checkbox])'))ev.preventDefault();});
 // The calling writer builds its detached form first and attaches it at
 // the end of the same synchronous render. Never silently skip initial load.
 queueMicrotask(()=>{if(current())void run(load);});root.addEventListener('toggle',()=>{if(root.open&&!state)void run(load);});
 return Object.freeze({selected,refreshMatch:previewMatches,dispose(){closed=true;generation++;matchSeq++;if(matchTimer!==null)clearTimeout(matchTimer);}});
}
