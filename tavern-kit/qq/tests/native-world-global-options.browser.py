"""Actual headless native global-world settings UI. Only fresh local synthetic fixture."""
import json, os, subprocess, sys
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve(); NODE=Path(sys.argv[2]).resolve(strict=True)
OUT.mkdir(parents=True,exist_ok=False)
env={k:os.environ[k] for k in ('SystemRoot','WINDIR','ComSpec','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData') if k in os.environ}
env['PATH']=str(NODE.parent)+r';C:\Windows\System32;C:\Windows';env['FROST_MANAGED_INSTALL']='1'
proc=subprocess.Popen([str(NODE),str(HERE/'native-workspace-fixture.mjs'),'--owned'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8',env=env,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
steps=[];outside=[];errors=[];requests=[];origins=set()
def read():
    s=proc.stdout.readline()
    if not s:raise RuntimeError(proc.stderr.read()[:800])
    return json.loads(s)
def cmd(s):
    proc.stdin.write(s+'\n');proc.stdin.flush();return read()
def mark(s):
    steps.append(s);print('PASS '+s,flush=True)
try:
    first=read();assert first['withoutST'];origins.add(first['origin'])
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge',headless=True,chromium_sandbox=True,env=env,args=['--disable-background-networking','--disable-component-update','--no-first-run','--disable-gpu'])
        ctx=browser.new_context(viewport={'width':1100,'height':850})
        def guard(r):
            if any(r.request.url.startswith(x+'/') for x in origins):r.continue_()
            else:outside.append(r.request.url);r.abort()
        ctx.route('**/*',guard); page=ctx.new_page();page.set_default_timeout(12000);page.on('pageerror',lambda e:errors.append(str(e)))
        page.on('request',lambda r:requests.append(r.post_data_json) if r.method=='POST' and r.url.endswith('/world-global-save') else None)
        btn=lambda text:page.get_by_role('button',name=text,exact=True)
        def panel(info):
            if info:page.goto(info['origin']+'/native/#launch='+info['ticket'])
            btn('世界书').click() if info else None
            btn('管理账号全局世界书').click()
            box=page.locator('[data-world-binding="global"]')
            expect(box.get_by_role('heading',name='账号全局世界书绑定')).to_be_visible()
            expect(box.get_by_role('group',name='全局世界书激活规则')).to_be_visible()
            return box
        box=panel(first)
        field=lambda k:box.get_by_label(k,exact=True)
        expect(field('扫描深度（消息数）')).to_have_value('2')
        expect(field('世界书上下文预算（%）')).to_have_value('25')
        expect(field('插入优先策略')).to_have_value('1')
        expect(field('扫描时包含发言人名')).to_be_checked()
        field('世界书上下文预算（%）').fill('101')
        expect(btn('返回世界书')).to_be_disabled()
        btn('保存账号全局世界书绑定').click()
        expect(box.get_by_role('status')).to_have_text('请检查世界书参数范围。')
        assert not requests
        mark('actual old defaults, dirty lock and local out-of-range validation without HTTP save')
        numbers={'扫描深度（消息数）':'4','世界书上下文预算（%）':'42','世界书绝对预算（0为不限）':'1234','最少激活条目数':'5','补扫最大深度（0为不限）':'6'}
        for k,v in numbers.items():field(k).fill(v)
        field('最大递归次数（0为不限）').fill('3');expect(field('最少激活条目数')).to_have_value('0')
        field('最少激活条目数').fill('5');expect(field('最大递归次数（0为不限）')).to_have_value('0')
        field('插入优先策略').select_option('2')
        toggles={'扫描时包含发言人名':False,'递归扫描':True,'区分大小写':True,'匹配完整单词':True,'使用包含分组评分':True,'超出世界书预算时提醒':True}
        for k,v in toggles.items():field(k).set_checked(v)
        box.locator('input[value="Lore"]').check()
        page.screenshot(path=str(OUT/'01-global-before-save.png'),full_page=True)
        btn('保存账号全局世界书绑定').click()
        expect(btn('管理账号全局世界书')).to_be_visible()
        assert len(requests)==1 and requests[0]['names']==['Lore']
        expected={'scanDepth':4,'budgetPercent':42,'budgetCap':1234,'minActivations':5,'minActivationDepthMax':6,'strategy':2,'includeNames':False,'recursive':True,'caseSensitive':True,'matchWholeWords':True,'groupScoring':True,'overflowAlert':True}
        assert requests[0]['activation']==expected,requests[0]['activation']
        mark('actual 13 old controls, bidirectional recursion/min mutual exclusion, atomic old names plus changed options')
        fresh=cmd('restart');origins.add(fresh['origin']);box=panel(fresh)
        field=lambda k:box.get_by_label(k,exact=True)
        for k,v in numbers.items():expect(field(k)).to_have_value(v)
        expect(field('最大递归次数（0为不限）')).to_have_value('0')
        expect(field('插入优先策略')).to_have_value('2')
        for k,v in toggles.items():
            if v:expect(field(k)).to_be_checked()
            else:expect(field(k)).not_to_be_checked()
        expect(box.locator('input[value="Lore"]')).to_be_checked()
        field('扫描深度（消息数）').fill('8')
        btn('放弃未保存选择并重新读取').click()
        expect(field('扫描深度（消息数）')).to_have_value('4')
        assert len(requests)==1
        page.screenshot(path=str(OUT/'02-global-reopened.png'),full_page=True)
        assert not outside and not errors and cmd('snapshot')['providerCalls']==0
        mark('separate native service reopen all selected values and discard leaves original revision; no inference')
        ctx.close();browser.close()
    (OUT/'receipt.json').write_text(json.dumps({'scope':'isolated no-ST synthetic native Headless Edge; no external or real data','steps':steps,'actualSaveCount':len(requests),'outside':outside,'errors':errors,'restarted':True},ensure_ascii=False,indent=2),encoding='utf8')
finally:
    if proc.poll() is None:
        proc.stdin.write('stop\n');proc.stdin.flush()
        try:proc.wait(timeout=15)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=5)
    if proc.returncode:print(proc.stderr.read()[:1000],file=sys.stderr)
