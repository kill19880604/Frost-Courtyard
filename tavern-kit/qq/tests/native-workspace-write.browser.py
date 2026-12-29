"""Actual Edge + managed no-ST synthetic write and independent D4 fixture provider."""
import json,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def mark(x):cases.append(x);print('PASS',x,flush=True)
def command(x):proc.stdin.write(x+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def shot(page,name):page.screenshot(path=str(OUT/(name+'.png')),full_page=True)
try:
    info=json.loads(proc.stdout.readline());assert info['withoutST'];initial=info['hashes']
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge',headless=True)
        ctx=browser.new_context(viewport={'width':1024,'height':680},device_scale_factor=1.5)
        allowed={info['origin']};blocked=[]
        def guard(route):
            if any(route.request.url.startswith(x+'/') for x in allowed):route.continue_()
            else:blocked.append(route.request.url);route.abort()
        ctx.route('**/*',guard);page=ctx.new_page();errors=[];page.on('pageerror',lambda e:(errors.append(str(e)),print('PAGEERROR',str(e),flush=True)))
        page.goto(info['origin']+'/native/#launch='+info['ticket']);expect(page.get_by_text('合成写入候选')).to_be_visible()
        page.get_by_role('button',name='角色资料',exact=True).click();page.locator('[data-role-id="actor-a.png"]').click()
        page.get_by_role('button',name='新建聊天').click();expect(page.get_by_text('合成开场 A',exact=True)).to_be_visible()
        created=page.locator('#page-title').inner_text();assert created.startswith('新聊天-')
        page.get_by_role('button',name='编辑第 1 条').click();expect(page.get_by_role('textbox',name='消息正文')).to_have_value('合成开场 A')
        page.get_by_role('textbox',name='消息正文').fill('取消的开场');page.get_by_role('button',name='取消编辑').click()
        expect(page.get_by_text('合成开场 A',exact=True)).to_be_visible();expect(page.get_by_text('取消的开场',exact=True)).to_have_count(0)
        page.get_by_role('button',name='编辑第 1 条').click();page.get_by_role('textbox',name='消息正文').fill('独立编辑后的开场')
        page.get_by_role('button',name='保存原消息').click();expect(page.get_by_text('独立编辑后的开场',exact=True)).to_be_visible()
        shot(page,'01-native-write');mark('new original-format session, full edit, cancel and durable save')
        page.get_by_role('button',name='返回历史列表').click();page.locator('[data-history-id="原历史.jsonl"]').click();expect(page.get_by_text('A 原位消息 42',exact=True)).to_be_visible()
        page.get_by_role('button',name='编辑第 42 条').click();page.get_by_role('textbox',name='消息正文').fill('冲突草稿另存')
        advanced=command('advance-a');page.get_by_role('button',name='保存原消息').click();expect(page.locator('#status')).to_contain_text('草稿仍在')
        expect(page.get_by_role('textbox',name='消息正文')).to_have_value('冲突草稿另存');shot(page,'02-native-conflict')
        page.get_by_role('button',name='另存为新会话').click();expect(page.get_by_text('冲突草稿另存',exact=True)).to_be_visible()
        assert page.locator('#page-title').inner_text().startswith('另存-')
        page.get_by_role('button',name='返回历史列表').click();page.locator('[data-history-id="原历史.jsonl"]').click();expect(page.get_by_text('另一窗口新记录',exact=True)).to_be_visible()
        assert command('snapshot')['hashes']==advanced['hashes']
        mark('visible stale conflict retains draft; explicit copy preserves newer original')
        page.get_by_role('button',name='返回首页').click();page.get_by_role('button',name='角色资料',exact=True).click();page.locator('[data-role-id="native-fixture.png"]').click()
        page.get_by_role('button',name='新建聊天').click();expect(page.get_by_text('合成独立开场',exact=True)).to_be_visible()
        generated=page.locator('#page-title').inner_text()
        page.get_by_role('textbox',name='合成文本请求').fill('浏览器合成请求');page.get_by_role('button',name='发送合成请求').click()
        expect(page.get_by_text('合成回复：浏览器合成请求',exact=True)).to_be_visible(timeout=10000)
        assert command('snapshot')['providerCalls']==1;shot(page,'03-native-generation')
        mark('actual D4 independent bound prompt and SSE fixture completed, standard two rows persisted')
        page.get_by_role('textbox',name='合成文本请求').fill('停止合成请求');page.get_by_role('button',name='发送合成请求').click()
        expect(page.locator('p.cw-native-message')).to_have_text('合成')
        page.get_by_role('button',name='停止合成生成').click();expect(page.locator('#status')).to_contain_text('不会自动重发',timeout=10000)
        page.get_by_role('button',name='返回历史列表').click();page.locator('[data-history-id="'+generated+'"]').click()
        expect(page.get_by_text('合成回复：浏览器合成请求',exact=True)).to_be_visible();expect(page.get_by_text('停止合成请求',exact=True)).to_have_count(0)
        mark('actual stop preserves last complete history, no partial rows or auto resend')
        newer=command('restart');allowed.add(newer['origin']);assert newer['withoutST'] and newer['runId']!=info['runId']
        page.goto(newer['origin']+'/native/#launch='+newer['ticket']);page.get_by_role('button',name='角色资料',exact=True).click();page.locator('[data-role-id="native-fixture.png"]').click()
        page.get_by_role('button',name='查看聊天记录').click();page.locator('[data-history-id="'+generated+'"]').click()
        expect(page.get_by_text('合成回复：浏览器合成请求',exact=True)).to_be_visible()
        assert command('snapshot')['providerCalls']==0
        page.set_viewport_size({'width':390,'height':600});assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        assert page.get_by_role('button',name='发送合成请求').bounding_box()['height']>=44
        shot(page,'04-native-write-restart');assert not errors,errors;assert not blocked,blocked
        mark('actual process restart persisted reply and no replay; narrow controls reachable')
        ctx.close();browser.close()
    (OUT/'results.json').write_text(json.dumps({'mode':'actual no-ST managed synthetic CLI + real Edge + D4 scoped prompt/provider + loopback fake SSE only','cases':cases,'screenshots':4},ensure_ascii=False,indent=2),encoding='utf-8')
finally:
    if proc.poll() is None:
        try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=10)
        except Exception:proc.terminate();proc.wait(timeout=10)
