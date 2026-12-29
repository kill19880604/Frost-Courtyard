// Standalone views over the account-bound native HTTP adapter; no legacy DOM/global or third-party runtime.
const el=(tag,content='')=>{const x=document.createElement(tag);x.textContent=content;return x;};
const row=(...nodes)=>{const x=el('div');x.className='cw-native-actions';x.append(...nodes);return x;};
const section=(title,...children)=>{const x=el('section');x.className='cw-native-card';x.append(el('h2',title),...children);return x;};
const button=(label,fn)=>{const x=el('button',label);x.type='button';x.onclick=fn;return x;};
const field=(label,value,tag='input',options=null)=>{const l=el('label'),x=el(tag);l.className='cw-native-search';l.append(el('span',label),x);
 if(options)for(const [id,name] of options)x.append(new Option(name,id));x.value=value??'';return {l,x};};
const blob64=data=>{const bin=atob(data),bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);return bytes;};
const read64=file=>new Promise((yes,no)=>{const r=new FileReader();r.onload=()=>yes(String(r.result).split(',')[1]);r.onerror=()=>no(Error('无法读取选择的文件。'));r.readAsDataURL(file);});
const download=(bytes,name,mime)=>{const url=URL.createObjectURL(new Blob([bytes],{type:mime})),link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);};
function lifecycle(ctx){
 let busy=false,dirty=false;
 function setDraft(v){dirty=v;ctx.lock(v||busy);}
 const run=(f)=>async()=>{if(busy||!ctx.alive())return;busy=true;ctx.lock(true);ctx.host.setAttribute('inert','');try{await f();}catch(e){if(ctx.alive())ctx.say(e.message||'操作未完成。',true);}finally{busy=false;ctx.host.removeAttribute('inert');ctx.lock(dirty);}};
 return {setDraft,run};
}
export async function showPersonaEditor(ctx){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);let snap,selected;
 async function load(){snap=await api('persona-list');if(alive())render();}
 function render(){
   setDraft(false);selected=snap.items.some(i=>i.id===selected)?selected:(snap.activeId??snap.items[0]?.id);
   const pick=field('选择人设',selected,'select',snap.items.map(i=>[i.id,i.name+(i.id===snap.activeId?'（当前）':'')]));pick.x.onchange=()=>{selected=pick.x.value;render();};
   const item=snap.items.find(i=>i.id===selected);host.replaceChildren(section('账号人设',pick.l,row(button('新建人设',()=>edit(null)),button('刷新人设',run(load)))));
   if(item)host.append(section(item.name,el('p',item.values.description),el('p',(item.values.title||'无标题')+' · 已关联 '+(item.connectionCount??0)+' 项 · 世界书：'+(item.lorebook||'未绑定')),button('编辑设定',()=>edit(item))));
   say('从此账号的原始设置读取；新建不会切换当前人设。');
 }
 function edit(item){
    const v=item?.values??{description:'',title:'',position:0,depth:2,role:0},f={};setDraft(true);
    f.name=field('称呼',item?.name);f.name.x.readOnly=!!item;f.name.x.maxLength=128;
    f.title=field('标题',v.title);f.description=field('人设描述',v.description,'textarea');
    const positions=[[0,'故事或系统提示'],[2,'作者注释开头'],[3,'作者注释末尾'],[4,'指定聊天深度'],[9,'不插入']];
    if(!positions.some(([val])=>val===v.position))positions.push([v.position,'保留原值']);
    f.position=field('提示词位置',v.position,'select',positions);f.depth=field('深度',v.depth);f.depth.x.type='number';f.depth.x.min='0';f.depth.x.max='9999';
    f.role=field('消息角色',v.role,'select',[[0,'系统'],[1,'用户'],[2,'助手'],...([0,1,2].includes(v.role)?[]:[[v.role,'保留原值']])]);
    const edits=()=>{const patch={};for(const k of ['title','description','position','depth','role']){const next=['position','depth','role'].includes(k)?Number(f[k].x.value):f[k].x.value;if(next!==v[k])patch[k]=next;}return patch;};
    const requestId=crypto.randomUUID();
    const save=run(async()=>{const patch=edits();if(item&&!Object.keys(patch).length){render();return;}
      const saved=await api('persona-save',{action:item?'edit':'create',...(item?{avatarId:item.id}:{name:f.name.x.value}),patch,revision:snap.revision,requestId});
      if(!alive())return;snap=saved;selected=saved.savedId;render();say('人设已保存。');});
    host.replaceChildren(section(item?'编辑人设':'新建人设',...Object.values(f).map(x=>x.l),row(button('保存人设',save),button('取消编辑',render))));f.description.x.focus();
 }
 await run(load)();
}
export async function showWorldEditor(ctx,initialName=null){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);let names=[],book=null,selection=initialName;
 async function load(name=selection){const res=await api('world-list');names=res.books;selection=names.includes(name)?name:(names[0]??null);book=selection?await api('world-read',{name:selection}):null;if(alive())render();}
 function render(){setDraft(false);const picker=field('选择世界书',selection,'select',names.map(n=>[n,n]));picker.x.onchange=run(()=>load(picker.x.value));
   const list=el('div');list.className='cw-native-list';const search=field('筛选条目','');let max=50;
   function display(){list.replaceChildren();if(!book)return;const q=search.x.value.toLocaleLowerCase(),rows=book.entries.filter(x=>(x.id+' '+x.values.comment+' '+x.values.content+' '+x.values.key.join(' ')).toLocaleLowerCase().includes(q));
    for(const entry of rows.slice(0,max)){const b=button((entry.values.disable?'○ ':'● ')+'#'+entry.id+' '+(entry.values.comment||entry.values.content.slice(0,50)||'空白条目'),()=>edit(entry));list.append(b);}
    if(rows.length>max)list.append(button('更多条目',()=>{max+=50;display();}));if(!rows.length)list.append(el('p','没有匹配的条目。'));}
   search.x.oninput=()=>{max=50;display();};const bar=row(button('重新读取',run(()=>load())));if(book?.nextId!=null)bar.append(button('新建条目',()=>edit(null)));
   host.replaceChildren(section('世界书管理',picker.l,bar),section('条目',search.l,list));display();say('只修改选中的条目；高级字段与原始数值保持不动。');
 }
 function edit(entry){
   const v=entry?.values??{comment:'',content:'',key:[],keysecondary:[],disable:false};setDraft(true);
   const comment=field('条目标题',v.comment),content=field('条目内容',v.content,'textarea'),key=field('触发词（每行一个）',v.key.join('\n'),'textarea'),sec=field('次级触发词（每行一个）',v.keysecondary.join('\n'),'textarea'),disable=field('是否停用',v.disable?'1':'0','select',[['0','启用'],['1','停用']]);
   const pieces=x=>x.value.split(/\r?\n/).filter(s=>s.length>0);
   const save=run(async()=>{const changed={comment:comment.x.value,content:content.x.value,key:pieces(key.x),keysecondary:pieces(sec.x),disable:disable.x.value==='1'};
    const patch=Object.fromEntries(Object.entries(changed).filter(([k,val])=>!entry||JSON.stringify(v[k])!==JSON.stringify(val)));if(!Object.keys(patch).length){render();return;}
    const saved=await api('world-save',{name:selection,id:entry?Number(entry.id):book.nextId,action:entry?'edit':'create',revision:book.revision,patch});
    if(!alive())return;book=saved;render();say('世界书条目已保存。');});
   const controls=row(button('取消编辑',render));if(!entry||entry.editable)controls.prepend(button('保存条目',save));else{for(const f of [comment,content,key,sec,disable])f.x.disabled=true;say('当前条目格式未知，仅展示，不改写。');}
   host.replaceChildren(section(entry?'条目 #'+entry.id:'新建条目',...[comment,content,key,sec,disable].map(x=>x.l),controls));content.x.focus();
 }
 await run(load)();
}
export function showCardWorkbench(ctx){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);
 const f=field('选择 PNG 或 JSON 角色卡','');f.x.type='file';f.x.accept='.png,.json';let selected=null;
 const detail=el('div');host.replaceChildren(section('角色卡工作台',el('p','在本机预览、修改、导出副本，或明确导入为独立新角色。原文件不会被覆盖；JSON 使用默认头像。'),f.l),detail);
 f.x.onchange=run(async()=>{const file=f.x.files[0];if(!file)return;selected=null;detail.replaceChildren();setDraft(false);if(file.size===0||file.size>12*1024*1024)throw Error('空文件或超过 12 MiB。');
   const format=/\.png$/i.test(file.name)?'png':/\.json$/i.test(file.name)?'json':'';if(!format)throw Error('请选择 PNG 或 JSON。');
   const data=await read64(file),v=await api('card-preview',{format,data});if(!alive())return;selected={file,data,format,v,operationId:crypto.randomUUID()};render();});
 function render(editing=false){if(!selected)return;const {v,file,data,format}=selected;
  setDraft(editing);f.x.disabled=editing;const labels={name:'角色名',description:'角色描述',personality:'性格',scenario:'场景',first_mes:'开场白',mes_example:'对话示例',system_prompt:'系统提示',post_history_instructions:'历史后指令',creator_notes:'创作者备注'},fields={};
  for(const [k,label] of Object.entries(labels)){fields[k]=field(label,v.fields[k],k==='name'?'input':'textarea');fields[k].x.readOnly=!editing;}
  const changes=()=>editing?Object.fromEntries(Object.keys(fields).filter(k=>v.fields[k]!==fields[k].x.value).map(k=>[k,fields[k].x.value])):{};
  const controls=row();if(v.editable)controls.append(button('导入为独立新角色',run(async()=>{const ret=await api('role-card-import',{format,data,originalSha256:v.sha256,patch:changes(),operationId:selected.operationId});if(!alive())return;await ctx.refreshRoles();setDraft(false);say('已导入独立角色；原件未改。');await ctx.openRole(ret.roleId);})));if(v.editable&&!editing)controls.append(button('编辑副本',()=>render(true)));if(editing)controls.append(button('放弃修改',()=>render(false)));
  controls.append(button('导出角色卡副本',run(async()=>{const ret=await api('card-export',{format,data,changes:changes(),originalSha256:v.sha256});if(!alive())return;download(blob64(ret.data),file.name.replace(/\.(png|json)$/i,'')+'-副本.'+format,format==='png'?'image/png':'application/json');say('已导出角色卡副本，原件未改动。');render(false);})));
  detail.replaceChildren(section(v.fields.name||file.name,el('p',v.version+(v.editable?'':' · 未知格式，仅原样导出')),...Object.values(fields).map(x=>x.l),controls));}
}
export function showRoleVault(ctx,roles){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);let archive=null,plan=null;
 const pick=field('要导出的角色',roles[0]?.id,'select',roles.map(r=>[r.id,r.label+' · '+r.id]));
 const file=field('选择本机整角色归档','');file.x.type='file';file.x.accept='application/json,.json';const summary=el('p');
 const exportBtn=button('下载整角色归档',run(async()=>{const a=await api('vault-export',{roleId:pick.x.value});if(!alive())return;
   if(a.actor?.avatar!==pick.x.value||!a.digest)throw Error('导出回执不完整。');download(JSON.stringify(a),a.actor.avatar.replace(/\.png$/i,'')+'-角色归档.json','application/json');say('归档已交给下载管理器，未改动角色。');}));
 exportBtn.disabled=!roles.length;
 const confirm=button('确认恢复为独立新角色',run(async()=>{if(!plan?.canRestore)return;const p=plan;
    const result=await api('vault-restore',{archive,nonce:p.nonce,planSha:p.planSha});if(!alive())return;
    if(result.ok!==true||result.avatar!==p.targetAvatar||result.archiveDigest!==p.digest)throw Error('恢复回执不一致，请先核对列表。');
    confirm.disabled=true;plan=archive=null;setDraft(false);file.x.value='';summary.textContent='已创建 '+result.display+'（'+result.avatar+'），原角色未改。';await ctx.refreshRoles();say('已刷新角色列表。');}));
 confirm.disabled=true;
 file.x.onchange=run(async()=>{const f=file.x.files[0];if(!f)return;archive=plan=null;confirm.disabled=true;setDraft(false);summary.textContent='';
   if(!f.size||f.size>48*1024*1024)throw Error('归档为空或超过 48 MiB。');
   const a=JSON.parse(await f.text()),p=await api('vault-preview',{archive:a});if(!alive())return;
   if(!p.nonce||!p.planSha||!Array.isArray(p.blockers))throw Error('预览回执不完整。');
   archive=a;plan=p;confirm.disabled=!p.canRestore;summary.textContent='原角色 '+p.display+'；新身份 '+p.targetAvatar+'；聊天 '+p.counts.chat+' 份。'+[...p.blockers,...p.warnings].join('；');say('预览完成，尚未写入。');});
 host.replaceChildren(section('备份现有角色',pick.l,exportBtn),section('从归档恢复',file.l,summary,confirm));
}


export async function showAuxiliaryBooks(ctx,roleId,main){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);
 async function load(){const [s,w]=await Promise.all([api('role-aux',{roleId}),api('world-list')]);if(!alive())return;
  const selected=new Set(s.additional),group=el('fieldset');group.append(el('legend','勾选附加世界书'));const names=[...new Set([...w.books,...s.additional])];
  for(const name of names){const label=el('label'),input=el('input');input.type='checkbox';input.checked=selected.has(name);input.onchange=()=>{if(input.checked)selected.add(name);else selected.delete(name);setDraft(true);};label.append(input,document.createTextNode(' '+name+(w.books.includes(name)?'':'（文件已移走）')));group.append(label);}
  const save=button('保存附加绑定',run(async()=>{await api('role-aux-save',{roleId,revision:s.revision,additional:[...selected]});if(!alive())return;await load();say('附加世界书已保存，主世界书不变。');}));
  setDraft(false);host.replaceChildren(section('角色世界书绑定',el('p','主世界书：'+(main||'未绑定')),el('p','目前来源：'+(s.source==='legacy'?'旧设置；只读不会迁移':'角色独立存储')),group,row(save,button('放弃更改',run(load)))));say('附加世界书只对这个角色生效。');
 }
 await run(load)();
}

export async function showStoredCardEditor(ctx,roleId){
 const {host,api,say,alive}=ctx,{setDraft,run}=lifecycle(ctx);const seen=await api('role-card-read',{roleId});if(!alive())return;
 const labels={name:'角色名',description:'角色描述',personality:'性格',scenario:'场景',first_mes:'开场白',mes_example:'对话示例',system_prompt:'系统提示',post_history_instructions:'历史后指令',creator_notes:'创作者备注'};
 const values={};for(const [k,label]of Object.entries(labels)){values[k]=field(label,seen.fields[k],k==='name'?'input':'textarea');values[k].x.readOnly=!seen.editable;}
 const greetings=field('其他开场白（JSON 文本列表，可留空列表 []）',JSON.stringify(seen.fields.alternate_greetings,null,2),'textarea');greetings.x.readOnly=!seen.editable;
 const cancel=button('放弃角色修改',()=>{setDraft(false);ctx.openRole(roleId);}),controls=row(cancel);
 if(seen.editable){
   setDraft(true);controls.prepend(button('保存到原角色卡',run(async()=>{let list;try{list=JSON.parse(greetings.x.value);}catch{throw Error('其他开场白需为 JSON 字符串列表，例如 ["你好"]。');}const patch={};
    for(const [k,v] of Object.entries(values))if(v.x.value!==seen.fields[k])patch[k]=v.x.value;
    if(JSON.stringify(list)!==JSON.stringify(seen.fields.alternate_greetings))patch.alternate_greetings=list;
    const r=await api('role-card-save',{roleId,revision:seen.revision,patch});if(!alive())return;if(r.roleId!==roleId)throw Error('原角色保存回执不匹配。');setDraft(false);await ctx.refreshRoles();await ctx.openRole(roleId);say('已保存原角色字段，身份和其他资料未改变。');})));
 }
 host.replaceChildren(section('原角色文件 '+roleId,el('p','修改明确支持的字段；原 PNG 图像、聊天、群成员关联、未知扩展不覆盖。'),...Object.values(values).map(v=>v.l),greetings.l,controls));say(seen.editable?'编辑结束后请明确保存或放弃。':'未知卡格式不允许覆盖。');
}

export async function showPrimaryBook(ctx,roleId){
 const {host,api,say,alive}=ctx,{run,setDraft}=lifecycle(ctx);
 async function load(){const s=await api('role-primary-read',{roleId});if(!alive())return;
   if(s.conflicted||!s.editable){host.replaceChildren(section('原角色主世界书',el('p',s.conflicted?'角色卡的主世界书镜像不一致，需核对原卡，不自动覆盖。':'当前卡格式只读。'),button('返回角色资料',()=>ctx.openRole(roleId))));say('未改动原角色或世界书。');return;}
   const choices=[['','不绑定主世界书'],...s.names.map(n=>[n,n])];if(s.primary&&!s.names.includes(s.primary))choices.push([s.primary,s.primary+'（原文件缺失）']);
   const select=field('主世界书',s.primary,'select',choices);select.x.onchange=()=>setDraft(select.x.value!==s.primary);
   const save=button('保存主世界书绑定',run(async()=>{await api('role-primary-save',{roleId,revision:s.revision,name:select.x.value});if(!alive())return;await load();say('主世界书绑定已保存；附加世界书和原条目未修改。');}));
   const reset=button('放弃主世界书修改',()=>{setDraft(false);ctx.openRole(roleId);});
   setDraft(false);host.replaceChildren(section('原角色主世界书',el('p','选择当前账号中已有的一份主世界书，或取消绑定。不修改其他角色和世界书文件。'),select.l,row(save,reset)));say('原绑定：'+(s.primary||'未绑定'));
 }
 await run(load)();
}
