"""P04 standalone local browser QA: no desktop host, release, user profile, external provider."""
import argparse,hashlib,json,os,shutil,socket,subprocess,time,uuid,signal,urllib.request,urllib.error,importlib.util,secrets
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect

ROOT=Path(__file__).resolve().parents[2]
QA=ROOT/'Cache/S0-QA'
assert QA.is_dir()
spec=importlib.util.spec_from_file_location('native_qa',ROOT/'Source/tools/qa-native-bookmarks-ui.py')
native=importlib.util.module_from_spec(spec);spec.loader.exec_module(native)
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def port():
    while True:
        p=20000+secrets.randbelow(26000)
        with socket.socket() as s:
            try:s.bind(('127.0.0.1',p));return p
            except OSError:pass
def preflight(candidate,base,diagnostic=False):
    p=QA/candidate;frozen=json.loads((p/'frozen-program.json').read_text(encoding='utf-8'));src=p/'App'
    app=base/'App';app.mkdir()
    copied=0
    for rel,digest in frozen.items():
        if not rel.startswith(('SillyTavern/','extensions/courtyard-workspace/','tavern-kit/')):continue
        srcfile=src/rel;assert srcfile.resolve()==srcfile and sha(srcfile)==digest,rel
        dst=app/rel;dst.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(srcfile,dst);assert sha(dst)==digest
        copied+=1
    st=app/'SillyTavern'
    if diagnostic:
        missing=st/'src/frost-managed-settings.js'
        assert not missing.exists() and candidate=='D11-1228-r7a'
        extra=ROOT/'Source/SillyTavern/src/frost-managed-settings.js'
        shutil.copyfile(extra,missing)
        (base/'DIAGNOSTIC-NOT-FROZEN.json').write_text(json.dumps({'supplement':'SillyTavern/src/frost-managed-settings.js','sha256':sha(missing),'source':str(extra),'notFrozenCandidate':True}),encoding='utf8')
    for pkg in ('SillyTavern','tavern-kit'):
        target=(src/pkg/'node_modules').resolve(strict=True)
        assert target.is_relative_to(ROOT/'Cache/DevelopmentDependencies')
        subprocess.run(['node','-e',"require('node:fs').symlinkSync(process.argv[1],process.argv[2],'junction')",str(target),str(app/pkg/'node_modules')],check=True)
    extension=st/'public/scripts/extensions/third-party/courtyard-workspace'
    shutil.copytree(app/'extensions/courtyard-workspace',extension)
    for rel,digest in frozen.items():
        if rel.startswith('extensions/courtyard-workspace/'):assert sha(extension/rel.split('/',2)[2])==digest
    node=src/'node/node.exe';assert sha(node)==frozen['node/node.exe']
    return st,node,frozen,copied

def prepare(stage,st):
    profile=stage/'profile';u=profile/'web/default-user';u.mkdir(parents=True)
    settings=json.loads((st/'default/content/settings.json').read_text(encoding='utf-8'))
    settings['username']='Storage QA';settings['firstRun']=False;settings['main_api']='kobold';settings['api_server']='http://127.0.0.1:1/api'
    settings['extension_settings']['autoConnect']=False
    settings['extension_settings']['disabledExtensions']=[x for x in settings['extension_settings'].get('disabledExtensions',[]) if x!='third-party/courtyard-workspace']
    (u/'settings.json').write_text(json.dumps(settings),encoding='utf-8')
    (profile/'synthetic-s0.marker').write_text('isolated P04 native only',encoding='utf-8')
    cfg=stage/'fixture-config.yaml';text=(st/'default/config.yaml').read_text(encoding='utf-8')
    for name in ('autoUpdate','autoDownload','enableServerPluginsAutoUpdate','enableDownloadableTokenizers'):text=text.replace(name+': true',name+': false')
    cfg.write_text(text,encoding='utf-8')
    return profile,cfg

def start(st,node,stage,profile,cfg,phase):
    p=port();origin=f'http://127.0.0.1:{p}';token=uuid.uuid4().hex
    endpoints={x+'Url':f'http://127.0.0.1:{port()}' for x in ('bridge','voice','comfy','gateway','worker')}
    env={k:v for k,v in os.environ.items() if not k.upper().startswith(('TAVERN_','FROST_MANAGED','FROST_DISTRIBUTION'))}
    env.update(NODE_ENV='production',TAVERN_DATA_DIR=str(profile),TAVERN_WEB_DATA_DIR=str(profile/'web'),
        TAVERN_WEB_PORT=str(p),TAVERN_SKIP_EXTERNAL_QQ='1',TAVERN_SHUTDOWN_TOKEN=token,FROST_MANAGED_INSTALL='0',HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1')
    for key,value in endpoints.items():env['TAVERN_'+key[:-3].upper()+'_PORT']=value.rsplit(':',1)[-1]
    output=stage/(phase+'-server.log')
    with output.open('w',encoding='utf8') as f:
        proc=subprocess.Popen([str(node),'server.js','--dataRoot',str(profile/'web'),'--configPath',str(cfg),'--port',str(p),'--listen','false','--browserLaunchEnabled','false'],cwd=st,env=env,stdout=f,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP)
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        end=time.time()+60
        while time.time()<end:
            if proc.poll() is not None:raise RuntimeError('ST process exited: '+output.read_text(encoding='utf8',errors='replace')[-5000:])
            try:
                with opener.open(origin+'/csrf-token',timeout=2) as r:
                    if r.status==200:return proc,origin,token,endpoints
            except (urllib.error.URLError,TimeoutError,ConnectionResetError):pass
            time.sleep(.2)
        raise RuntimeError('ST startup timeout: '+output.read_text(encoding='utf8',errors='replace')[-3000:])
    except BaseException:stop(proc,origin,token);raise

def stop(proc,origin,token):
    if proc.poll() is not None:return {'code':proc.returncode,'graceful':False}
    try:
        req=urllib.request.Request(origin+'/api/courtyard/shutdown',data=b'{}',headers={'content-type':'application/json','x-tavern-shutdown-token':token},method='POST')
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req,timeout=5) as r:assert r.status==200
        proc.wait(timeout=15);return {'code':proc.returncode,'graceful':True}
    except (OSError,subprocess.TimeoutExpired):
        proc.terminate();proc.wait(timeout=8);return {'code':proc.returncode,'graceful':False}

def open_page(p,origin,endpoints,stage,phase):
    browser=p.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking','--disable-features=OptimizationHints,MediaRouter'])
    c=browser.new_context(viewport={'width':1366,'height':768})
    page=c.new_page();requests=[];blocked=[];errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('response',lambda r:requests.append({'url':r.url,'status':r.status,'method':r.request.method}))
    def route(r):
        path=urlparse(r.request.url).path
        provider=path.startswith(('/api/horde/','/api/backends/','/api/openai/','/api/anthropic/','/api/google/','/api/novel/','/api/kobold/','/api/text-completions/','/api/sd/','/api/websearch/','/api/translate/','/api/tts/','/api/extensions/update','/api/transformers/','/api/caption/'))
        if not provider and r.request.url.startswith((origin+'/', 'data:', 'blob:')):r.continue_()
        else:blocked.append(r.request.url.split('?')[0]);r.abort()
    page.route('**/*',route)
    page.add_init_script('globalThis.COURTYARD_ENDPOINTS='+json.dumps(endpoints)+';')
    page.goto(origin,wait_until='domcontentloaded',timeout=40000)
    expect(page.locator('body.cw-desktop-only-gate')).to_be_visible(timeout=30000)
    page.screenshot(path=str(stage/(phase+'-ordinary-gate.png')),full_page=True)
    page.add_init_script('globalThis.__CW_ALLOW_STANDALONE_WEB__=true;')
    page.reload(wait_until='domcontentloaded',timeout=40000)
    page.wait_for_function("!!document.querySelector('#cw-chat-home') && !!window.__cwBootMarks?.firstScreenReadyMs",timeout=35000)
    page.locator('#cw-chat-home').click()
    return browser,c,page,{'requests':requests,'blocked':blocked,'errors':errors,'ordinaryGate':True}

def code_proof(page,st,frozen):
    cdp=page.context.new_cdp_session(page);loaded={}
    cdp.on('Debugger.scriptParsed',lambda e:loaded.update({urlparse(e['url']).path:e['scriptId']}) if e.get('url') else None)
    cdp.send('Debugger.enable');page.wait_for_timeout(200)
    out={}
    for filename in ('script.js','scripts/bookmarks.js','scripts/group-chats.js'):
        rel='SillyTavern/public/'+filename;actual=cdp.send('Debugger.getScriptSource',{'scriptId':loaded['/'+filename]})['scriptSource'].encode('utf-8')
        code=st/'public'/filename
        assert sha(code)==frozen[rel]
        assert hashlib.sha256(actual).hexdigest()==frozen[rel],filename
        out[filename]=frozen[rel]
    cdp.send('Debugger.disable');cdp.detach();return out

def current(page):return page.evaluate("async()=>{const s=await import('/script.js');return {id:s.getCurrentChatId(),messages:structuredClone(s.chat),metadata:structuredClone(s.chat_metadata)}}")
def ready(page,parent,needle):
    page.wait_for_function('(name)=>window.SillyTavern.getContext().getCurrentChatId()===name',arg=parent,timeout=15000)
    expect(page.locator('#chat .mes[mesid="0"]')).to_contain_text(needle,timeout=15000)
def save_json(stage,filename,data):(stage/filename).write_text(json.dumps(data,indent=2,ensure_ascii=False),encoding='utf8')
def clear_toasts(page):
    page.evaluate('globalThis.toastr?.clear?.()')
    page.wait_for_timeout(150)
def prepare_second_parent(page,mode):
    return page.evaluate("""async mode=>{
      const st=await import('/script.js'),gs=await import('/scripts/group-chats.js');
      if(window.SillyTavern.getContext().name1!=='Storage QA')throw Error('wrong profile');
      const id='qa-p04-'+mode+'-second',avatar='FrostP04NativeQA.png',actor='FrostP04NativeQA';
      const p=async (url,body)=>{const r=await fetch(url,{method:'POST',headers:st.getRequestHeaders(),body:JSON.stringify(body)});if(!r.ok)throw Error(url+': '+r.status);return r;};
      if(mode==='group'){
        const g=await(await p('/api/groups/create',{name:'FrostP04SecondGroupQA',members:[avatar],chats:[id],chat_id:id})).json();
        await p('/api/chats/group/save',{id,revision:'missing',chat:[{chat_metadata:{integrity:'second-group'}},{name:actor,mes:'P04 第二父聊天',extra:{}}]});
        await gs.getGroups();await gs.openGroupById(g.id);
      }else{
        await p('/api/chats/save',{avatar_url:avatar,file_name:id,revision:'missing',chat:[{chat_metadata:{integrity:'second-character'}},{name:actor,mes:'P04 第二父聊天',extra:{}}]});
        if(st.characters[st.this_chid]?.avatar!==avatar||gs.selected_group){await st.getCharacters();await st.selectCharacterById(st.characters.findIndex(x=>x.avatar===avatar),{switchMenu:false});}
        await st.openCharacterChat(id);
      }
      const endpoint=mode==='group'?'/api/chats/group/':'/api/chats/',who=mode==='group'?{id}:{avatar_url:avatar,file_name:id};
      const r=await p(endpoint+'get',who),rows=await r.json();rows[1].mes='P04 磁盘后更新第二父';
      const s=await p(endpoint+'save',{...who,revision:r.headers.get('X-Frost-Revision'),chat:rows});
      return {id,revision:s.headers.get('X-Frost-Revision')};
    }""",mode)

def red(page,profile,stage):
    observations=[]
    for mode in ('character','group'):
        fixture=native.open_parent(page,mode,create=True);parent=fixture['parent'];ready(page,parent,'P04 父聊天第一条')
        files=profile/'web/default-user'/('group chats' if mode=='group' else 'chats/FrostP04NativeQA')
        parentfile=files/(parent+'.jsonl');before=sha(parentfile);updated=native.make_stale(page,mode);assert before!=updated
        branch=parent+' - Branch #1';branchfile=files/(branch+'.jsonl')
        route='/api/chats/group/bookmark' if mode=='group' else '/api/chats/save'
        def route_match(r):return urlparse(r.url).path==route
        clear_toasts(page)
        with page.expect_response(route_match) as result:native.actual_menu_action(page,'.mes_create_branch')
        r=result.value;page.wait_for_timeout(900)
        state=current(page)
        if mode=='character':
            assert r.status==200 and branchfile.is_file(),(r.status,state)
            assert state['id']==branch and sha(parentfile)==updated
        else:
            assert r.status==409 and not branchfile.exists() and state['id']==parent
            assert branch in state['messages'][0]['extra']['branches'],state
        page.screenshot(path=str(stage/(mode+'-red-branch.png')))
        second=prepare_second_parent(page,mode);parent2=second['id'];current2=files/(parent2+'.jsonl');assert sha(current2)==second['revision']
        ready(page,parent2,'P04 第二父聊天');checkpoint='qa-red-'+mode+'-checkpoint';child=files/(checkpoint+'.jsonl')
        clear_toasts(page)
        with page.expect_response(route_match) as result2:
            native.actual_menu_action(page,'.mes_create_bookmark');native.popup(page,checkpoint)
        q=result2.value;page.wait_for_timeout(1000)
        state2=current(page)
        assert state2['messages'][0]['extra']['bookmark_link']==checkpoint,state2
        if mode=='character':assert q.status==200 and child.is_file()
        else:assert q.status==409 and not child.exists()
        assert sha(current2)==second['revision']
        page.screenshot(path=str(stage/(mode+'-red-bookmark.png')))
        observations.append({'mode':mode,'branchStatus':r.status,'branchExists':branchfile.exists(),'branchOpened':state['id']==branch,
            'groupGhostBranch':mode=='group' and branch in state['messages'][0]['extra']['branches'],'bookmarkStatus':q.status,
            'bookmarkExists':child.exists(),'ghostOrUnconfirmedBookmarkLink':state2['messages'][0]['extra']['bookmark_link']==checkpoint,
            'parentDiskUnchanged':sha(current2)==second['revision'],'unearnedSuccessToast':page.locator('.toast-success:visible').count()})
        save_json(stage,'red-progress.json',observations)
    return observations

def green(page,profile,stage,phase):
    data=profile/'web/default-user';observations=[]
    for mode in ('character','group'):
        fixture=native.open_parent(page,mode,create=phase=='write');parent=fixture['parent']
        files=data/('group chats' if mode=='group' else 'chats/FrostP04NativeQA')
        parentfile=files/(parent+'.jsonl');branch=parent+' - Branch #1';bookmark='qa-p04-'+mode+'-bookmark'
        branchfile=files/(branch+'.jsonl');bookfile=files/(bookmark+'.jsonl')
        route='/api/chats/group/bookmark' if mode=='group' else '/api/chats/bookmark'
        match=lambda response:urlparse(response.url).path==route
        msg=page.locator('#chat .mes[mesid="0"]')
        if phase=='write':
            ready(page,parent,'P04 父聊天第一条');names=set(x.name for x in files.glob('*.jsonl'));revision=native.make_stale(page,mode)
            clear_toasts(page)
            with page.expect_response(match) as denied:native.actual_menu_action(page,'.mes_create_branch')
            assert denied.value.status==409
            expect(page.locator('#toast-container .toast').filter(has_text='未确认').last).to_be_visible()
            assert current(page)['id']==parent and not current(page)['messages'][0].get('extra',{}).get('branches')
            assert sha(parentfile)==revision and set(x.name for x in files.glob('*.jsonl'))==names
            clear_toasts(page)
            with page.expect_response(match) as denied:
                native.actual_menu_action(page,'.mes_create_bookmark');native.popup(page,'qa-p04-'+mode+'-rejected')
            assert denied.value.status==409
            expect(page.locator('#toast-container .toast').filter(has_text='未确认').last).to_be_visible()
            assert current(page)['id']==parent and not current(page)['messages'][0].get('extra',{}).get('bookmark_link')
            assert sha(parentfile)==revision and set(x.name for x in files.glob('*.jsonl'))==names and not page.locator('.toast-success:visible').count()
            page.screenshot(path=str(stage/(mode+'-green-reject.png')))
            page.evaluate("""async mode=>{const st=await import('/script.js'),gs=await import('/scripts/group-chats.js');const id='qa-p04-'+mode+'-parent';if(mode==='group')await gs.openGroupChat(gs.selected_group,id);else await st.openCharacterChat(id);}""",mode)
            ready(page,parent,'P04 磁盘已被另一个保存者更新');clear_toasts(page)
            with page.expect_response(match) as ack:
                native.actual_menu_action(page,'.mes_create_bookmark');native.popup(page,bookmark)
            assert ack.value.status==200
            expect(msg).to_have_attribute('bookmark_link',bookmark)
            assert read_rows(parentfile)[1]['extra']['bookmark_link']==bookmark and bookfile.exists()
            page.screenshot(path=str(stage/(mode+'-green-bookmark.png')))
            save_route='/api/chats/group/save' if mode=='group' else '/api/chats/save'
            parent_match=lambda response:urlparse(response.url).path==save_route and (response.request.post_data_json.get('id') or response.request.post_data_json.get('file_name'))==parent
            with page.expect_response(parent_match) as parent_ack, page.expect_response(match) as ack:
                native.actual_menu_action(page,'.mes_create_branch')
            assert ack.value.status==200 and parent_ack.value.status==200
            parent_revision=parent_ack.value.header_value('x-frost-revision');assert sha(parentfile)==parent_revision
            ready(page,branch,'P04 磁盘已被另一个保存者更新')
            page.wait_for_function('(parent)=>window.SillyTavern.getContext().chatMetadata?.main_chat===parent',arg=parent,timeout=15000)
            assert branchfile.exists() and read_rows(parentfile)[1]['extra']['branches']==[branch]
            page.screenshot(path=str(stage/(mode+'-green-branch.png')))
        else:
            ready(page,parent,'P04 磁盘已被另一个保存者更新');expect(msg).to_have_attribute('bookmark_link',bookmark)
            flag=msg.locator('.mes_bookmark');expect(flag).to_be_visible();flag.click();ready(page,bookmark,'P04 磁盘已被另一个保存者更新')
            page.screenshot(path=str(stage/(mode+'-green-reopen.png')))
        p,b,k=map(read_rows,(parentfile,branchfile,bookfile))
        assert len(p)==3 and len(b)==len(k)==2 and p[2]['mes']=='P04 父聊天未来消息'
        assert all(x[0]['chat_metadata']['main_chat']==parent for x in (b,k))
        assert p[1]['extra']['branches']==[branch] and p[1]['extra']['bookmark_link']==bookmark
        if mode=='group':
            idx=json.loads((data/'groups'/(fixture['group']+'.json')).read_text(encoding='utf8'));assert set(idx['chats'])=={parent,branch,bookmark}
        observations.append({'mode':mode,'parentSha':sha(parentfile),'branchSha':sha(branchfile),'bookmarkSha':sha(bookfile),'negativeStatuses':[409,409] if phase=='write' else [],'active':current(page)['id']})
        save_json(stage,phase+'-progress.json',observations)
    return observations
def verify_group_open_receipt(page,profile,stage,origin):
    fixture=native.open_parent(page,'group',create=False)
    group=fixture['group']; parent=fixture['parent'];child='qa-p04-group-bookmark'
    index=profile/'web/default-user/groups'/(group+'.json')
    start=sha(index);ready(page,parent,'P04 磁盘已被另一个保存者更新')
    local=lambda:page.evaluate("async()=>{const gs=await import('/scripts/group-chats.js');const g=gs.groups.find(x=>x.id===gs.selected_group);return {id:g.id,chat:g.chat_id,revision:g.frostRevision};}")
    initial=local();assert initial=={'id':group,'chat':parent,'revision':start}
    flag=page.locator('#chat .mes[mesid="0"] .mes_bookmark');expect(flag).to_be_visible()
    recorded=[]
    cases=[('empty',{}),('missing-revision',{'ok':True,'groupId':group,'chatId':child}),('other-group',{'ok':True,'groupId':'other','chatId':child,'groupRevision':start}),('other-child',{'ok':True,'groupId':group,'chatId':'other','groupRevision':start}),('invalid-revision',{'ok':True,'groupId':group,'chatId':child,'groupRevision':'invalid'})]
    for name,bad in cases:
        def intercept(route):
            body=route.request.post_data_json
            assert body['id']==group and body['chat_id']==child and body['frostRevision']==start
            route.fulfill(status=200,content_type='application/json',body=json.dumps(bad))
        page.route(origin+'/api/groups/edit',intercept)
        try:
            clear_toasts(page)
            with page.expect_response(lambda r:urlparse(r.url).path=='/api/groups/edit') as response:flag.click()
            assert response.value.status==200
            expect(page.locator('#toast-container .toast').filter(has_text='尚未确认').last).to_be_visible()
            ready(page,parent,'P04 磁盘已被另一个保存者更新');assert local()==initial and sha(index)==start
            assert not page.locator('.toast-success:visible').count()
            if name=='empty':page.screenshot(path=str(stage/'group-open-incomplete-receipt.png'))
            recorded.append({'injectedResponse':name,'status':200,'noChange':True,'originalRevision':start})
        finally:page.unroute(origin+'/api/groups/edit',intercept)
    clear_toasts(page)
    with page.expect_response(lambda r:urlparse(r.url).path=='/api/groups/edit') as response:flag.click()
    assert response.value.status==200;ack=response.value.json()
    ready(page,child,'P04 磁盘已被另一个保存者更新')
    page.wait_for_function('(parent)=>window.SillyTavern.getContext().chatMetadata?.main_chat===parent',arg=parent,timeout=15000)
    assert ack=={'ok':True,'groupId':group,'chatId':child,'groupRevision':sha(index)} and local()=={'id':group,'chat':child,'revision':sha(index)}
    page.screenshot(path=str(stage/'group-open-real-confirmed-receipt.png'))
    result={'injectedBoundaryFailures':recorded,'realServerReceipt':ack,'normalClickOpened':True}
    save_json(stage,'group-open-receipt-check.json',result);return result

read_rows=native.read_rows

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--candidate',required=True,choices=['D11-1228-r6','D11-1228-r7a','D11-1228-r7b','D11-1228-r7c']);parser.add_argument('--mode',required=True,choices=['red','green']);parser.add_argument('--diagnostic-fill-missing-managed-module',action='store_true');o=parser.parse_args()
    stage=QA/('P04-Standalone-'+o.mode+'-'+uuid.uuid4().hex[:10]);stage.mkdir()
    print(str(stage),flush=True)
    st,node,frozen,copied=preflight(o.candidate,stage,o.diagnostic_fill_missing_managed_module);profile,cfg=prepare(stage,st)
    all_results={'candidate':o.candidate,'copiedFrozenProgramFiles':copied,'standaloneFixtureOnly':True,'actualDesktopExe':False,'diagnosticSupplementNotFrozen':o.diagnostic_fill_missing_managed_module,'phases':{}}
    phases=['red'] if o.mode=='red' else ['write','reopen']
    for phase in phases:
        proc,origin,token,endpoints=start(st,node,stage,profile,cfg,phase)
        detail={}
        try:
            with sync_playwright() as p:
                browser,ctx,page,detail=open_page(p,origin,endpoints,stage,phase)
                try:
                    detail['compiledScriptHashes']=code_proof(page,st,frozen)
                    detail['observations']=red(page,profile,stage) if phase=='red' else green(page,profile,stage,phase)
                    if phase=='write' and not o.diagnostic_fill_missing_managed_module and 'groupId:group.id,chatId:group.chat_id' in (st/'src/endpoints/groups.js').read_text(encoding='utf8'):
                        detail['groupOpenReceipt']=verify_group_open_receipt(page,profile,stage,origin)
                except BaseException:
                    page.screenshot(path=str(stage/(phase+'-failure.png')),full_page=True);detail['currentOnError']=current(page);raise
                finally:ctx.close();browser.close()
        finally:
            detail['shutdown']=stop(proc,origin,token);all_results['phases'][phase]=detail;save_json(stage,'observations.json',all_results)
    print(json.dumps({'candidate':o.candidate,'stage':str(stage),'phases':{k:v.get('observations') for k,v in all_results['phases'].items()},'actualDesktopExe':False},ensure_ascii=False),flush=True)
if __name__=='__main__':main()
