"""Real Edge + actual managed CLI with no SillyTavern/node_modules; synthetic original storage only."""
import json,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def mark(x):cases.append(x);print('PASS',x,flush=True)
def command(x):
    proc.stdin.write(x+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def shot(page,name):page.screenshot(path=str(OUT/(name+'.png')),full_page=True)
try:
    info=json.loads(proc.stdout.readline());assert info['withoutST'];initial=info['hashes']
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge',headless=True)
        ctx=browser.new_context(viewport={'width':1024,'height':600},device_scale_factor=1.5)
        allowed={info['origin']}
        blocked=[]
        def guard(route):
            if any(route.request.url.startswith(x+'/') for x in allowed):route.continue_()
            else:blocked.append(route.request.url);route.abort()
        ctx.route('**/*',guard)
        page=ctx.new_page();errors=[];page.on('pageerror',lambda e:(errors.append(str(e)),print('PAGEERROR',str(e),flush=True)))
        # Unauthorized browser tab cannot see any original content.
        page.goto(info['origin']+'/native/');expect(page.locator('#status')).to_contain_text('没有本次宿主启动授权');expect(page.get_by_text('合成主人')).to_have_count(0)
        mark('unauthenticated origin has no profile or data')
        page.goto(info['origin']+'/native/#launch='+info['ticket']);expect(page.locator('#page-title')).to_have_text('工作区')
        expect(page.get_by_text('你好，合成主人')).to_be_visible();assert '#launch=' not in page.url and '?' not in page.url
        expect(page.locator('button[data-page=history]')).to_be_disabled();shot(page,'01-native-home')
        mark('one-time launch fragment scrubbed, existing profile loaded')
        page.get_by_role('button',name='角色资料',exact=True).click();expect(page.get_by_role('heading',name='角色资料')).to_be_visible()
        page.get_by_role('searchbox',name='搜索角色卡文件').fill('actor-a');expect(page.locator('[data-role-id="actor-a.png"]')).to_be_visible();expect(page.locator('[data-role-id="actor-b.png"]')).to_have_count(0)
        page.locator('[data-role-id="actor-a.png"]').click();expect(page.locator('#page-title')).to_have_text('同名角色')
        expect(page.get_by_text('角色 A 原位描述')).to_be_visible();expect(page.get_by_text('角色 B 不应串入')).to_have_count(0)
        shot(page,'02-native-role');mark('real original V3 role card selected by stable file ID')
        page.get_by_role('button',name='查看已绑定主世界书：A 世界书').click();expect(page.get_by_text('真实原位世界书标记')).to_be_visible()
        page.get_by_role('button',name='返回角色资料').click();expect(page.get_by_text('角色 A 原位描述')).to_be_visible()
        page.get_by_role('button',name='查看聊天记录').click();expect(page.locator('[data-history-id="原历史.jsonl"]')).to_be_visible()
        page.locator('[data-history-id="原历史.jsonl"]').click();expect(page.get_by_text('A 原位消息 42',exact=True)).to_be_visible();expect(page.get_by_text('B 原位消息 4',exact=True)).to_have_count(0)
        page.get_by_role('button',name='更早消息').click();expect(page.get_by_text('A 原位消息 1',exact=True)).to_be_visible();expect(page.get_by_role('button',name='更早消息')).to_be_disabled()
        shot(page,'03-native-history');page.get_by_role('button',name='返回历史列表').click();expect(page.locator('[data-history-id="原历史.jsonl"]')).to_be_visible()
        page.get_by_role('button',name='返回角色资料').click();expect(page.get_by_text('角色 A 原位描述')).to_be_visible()
        page.get_by_role('button',name='返回首页').click();expect(page.locator('#page-title')).to_have_text('工作区')
        mark('actual history latest/older, role main worldbook, nested return and home')
        page.get_by_role('button',name='我的设定').click();expect(page.get_by_text('真实原位合成人设')).to_be_visible()
        page.get_by_role('button',name='返回首页').click()
        # browser refresh retains only ephemeral same-origin session; authored data remains on disk
        page.reload();expect(page.get_by_text('你好，合成主人')).to_be_visible()
        assert command('snapshot')['hashes']==initial;mark('persona read-only, same-process refresh, original files unchanged')
        # Actual Node process shut down and restarted, no ST present, original persisted data same.
        newer=command('restart');assert newer['withoutST'] and newer['runId']!=info['runId'] and newer['hashes']==initial
        allowed.add(newer['origin']);page.goto(newer['origin']+'/native/#launch='+newer['ticket']);expect(page.get_by_text('你好，合成主人')).to_be_visible()
        page.get_by_role('button',name='角色资料',exact=True).click();page.locator('[data-role-id="actor-b.png"]').click()
        expect(page.get_by_text('角色 B 不应串入')).to_be_visible();page.get_by_role('button',name='查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click()
        expect(page.get_by_text('B 原位消息 4',exact=True)).to_be_visible();expect(page.get_by_text('A 原位消息 42',exact=True)).to_have_count(0)
        page.get_by_role('button',name='返回首页').click();page.set_viewport_size({'width':390,'height':600})
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        assert page.get_by_role('button',name='角色资料',exact=True).bounding_box()['height']>=44
        shot(page,'04-native-restart-narrow');assert command('snapshot')['hashes']==initial
        assert not errors,errors;assert not blocked,blocked
        mark('actual process restart, two same-name roles isolated, short/narrow geometry and zero writes')
        ctx.close();browser.close()
    (OUT/'results.json').write_text(json.dumps({'mode':'actual managed synthetic Node CLI + real Edge; no ST or node_modules in program; not Tauri WebView2','cases':cases,'screenshots':4,'unchangedOriginalFiles':len(initial)},ensure_ascii=False,indent=2),encoding='utf-8')
finally:
    if proc.poll() is None:
        try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=10)
        except Exception:proc.terminate();proc.wait(timeout=10)
