"""Actual native worldbook advanced controls / role+tag choices, original store and restart."""
import json, os, subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();NODE=Path(sys.argv[2]).resolve(strict=True)
OUT.mkdir(parents=True,exist_ok=False)
env={k:os.environ[k] for k in ('SystemRoot','WINDIR','ComSpec','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData') if k in os.environ}
env['PATH']=str(NODE.parent)+r';C:\Windows\System32;C:\Windows';env['FROST_MANAGED_INSTALL']='1'
proc=subprocess.Popen([str(NODE),str(HERE/'native-workspace-fixture.mjs'),'--write','--world-advanced'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8',env=env,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
steps=[];outside=[];errors=[];origins=set()
def read():
    s=proc.stdout.readline()
    if not s:raise RuntimeError(proc.stderr.read()[:800])
    return json.loads(s)
def cmd(s):
    proc.stdin.write(s+'\n');proc.stdin.flush();return read()
def mark(s):steps.append(s);print('PASS '+s,flush=True)
try:
    initial=read();assert initial['withoutST'];origins.add(initial['origin'])
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge',headless=True,chromium_sandbox=True,env=env,args=['--disable-background-networking','--disable-component-update','--no-first-run','--disable-gpu'])
        c=browser.new_context(viewport={'width':1150,'height':900})
        def route(r):
            if any(r.request.url.startswith(x+'/') for x in origins):r.continue_()
            else:outside.append(r.request.url);r.abort()
        c.route('**/*',route);page=c.new_page();page.set_default_timeout(10000);page.on('pageerror',lambda e:errors.append(str(e)))
        def btn(s):return page.get_by_role('button',name=s,exact=True)
        def label(s):return page.locator('label.cw-native-search').filter(has=page.get_by_text(s,exact=True)).locator('input,select,textarea')
        def open_entry(info):
            page.goto(info['origin']+'/native/#launch='+info['ticket']);btn('世界书').click();label('选择世界书').select_option('A 世界书')
            page.get_by_role('button',name='原条目').click();page.get_by_text('高级触发与注入规则',exact=True).click()
        open_entry(initial)
        vals={'区分大小写':'true','匹配完整单词':'false','使用包含分组评分':'','包含分组：优先于其他条目':'true','匹配人设描述':'true','匹配角色描述':'true','匹配角色性格':'true','匹配角色深度指令':'true','匹配场景':'true','匹配创作者备注':'true','显示条目标题/备注':'true','注入位置':'7','角色与标签过滤方式':'exclude'}
        for k,v in vals.items():label(k).select_option(v)
        label('命名出口名称（模板 outlet::名称）').fill('合成出口');label('包含分组名称（逗号分隔）').fill('合成分组甲, 合成分组乙');label('包含分组权重（1–10000）').fill('357');label('自动化 ID（仅已具备的扩展可触发）').fill('合成扩展名')
        label('向量策略（使用本地可用扩展）').select_option('true');expect(label('恒定触发')).to_have_value('false')
        label('生成类型（不选则全部）').select_option(['normal','regenerate'])
        label('按角色文件标识过滤').select_option('actor-a');label('按账号标签过滤').select_option('tag-fixture')
        page.screenshot(path=str(OUT/'01-world-fields.png'),full_page=True);btn('保存条目').click();expect(page.locator('#status')).to_have_text('世界书条目已保存。')
        mark('ordinary input of original advanced rule families and exact old selected role/tag IDs')
        again=cmd('restart');origins.add(again['origin']);open_entry(again)
        for k,v in vals.items():expect(label(k)).to_have_value(v)
        for k,v in {'命名出口名称（模板 outlet::名称）':'合成出口','包含分组名称（逗号分隔）':'合成分组甲, 合成分组乙','包含分组权重（1–10000）':'357','自动化 ID（仅已具备的扩展可触发）':'合成扩展名','向量策略（使用本地可用扩展）':'true'}.items():expect(label(k)).to_have_value(v)
        assert label('生成类型（不选则全部）').evaluate('x=>[...x.selectedOptions].map(o=>o.value)')==['normal','regenerate']
        assert label('按角色文件标识过滤').evaluate('x=>[...x.selectedOptions].map(o=>o.value)')==['actor-a']
        assert label('按账号标签过滤').evaluate('x=>[...x.selectedOptions].map(o=>o.value)')==['tag-fixture']
        label('恒定触发').select_option('true');expect(label('向量策略（使用本地可用扩展）')).to_have_value('false')
        btn('取消编辑').click();page.get_by_role('button',name='原条目').click();page.get_by_text('高级触发与注入规则',exact=True).click();expect(label('向量策略（使用本地可用扩展）')).to_have_value('true')
        page.screenshot(path=str(OUT/'02-world-reopen.png'),full_page=True);mark('real fresh server reopens each unchanged old value; strategy mutual exclusion and cancel leaves original')
        assert not outside and not errors and cmd('snapshot')['providerCalls']==0
        c.close();browser.close()
    (OUT/'receipt.json').write_text(json.dumps({'scope':'ordinary native isolated synthetic Edge, independent native disk, no model','steps':steps,'outside':outside,'errors':errors,'restarted':True},ensure_ascii=False,indent=2),encoding='utf-8')
finally:
    if proc.poll() is None:
        proc.stdin.write('stop\n');proc.stdin.flush()
        try:proc.wait(timeout=15)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=5)
    if proc.returncode:print(proc.stderr.read()[:1000],file=sys.stderr)
