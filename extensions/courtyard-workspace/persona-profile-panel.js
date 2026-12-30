// Frost-owned daily presenter; legacy ST controls remain in a separately labelled compatibility fold.
const markup = '<style>'+
'#persona-management-block:has(> #cw-persona-profile){display:grid!important;grid-template-columns:minmax(0,1fr);gap:14px;min-width:0;width:100%;align-items:start;}'+
'#cw-persona-compat-tabs{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;min-width:0;}'+
'#cw-persona-profile {display:grid;gap:12px;min-width:0;max-width:100%;width:100%;box-sizing:border-box;text-align:start;}'+
'#cw-persona-profile *,#cw-persona-compat *{box-sizing:border-box;}'+
'#cw-persona-profile [hidden]{display:none!important;}'+
'#cw-persona-profile h3,#cw-persona-profile p{margin:0;overflow-wrap:anywhere;}'+
'#cw-persona-profile form{display:grid;gap:10px;min-width:0;}'+
'#cw-persona-profile .cw-persona-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;min-width:0;}'+
'#cw-persona-profile .cw-persona-avatar{width:56px;height:56px;object-fit:cover;border-radius:12px;flex:none;}'+
'#cw-persona-profile .cw-persona-identity{display:grid;min-width:0;overflow-wrap:anywhere;gap:4px;flex:1;}'+
'#cw-persona-profile label{display:grid;gap:5px;min-width:0;}'+
'#cw-persona-profile :is(input,textarea,select){min-height:44px;width:100%;min-width:0;margin:0;font:inherit;padding:8px 10px;color:inherit;}'+
'#cw-persona-profile textarea{min-height:112px;resize:vertical;line-height:1.55;}'+
'#cw-persona-profile input[readonly]{opacity:.85;}'+
'#cw-persona-profile .cw-persona-depth{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(145px,100%),1fr));gap:10px;}'+
'#cw-persona-profile button{min-height:44px!important;max-width:100%;white-space:normal;overflow-wrap:anywhere;}'+
'#cw-persona-profile button:focus-visible,#cw-persona-profile :is(input,select,textarea):focus-visible{outline:2px solid currentColor;outline-offset:2px;}'+
'#cw-persona-profile [data-error]{font-weight:600;}'+
'#cw-persona-profile .cw-persona-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-start;}'+
'#cw-persona-compat>summary{min-height:44px;cursor:pointer;align-content:center;overflow-wrap:anywhere;}'+
'</style>'+
'<h3>我的设定</h3><p>查看并编辑自己的称呼资料及提示词插入位置。只有点击保存才写入当前酒馆账号。</p>'+
'<p data-status role="status" aria-live="polite" aria-atomic="true">正在读取…</p>'+
'<div class="cw-persona-actions"><button type="button" class="cw-button" data-refresh>重新读取</button><button type="button" class="cw-button" data-create disabled>新建人设</button></div>'+
'<label data-picker hidden>人设<select data-persona-picker></select></label>'+
'<section data-record hidden><div class="cw-persona-row"><img class="cw-persona-avatar" alt="当前人设头像" hidden><div class="cw-persona-identity"><strong data-summary></strong><span data-role></span></div></div>'+
'<p data-links></p></section>'+
'<form novalidate hidden><label>称呼<input name="name" type="text" maxlength="128" autocomplete="off" required></label>'+
'<label>显示标题（可选）<input name="title" type="text" maxlength="512" autocomplete="off"></label>'+
'<label>人设描述<textarea name="description" rows="5" maxlength="100000"></textarea></label>'+
'<label>提示词插入位置<select name="position"><option value="0">故事字符串 / 提示词管理器</option><option value="2">作者注释开头</option><option value="3">作者注释结尾</option><option value="4">聊天指定深度</option><option value="9">不插入</option></select></label>'+
'<div class="cw-persona-depth" data-depth><label>深度<input name="depth" type="number" min="0" max="9999" step="1"></label><label>消息角色<select name="role"><option value="0">系统</option><option value="1">用户</option><option value="2">助手</option></select></label></div>'+
'<p data-form-note></p><div class="cw-persona-actions"><button type="submit" class="cw-button cw-primary" data-save disabled>保存设定</button><button type="button" class="cw-button" data-cancel>取消编辑</button></div></form>'+
'<div class="cw-persona-actions"><button type="button" class="cw-button" data-edit hidden>编辑设定</button></div>';

const defaults={description:'',title:'',position:0,depth:2,role:0};
const own=(obj,key)=>Object.hasOwn(obj,key);
const names=['title','description','position','depth','role'];
const ints=new Set(['position','depth','role']);
const supported={position:[0,2,3,4,9],role:[0,1,2]};
const valid = (key,value) => key==='description' ? typeof value==='string' :
    key==='title' ? typeof value==='string' :
    own(supported,key) ? supported[key].includes(value) : Number.isInteger(value)&&value>=0&&value<=9999;

export function mountPersonaPanel(host,{api,compatibility}) {
    if (!host || host.dataset.personaMounted) return;
    host.dataset.personaMounted='1'; host.id='cw-persona-profile'; host.innerHTML=markup;
    const q=s=>host.querySelector(s), picker=q('[data-persona-picker]'), form=q('form');
    const formControl=key=>form.elements.namedItem(key);
    const create=q('[data-create]'), save=q('[data-save]'), edit=q('[data-edit]'), cancel=q('[data-cancel]'), refresh=q('[data-refresh]');
    const status=q('[data-status]'), record=q('[data-record]'), image=record.querySelector('img');
    let snapshot=null, selected=null, draft=null, busy=false, readVersion=0, loading=false, composing=false, mustReload=false;
    const say=(message,error=false)=>{status.textContent=message;status.toggleAttribute('data-error',error);};
    const current=()=>snapshot?.items.find(item=>item.id===selected);
    const accountOK=()=>snapshot?.account===api.account();
    function hideForAccount() {
        if (snapshot && !accountOK()) {
            snapshot=null; selected=null; draft=null; readVersion++; loading=false;
            record.hidden=true; q('[data-picker]').hidden=true; form.hidden=true; picker.replaceChildren(); image.removeAttribute('src');
            q('[data-summary]').textContent=q('[data-role]').textContent=q('[data-links]').textContent='';populate(defaults,'');
            sync(); say('登录账号已经改变。旧账号资料不会显示或写入另一个账号。请重新读取。',true);
            return true;
        }
        return false;
    }
    function sync() {
        const can=Boolean(snapshot&&accountOK()&&!mustReload&&api.canEdit(snapshot));
        const isDraft=!!draft;
        refresh.disabled=busy||loading||isDraft;
        create.disabled=busy||loading||isDraft||!can;
        picker.disabled=busy||loading||isDraft;
        edit.hidden=isDraft||!current(); edit.disabled=!can||busy||loading||!current()?.avatarAvailable;
        save.disabled=busy||!isDraft||!can;
        cancel.disabled=busy;
        save.textContent=draft?.attempted?'重试保存':'保存设定';
        for (const input of form.querySelectorAll('input,textarea,select')) input.disabled=busy||(!isDraft&&input.tagName==='SELECT');
        if (isDraft) formControl('name').readOnly=draft.action!=='create';
    }
    function showRecord() {
        const item=current(); const isDraft=!!draft;
        record.hidden=!item||(isDraft&&draft.action==='create');
        if (!item) {image.hidden=true;image.removeAttribute('src');}
        if (item) {
            q('[data-summary]').textContent=item.name||'未命名';
            q('[data-role]').textContent=[item.id===snapshot.activeId?'当前聊天使用':'非当前人设',item.id===snapshot.defaultId?'默认人设':''].filter(Boolean).join(' · ');
            q('[data-links]').textContent='世界书：'+(item.lorebook||'未绑定或旧格式')+'；现有关联：'+(item.connectionCount??'旧格式或未设')+'。'+(item.avatarAvailable?'原头像及关联保持不变。':'原头像文件不可用，请在兼容管理检查，暂不编辑。');
            image.hidden=!item.avatarAvailable;
            if(item.avatarAvailable) image.src='/User%20Avatars/'+encodeURIComponent(item.id);else image.removeAttribute('src');
        }
        if (!isDraft && item) populate(item.values,item.name);
        // Read-only view displays the saved description and fields, not only the name.
        form.hidden=!item&&!isDraft;
        const hiddenActions=!isDraft;
        form.querySelector('.cw-persona-actions').hidden=hiddenActions;
        for (const input of form.querySelectorAll('input,textarea,select')) {
            if (!isDraft) {input.disabled=input.tagName==='SELECT'; if(input.tagName!=='SELECT')input.readOnly=true;}
            else input.readOnly=(input.name==='name'&&draft.action!=='create');
        }
        q('[data-form-note]').textContent=isDraft ?
            (draft.action==='create'?'新建使用酒馆自带默认头像，不自动切换当前身份；保存后可在兼容管理中更换。':'原称呼和头像标识不变；如需改名、切换、关联或更换头像，请在兼容管理中操作。'):
            '已保存的资料。要修改，请先点击「编辑设定」。';
        sync();
        
    }
    function populate(values,name) {
        formControl('name').value=name??'';
        for(const key of names){
            const el=formControl(key);
            const previous=el.querySelector('option[data-legacy]');
            previous?.remove();
            let v=values[key];
            if(!valid(key,v)) {
                if(el.tagName==='SELECT'){
                    const option=document.createElement('option');option.value='@legacy';option.dataset.legacy='';option.textContent=key==='position'&&v===1?'旧版角色后（保持原值）':'未知旧值（保持原值）';el.append(option);el.value='@legacy';
                } else el.value=typeof v==='string'||typeof v==='number'?String(v):'';
            } else el.value=String(v);
        }
        q('[data-depth]').hidden=formControl('position').value!=='4';
    }
    function accept(s,preferred) {
        snapshot=s; if(!snapshot.items.some(x=>x.id===preferred)) preferred=s.activeId;
        if(!snapshot.items.some(x=>x.id===preferred)) preferred=s.items[0]?.id??null;
        selected=preferred;
        picker.replaceChildren();
        for(const item of s.items){const o=document.createElement('option');o.value=item.id;o.textContent=item.name+(item.id===s.activeId?'（当前）':'')+(item.id===s.defaultId?'（默认）':'');picker.append(o);}
        if(selected!==null)picker.value=selected;
        q('[data-picker]').hidden=!s.items.length;
        showRecord();
    }
    async function read() {
        if (busy||draft||loading) return;
        hideForAccount(); const account=api.account(), version=++readVersion;
        loading=true;sync();say('正在读取当前账号人设…');
        try {
            const s=await api.read(account);
            if (version!==readVersion || api.account()!==account) return;
            mustReload=!api.canEdit(s);
            accept(s,selected);
            say(mustReload?'本页资料版本已过期，请重新载入酒馆后编辑。':s.items.length?'资料已读取。':'还没有人设，点击「新建人设」。',mustReload);
        } catch(error) { if(version===readVersion){say(error.message||'无法读取人设，请重试。',true); mustReload=true;}}
        finally{if(version===readVersion){loading=false;sync();}}
    }
    function start(action) {
        if(hideForAccount()||!snapshot||draft||busy||mustReload||!api.canEdit(snapshot))return;
        if(action==='edit'&&!current()?.avatarAvailable)return;
        compatibility.open=false;
        const item=action==='edit'?current():null;
        draft={action,item,account:snapshot.account,revision:snapshot.revision,requestId:crypto.randomUUID(),attempted:false,everAttempted:false,changed:new Set()};
        populate(item?.values??defaults,item?.name??'');
        showRecord();
        say('正在编辑。取消不会写入任何文件。');
        (action==='create'?formControl('name'):formControl('description')).focus();
    }
    function discard() {
        if(busy||!draft)return;
        const uncertain=draft.everAttempted;draft=null;showRecord();
        say(uncertain?'已取消草稿；上次请求未确认，请重新读取以确认是否已写入。':'已取消，本次草稿未写入。',uncertain);
        if(mustReload) say('本页资料版本已过期，请重新载入酒馆。',true);
        else edit.hidden?create.focus():edit.focus();
    }
    function patchFromDraft() {
        const patch={};
        for(const key of names) {
            if(draft.action!=='create'&&!draft.changed.has(key))continue;
            if((key==='depth'||key==='role')&&formControl('position').value!=='4')continue;
            const text=formControl(key).value;
            if(text==='@legacy') continue;
            const value=ints.has(key)?(text===''?NaN:Number(text)):text;
            if(!valid(key,value))throw Error('请填写有效的插入深度和消息角色。');
            if(draft.action==='create'||value!==draft.item.values[key])patch[key]=value;
        }
        return patch;
    }
    form.addEventListener('input',event=>{
        if(!draft||!event.target.name)return;
        draft.changed.add(event.target.name);
        if(draft.attempted){draft.requestId=crypto.randomUUID();draft.attempted=false;sync();}
        if(event.target.name==='position')q('[data-depth]').hidden=event.target.value!=='4';
    });
    form.addEventListener('compositionstart',()=>{composing=true;});
    form.addEventListener('compositionend',()=>{composing=false;});
    form.addEventListener('submit',async event=>{
        event.preventDefault();
        if(busy||!draft||composing||hideForAccount()||mustReload)return;
        const pending=draft;
        let patch,name;
        try {
            patch=patchFromDraft();
            name=formControl('name').value.trim();
            if(pending.action==='create'&&(!name||[...name].length>128||/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)))throw Error('称呼须为 1 至 128 个字符的单行文字。');
            if(pending.action==='edit'&&!Object.keys(patch).length){discard();say('没有变更，无需保存。');return;}
        }catch(error){say(error.message,true);return;}
        busy=true;pending.attempted=true;pending.everAttempted=true;sync();say('正在保存，等待本机资料写入确认…');
        try {
            const result=await api.save({account:pending.account,action:pending.action,avatarId:pending.item?.id,revision:pending.revision,requestId:pending.requestId,name:pending.action==='create'?name:undefined,patch},snapshot);
            if(draft!==pending||api.account()!==pending.account){hideForAccount();return;}
            if(!result||!['saved','already-saved'].includes(result.state)||!result.savedId||!result.items?.some(x=>x.id===result.savedId))throw Error('未收到可靠保存确认，可重试。');
            draft=null;mustReload=Boolean(result.reloadRequired)||!api.canEdit(result);accept(result,result.savedId);
            say(result.warning??'已保存。关闭或重新打开后仍会读取此资料。',mustReload);
        }catch(error){if(draft===pending)say((error.message||'未收到保存确认。')+' 草稿仍在，可重试或取消。',true);}
        finally{busy=false;sync();}
    });
    picker.addEventListener('change',()=>{if(!draft&&!hideForAccount()){selected=picker.value;showRecord();}});
    refresh.addEventListener('click',read);
    create.addEventListener('click',()=>start('create'));
    edit.addEventListener('click',()=>start('edit'));
    cancel.addEventListener('click',discard);
    compatibility.addEventListener('toggle',()=>{
        if(compatibility.open&&draft){compatibility.open=false;say('请先保存或取消当前草稿，再进入兼容管理。',true);}
        else if(compatibility.open)Promise.resolve(api.refreshCompatibility?.()).catch(()=>say('兼容列表读取失败，请重试。',true));
        else if(!draft&&snapshot&&!busy)read();
    });
    // Entering the actual settings page loads only the logged-in account. Switching panes leaves the draft intact.
    const view=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){hideForAccount();if(!draft&&!busy)read();}});
    view.observe(host);
    const accountWatch=()=>hideForAccount();
    document.addEventListener('visibilitychange',accountWatch);
    host.addEventListener('focusin',accountWatch);
    window.addEventListener('beforeunload',event=>{if(draft&&(draft.changed.size||busy)){event.preventDefault();event.returnValue='';}});
    image.addEventListener('error',()=>{image.hidden=true;});
    sync();
    return {refresh:read};
}
