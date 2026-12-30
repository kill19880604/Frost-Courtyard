"""Actual Edge native task, origin and physical cleanup; synthetic-only owner."""
import json,os,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve();NODE=Path(sys.argv[2]).resolve(strict=True)
OUT.mkdir(parents=True,exist_ok=False)
env={k:os.environ[k] for k in ('SystemRoot','WINDIR','ComSpec','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData') if k in os.environ}
env['PATH']=str(NODE.parent)+r';C:\Windows\System32;C:\Windows';env['FROST_MANAGED_INSTALL']='1'
proc=subprocess.Popen([str(NODE),str(HERE/'native-maintenance-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8',env=env,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
events=[];errors=[];outside=[]
def read():
    line=proc.stdout.readline()
    if not line: raise RuntimeError(proc.stderr.read()[:1200])
    return json.loads(line)
def snap():
    proc.stdin.write('snapshot\n');proc.stdin.flush();return read()
def mark(n):events.append(n);print('PASS '+n,flush=True)
try:
    info=read();assert info['synthetic'];origin=info['origin']
    with sync_playwright() as p:
        b=p.chromium.launch(channel='msedge',headless=True,chromium_sandbox=True,env=env,args=['--disable-background-networking','--disable-component-update','--no-first-run','--no-default-browser-check','--disable-gpu'])
        c=b.new_context(viewport={'width':1100,'height':900})
        def route(r):
            if r.request.url.startswith((origin+'/', 'blob:'+origin+'/', 'data:')):r.continue_()
            else:outside.append(r.request.url);r.abort()
        c.route('**/*',route);pg=c.new_page();pg.set_default_timeout(14000);pg.on('pageerror',lambda e:errors.append(str(e)))
        def btn(n):return pg.get_by_role('button',name=n,exact=True)
        pg.goto(origin+'/native/#launch='+info['ticket']);btn('任务与运行').click()
        web=pg.locator('.cw-task-row').filter(has_text='合成网页任务');expect(web).to_be_visible();expect(pg.get_by_text('当前QQ任务',exact=False)).to_be_visible();expect(pg.get_by_text('非当前QQ任务',exact=False)).to_have_count(0)
        expect(pg.get_by_text('本机原生隔离窗口',exact=False)).to_be_visible();pg.screenshot(path=str(OUT/'01-task-center.png'));mark('owner task list and ordinary runtime panel')
        web.get_by_role('button',name='返回所属会话',exact=True).click();expect(pg.get_by_text('A 原位消息 42',exact=False)).to_be_visible()
        btn('任务与运行').click();web.get_by_role('button',name='停止此任务',exact=True).click()
        expect(web).to_have_count(0);expect(btn('显示已完成')).to_be_visible();btn('显示已完成').click();expect(web).to_be_visible();expect(web).to_contain_text('已取消');assert snap()['web']=='cancelled' and snap()['current']=='running' and snap()['foreign']=='running';mark('actual origin navigation and one Web task stopped, two QQ tasks unaffected')
        btn('空间清理').click();expect(pg.get_by_text('合成可清理.png',exact=True)).to_be_visible();keep=pg.locator('.cw-cleanup-row').filter(has_text='合成引用.png');expect(keep).to_contain_text('仍有会话或备份引用');expect(keep.locator('input')).to_be_disabled()
        btn('选择当前列表').click();btn('删除所选').click();expect(pg.get_by_role('dialog')).to_be_visible();pg.screenshot(path=str(OUT/'02-clean-confirm.png'));btn('取消').click();assert snap()['unused'] and snap()['used']
        btn('删除所选').click();pg.get_by_role('dialog').get_by_role('button',name='删除',exact=True).click();expect(pg.locator('#status')).to_contain_text('已删除 1 个文件');assert not snap()['unused'] and snap()['used'];mark('actual physical cache delete after confirmation with referenced file preserved and cancel no mutation')
        assert not outside and not errors,(outside,errors);pg.screenshot(path=str(OUT/'03-clean-retained.png'));c.close();b.close()
    (OUT/'receipt.json').write_text(json.dumps({'synthetic':True,'realUserData':False,'events':events,'outside':outside,'errors':errors,'final':snap()},ensure_ascii=False,indent=2),encoding='utf-8')
except Exception:
    try:pg.screenshot(path=str(OUT/'red.png'));print(pg.locator('body').inner_text()[-1800:],flush=True)
    except Exception:pass
    raise
finally:
    if proc.poll() is None:
        proc.stdin.write('stop\n');proc.stdin.flush()
        try:proc.wait(timeout=15)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=5)
    if proc.returncode:print(proc.stderr.read()[:1200],file=sys.stderr)
