"""Actual headless native Web; fake public sources and fake local model only."""
import argparse,hashlib,json,os,struct,subprocess,zlib,time
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
p=argparse.ArgumentParser();p.add_argument('--node',required=True);p.add_argument('--out',required=True);a=p.parse_args()
here=Path(__file__).resolve().parent;out=Path(a.out).resolve();out.mkdir()
node=Path(a.node).resolve(strict=True)
env={k:os.environ[k] for k in ('SystemRoot','WINDIR','ComSpec','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData') if k in os.environ}
env['PATH']=str(node.parent)+r';C:\Windows\System32;C:\Windows'
proc=subprocess.Popen([str(node),str(here/'native-drawing-reference-ui-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8',env=env,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
def info(command=None):
    if command:proc.stdin.write(command+'\n');proc.stdin.flush()
    line=proc.stdout.readline()
    if not line:raise RuntimeError(proc.stderr.read()[:1000])
    return json.loads(line)
def chunk(tag,data):return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data)&0xffffffff)
local=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',2,2,8,6,0,0,0))+chunk(b'IDAT',zlib.compress((b'\0'+bytes([19,80,90,255])*2)*2))+chunk(b'IEND',b'')
cases=[];outside=[];errors=[];wire=[]
try:
    start=info();origin=start['origin'];assert start['withoutST'] and urlparse(origin).hostname=='127.0.0.1'
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,chromium_sandbox=True,env=env,args=['--disable-background-networking','--disable-gpu','--disable-component-update','--no-first-run','--no-default-browser-check'])
        ctx=browser.new_context(viewport={'width':1280,'height':860});page=ctx.new_page();page.set_default_timeout(20000)
        def guard(r):
            if r.request.url.startswith((origin+'/','data:','blob:')):r.continue_()
            else:outside.append(r.request.url);r.abort()
        ctx.route('**/*',guard);page.on('pageerror',lambda e:errors.append(str(e)))
        def record(req):
            if req.method=='POST' and req.url.startswith(origin+'/native-api/'):wire.append({'route':urlparse(req.url).path,'body':req.post_data_json})
        page.on('request',record)
        def snap():return info('snapshot')
        def mark(s):cases.append(s);page.screenshot(path=str(out/(str(len(cases)).zfill(2)+'.png')),full_page=True)
        page.goto(origin+'/native/#launch='+start['ticket']);expect(page.locator('#page-title')).to_have_text('工作区');page.locator('[data-page=tools]').click()
        expect(page.get_by_label('绘图模型 / 档位')).to_be_enabled()
        panel=page.locator('.native-reference-manual');expect(panel).to_have_count(1);panel.locator('summary').first.click();expect(panel.get_by_label('角色、作品或作品链接')).to_be_visible()
        assert snap()['counters']['find']==0 and not snap()['files'] and not snap()['calls']
        q=panel.get_by_label('角色、作品或作品链接');q.fill('Fixture Guide')
        panel.get_by_role('button',name='搜索公开网站',exact=True).click()
        expect(panel.get_by_role('button',name='取消搜索',exact=True)).to_be_enabled()
        end=time.monotonic()+3
        while snap()['counters']['find']==0 and time.monotonic()<end:time.sleep(.04)
        assert snap()['counters']['find']==1
        panel.get_by_role('button',name='取消搜索',exact=True).click()
        expect(panel.locator('.cw-drawing-ref-search-status')).to_contain_text('已取消')
        end=time.monotonic()+3
        while snap()['counters']['cancelledFind']==0 and time.monotonic()<end:time.sleep(.05)
        assert snap()['counters']['cancelledFind']==1 and not snap()['files'] and not snap()['calls'];mark('explicit search cancel reaches private HTTP; no persistence or model')
        panel.locator('.cw-drawing-ref-tags summary').click()
        panel.get_by_label('角色标签').fill('fixture_guide');panel.get_by_label('画师标签').fill('fixture_artist');panel.get_by_label('服装标签').fill('blue_coat');panel.get_by_label('姿势标签').fill('front_view')
        panel.get_by_role('button',name='搜索公开网站',exact=True).click()
        expect(panel.locator('.cw-drawing-ref-search-status')).to_contain_text('找到 4 张已核验候选')
        expect(panel.locator('.cw-drawing-ref-candidates article')).to_have_count(4)
        images=panel.locator('.cw-drawing-ref-candidates img');expect(images).to_have_count(4)
        for i in range(4):expect(images.nth(i)).to_have_js_property('naturalWidth',48);expect(images.nth(i)).to_have_js_property('naturalHeight',48)
        assert all(images.nth(i).get_attribute('src').startswith('blob:') for i in range(4))
        assert snap()['counters']['preview']==4 and not snap()['files'] and not snap()['calls'];mark('four public site filters + cross-tags and actual Blob image decode, not yet chosen')
        panel.get_by_role('button',name='加入识图参考',exact=True).first.click()
        expect(panel.locator('.cw-drawing-ref-search-status')).to_contain_text('已明确加入本次识图参考')
        picker=page.locator('.tool-writer .cw-native-chat-picker');expect(picker.locator('img')).to_have_count(1)
        before=snap();assert len(before['files'])==1 and not before['calls']
        private_hash=before['files'][0]['sha256'];assert before['files'][0]['file']==private_hash+'.png'
        panel.get_by_role('button',name='加入识图参考',exact=True).nth(1).click()
        expect(panel.locator('.cw-drawing-ref-search-status')).to_contain_text('已选择相同图');expect(picker.locator('img')).to_have_count(1)
        assert snap()['counters']['select']==1
        picker.get_by_role('button',name='移除第 1 张图片').click()
        files=[]
        for i in range(4):
            sample=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',2,2,8,6,0,0,0))+chunk(b'IDAT',zlib.compress((b'\0'+bytes([i+41,80,90,255])*2)*2))+chunk(b'IEND',b'')
            files.append({'name':'qa-capacity-'+str(i)+'.png','mimeType':'image/png','buffer':sample})
        picker.locator('input[type=file]').set_input_files(files);expect(picker.locator('img')).to_have_count(4)
        panel.get_by_role('button',name='加入识图参考',exact=True).first.click();expect(panel.locator('.cw-drawing-ref-search-status')).to_contain_text('本次选图已满')
        assert snap()['counters']['select']==1 and len(snap()['files'])==1
        for i in range(4):picker.get_by_role('button',name='移除第 1 张图片').click()
        expect(picker.locator('img')).to_have_count(0)
        panel.get_by_role('button',name='加入识图参考',exact=True).first.click();expect(picker.locator('img')).to_have_count(1)
        assert snap()['counters']['select']==2 and len(snap()['files'])==1;mark('same canonical image duplicate and four-capacity refused BEFORE backend and can reselect after removal')
        picker.locator('input[type=file]').set_input_files({'name':'qa-local-reference.png','mimeType':'image/png','buffer':local});expect(picker.locator('img')).to_have_count(2)
        page.get_by_label('画面需求').fill('安静合成参考图')
        expect(page.get_by_role('button',name='用已选模型写提示词',exact=True)).to_be_enabled();assert not snap()['calls'];mark('explicit remote candidate and existing explicit local upload share same picker, no auto writer')
        page.get_by_role('button',name='用已选模型写提示词',exact=True).click();expect(page.locator('[data-writer-status=done]').first).to_be_visible(timeout=20000)
        after=snap();assert len(after['calls'])==1;assert after['calls'][0]['imageHashes']==[private_hash,hashlib.sha256(local).hexdigest()]
        assert after['hashes']==after['originals'] and after['counters']['select']==2
        sent=[w['body'] for w in wire if w['route']=='/native-api/tools-writer-start'];assert len(sent)==1 and len(sent[0]['referenceImages'])==2
        assert not outside and not errors;mark('actual same selected image byte hashes reach one explicit local fake writer; original input fixture unchanged')
        ctx.close();browser.close()
    (out/'result.json').write_text(json.dumps({'cases':cases,'outside':outside,'pageErrors':errors,'counters':after['counters'],'referenceFileHash':private_hash,'writerWireImageHashes':after['calls'][0]['imageHashes'],'allOriginalsUnchanged':True,'realProviderCalls':0,'routes':sorted(set(w['route'] for w in wire))},ensure_ascii=False,indent=2),'utf8');print(json.dumps({'passed':len(cases)}))
except Exception as exc:
    (out/'red.json').write_text(json.dumps({'error':str(exc),'cases':cases,'outside':outside,'pageErrors':errors},ensure_ascii=False,indent=2),'utf8');raise
finally:
    if proc.poll() is None:
        proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close()
        try:proc.wait(timeout=20)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=8)
