"""Actual native Edge + synthetic managed fixture: original reading controls,
live rendering, cancellation, CAS persistence and narrow/desktop reopen."""
import argparse, hashlib, json, os, subprocess, re
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect
P=argparse.ArgumentParser();P.add_argument('--node',required=True);P.add_argument('--out',required=True);a=P.parse_args()
HERE=Path(__file__).resolve().parent;SOURCE=HERE.parents[2];out=Path(a.out).resolve();out.mkdir(parents=True,exist_ok=False)
env={k:v for k,v in os.environ.items() if not k.upper().startswith(('FROST_NATIVE_','FROST_QA_NATIVE_','FROST_MANAGED_','TAVERN_DATA_DIR','TAVERN_WEB_DATA_DIR','NODE_OPTIONS','NODE_PATH'))}
proc=subprocess.Popen([a.node,str(HERE/'native-workspace-fixture.mjs'),'--write'],cwd=SOURCE,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
def info(action=None):
    if action:proc.stdin.write(action+'\n');proc.stdin.flush()
    line=proc.stdout.readline();assert line,'Synthetic managed fixture ended';d=json.loads(line);assert d['withoutST'] and urlparse(d['origin']).hostname=='127.0.0.1';return d
current=info();initial=current['hashes'];cases=[];errors=[];outside=[];assets={};ops=[];measurements={}
width_label='消息阅读宽度';font_label='阅读字号';blur_label='玻璃模糊强度';shadow_label='界面阴影强度';fast_label='快速界面（关闭玻璃模糊与实时光学效果）';reduced_label='减少动态效果'
try:
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking','--disable-features=OptimizationHints,MediaRouter'])
        def fresh(d,w=1536,h=850):
            ctx=browser.new_context(viewport={'width':w,'height':h},reduced_motion='no-preference');p=ctx.new_page();p.set_default_timeout(12000);origin=d['origin']
            def guard(r):
                if r.request.url.startswith((origin+'/','data:','blob:')):r.continue_()
                else:outside.append(urlparse(r.request.url).hostname);r.abort()
            p.route('**/*',guard);p.on('pageerror',lambda x:errors.append(str(x)))
            p.on('request',lambda r:ops.append(urlparse(r.url).path) if r.method=='POST' else None)
            def capture(r):
                n=urlparse(r.url).path.rsplit('/',1)[-1]
                if n in ('native-appearance.js','native-appearance.css') and r.status==200:assets.setdefault(n,[]).append(hashlib.sha256(r.body()).hexdigest())
            p.on('response',capture);p.goto(origin+'/native/#launch='+d['ticket'],wait_until='domcontentloaded');expect(p.get_by_text('你好，合成主人',exact=True)).to_be_visible();return ctx,p
        def history(p):
            p.locator('[data-page=roles]').click();p.locator('[data-role-id="actor-a.png"]').click();p.get_by_role('button',name='查看聊天记录',exact=True).click();p.locator('[data-history-id="原历史.jsonl"]').click();row=p.locator('[data-message-number]').first;expect(row).to_be_visible();return row
        def form(p):
            p.locator('[data-page=settings]').click();p.get_by_role('tab',name='格式').click();expect(p.get_by_label(width_label,exact=True)).to_be_visible();return p.locator('[data-read-example=true]')
        def css(x,k):return x.evaluate('(el,key)=>getComputedStyle(el).getPropertyValue(key)',k)
        def geom(row):return row.evaluate('el=>({width:el.getBoundingClientRect().width,left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,font:parseFloat(getComputedStyle(el).fontSize)})')
        def fill(p,label,v):x=p.get_by_label(label,exact=True);x.fill(str(v));expect(x).to_have_value(str(v))
        def choose_values(p):
            for label,v in [(width_label,35),(font_label,1.35),(blur_label,22),(shadow_label,4)]:fill(p,label,v)
            p.get_by_label(reduced_label,exact=True).check()
        def assert_saved(p):
            for label,v in [(width_label,'35'),(font_label,'1.35'),(blur_label,'22'),(shadow_label,'4')]:expect(p.get_by_label(label,exact=True)).to_have_value(v)
            expect(p.get_by_label(reduced_label,exact=True)).to_be_checked()
        ctx,p=fresh(current);row=history(p);before=geom(row);assert before['font']==15
        header=p.locator('#courtyard-header');old_blur=css(header,'backdrop-filter');old_shadow=css(header,'box-shadow');measurements['before']={'blur':old_blur,'shadow':old_shadow}
        sample=form(p);old_sample=geom(sample);choose_values(p)
        preview=geom(sample);assert preview['width']<old_sample['width'] and abs(preview['font']-20.25)<.05
        assert '26px' in css(header,'backdrop-filter') and css(header,'box-shadow')!=old_shadow
        expect(p.locator('body')).to_have_class(re.compile('reduced-motion'))
        fast=p.get_by_label(fast_label,exact=True);fast.check();expect(p.get_by_label(blur_label,exact=True)).to_be_disabled();assert css(header,'backdrop-filter')=='none';expect(header).to_have_attribute('data-cw-glass-lens','off');fast.uncheck();expect(p.get_by_label(blur_label,exact=True)).to_be_enabled();assert '26px' in css(header,'backdrop-filter')
        p.screenshot(path=str(out/'01-live-desktop.png'));cases.append('actual CSS reading width/font/glass/shadow, fast/reduced optical toggles immediate desktop')
        assert info('snapshot')['hashes']==initial
        p.get_by_role('button',name='放弃草稿并重新读取',exact=True).click();expect(p.get_by_label(width_label,exact=True)).to_have_value('50');expect(p.get_by_label(font_label,exact=True)).to_have_value('1');expect(p.locator('body')).not_to_have_class(re.compile('cw-native-(?:reading|font|blur|shadow)-custom|reduced-motion|no-blur'))
        if 'url(' in old_blur:expect(header).to_have_attribute('data-cw-glass-lens',re.compile('worker|sync'),timeout=8000)
        restored_blur=css(header,'backdrop-filter');restored_shadow=css(header,'box-shadow');measurements['afterCancel']={'blur':restored_blur,'shadow':restored_shadow};assert re.search(r'blur\([\d.]+px\)',restored_blur).group()==re.search(r'blur\([\d.]+px\)',old_blur).group();assert restored_shadow==old_shadow and ('url(' not in old_blur or 'url(' in restored_blur);assert info('snapshot')['hashes']==initial;cases.append('cancel reverts actual visual and all original synthetic bytes')
        choose_values(p);p.get_by_role('button',name='保存格式',exact=True).click();expect(p.get_by_text('已保存格式；下次打开仍使用此版本。')).to_be_visible();saved=info('snapshot')['hashes'];assert saved['0']!=initial['0'] and all(saved[k]==v for k,v in initial.items() if k!='0')
        row=history(p);desktop=geom(row);assert desktop['width']<before['width'] and abs(desktop['font']-20.25)<.05;p.screenshot(path=str(out/'02-saved-chat-desktop.png'));cases.append('saved appearance changes actual original history layout and only account settings file')
        ctx.close();current=info('restart');ctx,p=fresh(current,600,780);expect(p.locator('body')).to_have_class(re.compile('reduced-motion'))
        row=history(p);narrow=geom(row);assert narrow['left']>=0 and narrow['right']<=601 and abs(narrow['font']-20.25)<.05
        p.screenshot(path=str(out/'03-reopened-chat-narrow.png'));form(p);assert_saved(p);cases.append('new native server actual persisted original preference before settings at narrow width')
        fast=p.get_by_label(fast_label,exact=True);fast.check();expect(p.get_by_label(blur_label,exact=True)).to_be_disabled();p.get_by_role('button',name='保存格式',exact=True).click();expect(p.get_by_text('已保存格式；下次打开仍使用此版本。')).to_be_visible();ctx.close();current=info('restart');ctx,p=fresh(current,1366,768)
        assert css(p.locator('#courtyard-header'),'backdrop-filter')=='none';form(p);assert_saved(p);expect(p.get_by_label(fast_label,exact=True)).to_be_checked();expect(p.get_by_label(blur_label,exact=True)).to_be_disabled()
        final=info('snapshot');assert final['providerCalls']==0 and all(final['hashes'][k]==v for k,v in initial.items() if k!='0');ctx.close();browser.close();cases.append('fast mode persists across changed run, preserves saved blur value, makes zero model calls')
    pins={name:hashlib.sha256((SOURCE/'extensions/courtyard-workspace/native-workspace'/name).read_bytes()).hexdigest() for name in ('native-appearance.js','native-appearance.css')}
    assert all(name in assets and all(h==pin for h in assets[name]) for name,pin in pins.items()) and not errors and not outside
    result={'scope':'actual Native Web with real isolated Node HTTP and headless Edge, synthetic only','cases':cases,'assetPins':pins,'actualLoadedCounts':{k:len(v) for k,v in assets.items()},'before':before,'desktop':desktop,'narrow':narrow,'measurements':measurements,'originalNonSettingsFilesUnchanged':len(initial)-1,'providerCalls':0,'outsideAttempts':outside,'pageErrors':errors,'normalDesktop':False}
    (out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),'utf8');print(json.dumps(result,ensure_ascii=False))
except Exception as ex:
    (out/'red-partial.json').write_text(json.dumps({'failure':str(ex),'cases':cases,'outside':outside,'pageErrors':errors,'assets':assets,'operations':ops,'measurements':measurements},ensure_ascii=False,indent=2),'utf8');raise
finally:
    if proc.poll() is None:proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close();proc.wait(timeout=20)
