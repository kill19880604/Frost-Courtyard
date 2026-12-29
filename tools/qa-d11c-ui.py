"""D1.1-C G2; verified loopback WebView2 from a frozen synthetic candidate only.
No production port, data, real optimizer, model or rendering job is contacted.
"""
import argparse, json, hashlib, subprocess, sys, time
sys.dont_write_bytecode=True
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

p = argparse.ArgumentParser()
for arg in ('cdp','origin','qa-root','out'): p.add_argument('--'+arg, required=True)
p.add_argument('--budget-ms',type=int,default=18000)
p.add_argument('--reset-known-qa-page',action='store_true',help='Reset only an already verified synthetic QA WebView after a harness failure.')
p.add_argument('--extended',action='store_true',help='P07 extra geometry, fixture drafts, themes and all five real setting panels; never submits a job')
p.add_argument('--program',help='Actual installed and receipted synthetic B slot only')
args=p.parse_args()
if args.extended: import qa_d11c_extended as extended
qa=Path(args.qa_root).resolve(strict=True); out=Path(args.out).resolve()
install=Path(__file__).resolve().parents[2]
qa_parent=(install/'Cache/S0-QA').resolve(strict=True)
assert qa.parent==qa_parent and qa!=qa_parent
if args.program:
    from qa_managed_fixture import checked
    program=checked(args.program,qa,out)['program']
else:
    program=qa/'App'
    assert out.is_relative_to(qa) and not out.is_relative_to(program)
    assert (qa/'qa-candidate.json').is_file(), 'Missing synthetic code-only candidate receipt'
exe=(program/'Frost Courtyard.exe').resolve(strict=True)
assert exe.parent==program
out.mkdir(exist_ok=True,parents=True)
def loopback(s):
    u=urlsplit(s)
    assert u.scheme=='http' and u.hostname=='127.0.0.1' and u.port and u.port>=10240 and u.path in ('','/') and not (u.username or u.query or u.fragment)
    return u.port
cdpport=loopback(args.cdp); webport=loopback(args.origin)
assert webport!=cdpport
check="$ProgressPreference='SilentlyContinue';$p=(Get-NetTCPConnection -State Listen -LocalPort "+str(cdpport)+" -ErrorAction Stop|Select-Object -First 1).OwningProcess; $list=@();for($i=0;$i -lt 12 -and $p;$i++) {$w=Get-CimInstance Win32_Process -Filter ('ProcessId='+$p);if(-not $w){break};$list+=@([pscustomobject]@{image=$w.ExecutablePath;pid=$w.ProcessId});$p=$w.ParentProcessId};ConvertTo-Json -Compress -InputObject $list"
proc=json.loads(subprocess.check_output(['pwsh','-NoProfile','-Command',check],encoding='utf-8-sig'))
assert any(r.get('image') and Path(r['image']).resolve()==exe for r in proc), 'Debug listener not owned by QA executable'
assert Path(proc[0]['image']).name.lower() in ('msedgewebview2.exe','frost courtyard.exe')
forbidden_attempts=[]
counts={'loras':0,'latest':0,'wake':0}; modes={'catalog':'two','latest':'error'}; errors=[]
def brief(item,family):return dict(key=item,name=item,alias='测试 '+family,family=family,kind='style',sizeMB=1,hasThumb=False,trigger='',defaultStrength=.75)
def intercept(route):
    u=urlsplit(route.request.url)
    assert u.hostname=='127.0.0.1' and u.port and u.port>=10240, 'Unexpected non-QA drawing endpoint'
    if u.path=='/api/drawing/encoders' and 'wake=0' not in u.query:counts['wake']+=1
    if args.extended and route.request.method=='POST' and u.path in ('/api/drawing/start','/api/drawing/compare/start'):
        forbidden_attempts.append(u.path);return route.abort()
    if route.request.method!='GET':return route.continue_()
    # Legacy same-machine origin policy remains intact; patch only these read-only fixture GETs.
    if u.path=='/api/drawing/loras':
        counts['loras']+=1; mode=modes['catalog']; status=503 if mode=='error' else 200
        value=({'error':'测试目录暂离线'} if status!=200 else {'loras':([brief('fixture-moss.safetensors','moss'),brief('fixture-anima.safetensors','anima')] if mode=='two' else []),'chatBindings':{}})
    elif args.extended and u.path=='/api/drawing/drafts':
        status=200;value={'items':[extended.controlled_draft()],'warnings':[]} if 'details=1' in u.query else [extended.controlled_draft()]
    elif u.path=='/api/drawing/latest':
        counts['latest']+=1;status=503 if modes['latest']=='error' else 200
        value={'error':'测试最近任务暂离线'} if status!=200 else None
    else:return route.continue_()
    route.fulfill(status=status,content_type='application/json',body=json.dumps(value),headers={'Access-Control-Allow-Origin':args.origin.rstrip('/'),'Vary':'Origin','Access-Control-Allow-Credentials':'true'})
def bbox(el):
    b=el.bounding_box();assert b is not None
    return (round(b['x']+b['width']/2), round(b['y']+b['height']/2))
def test(pg,session):
    pg.set_default_timeout(args.budget_ms)
    pg.route('**/api/drawing/**',intercept)
    if args.extended:
        def no_write(r):
            if r.request.method=='POST':forbidden_attempts.append('model-writing');return r.abort()
            return r.continue_()
        pg.route('**/api/agy/drawing',no_write)
    extra={}
    nav=pg.locator('#cw-drawing-nav');nav.wait_for(state='visible')
    assert not pg.locator('#cw-first-run-dialog:visible').count(), 'Expected initialized profile'
    nav.click()
    root=pg.locator('#cw-drawing')
    shelf=root.locator('.cw-lora-host')
    expect(shelf).to_have_attribute('data-load-state','ready')
    expect(root.locator('[data-section="latest"]')).to_contain_text('最近绘图')
    details=root.locator('details.cw-drawing-loras')
    summary=details.locator(':scope > summary')
    expect(summary).to_have_count(1)
    if not details.evaluate('e=>e.open'):summary.click()
    expect(shelf.locator('.cw-lora-item')).to_have_count(2)
    assert counts['loras']==1,counts
    root.locator('.cw-drawing-engines button[data-family="moss"]').click()
    expect(shelf.locator('.cw-lora-item[data-compat=true]')).to_have_count(1)
    expect(details.locator('.cw-lora-total')).to_contain_text('本机 2 · 当前可用 1')
    details.scroll_into_view_if_needed(); details.screenshot(path=str(out/'U01-lora.png'))
    # Reverse the unavailable endpoint; the last successful list stays visible.
    modes['catalog']='error';shelf.get_by_role('button',name='刷新 LoRA').click()
    expect(shelf).to_have_attribute('data-load-state','stale')
    expect(shelf.locator('.cw-lora-item')).to_have_count(2)
    expect(shelf.locator('.cw-lora-auto-note')).to_contain_text('上次成功')
    modes['latest']='ok'; root.locator('[data-section="latest"] button').click()
    expect(root.locator('[data-section="latest"]')).to_have_count(0)
    modes['catalog']='empty';shelf.get_by_role('button',name='刷新 LoRA').click()
    expect(shelf).to_have_attribute('data-load-state','empty')
    modes['catalog']='two';shelf.get_by_role('button',name='刷新 LoRA').click()
    expect(shelf).to_have_attribute('data-load-state','ready')
    # Keep only synthetic text/fixture content. Generate is never clicked.
    results=[]
    for w,h in ((1024,600),(1366,768),(2560,1440)):
        for scale in (1,1.25,1.5):
            session.send('Emulation.setDeviceMetricsOverride',dict(width=w,height=h,deviceScaleFactor=scale,mobile=False))
            primary=root.locator('.cw-drawing-submit button.cw-primary').first
            primary.scroll_into_view_if_needed()
            data=primary.evaluate("""e=>{const r=e.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;
                    return {height:r.height,hit:e.contains(document.elementFromPoint(x,y)),inside:r.top>=0&&r.bottom<=innerHeight}}""")
            assert data['height']>=44 and data['hit'] and data['inside'],(w,h,scale,data)
            results.append({'viewport':[w,h],'deviceScaleFactor':scale,**data})
            if w==1024 and scale==1:root.locator('.cw-drawing-submit').screenshot(path=str(out/'U02-short-window.png'))
    if args.extended:
        extra['drawing']=extended.drawing(pg,session,root,out)
        (out/'P07-drawing-observations.json').write_text(json.dumps({'scope':'actual CSS input geometry; synthetic prompt/draft; not a complete G2 result','candidate':qa.name,'cases':extra['drawing']},ensure_ascii=False,indent=2),encoding='utf-8')
    session.send('Emulation.setDeviceMetricsOverride',dict(width=1366,height=768,deviceScaleFactor=1,mobile=False))
    pg.locator('details.cw-nav-config > summary:visible').first.click()
    rail=pg.locator('.cw-config-tabs:visible').first;rail.wait_for(state='visible'); rail.scroll_into_view_if_needed()
    tabs=rail.locator(':scope > [role=tab]');assert tabs.count()==5
    tabs.first.click();expect(tabs.first).to_have_attribute('aria-selected','true')
    assert rail.evaluate('e=>e.scrollWidth<=e.clientWidth+1'), 'Unexpected overflow at normal width'
    session.send('Emulation.setTouchEmulationEnabled', {'enabled':True, 'maxTouchPoints':1})
    start=bbox(tabs.first);end=bbox(tabs.nth(2))
    rail.evaluate("e=>{window.__d11ct=[]; for(const k of ['pointerdown','pointerup','pointercancel','click'])e.addEventListener(k,x=>window.__d11ct.push(x.type),true)}")
    def touch(typ,xy=None):
        session.send('Input.dispatchTouchEvent',{'type':typ,'touchPoints':[] if xy is None else [{'x':xy[0],'y':xy[1],'radiusX':3,'radiusY':3,'id':1}]})
    touch('touchStart', start)
    for n in range(1,9):touch('touchMove',(round(start[0]+(end[0]-start[0])*n/8),start[1]))
    touch('touchEnd')
    expect(tabs.nth(2)).to_have_attribute('aria-selected','true')
    events=pg.evaluate('window.__d11ct'); assert 'pointerup' in events and 'pointercancel' not in events,events
    selected=tabs.nth(2); panel=pg.locator('[id="'+selected.get_attribute('aria-controls')+'"]');expect(panel).to_be_visible()
    rail.screenshot(path=str(out/'U03-touch-rail.png'))
    start=bbox(tabs.nth(2));end=bbox(tabs.first)
    touch('touchStart', start);touch('touchMove',((start[0]+end[0])//2,start[1]));touch('touchCancel')
    expect(tabs.nth(2)).to_have_attribute('aria-selected','true')
    selected.focus();pg.keyboard.press('Home');expect(tabs.first).to_have_attribute('aria-selected','true')
    pg.keyboard.press('End');expect(tabs.last).to_have_attribute('aria-selected','true')
    # Force layout overflow without changing any settings; touch may scroll but must not select a tab.
    rail.evaluate("e=>{e.dataset.testStyle=e.style.cssText;e.style.maxWidth='180px';e.style.width='180px';e.style.overflowX='auto'}")
    expect(rail).to_have_attribute('data-native-scroll','')
    rail.evaluate("e=>e.scrollLeft=0");start=bbox(rail)
    touch('touchStart',(start[0]+40,start[1]));touch('touchMove',(start[0]-50,start[1]));touch('touchEnd')
    expect(tabs.last).to_have_attribute('aria-selected','true')
    pg.wait_for_function('e=>e.scrollLeft>0',arg=rail.element_handle())
    rail.evaluate("e=>{e.style.cssText=e.dataset.testStyle;delete e.dataset.testStyle}")
    session.send('Emulation.setTouchEmulationEnabled',{'enabled':False})
    session.send('Emulation.clearDeviceMetricsOverride')
    assert counts['wake']==0
    if args.extended:
        extra['fiveConfigurations']=extended.configurations(pg,rail,tabs)
        (out/'P07-configuration-observations.json').write_text(json.dumps({'scope':'actual panels only; not a complete G2 result','candidate':qa.name,'items':extra['fiveConfigurations']},ensure_ascii=False,indent=2),encoding='utf-8')
        extra['palettes']=extended.themes(pg,rail,args.origin,out,program)
        extra['boundaries']={'providerAccountSwitched':False,'realModelOrGpu':False,'draftData':'synthetic GET fixture','physicalDpiOrTouchscreen':'not measured','themeTest':'actual installed CSS and theme renderer; no account selector action'}
        assert not forbidden_attempts,forbidden_attempts
        (out/'P07-extended.json').write_text(json.dumps(extra,ensure_ascii=False,indent=2),encoding='utf-8')
    return {'candidate':qa.name,'shortcutEquivalentHostSha256':hashlib.sha256(exe.read_bytes()).hexdigest(),'origin':args.origin,'counts':counts,'touch':events,'geometry':results,'initializedSyntheticProfile':True,'generatedOrSent':False,'deviceNote':'CDP emulation, not physical DPI/touchscreen'}
with sync_playwright() as pw:
    browser=pw.chromium.connect_over_cdp(args.cdp)
    good=[pg for ctx in browser.contexts for pg in ctx.pages if pg.url.split('?')[0].rstrip('/')==args.origin.rstrip('/')]
    assert len(good)==1,'Expected one QA page matching exact origin'
    pg=good[0]
    if args.reset_known_qa_page: pg.reload(wait_until='domcontentloaded')
    sess=pg.context.new_cdp_session(pg)
    try:
        result=test(pg,sess); (out/'ui-media-results.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(result,ensure_ascii=False))
    finally:
        pg.unroute('**/api/drawing/**',intercept)
        if args.extended:pg.unroute('**/api/agy/drawing')
        sess.detach()

