// Old worldbook file and entry lifecycle using the native original-data service.
import {cwConfirm} from './modal.js';
const el=(tag,t='')=>{const n=document.createElement(tag);n.textContent=t;return n;};
const btn=(t,f)=>{const n=el('button',t);n.type='button';n.className='cw-button';n.onclick=f;return n;};
const row=(...nodes)=>{const n=el('div');n.className='cw-world-actions cw-management-actions';n.append(...nodes);return n;};
const field=(label,n)=>{const x=el('label');x.className='cw-native-search';x.append(el('span',label),n);n.setAttribute('aria-label',label);return x;};
const card=(title,...nodes)=>{const n=el('section');n.className='cw-management-block cw-management-form';n.append(el('h3',title),...nodes);return n;};
const input=v=>{const n=el('input');n.maxLength=220;n.value=v||'';return n;};
const read64=file=>new Promise((yes,no)=>{const r=new FileReader();r.onload=()=>yes(String(r.result).split(',')[1]);r.onerror=()=>no(Error('无法读取选择的世界书。'));r.readAsDataURL(file);});
const kindLabels={settings:'账号设置','role-primary':'角色主世界书','role-aux':'角色附加世界书','role-chat':'角色原聊天','group-chat':'原网页群聊'};
function fileDownload(x){const b=Uint8Array.from(atob(x.data),c=>c.charCodeAt(0));if(b.length!==x.bytes)throw Error('导出原字节回执不完整。');return crypto.subtle.digest('SHA-256',b).then(d=>{if(Array.from(new Uint8Array(d),c=>c.toString(16).padStart(2,'0')).join('')!==x.sha256)throw Error('导出原字节摘要不一致。');const u=URL.createObjectURL(new Blob([b],{type:'application/json'})),a=el('a');a.href=u;a.download=x.filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),1000);});}
export function mountWorldManagement(ctx,{selection=null,book=null,names=[],onChanged=async()=>{}}={}){
 const {api,say,alive}=ctx,root=card('原世界书文件操作'),status=el('p'),pending=el('div');root.dataset.nativeWorldManagement='v1';status.setAttribute('role','status');let busy=false;
 const current=()=>alive()&&root.isConnected;
 const tell=(s,e=false)=>{if(current()){status.textContent=s;say?.(s,e);}};
 const run=f=>async()=>{if(busy||!current())return;busy=true;ctx.lock?.(true);root.inert=true;try{await f();}catch(e){tell(e.message,true);}finally{busy=false;root.inert=false;if(current())ctx.lock?.(false);}};
 const file=el('input');file.type='file';file.accept='.json,.lorebook,.png,application/json,image/png';const importName=input('');file.onchange=()=>{const x=file.files?.[0];if(x)importName.value=x.name.replace(/\.[^.]+$/,'');};
 const imported=btn('导入所选世界书',run(async()=>{const f=file.files?.[0],name=importName.value.trim();if(!f||!name||!f.size||f.size>32*1024*1024)throw Error('请选择32 MiB以内的原文件和有效世界书名称。');
  const ext=f.name.match(/\.(json|lorebook|png)$/i)?.[1]?.toLowerCase();if(!ext)throw Error('请选择 .json、.lorebook 或含 Novel 数据的 .png。');const prior=names.find(n=>n.toLocaleLowerCase()===name.toLocaleLowerCase());let replaceRevision;
  if(prior){const old=await api('world-read',{name:prior});if(!await cwConfirm({title:'替换现有世界书',message:'以所选文件替换“'+prior+'”的内容？原绑定保持在同名文件；旧原件进入恢复仓。',confirmText:'确认替换',danger:true})||!current())return;replaceRevision=old.revision;}
  const result=await api('world-import',{name:prior||name,format:ext,data:await read64(f),...(replaceRevision?{replaceRevision,confirmed:true}:{})});if(!current())return;tell('已导入 '+result.name+'（'+result.format+'，'+result.entries+' 条）。');await onChanged(result.name);}));
 root.append(el('p','支持 ST、Novel、Agnai、Risu 旧格式导入；标准 ST 文件按原字节保存。不会改变 QQ 独立资料。'),field('选择世界书文件',file),field('导入名称',importName),row(imported));
 if(selection&&book){
  const next=input(selection+' 副本');
  const exported=btn('导出原世界书 JSON',run(async()=>{const r=await api('world-export',{name:selection,revision:book.revision});if(!current())return;await fileDownload(r);tell('原世界书 JSON 已导出。');}));
  const duplicated=btn('复制整本世界书',run(async()=>{const n=next.value.trim();if(!n)throw Error('请填写副本名称。');const r=await api('world-duplicate',{name:selection,revision:book.revision,newName:n});if(current()){tell('已复制原世界书，原绑定未动。');await onChanged(r.name);}}));
  async function preview(action){
   const p=await api('world-lifecycle-preview',{name:selection,revision:book.revision,action,...(action==='rename'?{newName:next.value.trim()}:{})});if(!current())return;
   pending.replaceChildren();const previewBox=card(action==='rename'?'核对重命名与绑定':'核对删除与绑定',el('p',action==='rename'?'新世界书：'+p.newName+'；以下原 Web 关系将全部改为新名称。':'以下原 Web 关系将明确解除；原世界书及当前关系原件先保存到恢复仓。'),el('p','确认前不会修改任何资料。'),el('p','共 '+p.references.length+' 处绑定。'));const parts=el('ul');
   for(const r of p.references)parts.append(el('li',(kindLabels[r.kind]||r.kind)+' · '+r.label));previewBox.append(parts);
   const apply=btn(action==='rename'?'确认重命名并更新关系':'确认删除并解除关系',run(async()=>{const r=await api('world-lifecycle-apply',{name:selection,revision:book.revision,action,...(action==='rename'?{newName:p.newName}:{}),planRevision:p.planRevision,confirmed:true});if(current()){tell((action==='rename'?'世界书已重命名。':'世界书已删除，可在恢复仓找回原件。')+' 更新 '+r.affected+' 处关系。');await onChanged(r.name);}}));
   previewBox.append(row(apply,btn('取消预览',()=>pending.replaceChildren())));pending.append(previewBox);
  }
  root.append(field('复制或重命名的新名称',next),row(exported,duplicated,btn('重命名世界书…',run(()=>preview('rename'))),btn('删除整本世界书…',run(()=>preview('delete')))));
 }
 async function showRecovery(offset=0){const d=await api('world-recovery-list',{offset});if(!current())return;pending.replaceChildren();const box=card('世界书恢复仓',el('p','可恢复原书内容到尚未使用的名称，不自动改回新绑定，也不会覆盖现有世界书。'));
   for(const x of d.items){const item=card(x.name+' · '+x.action,el('p',new Date(x.createdAt).toLocaleString('zh-CN')+' · '+x.bytes+' 字节 · '+(x.state==='completed'?'已完成':'原操作待核对'))),target=input(names.includes(x.name)?x.name+' 恢复副本':x.name);
     item.append(field('恢复世界书名称',target),btn('恢复这一版本',run(async()=>{if(!await cwConfirm({title:'恢复世界书原件',message:'将此原字节保存到明确填写的空闲名称，不覆盖现有书，也不自动恢复绑定。',confirmText:'确认恢复'})||!current())return;const r=await api('world-recovery-restore',{recoveryId:x.recoveryId,name:target.value.trim(),confirmed:true});if(current()){tell('已找回独立原件 '+r.name+'；关系未自动变更。');await onChanged(r.name);}})));box.append(item);}
   if(!d.items.length)box.append(el('p','暂无恢复记录。'));if(d.next!==null)box.append(btn('更多恢复记录',run(()=>showRecovery(d.next))));box.append(btn('关闭恢复仓',()=>pending.replaceChildren()));pending.append(box);
 }
 root.append(row(btn('查看世界书恢复仓',run(()=>showRecovery()))),pending,status);return root;
}
// Called from the existing entry editor. Explicit operation acts on the saved
// entry/revision, not uncommitted input. Cancellation retains the editor.
export function worldEntryManagement(ctx,{name,book,entry,onChanged=async()=>{}}={}){
 if(!entry||!book)return null;const {api,alive,say}=ctx,controls=row();let busy=false;
 async function act(remove){if(busy||!alive())return;const confirmed=await cwConfirm({title:remove?'删除原世界书条目':'复制原世界书条目',message:(remove?'删除此原条目及它的同 ID 关联镜像？原版本保留在恢复仓。':'复制当前已保存条目及原镜像，生成独立 UID？')+' 这一步不会保存此编辑器尚未保存的改动。',confirmText:remove?'确认删除':'确认复制',danger:remove});if(!confirmed||!alive()||!controls.isConnected)return;
  busy=true;for(const b of controls.querySelectorAll('button'))b.disabled=true;try{const x=await api(remove?'world-entry-delete':'world-entry-duplicate',{name,revision:book.revision,id:Number(entry.id),...(remove?{confirmed:true}:{})});if(!alive())return;say(remove?'已删除原条目；恢复仓保留原版本。':'已复制为独立条目 #'+x.newId);await onChanged(x);}catch(e){if(alive())say(e.message,true);}finally{busy=false;if(controls.isConnected)for(const b of controls.querySelectorAll('button'))b.disabled=false;}}
 controls.append(btn('复制当前已保存条目…',()=>void act(false)),btn('删除当前已保存条目…',()=>void act(true)));return controls;
}
