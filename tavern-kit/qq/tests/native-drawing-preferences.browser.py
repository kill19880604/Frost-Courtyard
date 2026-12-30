"""Real Native Web synthetic drawing preferences; no real weight or engine."""
import argparse, hashlib, json, os, subprocess
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
P=argparse.ArgumentParser();P.add_argument('--node',required=True);P.add_argument('--out',required=True);a=P.parse_args()
HERE=Path(__file__).resolve().parent;source=HERE.parents[2];out=Path(a.out).resolve();out.mkdir(parents=True,exist_ok=False)
env={k:v for k,v in os.environ.items() if not k.upper().startswith(('FROST_NATIVE_','FROST_QA_NATIVE_','FROST_MANAGED_','TAVERN_DATA_DIR','TAVERN_WEB_DATA_DIR','NODE_OPTIONS','NODE_PATH'))}
proc=subprocess.Popen([a.node,str(HERE/'native-drawing-preferences-ui-fixture.mjs')],cwd=source,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
def info(c=None):
    if c:proc.stdin.write(c+'\n');proc.stdin.flush()
    line=proc.stdout.readline();assert line,'Synthetic drawing preference fixture ended';d=json.loads(line);assert d['synthetic'] and urlparse(d['origin']).hostname=='127.0.0.1';return d
initial=info();cases=[];outside=[];errors=[];assets={};ops=[];responses=[]
try:
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking','--disable-features=OptimizationHints,MediaRouter'])
        def fresh(d,width=1366):
            ctx=browser.new_context(viewport={'width':width,'height':900});p=ctx.new_page();p.set_default_timeout(12000);origin=d['origin']
            def guard(r):
                if r.request.url.startswith((origin+'/','data:','blob:')):r.continue_()
                else:outside.append(urlparse(r.request.url).hostname);r.abort()
            p.route('**/*',guard);p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:ops.append(urlparse(r.url).path) if r.method=='POST' else None)
            def capture(r):
                n=urlparse(r.url).path.rsplit('/',1)[-1]
                if n in ('drawing-preferences.js','drawing-motifs.js','drawing-catalog.js') and r.status==200:assets.setdefault(n,[]).append(hashlib.sha256(r.body()).hexdigest())
                if r.status>=400 and n in ('tools-draft','tools-drawing-model-catalog','tools-run'):responses.append({'path':n,'status':r.status})
            p.on('response',capture);p.goto(origin+'/native/#launch='+d['ticket'],wait_until='domcontentloaded');expect(p.get_by_text('你好，合成主人',exact=True)).to_be_visible();p.locator('[data-page=tools]').click();expect(p.get_by_role('combobox',name='绘图模型 / 档位',exact=True)).to_be_visible();p.get_by_text('高级采样与高清精修',exact=True).click();return ctx,p
        def field(p,name):
            form=p.locator('.native-tools > form')
            return form.get_by_role('combobox',name=name,exact=True) if name in ('绘图模型 / 档位','采样器','调度器','绘图主模型（本机权重）','文本编码设备') else form.get_by_label(name,exact=True)
        def want(p,name,value):expect(field(p,name)).to_have_value(str(value))
        def change(p,id):field(p,'绘图模型 / 档位').select_option(id)
        def neg(p):return field(p,'负向提示词（留空使用模型默认）')
        def model(p):return field(p,'绘图主模型（本机权重）')
        def dev(p):return field(p,'文本编码设备')
        ctx,p=fresh(initial);want(p,'绘图模型 / 档位','anima-turbo');want(p,'宽度',832);want(p,'高度',1216);want(p,'种子',42);want(p,'采样步数',10);want(p,'采样器','euler');want(p,'调度器','simple');expect(neg(p)).to_have_value('原来快速负词');expect(dev(p)).to_have_value('default');expect(model(p)).to_have_value('anima-turbo-legacy.safetensors');expect(model(p).locator('option:checked')).to_contain_text('未安装')
        before=info('snapshot');assert before['hashes']==initial['hashes'] and before['draft'] is None;cases.append('actual old profile imported read-only only when native draft missing; saved missing old asset preserved')
        neg(p).fill('新快速负词');dev(p).select_option('cpu');change(p,'anima-aesthetic');expect(neg(p)).to_have_value('原精画负词');expect(dev(p)).to_have_value('cpu');want(p,'采样步数',32);want(p,'CFG',4);want(p,'采样器','er_sde');want(p,'调度器','beta')
        neg(p).fill('新精画负词');dev(p).select_option('default');change(p,'krea2-turbo');want(p,'宽度',832);want(p,'高度',1248);expect(neg(p)).to_have_value('');expect(model(p)).to_have_value('krea2_turbo_int8_convrot.safetensors')
        expect(model(p).locator('option[value="krea2_raw_int8_convrot.safetensors"]')).to_have_count(0);expect(model(p).locator('option[value="krea2_turbo_raw_ambiguous.safetensors"]')).to_have_count(0);expect(model(p).locator('option[value="krea2_custom.safetensors"]')).to_contain_text('未标档位');cases.append('per-engine negatives/Anima shared device and original Krea aspect remap; qualified filenames distinguish lanes')
        model(p).select_option('krea2_custom.safetensors');change(p,'krea2-raw');expect(model(p)).to_have_value('krea2_raw_int8_convrot.safetensors');expect(model(p).locator('option[value="krea2_turbo_int8_convrot.safetensors"]')).to_have_count(0)
        p.get_by_role('button',name='横 1376×768',exact=True).click();want(p,'宽度',1376);want(p,'高度',768);change(p,'anima-turbo');want(p,'宽度',1344);want(p,'高度',768);expect(neg(p)).to_have_value('新快速负词');expect(dev(p)).to_have_value('default');cases.append('old recommended Krea 16:9 sizes and exact same-orientation switching to Anima 2B')
        p.get_by_role('button',name='恢复默认质量负词',exact=True).click();expect(neg(p)).to_have_value('');change(p,'anima-aesthetic');expect(neg(p)).to_have_value('新精画负词');want(p,'采样步数',32);field(p,'采样步数').fill('23');field(p,'CFG').fill('6');p.get_by_role('button',name='恢复当前引擎基准参数',exact=True).click();want(p,'采样步数',32);want(p,'CFG',4)
        old_count=len(ops);p.get_by_role('button',name='检查本机绘图目录与连接状态',exact=True).click();expect(p.get_by_text('未唤醒绘图引擎。',exact=False).first).to_be_visible();assert '/native-api/tools-drawing-model-catalog' in ops[old_count:];assert not any(x.endswith('/tools-run') for x in ops);p.screenshot(path=str(out/'01-drawing-model-and-preferences.png'));cases.append('restore only current negative/base parameters; passive directory+state check no task')
        field(p,'正向提示词（原样使用）').fill('synthetic garden');p.get_by_role('button',name='保存草稿',exact=True).click();expect(p.locator('#status')).to_have_text('草稿已保存到本账号。')
        saved=info('snapshot');assert saved['hashes']==initial['hashes'] and saved['providerCalls']==0;draft=saved['draft'];assert draft['recipe']['engine']=='anima-aesthetic' and draft['recipe']['negativePrompt']=='新精画负词' and draft['preferences']['anima2bDevice']=='default' and 'anima-turbo' not in draft['preferences']['negativeByEngine'] and draft['preferences']['negativeByEngine']['anima-aesthetic']=='新精画负词'
        ctx.close();current=info('restart');ctx,p=fresh(current,720);want(p,'绘图模型 / 档位','anima-aesthetic');expect(neg(p)).to_have_value('新精画负词');expect(dev(p)).to_have_value('default');expect(field(p,'正向提示词（原样使用）')).to_have_value('synthetic garden');change(p,'anima-turbo');expect(neg(p)).to_have_value('');expect(dev(p)).to_have_value('default');p.screenshot(path=str(out/'02-reopened-draft-narrow.png'));cases.append('exact native CAS draft and cross-engine prefs persisted, narrow fresh service still original settings unchanged')
        ctx.close();browser.close()
    assert all(x==initial['hashes'][k] for k,x in info('snapshot')['hashes'].items()) and not outside and not errors and not responses
    pins={n:hashlib.sha256((source/'extensions/courtyard-workspace'/n).read_bytes()).hexdigest() for n in ('drawing-preferences.js','drawing-motifs.js','drawing-catalog.js')}
    assert all(n in assets and all(x==h for x in assets[n]) for n,h in pins.items())
    result={'scope':'actual Native drawing workbench synthetic filename catalog and original account preferences; headless Edge','cases':cases,'actualAssetPins':pins,'actualLoads':{k:len(v) for k,v in assets.items()},'originalFilesUnchanged':len(initial['hashes']),'realEngineCalled':False,'outside':outside,'pageErrors':errors,'normalDesktop':False}
    (out/'result.json').write_text(json.dumps(result,indent=2,ensure_ascii=False),'utf8');print(json.dumps(result,ensure_ascii=False))
except Exception as e:
    (out/'red-partial.json').write_text(json.dumps({'failure':str(e),'cases':cases,'ops':ops,'outside':outside,'errors':errors,'responses':responses,'assets':assets},ensure_ascii=False,indent=2),'utf8');raise
finally:
    if proc.poll() is None:proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close();proc.wait(timeout=20)
