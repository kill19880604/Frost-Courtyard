import { makeHistoryPort } from './st-history-adapter.js';

function node(tag,text,cls){
    const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;
}
function saveBlob(blob,name){
    const url=URL.createObjectURL(blob),link=node('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
}
// All navigation is scoped to the selected actor. No writes on open, preview,
// search, focus, cancellation, or downloading a copy.
export async function openHistory({opener,openNew,legacy,port=undefined}={}) {
    const prior=document.getElementById('cw-history-manager');if(prior){prior.querySelector('input')?.focus();return;}
    port??=await makeHistoryPort();
    const dialog=node('dialog');dialog.id='cw-history-manager';dialog.className='cw-cmd-overlay';
    dialog.setAttribute('aria-labelledby','cw-history-manager-title');
    const style=node('style');style.textContent=[
        '#cw-history-manager {width:min(47rem,95vw);max-height:92dvh;margin:auto;padding:0;color:var(--cw-ink,#2e2a3d);background:transparent;border:0}',
        '#cw-history-manager::backdrop {background:rgb(6 8 15/.52)}',
        '#cw-history-manager .h-sheet {display:flex;flex-direction:column;gap:.65rem;padding:clamp(.75rem,2.4vw,1.25rem);max-height:86dvh;overflow:auto;border:1px solid var(--cw-line,#dcd7ea);border-radius:1.1rem;background:var(--cw-surface,#fdfcff);box-shadow:0 15px 45px #0005;backdrop-filter:blur(20px)}',
        '#cw-history-manager .h-head,#cw-history-manager .h-tools,#cw-history-manager .h-actions {display:flex;align-items:center;flex-wrap:wrap;gap:.45rem}',
        '#cw-history-manager .h-head strong {flex:1;font-size:1.16rem} #cw-history-manager .h-tools input[type=search]{min-width:9rem;flex:1}',
        '#cw-history-manager button,#cw-history-manager input:not([type=file]){min-height:44px} #cw-history-manager [hidden]{display:none!important}',
        '#cw-history-manager button {color:var(--cw-ink,#2e2a3d);background:var(--cw-wash,#f1eff8);border:1px solid var(--cw-line,#dcd7ea);border-radius:.65rem;padding:.45rem .7rem} #cw-history-manager input:not([type=file]) {color:var(--cw-ink,#2e2a3d);background:var(--cw-surface,#fdfcff);border:1px solid var(--cw-line,#dcd7ea);border-radius:.65rem;padding:.45rem .7rem} #cw-history-manager input::placeholder {color:var(--cw-muted,#635e75)}',
        '#cw-history-manager .h-list{display:grid;gap:.35rem;min-height:2.5rem;max-height:32dvh;overflow:auto} #cw-history-manager .h-row{display:block;text-align:start;width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '#cw-history-manager .h-row[aria-pressed=true]{background:var(--cw-wash,#f1eff8);outline:2px solid var(--cw-accent,#6d609b);outline-offset:-2px}',
        '#cw-history-manager .h-preview{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;max-height:18dvh;overflow:auto;margin:0}',
        '#cw-history-manager .h-choice{padding:.6rem;border:1px solid var(--cw-line,#dcd7ea);border-radius:.6rem} #cw-history-manager .h-status{min-height:1.2em;margin:0;font-size:.9rem}',
    ].join('\n');
    const sheet=node('section',undefined,'h-sheet'),head=node('div',undefined,'h-head'), title=node('strong','聊天记录 · '+port.scope.label);
    title.id='cw-history-manager-title';const status=node('p','读取中…','h-status');status.setAttribute('role','status');
    const tools=node('div',undefined,'h-tools'),search=node('input');search.type='search';search.className='text_pole';search.placeholder='搜索聊天名称或消息';search.setAttribute('aria-label','搜索聊天记录');
    const list=node('div',undefined,'h-list');list.setAttribute('aria-label','搜索结果');
    const preview=node('pre','','h-preview');preview.tabIndex=0;preview.setAttribute('aria-label','聊天预览');
    const pager=node('div',undefined,'h-tools');pager.hidden=true;pager.setAttribute('aria-label','预览分页');
    const actions=node('div',undefined,'h-actions'),choice=node('div',undefined,'h-choice');choice.hidden=true;
    const upload=node('input');upload.type='file';upload.hidden=true;upload.accept=port.scope.group?'.jsonl':'.jsonl,.json';
    let tabs='chats',selected=null,seq=0,previewSeq=0,timer,lock=false,pending=null,dismiss=()=>{}, focusRow=null,open=true;
    const close=()=>dialog.close();
    const button=(parent,label,fn,cls='cw-button')=>{
        const b=node('button',label,cls);b.type='button';b.onclick=async()=>{
            if(!open || (lock && parent!==choice&&parent!==head))return;
            try{await fn();}catch(e){if(open)status.textContent=e.message;}
        };parent.append(b);return b;
    };
    function pick(message,confirm,initial){
        if(pending)pending(null);choice.hidden=false;choice.replaceChildren(node('p',message));
        const input=initial!==undefined?node('input'):null;if(input){input.value=initial;input.className='text_pole';input.setAttribute('aria-label','新会话名');choice.append(input);}
        return new Promise(resolve=>{
            const done=x=>{if(!pending)return;pending=null;choice.hidden=true;resolve(x);};
            pending=done;button(choice,'取消',()=>done(null));button(choice,confirm,()=>{if(input&&!input.value.trim())return;done(input?input.value.trim():true);});
            (input||choice.querySelector('button')).focus();
        });
    }
    async function guarded(fn){
        if(lock)return;lock=true;search.disabled=true;sheet.setAttribute('aria-busy','true');try{if(!port.current())throw Error('角色已切换，请重新打开。');return await fn();}
        finally{lock=false;search.disabled=false;sheet.removeAttribute('aria-busy');}
    }
    head.append(title);button(head,'关闭',close);
    tools.append(search);const toggle=button(tools,'备份与冲突副本',async()=>{tabs=tabs==='chats'?'backups':'chats';toggle.textContent=tabs==='chats'?'备份与冲突副本':'返回聊天';search.value='';await refresh();});
    button(tools,'刷新',()=>refresh());button(tools,'导入',()=>upload.click());button(tools,'新建聊天',()=>{close();openNew?.();});
    const legacyButton=button(tools,'旧版兼容入口',()=>{close();legacy?.();});if(!legacy)legacyButton.hidden=true;
    async function drawActions(){
        actions.replaceChildren();if(!selected)return;const row=selected,mode=tabs;
        const act=(label,fn)=>button(actions,label,()=>guarded(async()=>{
            if(selected!==row||tabs!==mode)throw Error('选项已改变，请重新选择。');await fn();
        }));
        if(tabs==='backups'){
            act('下载副本',async()=>saveBlob(await port.backupBytes(row),row.label||row.file_name));
            act('恢复为新会话',async()=>{if(!await pick('保留原备份，并在当前角色或群组新增一个独立会话？','另存为新会话'))return;
                const file=new File([await port.backupBytes(row)],'restore.jsonl');const names=await port.importFile(file,crypto.randomUUID());
                tabs='chats';toggle.textContent='备份与冲突副本';search.value='';await refresh('已恢复为 '+names.join('、'));});
            if(!row.frostArchived)act('删除此备份',async()=>{if(await pick('只删除所选备份，不改聊天正文。','删除备份')){await port.removeBackup(row);await refresh('备份已删除。');}});
        }else{
            act('打开聊天',async()=>{if(await port.open(row,pick))close();});
            act('改名',async()=>{const name=await pick('为这条会话输入新名称。','保存新名称',row.file_name);if(!name||name===row.file_name)return;
                if(port.origin().id===row.file_name && !await port.protectTransition(pick))return;
                await port.rename(row,name);await refresh('已改名为 '+name);});
            for(const format of ['jsonl','txt'])act(format==='jsonl'?'导出 JSONL':'导出文本',async()=>saveBlob(await port.download(row,format),row.file_name+'.'+format));
            act('删除',async()=>{if(!await pick('从聊天记录中移除「'+row.file_name+'」？会先保留可恢复副本。','移除会话'))return;
                if(port.origin().id===row.file_name && !await port.protectTransition(pick))return;
                await port.remove(row);await refresh('已移除，会话副本保留在备份中。');});
        }
    }
    async function showPage(row,end){
        const token=++previewSeq;pager.hidden=true;pager.replaceChildren();preview.textContent='读取预览…';
        try{
            const part=await port.preview(row,end);
            if(!open||selected!==row||token!==previewSeq||!port.current())return;
            preview.textContent=part.rows.map(r=>r.number+'. '+(r.name||'')+'：'+r.mes+(r.shortened?'…':'')).join('\n')||'没有消息正文。';
            preview.scrollTop=0;pager.hidden=false;
            const before=button(pager,'上一页',()=>showPage(row,part.start));before.disabled=part.start<=0;
            pager.append(node('span',part.total?'第 '+(part.start+1)+'–'+part.end+' 条，共 '+part.total+' 条':'共 0 条'));
            const after=button(pager,'下一页',()=>showPage(row,Math.min(part.total,part.end+24)));after.disabled=part.end>=part.total;
            // Accessible focus after explicit page navigation; initial selection stays on the list.
            if(end!==undefined)preview.focus({preventScroll:true});
        }catch(e){if(open&&selected===row&&token===previewSeq){preview.textContent=e.message;selected=null;actions.replaceChildren();}}
    }
    const renderRows=(entries)=>{
        list.replaceChildren();for(const row of entries){
            const isBackup=tabs==='backups', label=row.label||row.file_name;
            const caption=isBackup?(row.frostArchived?'已移除 · ':row.file_name.startsWith('conflict-')?'冲突副本 · ':'备份 · '):'';
            const mark=node('button',caption+label,'cw-button h-row');mark.type='button';mark.title=label;mark.setAttribute('aria-pressed','false');
            mark.dataset.historyId=row.file_name;list.append(mark);mark.onclick=async()=>{
                if(lock||!open)return;focusRow?.setAttribute('aria-pressed','false');focusRow=mark;mark.setAttribute('aria-pressed','true');
                selected=row;const p=++previewSeq;preview.textContent='读取预览…';await drawActions();
                pager.hidden=true;pager.replaceChildren();if(!isBackup&&port.preview){await showPage(row);return;}
                try{
                    const data=isBackup?(await (await port.backupBytes(row)).text()).replace(/^\uFEFF/,'').split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x)):await port.load(row);
                    if(p===previewSeq&&open)preview.textContent=data.filter(x=>x&&typeof x.mes==='string').slice(-6).map(x=>(x.name||'')+'：'+x.mes.slice(0,500)).join('\n')||'没有消息正文。';
                }catch(e){if(p===previewSeq&&open){preview.textContent=e.message;selected=null;actions.replaceChildren();}}
            };
        }
    };
    function clearResults(){
        // A click in the debounce window must not select an old row which the
        // upcoming result set then silently deselects (real WebView regression).
        ++previewSeq;selected=focusRow=null;pager.hidden=true;pager.replaceChildren();list.replaceChildren();actions.replaceChildren();preview.textContent='';
        list.setAttribute('aria-busy','true');
    }
    async function refresh(message=''){
        clearTimeout(timer);const n=++seq;clearResults();
        const query=search.value.trim(),here=tabs;status.textContent='正在读取…';
        let entries;try{entries=here==='chats'?await port.list(query):await port.backups();}finally{if(n===seq)list.removeAttribute('aria-busy');}
        if(n!==seq||!open||tabs!==here)return;
        if(here==='backups'&&query)entries=entries.filter(r=>String(r.label||r.file_name).toLowerCase().includes(query.toLowerCase()));
        entries.sort((a,b)=>new Date(b.last_mes).getTime()-new Date(a.last_mes).getTime());
        renderRows(entries);status.textContent=(message?message+' ':'')+(entries.length?'共 '+entries.length+' 项。选择一项预览。':'没有匹配的记录。');
    }
    search.oninput=()=>{clearTimeout(timer);++seq;clearResults();status.textContent='正在搜索…';timer=setTimeout(()=>refresh().catch(e=>{if(open)status.textContent=e.message;}),150);};
    upload.onchange=async()=>{const file=upload.files[0];upload.value='';if(!file)return;try{
        await guarded(async()=>{const names=await port.importFile(file,crypto.randomUUID());tabs='chats';toggle.textContent='备份与冲突副本';search.value='';await refresh('已导入 '+names.join('、'));});
    }catch(e){status.textContent=e.message;}};
    sheet.append(head,tools,status,list,preview,pager,actions,choice,upload);dialog.append(style,sheet);document.body.append(dialog);
    dialog.onclose=()=>{open=false;++seq;++previewSeq;clearTimeout(timer);pending?.(null);dismiss();dialog.remove();if(opener?.isConnected)opener.focus({preventScroll:true});};
    dialog.oncancel=e=>{if(e.isComposing)return;if(pending){e.preventDefault();pending(null);}};
    dialog.onkeydown=e=>e.stopPropagation();
    dismiss=port.subscribe(()=>{if(!port.current())close();});
    dialog.showModal();search.focus();try{await refresh();}catch(e){status.textContent=e.message;}
}
