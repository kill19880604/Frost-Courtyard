"""Actual native HTML/JS + disposable HTTP fixture in headless Edge; no desktop or real profile."""
import argparse, hashlib, json, os, subprocess
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

P=argparse.ArgumentParser();P.add_argument('--node',required=True);P.add_argument('--out',required=True);a=P.parse_args()
root=Path(__file__).resolve().parents[1];out=Path(a.out).resolve();out.mkdir(parents=True,exist_ok=False)
node=Path(a.node).resolve(strict=True);fixture=root/'tavern-kit/qq/tests/native-workspace-fixture.mjs'
source=hashlib.sha256((root/'extensions/courtyard-workspace/native-workspace/history-panel.js').read_bytes()).hexdigest()
env={k:v for k,v in os.environ.items() if not k.upper().startswith(('FROST_NATIVE_','FROST_QA_NATIVE_','FROST_MANAGED_','TAVERN_DATA_DIR','TAVERN_WEB_DATA_DIR','NODE_OPTIONS','NODE_PATH'))}
proc=subprocess.Popen([str(node),str(fixture),'--write'],cwd=root,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0));
def info(command=None):
    if command is not None:proc.stdin.write(command+'\n');proc.stdin.flush()
    line=proc.stdout.readline();assert line, 'Synthetic fixture process failed: '+proc.stderr.read()[-1200:]
    data=json.loads(line);u=urlparse(data['origin']);assert u.scheme=='http' and u.hostname=='127.0.0.1' and data['withoutST'];return data
current=info();ops=[];outside=[];errors=[];loaded=[];cases=[]
try:
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking','--disable-features=OptimizationHints,MediaRouter'])
        def page_for(d):
            ctx=browser.new_context(viewport={'width':1366,'height':768});p=ctx.new_page();p.set_default_timeout(10000);origin=d['origin']
            def guard(r):
                u=r.request.url
                if u.startswith((origin+'/','blob:','data:')):r.continue_()
                else:outside.append(urlparse(u).hostname);r.abort()
            p.route('**/*',guard);p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:ops.append(urlparse(r.url).path) if r.method=='POST' else None)
            def capture(r):
                if urlparse(r.url).path.endswith('/history-panel.js') and r.status==200:loaded.append(hashlib.sha256(r.body()).hexdigest())
            p.on('response',capture);p.goto(origin+'/#launch='+d['ticket'],wait_until='domcontentloaded');expect(p.get_by_text('你好，合成主人',exact=True)).to_be_visible();return ctx,p
        def role(p,id):
            p.locator('[data-page="roles"]').click();p.locator('[data-role-id="'+id+'"]').click();p.get_by_role('button',name='查看聊天记录',exact=True).click()
        def open_solo(p):p.locator('[data-history-id="原历史.jsonl"]').click();expect(p.get_by_text('B 原位消息 1',exact=True)).to_be_visible()
        def show_recovery(p):
            p.get_by_role('button',name='导入与恢复角色历史',exact=True).click();p.get_by_role('button',name='查看已删除历史',exact=True).click()
        def confirm_restore(p):
            p.get_by_role('button',name='恢复到原名称…',exact=True).click();p.get_by_role('button',name='确认恢复原历史',exact=True).click()
        ctx,p=page_for(current);role(p,'actor-b.png');open_solo(p);p.get_by_role('button',name='导出与分支',exact=True).click()
        p.get_by_role('button',name='删除这份历史…',exact=True).click();p.get_by_role('button',name='确认删除并保留恢复件',exact=True).click()
        expect(p.get_by_text('没有匹配的原历史。',exact=True)).to_be_visible();show_recovery(p);expect(p.get_by_text('原历史.jsonl',exact=True)).to_be_visible()
        p.get_by_role('button',name='恢复到原名称…',exact=True).click();p.get_by_role('button',name='取消恢复',exact=True).click()
        assert ops.count('/native-api/history-recovery-restore')==0
        role(p,'actor-a.png');show_recovery(p);expect(p.get_by_text('当前范围没有可核对的删除备份。',exact=True)).to_be_visible()
        role(p,'actor-b.png');show_recovery(p);expect(p.get_by_text('原历史.jsonl',exact=True)).to_be_visible();p.screenshot(path=str(out/'solo-recovery-before.png'))
        confirm_restore(p);expect(p.get_by_text('B 原位消息 1',exact=True)).to_be_visible();assert ops.count('/native-api/history-recovery-restore')==1;cases.append('solo delete/cancel/other same-name role empty/explicit exact-name restore')
        p.locator('[data-page="recents"]').click();p.locator('[data-native-group="group-fixture"]').click();p.locator('[data-group-history="group-fixture"]').click();expect(p.get_by_text('群原文件，禁止写',exact=True)).to_be_visible()
        p.get_by_role('button',name='删除这份历史…',exact=True).click();p.get_by_role('button',name='确认删除并保留恢复件',exact=True).click();expect(p.locator('[data-group-history="group-fixture"]')).to_have_count(0)
        p.get_by_role('button',name='查看已删除历史',exact=True).click();expect(p.get_by_text('group-fixture.jsonl',exact=True)).to_be_visible();p.screenshot(path=str(out/'group-recovery-before.png'));confirm_restore(p)
        expect(p.get_by_text('群原文件，禁止写',exact=True)).to_be_visible();assert ops.count('/native-api/history-recovery-restore')==2;cases.append('same group delete and explicit original history restore')
        ctx.close();current=info('restart');ctx,p=page_for(current);role(p,'actor-b.png');open_solo(p)
        p.locator('[data-page="recents"]').click();p.locator('[data-native-group="group-fixture"]').click();p.locator('[data-group-history="group-fixture"]').click();expect(p.get_by_text('群原文件，禁止写',exact=True)).to_be_visible();p.screenshot(path=str(out/'group-reopened.png'))
        cases.append('new fixture server and new browser session read both exact named histories');ctx.close();browser.close()
    observed=info('snapshot');assert observed['providerCalls']==0 and not outside and not errors;assert len(loaded)>=2 and all(x==source for x in loaded)
    receipt={'scope':'actual native headless Edge + separate disposable source fixture only','cases':cases,'loadedHistoryPanelSHA256':source,'actualLoads':len(loaded),'restoreRequests':ops.count('/native-api/history-recovery-restore'),'deleteRequests':ops.count('/native-api/history-delete'),'realProviderCalls':observed['providerCalls'],'outsideAttempts':outside,'pageErrors':errors,'desktopOrRealData':False}
    (out/'result.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(receipt,ensure_ascii=False))
finally:
    if proc.poll() is None:
        proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close();proc.wait(timeout=20)
