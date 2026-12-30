"""Actual native drawing workbench custom archive + same local HTTP service;
synthetic data exclusively, no drawing/model request or desktop launch."""
import argparse, hashlib, json, os, subprocess
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
P=argparse.ArgumentParser();P.add_argument('--node',required=True);P.add_argument('--out',required=True);a=P.parse_args()
HERE=Path(__file__).resolve().parent;source=HERE.parents[2];out=Path(a.out).resolve();out.mkdir(parents=True,exist_ok=False)
env={k:v for k,v in os.environ.items() if not k.upper().startswith(('FROST_NATIVE_','FROST_QA_NATIVE_','FROST_MANAGED_','TAVERN_DATA_DIR','TAVERN_WEB_DATA_DIR','NODE_OPTIONS','NODE_PATH'))}
proc=subprocess.Popen([a.node,str(HERE/'native-workspace-fixture.mjs'),'--write'],cwd=source,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
def info(c=None):
    if c:proc.stdin.write(c+'\n');proc.stdin.flush()
    line=proc.stdout.readline();assert line,'Synthetic native archive fixture process ended';d=json.loads(line);assert d['withoutST'] and urlparse(d['origin']).hostname=='127.0.0.1';return d
current=info();initial=current['hashes'];cases=[];ops=[];outside=[];errors=[];loaded=[];responses=[]
try:
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking','--disable-features=OptimizationHints,MediaRouter'])
        def fresh(d):
            ctx=browser.new_context(viewport={'width':1366,'height':900});p=ctx.new_page();p.set_default_timeout(12000);origin=d['origin']
            def guard(r):
                if r.request.url.startswith((origin+'/','data:','blob:')):r.continue_()
                else:outside.append(urlparse(r.request.url).hostname);r.abort()
            p.route('**/*',guard);p.on('pageerror',lambda x:errors.append(str(x)));p.on('request',lambda r:ops.append(urlparse(r.url).path) if r.method=='POST' else None)
            def capture(r):
                n=urlparse(r.url).path
                if n.endswith('/drawing-archive-panel.js') and r.status==200:loaded.append(hashlib.sha256(r.body()).hexdigest())
                if n.startswith('/native-api/tools-drawing-archive-') and r.status>=400:responses.append({'path':n,'status':r.status})
            p.on('response',capture);p.goto(origin+'/native/#launch='+d['ticket'],wait_until='domcontentloaded');expect(p.get_by_text('你好，合成主人',exact=True)).to_be_visible();p.locator('[data-page=tools]').click();archive=p.locator('[data-native-drawing-archive=v1]');expect(archive).to_be_visible();archive.get_by_text('自建角色档案 · 名称自动匹配',exact=True).click();expect(archive.get_by_text('已读取 '+('0' if len(cases)==0 else '2')+' 份原位自建角色档案。',exact=True)).to_be_visible();return ctx,p,archive
        def row(root,name):return root.locator('[data-archive-id]').filter(has_text=name)
        def create(root,name,work,hair):
            root.get_by_role('button',name='新建角色档案',exact=True).click();root.get_by_label('中文角色名',exact=True).fill(name);root.get_by_label('作品',exact=True).fill(work);root.get_by_label('发型、发色与眼睛',exact=True).fill(hair);root.get_by_label('身份与体型',exact=True).fill('合成外观');root.get_by_label('上身服装',exact=True).fill('合成白衣');root.get_by_role('button',name='保存角色档案',exact=True).click();expect(row(root,name)).to_be_visible()
        ctx,p,root=fresh(current);expect(root.get_by_text('尚未新增自建角色档案。')).to_be_visible()
        root.get_by_role('button',name='新建角色档案',exact=True).click();root.get_by_label('中文角色名',exact=True).fill('取消的合成影子');root.get_by_role('button',name='取消档案编辑',exact=True).click();expect(root.get_by_text('尚未新增自建角色档案。')).to_be_visible();assert not any(x.endswith('/tools-drawing-archive-save') for x in ops)
        create(root,'合成银辉','合成作品甲','银发紫眼');create(root,'合成紫风','合成作品乙','浅紫双目');cases.append('actual empty read, cancelled draft no write, two original six-slot archive creations')
        root.get_by_label('搜索自建角色档案',exact=True).fill('作品甲');expect(row(root,'合成银辉')).to_be_visible();expect(row(root,'合成紫风')).to_have_count(0);root.get_by_label('搜索自建角色档案',exact=True).fill('')
        p.get_by_label('画面需求',exact=True).fill('画面中的合成银辉站在窗边');expect(root.get_by_text('本次自动／主动带入：自动命中 · 合成银辉',exact=True)).to_be_visible()
        root.get_by_label('主动选择 合成紫风 · 合成作品乙',exact=True).check();expect(root.get_by_text('本次自动／主动带入：主动选择 · 合成紫风、自动命中 · 合成银辉',exact=True)).to_be_visible();p.screenshot(path=str(out/'01-pinned-and-auto-archive.png'));cases.append('automatic role-name match and explicit checked pin both included, pin priority, search by work')
        row(root,'合成银辉').get_by_role('button',name='编辑档案',exact=True).click();root.get_by_label('发型、发色与眼睛',exact=True).fill('取消的其他眼色');root.get_by_role('button',name='取消档案编辑',exact=True).click();expect(row(root,'合成银辉')).to_contain_text('银发紫眼')
        row(root,'合成银辉').get_by_role('button',name='编辑档案',exact=True).click();root.get_by_label('发型、发色与眼睛',exact=True).fill('银发金眼');root.get_by_role('button',name='保存角色档案',exact=True).click();expect(row(root,'合成银辉')).to_contain_text('银发金眼');cases.append('explicit edit changes exact original slot;取消 does not write')
        row(root,'合成紫风').get_by_role('button',name='删除档案…',exact=True).click();root.get_by_role('button',name='取消删除',exact=True).click();expect(row(root,'合成紫风')).to_be_visible()
        row(root,'合成紫风').get_by_role('button',name='删除档案…',exact=True).click();root.get_by_role('button',name='确认删除该角色档案',exact=True).click();expect(row(root,'合成紫风')).to_have_count(0)
        root.get_by_role('button',name='撤销最近删除…',exact=True).click();root.get_by_role('button',name='确认恢复已删除档案',exact=True).click();expect(row(root,'合成紫风')).to_contain_text('浅紫双目');p.screenshot(path=str(out/'02-undo-original-archive.png'));cases.append('explicit delete confirmation, no write on cancel, same-window undo restores original stored record')
        ctx.close();current=info('restart');ctx,p,root=fresh(current);expect(row(root,'合成银辉')).to_contain_text('银发金眼');expect(row(root,'合成紫风')).to_contain_text('浅紫双目');expect(root.get_by_label('主动选择 合成紫风 · 合成作品乙',exact=True)).not_to_be_checked()
        p.get_by_label('画面需求',exact=True).fill('合成银辉');expect(root.get_by_text('本次自动／主动带入：自动命中 · 合成银辉',exact=True)).to_be_visible();ctx.close();browser.close();cases.append('real restarted native process has both original records/edited slot and no stale pins')
    final=info('snapshot');pin=hashlib.sha256((source/'extensions/courtyard-workspace/native-workspace/drawing-archive-panel.js').read_bytes()).hexdigest();assert loaded and all(x==pin for x in loaded)
    # An already-dispatched read-only match may be refused by the real CAS
    # during an edit. That is a safe stale read, not a failed mutation; the
    # final new matching UI above must still reflect the confirmed new version.
    assert final['hashes']==initial and final['providerCalls']==0 and not outside and not errors and all(x=={'path':'/native-api/tools-drawing-archive-match','status':409} for x in responses)
    result={'scope':'actual owned native drawing workbench and same local synthetic archive HTTP; headless Edge','cases':cases,'loadedAssetSha256':pin,'actualLoads':len(loaded),'unchangedOriginalFixtureFiles':len(initial),'providerCalls':0,'pageErrors':errors,'outsideAttempts':outside,'staleReadOnlyMatchRefusals':responses,'normalDesktop':False}
    (out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),'utf8');print(json.dumps(result,ensure_ascii=False))
except Exception as e:
    (out/'red-partial.json').write_text(json.dumps({'failure':str(e),'cases':cases,'ops':ops,'outside':outside,'pageErrors':errors,'responses':responses,'loaded':loaded},ensure_ascii=False,indent=2),'utf8');raise
finally:
    if proc.poll() is None:proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close();proc.wait(timeout=20)
