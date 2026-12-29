import { getContext } from '/scripts/extensions.js';
const e=(tag,cls='',text='')=>Object.assign(document.createElement(tag),{className:cls,textContent:text});
const b=(text,cls='cw-button')=>Object.assign(e('button',cls,text),{type:'button'});
const MAX_FILE=48*1024*1024;
function style(){
    if(document.getElementById('cw-role-vault-style'))return;
    const node=e('link');node.id='cw-role-vault-style';node.rel='stylesheet';node.href=new URL('./role-vault.css',import.meta.url);document.head.append(node);
}
async function request(mode,body){
    const r=await fetch('/api/characters/role-vault/'+mode,{method:'POST',headers:getContext().getRequestHeaders(),body:JSON.stringify(body),cache:'no-store'});
    const result=await r.json().catch(()=>null);
    if(!r.ok||!result)throw Error(result?.error||'服务器没有确认本次操作。请先重新核对角色列表。');
    return result;
}
function download(archive){
    const link=e('a'),url=URL.createObjectURL(new Blob([JSON.stringify(archive)],{type:'application/json'}));
    link.href=url;link.download=archive.actor.avatar.replace(/\.png$/i,'')+'.frost-role.json';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function appendList(container,heading,values){
    if(!values.length)return;
    const h=e('h3','',heading),ul=e('ul');values.forEach(x=>ul.append(e('li','',x)));container.append(h,ul);
}
export function openRoleVault(){
    if(document.getElementById('cw-role-vault'))return;
    style();const previous=document.activeElement,dialog=e('dialog','cw-role-vault');dialog.id='cw-role-vault';dialog.setAttribute('aria-labelledby','cw-role-vault-title');
    const head=e('header','vault-head'),title=e('h2','','整角色备份与恢复');title.id='cw-role-vault-title';
    const close=b('关闭');head.append(title,close);
    const intro=e('p','','备份现有角色卡与专属聊天，保留其已绑定世界书的原件；群引用和共享资源记录在归档内，不会自动覆盖别人。恢复只会创建独立新身份。');
    const cols=e('div','vault-columns'),left=e('section'),right=e('section'),list=e('select');list.id='cw-vault-avatar';list.setAttribute('aria-label','备份角色（按头像身份区分）');
    const context=getContext();for(const actor of context.characters||[]){
        if(!actor?.avatar)continue;const option=e('option','',(actor.name||'未命名角色')+' · '+actor.avatar);option.value=actor.avatar;list.append(option);}
    const active=context.characters?.[context.characterId]?.avatar;if(active&&[...list.options].some(x=>x.value===active))list.value=active;
    const exportButton=b('下载整角色归档','cw-button cw-primary');
    left.append(e('h3','','备份现有角色'),list,exportButton,e('p','vault-note','按文件 SHA 校验；超过 32 MiB 或 2500 个文件时明确拒绝，不会悄悄漏导。'));
    const input=e('input');input.type='file';input.accept='.json,application/json';input.id='cw-vault-file';input.hidden=true;input.setAttribute('aria-label','选择整角色归档文件');
    const chooseFile=b('选择整角色归档文件'),fileLabel=e('p','vault-file-name','尚未选择本机文件。');
    chooseFile.onclick=()=>input.click();input.addEventListener('cancel',event=>event.stopPropagation());
    const preview=b('预览恢复计划'),restore=b('确认恢复为独立新角色','cw-button cw-primary');restore.disabled=true;preview.disabled=true;
    right.append(e('h3','','从归档恢复'),chooseFile,input,fileLabel,preview,restore,e('p','vault-note','角色名可重复，但头像文件及聊天目录使用新的独立身份；存在冲突时不覆盖。'));
    cols.append(left,right);
    const summary=e('div','vault-summary');summary.id='cw-vault-summary';summary.setAttribute('aria-live','polite');
    const status=e('p','vault-status');status.id='cw-vault-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    dialog.append(head,intro,cols,status,summary);document.body.append(dialog);
    let archive=null,plan=null,busy=false,committing=false,epoch=0;
    function feedback(text,bad=false){status.textContent=text;status.classList.toggle('vault-error',bad);}
    function controls(){exportButton.disabled=busy||!list.value;list.disabled=busy;input.disabled=busy;chooseFile.disabled=busy;preview.disabled=busy||!archive;restore.disabled=busy||!plan?.canRestore;close.disabled=committing;}
    function showPlan(p){
        summary.replaceChildren(e('h3','','恢复预览'),e('p','','原角色：'+p.display+' · '+p.sourceAvatar),e('p','','新头像身份：'+p.targetAvatar),
            e('p','','专属聊天 '+p.counts.chat+' 条档案；群索引 '+p.counts.groups+'；独占群快照 '+p.counts.groupSnapshots+'（仅留归档）。'));
        appendList(summary,'世界书',p.worlds.map(w=>w.name+' · '+({'reuse-identical':'原样复用','create-exclusive':'新增独占文件','missing-in-archive':'归档缺失','conflict':'同名内容不同','blocked-shared-reference':'现有共享引用阻止恢复'}[w.action]||w.action)));
        appendList(summary,'需要处理的冲突',p.blockers);appendList(summary,'恢复范围说明',p.warnings);
    }
    list.onchange=controls;
    exportButton.onclick=async()=>{
        if(busy||!list.value)return;const avatar=list.value;busy=true;controls();feedback('正在读取并核对该角色的资料…');
        try{const v=await request('export',{avatar_url:avatar});
            if(v.actor?.avatar!==avatar||!v.digest||!Array.isArray(v.files))throw Error('备份回执不完整。');
            download(v);summary.replaceChildren(e('h3','','备份已校验'),e('p','','角色：'+v.actor.display+' · '+v.actor.avatar),e('p','','文件 '+v.files.length+' · 完整性摘要 '+v.digest));
            appendList(summary,'保留的群引用',v.refs.groups.map(g=>g.name+' · '+g.sessions.length+' 个会话引用'));
            feedback('已交给下载管理器保存归档；原角色与聊天未改。');
        }catch(error){feedback(error.message,true);}finally{busy=false;controls();}
    };
    input.onchange=async()=>{
        const f=input.files?.[0];if(!f)return; // cancellation must leave the prepared archive and plan alone
        const round=++epoch;archive=null;plan=null;summary.replaceChildren();controls();
        fileLabel.textContent=f.name;input.value='';
        if(f.size===0||f.size>MAX_FILE){feedback('归档为空或超过允许大小。',true);return;}
        try{const parsed=JSON.parse(await f.text());if(round!==epoch)return;archive=parsed;feedback('已读取本机文件，先选择预览恢复计划。');}
        catch{if(round===epoch)feedback('无法解析整角色归档文件。',true);}finally{controls();}
    };
    preview.onclick=async()=>{
        if(busy||!archive)return;const source=archive;busy=true;plan=null;controls();feedback('正在逐文件验证 SHA 和现有资料冲突…');
        try{const result=await request('preview',{archive:source});if(source!==archive)return;
            if(!result.planSha||!result.nonce||!Array.isArray(result.blockers))throw Error('恢复计划回执不完整。');
            plan=result;showPlan(plan);
            feedback(plan.canRestore?'预览通过。尚未写入任何资料；确认后才创建新身份。':'发现冲突，未写入任何资料。',!plan.canRestore);
        }catch(error){summary.replaceChildren();feedback(error.message,true);}finally{busy=false;controls();}
    };
    restore.onclick=async()=>{
        if(busy||!archive||!plan?.canRestore)return;const selected=plan;busy=true;committing=true;controls();feedback('正在创建新的独立角色与聊天。请等待服务器回执。');
        try{
            const result=await request('restore',{archive,nonce:selected.nonce,planSha:selected.planSha});
            if(result.ok!==true||result.avatar!==selected.targetAvatar||result.archiveDigest!==selected.digest)throw Error('恢复回执不完整。请先刷新角色列表核对，不要重复确认。');
            const st=await import('/script.js');await st.getCharacters();
            if(!st.characters.some(x=>x.avatar===result.avatar))throw Error('服务器确认新角色已保存，但角色列表尚未刷新。请重新打开列表。');
            summary.replaceChildren(e('h3','','已恢复独立角色'),e('p','',result.display+' · '+result.avatar),e('p','','原身份：'+result.sourceAvatar+'，未覆盖。'));
            appendList(summary,'范围说明',result.warnings||[]);feedback('整角色独立恢复已确认。可在正常角色列表中选择新身份。');
        }catch(error){feedback(error.message+' 若曾中断连接，请先核对角色列表，不自动重发。',true);}
        finally{plan=null;busy=false;committing=false;controls();}
    };
    const finish=()=>{if(committing)return;++epoch;dialog.close();dialog.remove();previous?.focus?.({preventScroll:true});};
    close.onclick=finish;dialog.oncancel=event=>{if(event.target!==dialog)return;event.preventDefault();finish();};dialog.onkeydown=event=>event.stopPropagation();
    dialog.showModal();controls();list.focus();
}
export function setupRoleVault(){
    if(document.getElementById('cw-role-vault-entry'))return true;
    const anchor=document.getElementById('cw-card-transfer-entry')||document.getElementById('rm_button_bar');if(!anchor)return false;
    style();const entry=b('整角色备份与恢复','cw-button cw-role-vault-entry');entry.id='cw-role-vault-entry';
    anchor.insertAdjacentElement('afterend',entry);entry.onclick=openRoleVault;return true;
}