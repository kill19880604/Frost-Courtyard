"""Actual native original first-run UI in the real isolated Windows Edge; no real models."""
import json,os,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();NODE=Path(sys.argv[2]).resolve(strict=True)
OUT.mkdir(parents=True,exist_ok=False)
env={k:os.environ[k] for k in ('SystemRoot','WINDIR','ComSpec','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData') if k in os.environ}
env['PATH']=str(NODE.parent)+r';C:\Windows\System32;C:\Windows';env['FROST_MANAGED_INSTALL']='1'
proc=subprocess.Popen([str(NODE),str(HERE/'native-workspace-fixture.mjs'),'--write','--first-run'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8',env=env,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
events=[];errors=[];outside=[];origins=set()
def read():
    s=proc.stdout.readline()
    if not s:raise RuntimeError(proc.stderr.read()[:1000])
    return json.loads(s)
def cmd(name):
    proc.stdin.write(name+'\n');proc.stdin.flush();return read()
def mark(msg):events.append(msg);print('PASS '+msg,flush=True)
try:
    info=read();origins.add(info['origin']);assert info['withoutST'];before=info['hashes']
    with sync_playwright() as p:
        b=p.chromium.launch(channel='msedge',headless=True,chromium_sandbox=True,env=env,args=['--disable-background-networking','--disable-component-update','--no-first-run','--disable-gpu'])
        c=b.new_context(viewport={'width':1024,'height':600})
        def route(r):
            if any(r.request.url.startswith(o+'/') for o in origins):r.continue_()
            else:outside.append(r.request.url);r.abort()
        c.route('**/*',route);pg=c.new_page();pg.on('pageerror',lambda e:errors.append(str(e)));pg.set_default_timeout(12000)
        pg.goto(info['origin']+'/native/#launch='+info['ticket'])
        dialog=pg.locator('#cw-first-run');expect(dialog).to_be_visible();expect(pg.get_by_role('button',name='角色资料',exact=True)).to_be_disabled()
        assert dialog.locator('style').count()==0;assert 400<=dialog.bounding_box()['width']<=450;assert dialog.locator('select option').count()==18
        pg.screenshot(path=str(OUT/'01-first-run-1024.png'));mark('old original Frost dialog with CSP self CSS and 18 choices, normal navigation disabled')
        pg.set_viewport_size({'width':390,'height':600});assert dialog.bounding_box()['width']<=390;expect(dialog.locator('button[type=submit]')).to_be_visible()
        dialog.locator('input').fill('');dialog.locator('button[type=submit]').click();expect(dialog.locator('[role=status]')).to_contain_text('1 至 64');assert cmd('snapshot')['hashes']==before
        pg.screenshot(path=str(OUT/'02-first-run-phone.png'));mark('actual mobile field, invalid name leaves original bytes unchanged')
        dialog.locator('input').fill('合成首启主人');dialog.locator('select').select_option('zh-cn')
        dialog.locator('button[type=submit]').click();expect(pg.get_by_text('你好，合成首启主人',exact=True)).to_be_visible(timeout=15000)
        expect(pg.locator('#cw-first-run')).to_have_count(0);expect(pg.get_by_role('button',name='角色资料',exact=True)).to_be_enabled()
        assert pg.evaluate("localStorage.getItem('language')")=='zh-cn'
        after=cmd('snapshot')['hashes'];assert after['0']!=before['0'] and all(after[k]==before[k] for k in before if k!='0')
        mark('explicit identity saves and fresh reload opens same original account, only settings changed')
        info2=cmd('restart');origins.add(info2['origin']);assert info2['hashes']==after;pg.goto(info2['origin']+'/native/#launch='+info2['ticket'])
        expect(pg.get_by_text('你好，合成首启主人',exact=True)).to_be_visible();expect(pg.locator('#cw-first-run')).to_have_count(0);assert cmd('snapshot')['providerCalls']==0
        pg.screenshot(path=str(OUT/'03-reopened.png'));mark('fresh native server reopens initialized account with original data intact')
        assert not outside and not errors,(outside,errors);c.close();b.close()
    (OUT/'receipt.json').write_text(json.dumps({'events':events,'synthetic':True,'outside':outside,'errors':errors,'screenshots':3},ensure_ascii=False,indent=2),encoding='utf-8')
finally:
    if proc.poll() is None:
        proc.stdin.write('stop\n');proc.stdin.flush()
        try:proc.wait(timeout=15)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=5)
    if proc.returncode:print(proc.stderr.read()[:1000],file=sys.stderr)
