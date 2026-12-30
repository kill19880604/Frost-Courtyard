"""Optional P04 G2 on isolated desktop only. Do not launch or sign from here."""
from pathlib import Path
from urllib.parse import urlparse
import argparse, hashlib, json
from playwright.sync_api import sync_playwright, expect

def read_rows(path):
    return [json.loads(x) for x in path.read_text(encoding='utf-8-sig').splitlines() if x]

def open_parent(page, mode, create=False):
    return page.evaluate("""async ({mode,create})=>{
        const st=await import('/script.js'),gs=await import('/scripts/group-chats.js'),c=window.SillyTavern.getContext();
        if(c.name1!=='Storage QA')throw Error('Wrong synthetic account');
        const avatar='FrostP04NativeQA.png', actor='FrostP04NativeQA', groupName='FrostP04GroupQA', parent='qa-p04-'+mode+'-parent';
        const post=async(path,body)=>{const r=await fetch(path,{method:'POST',headers:st.getRequestHeaders(),body:JSON.stringify(body)});if(!r.ok)throw Error(path+': '+r.status);return r;};
        if(create && mode==='character'){
            if(st.characters.some(x=>x.avatar===avatar))throw Error('Fresh P04 actor required');
            if(await(await post('/api/characters/create',{ch_name:actor,first_mes:'P04 fixture'})).text()!==avatar)throw Error('Actor setup failed');
        }
        await st.getCharacters();
        const index=st.characters.findIndex(x=>x.avatar===avatar);
        if(index<0)throw Error('Missing P04 actor');
        await gs.getGroups();
        let group=gs.groups.find(x=>x.name===groupName);
        if(create && mode==='group'){
            if(group)throw Error('Fresh P04 group required');
            group=await(await post('/api/groups/create',{name:groupName,members:[avatar],chats:[parent],chat_id:parent})).json();
            await gs.getGroups();
        }
        const endpoint=mode==='group'?'/api/chats/group/':'/api/chats/',who=mode==='group'?{id:parent}:{avatar_url:avatar,file_name:parent};
        if(create){
            const prior=await post(endpoint+'get',who);
            if(prior.headers.get('X-Frost-Revision')!=='missing')throw Error('Fixture already used');
            const rows=[{user_name:'Storage QA',chat_metadata:{integrity:'P04-native-'+mode}},
                {name:actor,mes:'P04 父聊天第一条',extra:{},is_user:false,is_system:false},
                {name:actor,mes:'P04 父聊天未来消息',extra:{},is_user:false,is_system:false}];
            await post(endpoint+'save',{...who,revision:'missing',chat:rows});
        }
        if(mode==='group'){
            if(!group)throw Error('Missing group');
            if(gs.selected_group!==group.id)await gs.openGroupById(group.id);
            if(st.getCurrentChatId()!==parent)await gs.openGroupChat(group.id,parent);
        }else{
            if(st.characters[st.this_chid]?.avatar!==avatar||gs.selected_group)await st.selectCharacterById(index,{switchMenu:false});
            if(st.getCurrentChatId()!==parent)await st.openCharacterChat(parent);
        }
        if(st.getCurrentChatId()!==parent||!st.chat[0]?.mes?.includes('P04'))throw Error('Wrong parent loaded');
        return {parent,group:mode==='group'?group.id:null,avatar};
    }""",{'mode':mode,'create':create})

def make_stale(page,mode):
    return page.evaluate("""async mode=>{
        const st=await import('/script.js'),gs=await import('/scripts/group-chats.js'),c=window.SillyTavern.getContext();
        if(c.name1!=='Storage QA')throw Error('Wrong synthetic account');
        const id='qa-p04-'+mode+'-parent';
        if(st.getCurrentChatId()!==id)throw Error('Wrong parent');
        const endpoint=mode==='group'?'/api/chats/group/':'/api/chats/',who=mode==='group'?{id}:{avatar_url:'FrostP04NativeQA.png',file_name:id};
        const p=(path,body)=>fetch(endpoint+path,{method:'POST',headers:st.getRequestHeaders(),body:JSON.stringify(body)});
        const r=await p('get',who),rows=await r.json();if(!r.ok)throw Error('Initial read failed');
        rows[1].mes='P04 磁盘已被另一个保存者更新';
        const saved=await p('save',{...who,revision:r.headers.get('X-Frost-Revision'),chat:rows});
        if(!saved.ok)throw Error('Competing normal save failed');
        return saved.headers.get('X-Frost-Revision');
    }""",mode)

def actual_menu_action(page,what):
    message=page.locator('#chat .mes[mesid="0"]')
    expect(message).to_be_visible()
    button=message.locator(what)
    if not button.is_visible():
        hint=message.locator('.extraMesButtonsHint')
        expect(hint).to_be_visible();hint.click()
    expect(button).to_be_visible()
    button.click()

def popup(page,name):
    dialog=page.locator('dialog[open]').filter(has=page.locator('.popup-input:visible'))
    expect(dialog).to_be_visible()
    dialog.locator('.popup-input').fill(name)
    dialog.locator('.popup-button-ok').click()

def current(page,name):
    page.wait_for_function('(name)=>window.SillyTavern.getContext().getCurrentChatId()===name',arg=name,timeout=15000)

def wait_child_loaded(page,parent):
    page.wait_for_function('(parent)=>window.SillyTavern.getContext().chatMetadata?.main_chat===parent',arg=parent,timeout=15000)

def clear_toasts(page):
    page.evaluate('globalThis.toastr?.clear?.()')
    page.wait_for_timeout(150)

def editor_links(page):
    return page.evaluate("()=>{const c=window.SillyTavern.getContext(),e=c.chat[0]?.extra||{};return {branches:e.branches||[],bookmark:e.bookmark_link||null};}")

def parent_response(mode,parent):
    route='/api/chats/group/save' if mode=='group' else '/api/chats/save'
    def matches(response):
        if urlparse(response.url).path!=route:return False
        try:
            body=response.request.post_data_json
            return (body.get('id') or body.get('file_name'))==parent
        except (ValueError,TypeError,AttributeError):return False
    return matches

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def verify_group_open_receipt(page,data,out,origin):
    fixture=open_parent(page,'group',create=False);group=fixture['group'];parent=fixture['parent'];child='qa-p04-group-bookmark'
    index=data/'groups'/(group+'.json');start=digest(index);current(page,parent)
    message=page.locator('#chat .mes[mesid="0"]');expect(message).to_contain_text('P04 磁盘已被另一个保存者更新')
    local=lambda:page.evaluate("async()=>{const gs=await import('/scripts/group-chats.js');const g=gs.groups.find(x=>x.id===gs.selected_group);return {id:g.id,chat:g.chat_id,revision:g.frostRevision};}")
    initial=local();assert initial=={'id':group,'chat':parent,'revision':start}
    flag=message.locator('.mes_bookmark');expect(flag).to_be_visible()
    recorded=[]
    cases=[('empty',{}),('missing-revision',{'ok':True,'groupId':group,'chatId':child}),('other-group',{'ok':True,'groupId':'other','chatId':child,'groupRevision':start}),('other-child',{'ok':True,'groupId':group,'chatId':'other','groupRevision':start}),('invalid-revision',{'ok':True,'groupId':group,'chatId':child,'groupRevision':'invalid'})]
    for name,bad in cases:
        def intercept(route):
            body=route.request.post_data_json
            if body.get('id')!=group or body.get('chat_id')!=child or body.get('frostRevision')!=start:
                route.fallback();return
            route.fulfill(status=200,content_type='application/json',body=json.dumps(bad))
        page.route(origin+'/api/groups/edit',intercept)
        try:
            clear_toasts(page)
            with page.expect_response(lambda r:urlparse(r.url).path=='/api/groups/edit' and r.request.post_data_json.get('id')==group and r.request.post_data_json.get('chat_id')==child) as response:flag.click()
            assert response.value.status==200
            expect(page.locator('#toast-container .toast').filter(has_text='尚未确认').last).to_be_visible()
            current(page,parent);expect(message).to_contain_text('P04 磁盘已被另一个保存者更新')
            assert local()==initial and digest(index)==start and not page.locator('.toast-success:visible').count()
            if name=='empty':page.screenshot(path=str(out/'group-open-incomplete-receipt.png'))
            recorded.append({'injectedResponse':name,'status':200,'noChange':True,'originalRevision':start})
        finally:page.unroute(origin+'/api/groups/edit',intercept)
    clear_toasts(page)
    with page.expect_response(lambda r:urlparse(r.url).path=='/api/groups/edit' and r.request.post_data_json.get('id')==group and r.request.post_data_json.get('chat_id')==child) as response:flag.click()
    assert response.value.status==200;ack=response.value.json()
    current(page,child);wait_child_loaded(page,parent);expect(message).to_contain_text('P04 磁盘已被另一个保存者更新')
    assert ack=={'ok':True,'groupId':group,'chatId':child,'groupRevision':digest(index)} and local()=={'id':group,'chat':child,'revision':digest(index)}
    page.screenshot(path=str(out/'group-open-real-confirmed-receipt.png'))
    result={'injectedBoundaryFailures':recorded,'realServerReceipt':ack,'normalClickOpened':True}
    (out/'group-open-receipt-check.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
    return result

def run(o):
    if o.program:
        from qa_managed_fixture import checked
        binding=checked(o.program,o.profile,o.out)
        profile=binding['storage'];data=binding['web'];o.out=binding['output']
        host=binding['hostSha256']
    else:
        profile=o.profile.resolve(strict=True)
        assert profile.parent.name=='S0-QA' and profile.name.startswith('isolated-') and (profile/'synthetic-s0.marker').is_file()
        assert not profile.is_junction() and not profile.is_symlink()
        data=profile/'web/default-user';host=None
    if o.verify_group_receipt and o.mode!='write':raise RuntimeError('Fault injection is only allowed in the synthetic write phase.')
    prefs=json.loads((data/'settings.json').read_text(encoding='utf-8-sig'));assert prefs.get('username')=='Storage QA' and prefs.get('firstRun') is False
    for target in (o.origin,o.cdp):
        u=urlparse(target);assert u.scheme=='http' and u.hostname=='127.0.0.1' and 18000<u.port<48000 and not u.username and not u.password
    o.out.mkdir(parents=True,exist_ok=True)
    observations=[]
    with sync_playwright() as pw:
        browser=pw.chromium.connect_over_cdp(o.cdp,timeout=20000)
        pages=[p for c in browser.contexts for p in c.pages if p.url.startswith(o.origin+'/')];assert len(pages)==1
        page=pages[0];page.wait_for_function("!!window.SillyTavern?.getContext?.()?.getRequestHeaders")
        if page.locator('#cw-chat-home').is_visible():page.locator('#cw-chat-home').click()
        for mode in ('character','group'):
            fixture=open_parent(page,mode,create=o.mode=='write')
            parent=fixture['parent'];files=data/('group chats' if mode=='group' else 'chats/FrostP04NativeQA')
            parentfile=files/(parent+'.jsonl');branch=parent+' - Branch #1';bookmark='qa-p04-'+mode+'-bookmark'
            branchfile=files/(branch+'.jsonl');bookfile=files/(bookmark+'.jsonl')
            route=('/api/chats/group/bookmark' if mode=='group' else '/api/chats/bookmark')
            valid_response=lambda res: urlparse(res.url).path==route
            message=page.locator('#chat .mes[mesid="0"]')
            expect(message).to_be_visible()
            if o.mode=='write':
                expect(message).to_contain_text('P04 父聊天第一条')
                before=set(p.name for p in files.glob('*.jsonl'));new_revision=make_stale(page,mode);assert digest(parentfile)==new_revision
                clear_toasts(page)
                with page.expect_response(valid_response) as denied:
                    actual_menu_action(page,'.mes_create_branch')
                assert denied.value.status==409
                expect(page.locator('#toast-container .toast').filter(has_text='未确认').last).to_be_visible()
                current(page,parent);assert set(p.name for p in files.glob('*.jsonl'))==before and digest(parentfile)==new_revision
                assert not read_rows(parentfile)[1].get('extra',{}).get('branches') and not editor_links(page)['branches']
                assert not page.locator('.toast-success:visible').count()
                clear_toasts(page)
                with page.expect_response(valid_response) as denied2:
                    actual_menu_action(page,'.mes_create_bookmark')
                    popup(page,'qa-p04-'+mode+'-rejected')
                assert denied2.value.status==409
                expect(page.locator('#toast-container .toast').filter(has_text='未确认').last).to_be_visible()
                current(page,parent);assert set(p.name for p in files.glob('*.jsonl'))==before and digest(parentfile)==new_revision
                assert not read_rows(parentfile)[1].get('extra',{}).get('bookmark_link') and not editor_links(page)['bookmark']
                assert not page.locator('.toast-success:visible').count()
                page.screenshot(path=str(o.out/(mode+'-stale-native.png')))
                # Reload from disk before normal creation. Open parent through
                # existing public command (the tested creation actions remain real clicks).
                page.evaluate("""async mode=>{const st=await import('/script.js'),gs=await import('/scripts/group-chats.js');const id='qa-p04-'+mode+'-parent';if(mode==='group')await gs.openGroupChat(gs.selected_group,id);else await st.openCharacterChat(id);}""",mode)
                expect(message).to_contain_text('P04 磁盘已被另一个保存者更新')
                clear_toasts(page)
                with page.expect_response(parent_response(mode,parent)) as parent_saved, page.expect_response(valid_response) as saved:
                    actual_menu_action(page,'.mes_create_bookmark')
                    popup(page,bookmark)
                assert saved.value.status==200 and parent_saved.value.status==200
                assert digest(parentfile)==parent_saved.value.header_value('x-frost-revision')
                expect(message).to_have_attribute('bookmark_link',bookmark)
                assert bookfile.is_file()
                assert read_rows(parentfile)[1]['extra']['bookmark_link']==bookmark
                page.screenshot(path=str(o.out/(mode+'-bookmark-native.png')))
                with page.expect_response(parent_response(mode,parent)) as parent_branched, page.expect_response(valid_response) as branched:
                    actual_menu_action(page,'.mes_create_branch')
                assert branched.value.status==200 and parent_branched.value.status==200
                assert digest(parentfile)==parent_branched.value.header_value('x-frost-revision')
                current(page,branch);wait_child_loaded(page,parent)
                expect(page.locator('#chat .mes[mesid="0"]')).to_contain_text('P04 磁盘已被另一个保存者更新')
                assert branchfile.is_file() and read_rows(parentfile)[1]['extra']['branches']==[branch]
                page.screenshot(path=str(o.out/(mode+'-branch-native.png')))
            else:
                expect(message).to_have_attribute('bookmark_link',bookmark)
                expect(message).to_contain_text('P04 磁盘已被另一个保存者更新')
                flag=message.locator('.mes_bookmark');expect(flag).to_be_visible();flag.click()
                current(page,bookmark);wait_child_loaded(page,parent)
                expect(page.locator('#chat .mes[mesid="0"]')).to_contain_text('P04 磁盘已被另一个保存者更新')
                page.screenshot(path=str(o.out/(mode+'-bookmark-reopened.png')))
            base=read_rows(parentfile);childrows=read_rows(branchfile);bookrows=read_rows(bookfile)
            assert len(base)==3 and len(childrows)==len(bookrows)==2
            assert base[2]['mes']=='P04 父聊天未来消息'
            for rows in (childrows,bookrows):assert rows[0]['chat_metadata']['main_chat']==parent
            assert base[1]['extra']['branches']==[branch] and base[1]['extra']['bookmark_link']==bookmark
            if mode=='group':
                assert fixture['group'].isdecimal()
                index=json.loads((data/'groups'/(fixture['group']+'.json')).read_text(encoding='utf-8-sig'))
                assert set(index['chats'])=={parent,branch,bookmark}
            observations.append({'mode':mode,'parentSha':digest(parentfile),'branchSha':digest(branchfile),'bookmarkSha':digest(bookfile),
                'rejectedStatuses':[409,409] if o.mode=='write' else [],'actualNativeMenu':True,'currentAfter':branch if o.mode=='write' else bookmark})
        group_receipt=verify_group_open_receipt(page,data,o.out,o.origin) if o.verify_group_receipt else None
    receipt={'phase':o.mode,'synthetic':True,'observations':observations,'managedInstalledBinding':bool(o.program),'boundHostSha256':host,'groupOpenReceipt':group_receipt}
    (o.out/('native-bookmarks-'+o.mode+'.json')).write_text(json.dumps(receipt,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(receipt,ensure_ascii=False))

if __name__=='__main__':
    a=argparse.ArgumentParser();a.add_argument('--cdp',required=True);a.add_argument('--origin',required=True);a.add_argument('--profile',required=True,type=Path);a.add_argument('--out',required=True,type=Path);a.add_argument('--program',type=Path);a.add_argument('--verify-group-receipt',action='store_true');a.add_argument('--mode',required=True,choices=['write','reopen']);run(a.parse_args())
