"""Extended P-07 observations. Called only AFTER qa-d11c-ui.py verified the isolated EXE and WebView."""
import json, hashlib
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect

def controlled_draft():
    # Precomputed valid PNG from the synthetic conformance fixtures; no genuine draft, path or engine.
    return {'id':'1b3f6ad4-68be-4480-a671-b826b3fcab69','status':'done','engine':'mossyume','seed':23017,
            'result':{'saved':False,'width':1,'height':1,'url':'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGikAAAAASUVORK5CYII='}}

def hit(box, all_edges=True):
    box.scroll_into_view_if_needed()
    data=box.evaluate("""e=>{const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
       const p={center:[x,y],left:[r.left+3,y],right:[r.right-3,y],top:[x,r.top+3],bottom:[x,r.bottom-3]};
       return {rect:{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},
       inside:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,
       hits:Object.fromEntries(Object.entries(p).map(([k,v])=>[k,e.contains(document.elementFromPoint(...v))]))}}""")
    assert data['inside'] and (all(data['hits'].values()) if all_edges else data['hits']['center']),data
    return data

def drawing(pg,session,root,out):
    from playwright.sync_api import expect
    button=root.get_by_role('button',name='确认生成',exact=False)
    expect(button).to_have_count(1)
    compare=root.get_by_role('button',name='加入对照',exact=True)
    prompt=root.locator('#cw-drawing-prompt');original=prompt.input_value()
    parameters=root.locator('details.cw-drawing-models');parameter_summary=parameters.locator(':scope > summary')
    initially_open=parameters.evaluate('e=>e.open')
    hires=root.locator('input[name=hiresFix]');initial_hires=hires.is_checked()
    hires_label=root.locator('.cw-drawing-hires-row label:has(input[name=hiresFix])');expect(hires_label).to_have_count(1)
    strip=root.locator('.cw-drawing-drafts');expect(strip.locator(':scope > button')).to_have_count(1)
    results=[]
    try:
        if not initially_open:parameter_summary.click()
        if not initial_hires:hires_label.click()
        expect(hires).to_be_checked();expect(button).to_contain_text('高清精修')
        if parameters.evaluate('e=>e.open'):parameter_summary.click()
        for enabled in [False,True]:
            prompt.fill('A small silver firefly beside a glass bottle in a quiet courtyard. Warm light on the stones, a single soft shadow.' if enabled else '')
            (expect(button).to_be_enabled() if enabled else expect(button).to_be_disabled())
            for width,height in [(1024,600),(1366,768),(2560,1440)]:
                for dpr in [1,1.25,1.5]:
                    session.send('Emulation.setDeviceMetricsOverride',dict(width=width,height=height,deviceScaleFactor=dpr,mobile=False))
                    main=hit(button);assert main['rect']['height']>=44, main
                    secondary=hit(compare,False)
                    results.append({'primaryEnabled':enabled,'viewport':[width,height],'emulatedDpr':dpr,'label':button.inner_text(),
                                    'primary':main,'secondary':secondary,'actualSample':pg.evaluate('()=>[innerWidth,innerHeight,devicePixelRatio]')})
                    if width==1024 and dpr==1.25:
                        root.locator('.cw-drawing-submit').screenshot(path=str(out/('P07-short-'+('enabled' if enabled else 'disabled')+'.png')))
        strip.scroll_into_view_if_needed();strip.screenshot(path=str(out/'P07-synthetic-draft-strip.png'))
    finally:
        session.send('Emulation.clearDeviceMetricsOverride')
        prompt.fill(original)
        if not parameters.evaluate('e=>e.open'):parameter_summary.click()
        if hires.is_checked()!=initial_hires:hires_label.click()
        if parameters.evaluate('e=>e.open')!=initially_open:parameter_summary.click()
    return results

def configurations(pg,rail,tabs):
    changes=[]
    for i in range(5):
        tab=tabs.nth(i);tab.click();expect(tab).to_have_attribute('aria-selected','true')
        panel_id=tab.get_attribute('aria-controls');assert panel_id
        panel=pg.locator(f'[id="{panel_id}"]');expect(panel).to_be_visible()
        assert rail.locator(':scope > [role=tab][aria-selected=true]').count()==1
        visible=[]
        for j in range(5):
            other=tabs.nth(j).get_attribute('aria-controls');node=pg.locator(f'[id="{other}"]')
            if other==panel_id:expect(node).to_be_visible();visible.append(other)
            else:expect(node).to_be_hidden()
        assert visible==[panel_id],(i,panel_id,visible)
        label=tab.inner_text().strip();assert label
        changes.append({'tab':label,'panel':panel_id,'unique':True,'tabHit':hit(tab,False)['hits']['center']})
    return changes

def themes(pg,rail,origin,out,program=None):
    # Use the actual loaded visual renderer without switching/challenging a model account in the QA profile.
    # No provider picker, credential endpoint or external model call. This is visual-layer evidence only.
    # PerformanceResourceTiming is a capped history; a long real page can evict startup imports.
    # Observe the compiled module instead. Deliberate local import exercises the actual renderer;
    # never switch accounts or infer provider availability from visual state.
    checked=pg.context.new_cdp_session(pg); parsed={}
    checked.on('Debugger.scriptParsed',lambda event: parsed.update({event.get('url',''):event['scriptId']}))
    checked.send('Debugger.enable')
    rel='/scripts/extensions/third-party/courtyard-workspace/provider-theme.js'
    module=next((k for k in parsed if urlsplit(k).path==rel and k.startswith(origin+'/')),None)
    if not module:
        module=origin+rel
        pg.evaluate("async u=>{const m=await import(u);if(typeof m.showProvider!=='function')throw Error('Missing theme renderer')}",module)
    assert module in parsed,'Local renderer was not compiled in the QA WebView'
    compiled=checked.send('Debugger.getScriptSource',{'scriptId':parsed[module]})['scriptSource'].splitlines()
    if program:
        actual=(Path(program)/'extensions/courtyard-workspace/provider-theme.js').read_text(encoding='utf-8-sig').splitlines()
        assert compiled==actual,'Compiled theme renderer differs from this frozen program'
    checked.detach()
    u=urlsplit(module);expected=urlsplit(origin)
    assert module and (u.scheme,u.netloc)==(expected.scheme,expected.netloc) and u.hostname=='127.0.0.1', 'Missing local loaded theme renderer'
    previous=pg.locator('body').get_attribute('data-cw-provider') or 'openai'
    apply="""async x=>{const mod=await import(x.module);mod.showProvider(x.theme)}"""
    palettes=[]
    try:
        for theme in ['openai','claude','gemini','deepseek']:
            pg.evaluate(apply,{'module':module,'theme':theme})
            expect(pg.locator('body')).to_have_attribute('data-cw-provider',theme)
            pg.wait_for_function("!document.documentElement.classList.contains('cw-theme-changing')")
            vals=pg.evaluate("""()=>{const c=getComputedStyle(document.body);return Object.fromEntries(['--cw-tone','--cw-pair','--cw-accent','--cw-portrait'].map(k=>[k,c.getPropertyValue(k).trim()]))}""")
            assert all(vals.values()),vals
            rail.scroll_into_view_if_needed();rail.screenshot(path=str(out/f'P07-theme-{theme}.png'))
            palettes.append({'theme':theme,'style':vals})
        assert len({x['style']['--cw-tone'] for x in palettes})==4,palettes
    finally:
        pg.evaluate(apply,{'module':module,'theme':previous});expect(pg.locator('body')).to_have_attribute('data-cw-provider',previous)
    return palettes

