const markup='<style>'+
'#WorldInfo>#cw-worldbook-panel,#WorldInfo>#cw-world-compat{grid-column:1/-1;min-width:0;width:100%;max-width:100%;box-sizing:border-box;}'+
'#cw-worldbook-panel{min-width:0;max-width:100%;display:grid;gap:12px;text-align:start;width:100%;}'+
'#cw-worldbook-panel *{box-sizing:border-box;}#cw-worldbook-panel [hidden]{display:none!important;}'+
'#cw-worldbook-panel p,#cw-worldbook-panel h3{margin:0;overflow-wrap:anywhere;}'+
'#cw-worldbook-panel label,#cw-worldbook-panel form{display:grid;gap:6px;min-width:0;}'+
'#cw-worldbook-panel :is(select,input,textarea){min-height:44px;min-width:0;width:100%;margin:0;font:inherit;padding:8px 10px;color:inherit;}'+
'#cw-worldbook-panel textarea{min-height:90px;resize:vertical;line-height:1.5;}'+
'#cw-worldbook-panel textarea[name=content]{min-height:140px;}'+
'#cw-worldbook-panel .cw-world-actions{display:flex;flex-wrap:wrap;gap:8px;}'+
'#cw-worldbook-panel button,#cw-world-compat>summary{min-height:44px!important;white-space:normal;overflow-wrap:anywhere;}'+
'#cw-worldbook-panel .cw-world-check{display:flex;align-items:center;gap:7px;min-height:44px;}'+
'#cw-worldbook-panel input[type=checkbox]{width:18px;min-height:18px;flex:none;}'+
'#cw-worldbook-panel :focus-visible{outline:2px solid currentColor;outline-offset:2px;}'+
'#cw-worldbook-panel [data-error]{font-weight:600;}'+
'</style>'+
'<h3>世界书</h3><p>查看当前角色、聊天、我的设定和全局实际绑定的世界书；只在明确保存时更新选中的原条目。</p>'+
'<p data-status role="status" aria-live="polite" aria-atomic="true">等待读取…</p>'+
'<div class="cw-world-actions"><button type="button" class="cw-button" data-refresh>重新读取</button><button type="button" class="cw-button" data-create disabled>新建条目</button></div>'+
'<label data-books hidden>世界书<select data-book></select></label><p data-bindings></p>'+
'<label data-search-box hidden>搜索条目<input type="search" data-search placeholder="搜索标题、关键词、正文"></label>'+
'<label data-entry-box hidden>条目<select data-entry></select></label><p data-count></p>'+
'<form novalidate hidden><label>条目标题<input name="comment" type="text" maxlength="4096"></label>'+
'<label>正文<textarea name="content" rows="6" maxlength="500000"></textarea></label>'+
'<label>主要关键词<textarea name="key" rows="3"></textarea></label><small data-key-note></small>'+
'<label>次要关键词<textarea name="keysecondary" rows="3"></textarea></label>'+
'<label class="cw-world-check"><input type="checkbox" name="enabled">启用条目</label>'+
'<p data-advanced></p><p data-form-note></p>'+
'<div class="cw-world-actions" data-edit-actions hidden><button type="submit" class="cw-button cw-primary" data-save disabled>保存条目</button><button type="button" class="cw-button" data-cancel>取消编辑</button></div></form>'+
'<div class="cw-world-actions"><button type="button" class="cw-button" data-edit hidden>编辑条目</button></div>';
const fields=['comment','content','key','keysecondary','disable'];
const defaultValues={comment:'',content:'',key:[],keysecondary:[],disable:true};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function mountWorldbookPanel(host,{api,compatibility}){
    if(!host||host.dataset.worldMounted)return;
    host.dataset.worldMounted='1';host.id='cw-worldbook-panel';host.innerHTML=markup;
    const q=s=>host.querySelector(s),book=q('[data-book]'),entry=q('[data-entry]'),search=q('[data-search]'),form=q('form');
    const status=q('[data-status]'),create=q('[data-create]'),edit=q('[data-edit]'),save=q('[data-save]'),cancel=q('[data-cancel]'),refresh=q('[data-refresh]');
    const control=k=>form.elements.namedItem(k);
    let scope=null,books=[],selectedBook=null,documentData=null,selectedId=null,draft=null,busy=false,loading=false,sequence=0,stale=false,composing=false,keyModes={};
    const say=(text,error=false)=>{status.textContent=text;status.toggleAttribute('data-error',error);};
    const row=()=>documentData?.entries.find(e=>e.id===selectedId);
    const currentScope=()=>api.scope();
    const openScope=()=>scope?.key===currentScope().key;
    function clear(){
        books=[];selectedBook=null;documentData=null;selectedId=null;book.replaceChildren();entry.replaceChildren();search.value='';form.hidden=true;
        q('[data-bindings]').textContent=q('[data-count]').textContent=q('[data-advanced]').textContent='';
        fill(defaultValues);q('[data-books]').hidden=true;q('[data-entry-box]').hidden=true;q('[data-search-box]').hidden=true;
    }
    function checkScope(){
        if(!scope||openScope())return false;
        sequence++;loading=false;stale=true;
        if(scope.account!==currentScope().account){
            draft=null;scope=null;clear();say('登录账号已改变。旧账号的世界书和草稿已清除，请重新读取。',true);
        }else if(draft){say('当前角色或聊天已切换；旧草稿不可提交。请复制或取消旧草稿后重新读取。',true);}
        else{scope=null;clear();say('角色或聊天已切换，请重新读取现在的世界书。');}
        sync();return true;
    }
    function sync(){
        const can=!!documentData&&!stale&&!loading&&!busy&&openScope(),editing=!!draft;
        refresh.disabled=busy||loading||editing;book.disabled=busy||loading||editing;entry.disabled=busy||loading||editing;search.disabled=busy||loading||editing;
        create.disabled=!can||editing||documentData?.nextId==null;edit.hidden=editing||!row();edit.disabled=!can||!row()?.editable;
        save.disabled=!editing||busy||stale||!openScope();cancel.disabled=busy;
        q('[data-edit-actions]').hidden=!editing;
        for(const node of form.querySelectorAll('input,textarea')){
            if(node.type==='checkbox')node.disabled=busy||!editing;
            else {node.disabled=busy;node.readOnly=!editing;}
        }
    }
    function setKey(k,values){
        const json=values.some(v=>v===''||v.includes('\n')||v.includes('\r'));
        keyModes[k]=json?'json':'lines';control(k).value=json?JSON.stringify(values,null,2):values.join('\n');
    }
    function fill(values){
        control('comment').value=values.comment??'';control('content').value=values.content??'';
        setKey('key',values.key??[]);setKey('keysecondary',values.keysecondary??[]);control('enabled').checked=!values.disable;
        const modes=['key','keysecondary'].filter(k=>keyModes[k]==='json');
        q('[data-key-note]').textContent=modes.length?'含旧多行或空关键词的字段使用 JSON 字符串数组；其余每行一个关键词。':'每行一个关键词，保留逗号、正则及空格原文。';
    }
    function getKey(k){
        const text=control(k).value;
        if(keyModes[k]==='lines')return text.split(/\r?\n/).filter(x=>x!=='');
        let value;try{value=JSON.parse(text);}catch{throw Error('旧多行关键词须为有效的 JSON 字符串数组。');}
        if(!Array.isArray(value)||value.some(x=>typeof x!=='string'))throw Error('关键词必须是字符串数组。');return value;
    }
    function showRow(){
        const item=draft?.action==='create'?null:row();form.hidden=!item&&!draft;
        if(!draft&&item)fill(item.values);
        const advanced=item?.advanced;
        q('[data-advanced]').textContent=advanced?'原高级字段（不修改）：'+(advanced.constant?'常驻；':'')+(advanced.vectorized?'向量；':'')+'顺序 '+(advanced.order??'未显示')+'；组权重 '+(advanced.groupWeight??'未显示')+'。':'';
        q('[data-form-note]').textContent=draft?'只有保存才更新原世界书。高级激活规则、预算、位置和其他未知字段保持。':item?.editable?'已保存的资料。点击编辑后才可修改。':item?'该旧条目含未知结构或重复 ID，仅显示可读字段。':'';
        sync();
    }
    function renderEntries(preferred=selectedId){
        const needle=search.value.toLocaleLowerCase().trim();
        const entries=documentData?.entries??[];
        const matches=entries.filter(e=>[e.id,e.values.comment,e.values.content,...(e.values.key??[]),...(e.values.keysecondary??[])].some(v=>String(v??'').toLocaleLowerCase().includes(needle)));
        entry.replaceChildren();
        for(const e of matches){const opt=document.createElement('option');opt.value=e.id;opt.textContent='#'+e.id+' '+(e.values.comment||e.values.key?.[0]||'未命名')+(e.values.disable?'（禁用）':'')+(!e.editable?'（只读）':'');entry.append(opt);}
        selectedId=matches.some(x=>x.id===preferred)?preferred:matches[0]?.id??null;if(selectedId!==null)entry.value=selectedId;
        q('[data-entry-box]').hidden=!matches.length;q('[data-search-box]').hidden=!documentData;
        q('[data-count]').textContent=documentData?'共 '+entries.length+' 项，匹配 '+matches.length+' 项。':'';
        showRow();
    }
    function setBindings(){
        const item=books.find(b=>b.name===selectedBook);
        q('[data-bindings]').textContent=item?(item.kinds.length?'已绑定：'+item.kinds.join('、'):'本账号库（当前未绑定）')+(!item.available?'；原文件不存在，未自动创建。':''):'';
    }
    async function openBook(name,preferred){
        if(draft||busy||!scope||!openScope())return;
        const candidate=books.find(b=>b.name===name);selectedBook=name;book.value=name;documentData=null;selectedId=null;search.value='';renderEntries();setBindings();
        if(!candidate?.available){say('原绑定世界书缺少文件。没有创建替代记录。',true);return;}
        const captured=scope, token=++sequence;loading=true;sync();say('正在读取原世界书…');
        try{
            const data=await api.read(captured,name);
            if(token!==sequence||!openScope()||selectedBook!==name){checkScope();return;}
            documentData=data;stale=false;renderEntries(preferred);say('已读取保存的条目。');
        }catch(error){if(token===sequence){stale=true;say(error.message||'世界书读取失败。',true);}}
        finally{if(token===sequence){loading=false;sync();}}
    }
    async function read(){
        if(draft||busy||loading)return;
        const oldScope=scope,oldBook=selectedBook,oldId=selectedId;
        scope=currentScope();const captured=scope,token=++sequence;loading=true;stale=false;clear();sync();say('正在读取当前范围绑定和账号世界书…');
        try{
            const result=await api.list(captured);
            if(token!==sequence||!openScope()){checkScope();return;}
            books=result;book.replaceChildren();
            for(const item of books){const o=document.createElement('option');o.value=item.name;o.textContent=item.name+(item.kinds.length?' · '+item.kinds.join('／'):' · 未绑定')+(!item.available?'（缺失）':'');book.append(o);}
            q('[data-books]').hidden=!books.length;
            if(!books.length){say('当前账号暂无世界书。可在兼容管理创建或导入一个库。');return;}
            loading=false;
            const next=oldScope?.key===scope.key&&books.some(x=>x.name===oldBook)?oldBook:books.find(x=>x.kinds.length&&x.available)?.name??books.find(x=>x.kinds.length)?.name??books.find(x=>x.available)?.name??books[0].name;
            await openBook(next,next===oldBook?oldId:null);
        }catch(error){if(token===sequence){stale=true;say(error.message||'世界书列表读取失败。',true);}}
        finally{if(token===sequence){loading=false;sync();}}
    }
    function start(action){
        if(checkScope()||draft||busy||stale||!documentData)return;
        const item=action==='edit'?row():null;if(action==='edit'&&!item?.editable)return;if(action==='create'&&documentData.nextId===null)return;
        draft={action,id:item?Number(item.id):documentData.nextId,base:documentData,scope,book:selectedBook,item,attempted:false,changed:new Set()};
        compatibility.open=false;fill(item?.values??defaultValues);showRow();say('正在编辑草稿，取消不会提交。');control('comment').focus();
    }
    function discard(){
        if(!draft||busy)return;const attempted=draft.attempted;draft=null;
        if(stale){scope=null;clear();sync();say(attempted?'草稿已取消。此前回执不明，请重新读取核对旧世界书。':'旧草稿已取消；请重新读取当前范围。',attempted);return;}
        showRow();say(attempted?'已放弃草稿；之前的未确认请求请重新读取核对。':'已取消，未写入。',attempted);
    }
    function gather(){
        const values={comment:control('comment').value,content:control('content').value,key:getKey('key'),keysecondary:getKey('keysecondary'),disable:!control('enabled').checked};
        return Object.fromEntries(fields.filter(k=>draft.action==='create'||(draft.changed.has(k)&&!same(values[k],draft.item.values[k]))).map(k=>[k,values[k]]));
    }
    form.addEventListener('input',event=>{
        if(!draft||!event.target.name)return;
        draft.changed.add(event.target.name==='enabled'?'disable':event.target.name);
    });
    form.addEventListener('compositionstart',()=>{composing=true;});form.addEventListener('compositionend',()=>{composing=false;});
    form.addEventListener('submit',async event=>{
        event.preventDefault();if(busy||!draft||composing||checkScope()||stale)return;
        const pending=draft;let patch;
        try{patch=gather();if(!Object.keys(patch).length){discard();say('没有变更，无需保存。');return;}}
        catch(error){say(error.message,true);return;}
        busy=true;pending.attempted=true;sync();say('正在保存，等待原文件确认…');
        try{
            const result=await api.save(pending.scope,pending.book,{action:pending.action,id:pending.id,revision:pending.base.revision,patch});
            if(draft!==pending||!openScope()){checkScope();return;}
            if(result.state!=='saved'||result.savedId!==String(pending.id))throw Error('未收到可靠保存确认。');
            draft=null;documentData=result;search.value='';renderEntries(result.savedId);say('已保存原世界书。关闭重开仍会读取已保存条目。');
        }catch(error){
            if(draft===pending)say((error.message||'没有收到保存确认。')+' 草稿仍在。',true);
        }finally{busy=false;sync();}
    });
    refresh.addEventListener('click',read);book.addEventListener('change',()=>openBook(book.value));search.addEventListener('input',()=>renderEntries());
    entry.addEventListener('change',()=>{if(!draft&&!checkScope()){selectedId=entry.value;showRow();}});
    create.addEventListener('click',()=>start('create'));edit.addEventListener('click',()=>start('edit'));cancel.addEventListener('click',discard);
    compatibility.addEventListener('toggle',()=>{
        if(compatibility.open&&draft){compatibility.open=false;say('先保存或取消草稿，再进入兼容管理。',true);}
        else if(!compatibility.open&&!draft&&!busy&&scope&&openScope())read();
    });
    const check=()=>{const accountChanged=scope&&scope.account!==currentScope().account;if(checkScope()&&!accountChanged&&!draft&&!busy&&host.getClientRects().length)read();};
    api.subscribe?.(check);document.addEventListener('visibilitychange',check);host.addEventListener('focusin',check);
    const observer=new IntersectionObserver(items=>{if(items.some(item=>item.isIntersecting)){if(!draft&&!busy&&!compatibility.open)read();else checkScope();}});
    observer.observe(host);
    window.addEventListener('beforeunload',event=>{if(draft&&(draft.changed.size||draft.attempted)){event.preventDefault();event.returnValue='';}});
    sync();return {refresh:read};
}
