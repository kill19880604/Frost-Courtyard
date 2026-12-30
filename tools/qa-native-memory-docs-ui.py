"""Headless actual native memory/docs component + private Bridge HTTP disposable fixture."""
import argparse,hashlib,json,os,subprocess
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
P=argparse.ArgumentParser();P.add_argument('--node',required=True);P.add_argument('--out',required=True);P.add_argument('--native',action='store_true');a=P.parse_args();root=Path(__file__).resolve().parents[1];out=Path(a.out).resolve();out.mkdir(parents=True,exist_ok=False)
node=Path(a.node).resolve(strict=True);fixture=root/'tavern-kit/qq/tests/native-memory-docs-ui-fixture.mjs';source=hashlib.sha256((root/'extensions/courtyard-workspace/native-workspace/memory-docs-panel.js').read_bytes()).hexdigest()
env={k:v for k,v in os.environ.items() if not k.upper().startswith(('FROST_NATIVE_','FROST_QA_NATIVE_','FROST_MANAGED_','TAVERN_DATA_DIR','TAVERN_WEB_DATA_DIR','NODE_OPTIONS','NODE_PATH'))}
proc=subprocess.Popen([str(node),str(fixture),*(['--native'] if a.native else [])],cwd=root,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
def info(action=None):
    if action:proc.stdin.write(action+'\n');proc.stdin.flush()
    line=proc.stdout.readline();assert line,'Synthetic private-Bridge test ended: '+proc.stderr.read()[-1400:];return json.loads(line)
current=info();ops=[];outside=[];errors=[];loaded=[];cases=[];failed_responses=[];fixture_collection_requests=[]
try:
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking','--disable-features=OptimizationHints,MediaRouter'])
        def native_role(p,role_id,composer=False):
            p.locator('[data-page="roles"]').click();p.locator('[data-role-id="'+role_id+'"]').click();p.get_by_role('button',name='查看聊天记录',exact=True).click();p.locator('[data-history-id="原历史.jsonl"]').click();expect(p.locator('[data-message-number]').first).to_be_visible()
            if role_id=='actor-a.png' and not composer and p.get_by_role('button',name='更早消息',exact=True).is_enabled():p.get_by_role('button',name='更早消息',exact=True).click();expect(p.get_by_text('A 原位消息 1',exact=True)).to_be_visible()
            if not composer:p.locator('[data-page="memory"]').click();expect(p.get_by_role('heading',name='统一记忆中心')).to_be_visible()
        def role(p,id,composer=False):
            if a.native:native_role(p,id,composer)
            else:p.locator('#composer' if composer else '#role-'+('a' if id=='actor-a.png' else 'b')).click()
        def page_for(d,empty=True):
            origin=d['origin'];assert d['synthetic'] and urlparse(origin).hostname=='127.0.0.1';ctx=browser.new_context(viewport={'width':1366,'height':768});p=ctx.new_page();p.set_default_timeout(12000)
            def route(r):
                if r.request.url.startswith((origin+'/','data:','blob:')):r.continue_()
                else:outside.append(urlparse(r.request.url).hostname);r.abort()
            p.route('**/*',route);p.on('pageerror',lambda e:errors.append(str(e)))
            def requested(r):
                if r.method!='POST':return
                pathname=urlparse(r.url).path;ops.append(pathname)
                if pathname=='/native-api/local-docs-collection-save':
                    v=r.post_data_json;fixture_collection_requests.append({k:v.get(k) for k in ('roleId','name','bindMode')})
            p.on('request',requested)
            def capture(r):
                if urlparse(r.url).path.endswith('/memory-docs-panel.js') and r.status==200:loaded.append(hashlib.sha256(r.body()).hexdigest())
                if urlparse(r.url).path.startswith('/native-api/') and r.status>=400:
                    try:failed_responses.append({'path':urlparse(r.url).path,'status':r.status,'message':r.json().get('message','')})
                    except Exception:failed_responses.append({'path':urlparse(r.url).path,'status':r.status})
            p.on('response',capture);p.goto(origin+('/#launch='+d['ticket'] if a.native else ''),wait_until='domcontentloaded');
            if a.native:expect(p.get_by_text('你好，合成主人',exact=True)).to_be_visible();native_role(p,'actor-a.png')
            expect(p.get_by_role('heading',name='统一记忆中心')).to_be_visible();expect(p.get_by_label('选择记忆范围')).to_be_enabled();
            if empty:expect(p.get_by_text('暂无固定记忆。',exact=True)).to_be_visible()
            return ctx,p
        def add(p,text):p.get_by_label('新增固定记忆').fill(text);p.get_by_role('button',name='加入记忆',exact=True).click();p.get_by_role('button',name='保存记忆',exact=True).click();expect(p.get_by_label('选择记忆范围')).to_be_enabled();expect(p.get_by_label('固定记忆内容').last).to_have_value(text)
        def choose(p,label):q=p.get_by_label('选择记忆范围');expect(q).to_be_enabled();q.select_option(label=label);expect(q).to_be_enabled()
        def confirm(p):p.get_by_role('button',name='确认',exact=True).click()
        def docs_panel(p):p.get_by_text('本地资料（.txt / .md）',exact=True).click();expect(p.get_by_label('选择资料集合')).to_be_visible();expect(p.get_by_label('新集合名称或改名')).to_be_enabled()
        ctx,p=page_for(current)
        p.get_by_label('引用当前原消息（可选）').select_option('0');expect(p.get_by_label('新增固定记忆')).to_have_value('A 原位消息 1');add(p,'本会话引用事实');expect(p.get_by_text('A 原位消息 1',exact=True)).to_be_visible();p.get_by_role('button',name='锁定',exact=True).click();p.get_by_label('固定记忆内容').fill('本会话编辑版本');p.get_by_role('button',name='保存记忆',exact=True).click();expect(p.get_by_text('版本 #1 · 1 条',exact=True)).to_be_visible();p.get_by_role('button',name='恢复此版本…',exact=True).first.click();confirm(p);expect(p.get_by_label('固定记忆内容')).to_have_value('本会话引用事实');cases.append('Web current chat quote/edit/lock/explicit version restore')
        choose(p,'主人全局记忆（仅酒馆端）');expect(p.get_by_text('暂无固定记忆。',exact=True)).to_be_visible();add(p,'主人独立事实');choose(p,'当前 Web 角色 · actor-a.png');expect(p.get_by_text('暂无固定记忆。',exact=True)).to_be_visible();add(p,'角色 A 独立事实')
        role(p,'actor-b.png');expect(p.get_by_text('暂无固定记忆。',exact=True)).to_be_visible();choose(p,'当前 Web 角色 · actor-b.png');expect(p.get_by_text('暂无固定记忆。',exact=True)).to_be_visible();role(p,'actor-a.png');choose(p,'当前 Web 角色 · actor-a.png');expect(p.get_by_label('固定记忆内容')).to_have_value('角色 A 独立事实');cases.append('owner and same-name roles explicit scope isolation')
        p.get_by_role('button',name='加载当前 QQ 账号的专属记忆',exact=True).click();choose(p,'QQ 私聊 · 同号合成联系人');expect(p.get_by_text('暂无固定记忆。',exact=True)).to_be_visible();add(p,'QQ A 专属事实');info('switch-qq');p.get_by_label('固定记忆内容').fill('禁止覆盖旧QQ');p.get_by_role('button',name='保存记忆',exact=True).click();expect(p.get_by_text('活动 QQ 账号或绑定已变化，未读取或写入旧 QQ 会话。',exact=True).first).to_be_visible();p.get_by_role('button',name='加载当前 QQ 账号的专属记忆',exact=True).click();choose(p,'QQ 私聊 · 同号合成联系人');expect(p.get_by_text('暂无固定记忆。',exact=True)).to_be_visible();cases.append('explicit QQ selection and stale active A→B scope rejected')
        role(p,'actor-a.png');docs_panel(p);expect(p.get_by_label('新建时仅当前角色可见')).to_be_checked();p.get_by_label('新集合名称或改名').fill('角色 A 测试资料');expect(p.get_by_label('新集合名称或改名')).to_have_value('角色 A 测试资料');p.get_by_role('button',name='新建集合',exact=True).click();expect(p.get_by_label('选择资料集合')).to_contain_text('角色 A 测试资料')
        p.get_by_label('添加 .txt / .md 文件').set_input_files({'name':'月亮笔记.md','mimeType':'text/markdown','buffer':'月亮资料的独立合成引用正文。'.encode('utf8')});expect(p.get_by_text('月亮笔记.md · 1 段',exact=True)).to_be_visible();p.get_by_role('button',name='查看原文',exact=True).click();expect(p.locator('pre')).to_contain_text('独立合成引用正文');p.get_by_role('button',name='关闭原文',exact=True).click()
        p.get_by_role('button',name='移除文件…',exact=True).click();confirm(p);expect(p.get_by_text('集合尚未添加文件。',exact=True)).to_be_visible();p.get_by_role('button',name='撤销上次移除…',exact=True).click();confirm(p);expect(p.get_by_text('月亮笔记.md · 1 段',exact=True)).to_be_visible();p.screenshot(path=str(out/'unified-memory-and-local-docs.png'));cases.append('actual role-bound docs file choice, original text preview, confirm delete and explicit undo')
        role(p,'actor-a.png',composer=True);docs_panel(p);expect(p.get_by_label('选择资料集合')).to_contain_text('角色 A 测试资料');p.get_by_label('检索资料段落').fill('月亮资料');p.get_by_role('button',name='检索资料',exact=True).click();expect(p.get_by_text('月亮资料的独立合成引用正文。',exact=True)).to_be_visible();p.get_by_role('button',name='引用到本轮',exact=True).click();expect(p.get_by_text('发送前资料引用披露（仅本轮，未向 QQ 开放）',exact=True)).to_be_visible();p.screenshot(path=str(out/'explicit-citation-disclosure.png'));p.get_by_role('button',name='撤销本轮引用',exact=True).click();expect(p.get_by_text('发送前资料引用披露（仅本轮，未向 QQ 开放）',exact=True)).to_have_count(0);cases.append('search, explicit one-turn citation disclosure and revoke (no model launch)')
        role(p,'actor-b.png');docs_panel(p);expect(p.get_by_label('选择资料集合')).not_to_contain_text('角色 A 测试资料');ctx.close();current=info('restart');
        # Fresh tab after actual store reopen; this page has persisted memory, so
        # only the initial empty-row expectation is replaced by the known fact.
        ctx,p=page_for(current,empty=False);expect(p.get_by_label('固定记忆内容')).to_have_value('本会话引用事实');choose(p,'主人全局记忆（仅酒馆端）');expect(p.get_by_label('固定记忆内容')).to_have_value('主人独立事实');ctx.close();browser.close();cases.append('new Web/Bridge service confirms persisted memory versions')
    observed=info('snapshot');assert len(loaded)>=1 and all(x==source for x in loaded) and not outside and not errors;assert observed['docs']==1
    receipt={'scope':'actual native full Web server and real private grant Bridge, headless disposable fixture' if a.native else 'actual native memory/docs component via real private-grant Bridge, headless standalone disposable fixture','cases':cases,'actualLoadedSHA256':source,'actualLoads':len(loaded),'outsideAttempts':outside,'pageErrors':errors,'memoryKeysCount':len(observed['keys']),'collectionCount':observed['docs'],'realProviderOrQQ':False,'normalDesktop':False};(out/'result.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2),'utf8');print(json.dumps(receipt,ensure_ascii=False))
except Exception as e:
    red={'failure':str(e),'cases':cases,'loaded':loaded,'outside':outside,'pageErrors':errors,'ops':ops,'failedResponses':failed_responses,'fixtureCollectionRequests':fixture_collection_requests};(out/'red-partial.json').write_text(json.dumps(red,ensure_ascii=False,indent=2),'utf8');print(json.dumps(red,ensure_ascii=True));raise
finally:
    if proc.poll() is None:proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close();proc.wait(timeout=20)
