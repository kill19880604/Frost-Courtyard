// The view consumes this port; all current ST routes and transition hooks are
// confined to this adapter. No native modal or selection-behaviour is emulated.
export async function makeHistoryPort() {
    const [st,{getContext},groups]=await Promise.all([import('/script.js'),import('/scripts/extensions.js'),import('/scripts/group-chats.js')]);
    const origin=()=>{
        const c=getContext(),g=c.groupId?c.groups.find(x=>String(x.id)===String(c.groupId)):null,avatar=c.characters[c.characterId]?.avatar;
        return {group:g?.id??null,avatar:g?null:avatar,characterId:c.characterId,id:c.getCurrentChatId(),label:g?.name||c.characters[c.characterId]?.name||''};
    };
    const {pendingOperation}=await import('/scripts/frost-revisions.js');
    const scope=origin(), equal=(a,b)=>a.group===b.group&&a.avatar===b.avatar;
    if((!scope.group&&!scope.avatar)||!scope.id)throw Error('请先打开一个角色或群组。');
    const current=()=>equal(origin(),scope);
    const guard=()=>{if(!current())throw Error('角色或群组已切换，请重新打开历史记录。');};
    const req=async(url,body)=>{
        guard();
        const res=await fetch(url,{method:'POST',cache:'no-store',headers:st.getRequestHeaders(),body:JSON.stringify(body)});
        if(!res.ok){const msg=await res.json().catch(()=>({}));throw Error(msg.error || ('请求未完成（'+res.status+'），请刷新列表核对。'));}
        guard();return res;
    };
    const owner={avatar_url:scope.avatar,group_id:scope.group};
    const list=async query=>(await req('/api/chats/search',{...owner,query})).json();
    const load=async row=>{
        const res=scope.group?await req('/api/chats/group/get',{id:row.file_name}):await req('/api/chats/get',{...owner,file_name:row.file_name});
        if(row.revision && res.headers.get('X-Frost-Revision')!==row.revision)throw Error('列表已过期，请刷新后重选此条。');
        const rows=await res.json();if(!Array.isArray(rows))throw Error('记录无法读取，原文件未改变。');return rows;
    };
    const preview=async(row,end)=>{const r=await req('/api/chats/window',{...owner,file_name:row.file_name,revision:row.revision,end,limit:24});
        const page=await r.json();guard();if(!Array.isArray(page.rows)||page.revision!==row.revision||r.headers.get('X-Frost-Revision')!==row.revision)throw Error('记录已更新，请刷新。');return page;};
    const stable=o=>Array.isArray(o)?o.map(stable):o&&typeof o==='object'?Object.fromEntries(Object.keys(o).sort().map(k=>[k,stable(o[k])])):o;
    const eq=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
    async function protectTransition(choose){
        guard();const c=getContext();
        if(st.isChatSaving||st.isGenerating()||document.querySelector('#chat .edit_textarea'))throw Error('请先完成当前编辑或生成。');
        const id=origin().id,rows=await load({file_name:id});guard();
        if(origin().id!==id)throw Error('当前会话已切换。');
        // Never trigger a save just to view/search/preview history. An explicit
        // navigation with pending edits either confirms their durable save or stops.
        if(!((!rows.length&&!c.chat.length)||(rows[0] && eq(rows[0].chat_metadata,c.chatMetadata) && eq(rows.slice(1),c.chat)))){
            if(!await choose('当前会话存在尚未确认的编辑。保存后再继续？','保存并继续'))return false;
            guard();if(origin().id!==id || !await c.saveChat())throw Error('尚未得到保存回执，仍保留当前会话。');
        }
        guard();return true;
    }
    const open=async(row,choose)=>{
        const c=getContext();await load(row);if(origin().id===row.file_name)return true;
        if(!await protectTransition(choose))return false;
        if(scope.group)await groups.openGroupChat(scope.group,row.file_name);
        else await c.openCharacterChat(row.file_name);return true;
    };
    const rename=async(row,name)=>{
        guard();const ok=await st.renameGroupOrCharacterChat({groupId:scope.group,characterId:scope.characterId,oldFileName:row.file_name,newFileName:name,revision:row.revision,loader:false,quiet:true});
        if(!ok)throw Error('未取得改名回执，刷新后核对。');
    };
    const remove=async row=>{
        guard();
        if(scope.group)await groups.deleteGroupChat(scope.group,row.file_name,{revision:row.revision});
        else await st.deleteCharacterChatByName(String(scope.characterId),row.file_name,row.revision);
    };
    const download=async(row,format)=>{
        const r=await req('/api/chats/export',{...owner,is_group:Boolean(scope.group),file:row.file_name+'.jsonl',revision:row.revision,format:format==='jsonl'?'bytes':'txt'});
        return format==='jsonl'?r.blob():new Blob([(await r.json()).result],{type:'text/plain;charset=utf-8'});
    };
    const importFile=async(file,operationId)=>{
        guard();const ext=file.name.split('.').at(-1)?.toLowerCase();
        if(ext!=='jsonl' && (scope.group||ext!=='json'))throw Error(scope.group?'群聊支持 JSONL。':'请选择 JSONL 或兼容 JSON 聊天记录。');
        const bytes=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()))).map(b=>b.toString(16).padStart(2,'0')).join('');
        const request=pendingOperation(['import',scope.group,scope.avatar,bytes]);
        const form=new FormData();form.set('avatar',file);form.set('file_type',ext);form.set('operationId',request.id);
        form.set('avatar_url',scope.avatar||'');form.set('character_name',scope.label);form.set('user_name',getContext().name1||'User');
        const names=scope.group?await groups.importGroupChat(form,{refresh:false}):await st.importCharacterChat(form,{refresh:false});
        if(!names?.length)throw Error('导入没有得到确认；原聊天未覆盖。');
        request.ack();return names.map(s=>s.replace(/\.jsonl$/i,''));
    };
    const backups=async()=>(await req('/api/backups/chat/get',{})).json();
    const backupBytes=async r=>(await req('/api/backups/chat/download',{name:r.file_name,revision:r.revision})).blob();
    const removeBackup=async r=>{if(r.frostArchived)throw Error('这是删除恢复档，不能在这里清除。');await req('/api/backups/chat/delete',{name:r.file_name,revision:r.revision});};
    const subscribe=fn=>{const c=getContext();c.eventSource.on(c.eventTypes.CHAT_CHANGED,fn);return ()=>c.eventSource.removeListener(c.eventTypes.CHAT_CHANGED,fn);};
    return {scope,current,origin,list,load,preview,open,rename,remove,download,importFile,backups,backupBytes,removeBackup,subscribe,protectTransition};
}
