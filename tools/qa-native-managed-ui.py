"""Drive only an installer-marked, initialized synthetic WebView2. Shell launch/IL observation belongs to the caller."""
import argparse,base64,hashlib,json,re,time
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
p=argparse.ArgumentParser();[(p.add_argument('--'+key,required=True)) for key in ('cdp','origin','program','profile','out')];p.add_argument('--mode',choices=('write','reopen'),required=True);a=p.parse_args()
def loopback(s):
 u=urlsplit(s)
 if u.scheme!='http' or u.hostname!='127.0.0.1' or u.path not in ('','/') or u.username is not None or u.password is not None or u.query or u.fragment or not u.port or u.port<1024:raise ValueError('Only isolated numeric loopback origins.')
 return 'http://127.0.0.1:'+str(u.port)
cdp,origin=loopback(a.cdp),loopback(a.origin)
program,profile,out=[Path(x).resolve(strict=i<2) for i,x in enumerate([a.program,a.profile,a.out])]
assert program.parent.name=='versions' and program.parent.parent.name.casefold()=='frost courtyard qa' and program.parent.parent.parent.name.casefold()=='programs'
assert profile!=program and (profile/'.frost-b-synthetic').read_bytes()==b'FROST_SYNTHETIC_B_V2'
if not out.is_relative_to(profile/'qa-evidence') or out==profile/'qa-evidence':raise ValueError('must save below this fixture qa-evidence')
def data(f):return json.loads(f.read_text('utf-8-sig'))
marker=data(program/'frost-install-v2.json');book=data(program/'.frost-program-v2.json');rel=program.name
assert marker['desktopTopology']==book['desktopTopology']=='native-no-st' and book['releaseId']==marker['releaseId']==rel and marker['profile']==book['profile']=='synthetic' and Path(marker['storageRoot']).resolve()==profile
state=data(program.parent.parent/'managed-state-v2.json');sha=lambda b:hashlib.sha256(b).hexdigest();assert state['known'][rel]['bookSha256']==sha((program/'.frost-program-v2.json').read_bytes())
assert not (program/'SillyTavern').exists()
expected_ui='extensions/courtyard-workspace/native-workspace/main.js'
ui_sha=sha((program/expected_ui).read_bytes());assert ui_sha==book['files'][expected_ui]['sha256']
host_sha=sha((program/'Frost Courtyard.exe').read_bytes());out.mkdir(parents=True,exist_ok=True)
needle='B QA native draft '+rel
results=[]
def mark(s):results.append(s);print('PASS',s,flush=True)
with sync_playwright() as w:
 browser=w.chromium.connect_over_cdp(cdp,timeout=12000);end=time.monotonic()+35;page=None
 while time.monotonic()<end and page is None:
  matches=[tab for ctx in browser.contexts for tab in ctx.pages if tab.url.split('#')[0]==origin+'/native/']
  if len(matches)==1:page=matches[0];break
  if len(matches)>1:raise RuntimeError('More than one candidate native window.')
  if browser.contexts and browser.contexts[0].pages:browser.contexts[0].pages[0].wait_for_timeout(200)
  else:time.sleep(.2)
 if page is None:raise RuntimeError('The candidate did not open the native window; not changing the current page.')
 page.set_default_timeout(10000)
 expect(page.locator('.cw-native-badge')).to_have_text('合成写入候选');expect(page.get_by_text('你好，Frost QA Web',exact=True)).to_be_visible()
 info=page.evaluate("async()=>{const r=await fetch('/health',{cache:'no-store'}),j=await r.json();return {runId:j.runId,mode:j.mode,width:innerWidth,height:innerHeight,origin:location.origin,path:location.pathname};}")
 assert info['mode']=='native-write-fixture' and re.fullmatch(r'tauri-\d+-\d+',info['runId']) and info['origin']==origin and info['path']=='/native/'
 session=page.context.new_cdp_session(page);session.send('Page.enable');frame=session.send('Page.getResourceTree')['frameTree']['frame']['id'];src=session.send('Page.getResourceContent',{'frameId':frame,'url':origin+'/native/main.js'})
 loaded=base64.b64decode(src['content']) if src['base64Encoded'] else src['content'].encode('utf8');assert sha(loaded)==ui_sha
 loaded_paths=page.evaluate("()=>performance.getEntriesByType('resource').map(r=>new URL(r.name).pathname).filter(x=>x.startsWith('/native/')).filter((x,i,a)=>a.indexOf(x)===i)")
 assert '/native/main.js' in loaded_paths;mark('registered QA EXE, actual decoded WebView2 served JS and shell-owned run ID match')
 btn=lambda s:page.get_by_role('button',name=s,exact=True)
 def nav(s):btn(s).click()
 nav('角色资料');page.locator('[data-role-id="Fixture Guide.png"]').click();nav('查看聊天记录');page.locator('[data-history-id="First visit.jsonl"]').click()
 expect(page.get_by_text('The synthetic fixture is ready.',exact=True)).to_be_visible()
 area=page.get_by_role('textbox',name='本机合成消息');expect(area).to_be_enabled()
 if a.mode=='write':
  area.fill(needle);nav('保存草稿');expect(page.get_by_text('草稿已保存到此角色的当前聊天。',exact=True)).to_be_visible()
 else:expect(area).to_have_value(needle);expect(page.get_by_text('已恢复未发送草稿。',exact=True)).to_be_visible()
 page.screenshot(path=str(out/'native-original-chat.png'));mark('original role and original JSONL open; scoped unsent draft '+a.mode)
 nav('素材库');nav('Fixture Lighthouse Image');page.wait_for_function("document.querySelector('[aria-label=素材预览] img')?.naturalWidth === 1")
 nav('关闭预览');nav('Fixture Silent Audio');page.wait_for_function("document.querySelector('audio')?.readyState>=1");metadata=page.locator('audio').evaluate('x=>({duration:x.duration,paused:x.paused})');assert metadata['paused'] and .09<metadata['duration']<.11
 page.screenshot(path=str(out/'native-library-audio.png'));nav('关闭预览');mark('same-window local PNG and silent WAV decode; no auto-play nor inference')
 nav('世界书');page.get_by_label('选择世界书').select_option('Fixture Lighthouse');page.get_by_role('button',name=re.compile(r'^[●○] #')).first.click();expect(page.get_by_label('条目内容')).to_have_value('This is offline synthetic fixture data.');nav('取消编辑')
 nav('我的设定');expect(page.get_by_role('heading',name='Frost QA Web',exact=True)).to_be_visible();nav('工作区首页');mark('world entry and active initialized synthetic persona confirmed; returned home')
 report={'schema':1,'releaseId':rel,'profile':'synthetic','mode':a.mode,'hostSha256':host_sha,'loadedUiSha256':ui_sha,'loadedUiAsset':expected_ui,'resourcePaths':sorted(loaded_paths),'shell':info,'cases':results,'media':metadata,'realInference':False,'externalQQSend':False}
 (out/'native-managed-ui.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8');session.detach()
 # Never close the desktop-owned WebView2 here; the ordinary Shell caller observes shutdown/reopen.

