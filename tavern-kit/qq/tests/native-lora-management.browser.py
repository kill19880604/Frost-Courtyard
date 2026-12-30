"""Actual no-ST native LoRA management. Fresh local synthetic weights and bridge; no engines, downloads or external requests."""
import json,os,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();NODE=Path(sys.argv[2]).resolve(strict=True)
OUT.mkdir(parents=True,exist_ok=False)
env={k:os.environ[k] for k in ('SystemRoot','WINDIR','ComSpec','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData') if k in os.environ}
env['PATH']=str(NODE.parent)+r';C:\Windows\System32;C:\Windows';env['FROST_MANAGED_INSTALL']='1'
proc=subprocess.Popen([str(NODE),str(HERE/'native-lora-management-ui-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8',env=env,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
steps=[];outside=[];errors=[];origins=set()
def read():
    while True:
        line=proc.stdout.readline()
        if not line:raise RuntimeError(proc.stderr.read()[:1000])
        try:return json.loads(line)
        except json.JSONDecodeError:pass
def cmd(x):
    proc.stdin.write(x+'\n');proc.stdin.flush();return read()
def mark(x):steps.append(x);print('PASS '+x,flush=True)
try:
    initial=read();origins.add(initial['origin']);assert initial['withoutST'];before=cmd('snapshot')
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge',headless=True,chromium_sandbox=True,env=env,args=['--disable-background-networking','--disable-component-update','--no-first-run','--disable-gpu'])
        ctx=browser.new_context(viewport={'width':1230,'height':880})
        def guard(r):
            if any(r.request.url.startswith(o+'/') for o in origins) or r.request.url.startswith(('blob:','data:')):r.continue_()
            else:outside.append(r.request.url);r.abort()
        ctx.route('**/*',guard);page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(14000)
        btn=lambda s:page.get_by_role('button',name=s,exact=True)
        def boot(info):
            page.goto(info['origin']+'/native/#launch='+info['ticket']);expect(page.get_by_text('你好，合成主人',exact=True)).to_be_visible()
            btn('角色资料').click();page.locator('[data-role-id="actor-a.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click()
            expect(page.locator('#page-title')).to_have_text('原历史.jsonl');btn('创作工具').click()
            expect(page.locator('[data-native-tools]')).to_be_visible()
        def panel():
            d=page.locator('[data-native-lora-management]');d.locator('summary').first.click();expect(d.locator('.cw-lora-shelf button')).to_have_count(2);return d
        boot(initial);engine=page.get_by_label('绘图模型 / 档位');engine.select_option('anima-turbo');slot=page.locator('.tool-loras > .tool-fields').first
        select=slot.locator('select');strength=slot.locator('input[type=number]');trigger=slot.locator('input[type=text]')
        select.select_option('anima/paper.safetensors');strength.fill('0');trigger.fill('neutral zero');trigger.blur()
        manager=panel();active=manager.locator('.cw-lora-active-card');expect(active.locator('input[type=number]')).to_have_value('0');expect(active.locator('.cw-lora-trigger')).to_have_value('neutral zero')
        expect(active.locator('img')).to_be_visible();expect(active.locator('img')).to_have_js_property('naturalWidth',1)
        active.locator('input[type=number]').fill('0.5');active.locator('input[type=number]').blur();expect(strength).to_have_value('0.5')
        active.locator('input[type=number]').fill('0');active.locator('input[type=number]').blur();expect(strength).to_have_value('0')
        active.locator('.cw-lora-trigger').fill('neutral saved');expect(trigger).to_have_value('neutral saved')
        active.locator('select').select_option('style')
        with page.expect_response(lambda r:r.url.endswith('/native-api/tools-loras') and r.ok) as refreshed:active.get_by_role('button',name='记住配置').click()
        refreshed_items=refreshed.value.json()['data']['items'];assert next(x for x in refreshed_items if x['name']=='anima/paper.safetensors')['defaultStrength']==0
        expect(active.get_by_role('button',name='已记住')).to_be_visible()
        saved=cmd('snapshot');assert saved['store']['overrides']['anima/paper.safetensors']['defaultStrength']==0 and saved['store']['overrides']['anima/paper.safetensors']['trigger']=='neutral saved' and saved['store']['overrides']['anima/paper.safetensors']['kind']=='style'
        assert saved['store']['unknown']==before['store']['unknown']
        select.select_option('');select.select_option('anima/paper.safetensors');expect(strength).to_have_value('0');expect(trigger).to_have_value('neutral saved')
        expect(active.locator('input[type=number]')).to_have_value('0')
        engine.select_option('anima-3.8b');expect(select).to_have_value('anima/paper.safetensors');expect(active.locator('input[type=number]')).to_have_value('0')
        expect(manager.locator('.cw-lora-warn')).to_contain_text('不兼容');engine.select_option('anima-turbo')
        page.screenshot(path=str(OUT/'01-two-surfaces-zero.png'),full_page=True);mark('both actual old slots and graphical manager preserve exact zero, trigger and saved default, thumbnail bytes and family mismatch warning')
        chat=manager.locator('.cw-lora-chat-bind');expect(chat).to_be_visible();expect(chat).to_contain_text('actor-a')
        chat.locator('select').select_option('anima/paper.safetensors');chat.locator('input').fill('0.7');chat.get_by_role('button',name='保存聊天绑定').click();expect(chat.get_by_role('button',name='已保存')).to_be_visible()
        linked=cmd('snapshot');assert linked['bindings'][0]['strength']==0.7 and linked['bindings'][0]['trigger']=='neutral saved' and linked['bindings'][1] is None
        manager.locator('.cw-lora-import summary').click();expect(manager.get_by_role('button',name='魔搭直连下载')).to_be_disabled();expect(manager.locator('.cw-lora-import-status')).to_contain_text('尚未取得批准')
        page.screenshot(path=str(OUT/'02-binding-disabled-download.png'),full_page=True);mark('actual Web actor A chat binding on canonical original store, actor B not bound; unapproved real download explicitly unavailable')
        fresh=cmd('restart');origins.add(fresh['origin']);boot(fresh);engine.select_option('anima-turbo');manager=panel();chat=manager.locator('.cw-lora-chat-bind')
        expect(chat.locator('select')).to_have_value('anima/paper.safetensors');expect(chat.locator('input')).to_have_value('0.7')
        chat.locator('select').select_option('');chat.get_by_role('button',name='保存聊天绑定').click();expect(chat.get_by_role('button',name='已保存')).to_be_visible()
        final=cmd('snapshot');assert final['bindings']==[None,None] and final['weights']==before['weights'] and final['modelCalls']==0 and final['engineCalls']==0
        assert not outside and not errors,(outside,errors)
        page.screenshot(path=str(OUT/'03-reopen-unbind.png'),full_page=True);mark('fresh real native service retains binding and explicit unbind does not touch either weight or call any engine')
        ctx.close();browser.close()
    (OUT/'receipt.json').write_text(json.dumps({'steps':steps,'synthetic':True,'outside':outside,'errors':errors,'engines':0,'model':0,'weightsUnchanged':True},ensure_ascii=False,indent=2),encoding='utf8')
finally:
    if proc.poll() is None:
        proc.stdin.write('stop\n');proc.stdin.flush()
        try:proc.wait(timeout=15)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=5)
    if proc.returncode:print(proc.stderr.read()[:1000],file=sys.stderr)
