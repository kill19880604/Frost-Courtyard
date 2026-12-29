"""P01: operate the actual frozen desktop's character list; refuse any live user origin/profile."""
from pathlib import Path
from urllib.parse import urlparse
import argparse,hashlib,json
from playwright.sync_api import sync_playwright,expect
args=argparse.ArgumentParser()
for key in ('cdp','origin','profile','out','program'):args.add_argument('--'+key,required=True)
o=args.parse_args();profile=Path(o.profile).resolve(strict=True);program=Path(o.program).resolve(strict=True);out=Path(o.out).resolve()
if (program/'frost-install-v2.json').exists():
 from qa_managed_fixture import checked
 project=checked(program,profile,out)['project']
else:
 assert profile.name.startswith('isolated-') and (profile/'synthetic-s0.marker').is_file() and (program.parent/'qa-candidate.json').is_file()
 project=program.parents[3]
assert all(urlparse(v).hostname=='127.0.0.1' and urlparse(v).scheme=='http' and 18000<urlparse(v).port<48000 for v in (o.cdp,o.origin))
out.mkdir(parents=True,exist_ok=True)
fixture=(project/'Cache/D2-P01-UI-qq-max/tests/browser-evidence').resolve(strict=True)
original=(fixture/'role-original.png').read_bytes();digest=lambda v:hashlib.sha256(v).hexdigest()
with sync_playwright() as pw:
 browser=pw.chromium.connect_over_cdp(o.cdp,timeout=20000)
 tabs=[p for ctx in browser.contexts for p in ctx.pages if p.url.startswith(o.origin+'/')];assert len(tabs)==1;p=tabs[0];p.set_default_timeout(6500)
 assert p.evaluate("window.SillyTavern.getContext().name1")== 'Storage QA'
 p.locator('#cw-chat-home').click();entry=p.locator('#cw-card-transfer-entry')
 if not entry.is_visible():
  nav=p.locator('#rightNavDrawerIcon')
  if nav.is_visible():nav.click()
  else:p.get_by_role('button',name='选择角色',exact=True).click()
 if not entry.is_visible() and p.locator('#rm_button_characters').is_visible():p.locator('#rm_button_characters').click()
 expect(entry).to_be_visible();entry.click();m=p.locator('#cw-card-transfer[open]');expect(m).to_be_visible()
 def file(name):m.locator('input[type=file]').set_input_files(str(fixture/name))
 file('role-original.png');p.wait_for_function("document.querySelector('#cw-card-name')?.value.includes('雪羽')")
 m.get_by_role('button',name='编辑副本').click();m.locator('#cw-card-name').fill('仅改独立副本 · QA')
 m.locator('#cw-card-first_mes').fill('正式窗口中的合成开场白。')
 p.screenshot(path=str(out/'native-file-copy.png'))
 # WebView2 app may manage downloads itself. In a verified QA browser, capture the actual generated Blob payload before disk handoff;
 # the separate real Edge browser test checks browser downloads with the Windows download manager.
 m.evaluate("""dlg=>{const old=URL.createObjectURL;window.__qaDownload=null;URL.createObjectURL=function(b){if(b instanceof Blob&&b.type==='image/png')window.__qaDownload=b;return old.call(this,b)};window.__restoreQaDownload=()=>URL.createObjectURL=old;
 dlg.__capture=e=>{if(e.target.closest('a[download]'))e.preventDefault()};document.addEventListener('click',dlg.__capture,true)}""")
 m.get_by_role('button',name='导出').click()
 p.wait_for_function('window.__qaDownload instanceof Blob')
 exported=bytes(p.evaluate('async()=>Array.from(new Uint8Array(await window.__qaDownload.arrayBuffer()))'))
 assert exported!=original;assert (fixture/'role-original.png').read_bytes()==original
 m.evaluate("dlg=>{window.__restoreQaDownload();document.removeEventListener('click',dlg.__capture,true);delete dlg.__capture;delete window.__qaDownload;delete window.__restoreQaDownload}")
 file('role-future.png');expect(m.get_by_role('button',name='编辑副本')).to_be_disabled()
 m.get_by_role('button',name='关闭').click();expect(entry).to_be_focused()
 (out/'desktop-card-results.json').write_text(json.dumps({'initializedSynthetic':True,'actualNativeToolbar':True,'editedBlobSha256':digest(exported),'originalSameSha256':digest(original),'nativeAdvancedEditorPresent':p.locator('#character_import_button').count()==1,'unknownVersionReadOnly':True,'focusReturned':True,'downloadEvidence':'actual export blob intercepted before OS disk prompt; real Edge file download tested independently'},ensure_ascii=False,indent=2),'utf8')
