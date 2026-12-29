"""Actual Edge choosing and clearing original primary world book, no hidden renderer."""
import json,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
p=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(s):p.stdin.write(s+'\n');p.stdin.flush();return json.loads(p.stdout.readline())
def mark(s):print('PASS',s,flush=True);cases.append(s)
try:
 i=json.loads(p.stdout.readline());origins={i['origin']};outside=[];errors=[]
 with sync_playwright() as w:
  browser=w.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1060,'height':730})
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(x+'/') for x in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(12000)
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):btn(s).click()
  def boot(i):page.goto(i['origin']+'/native/#launch='+i['ticket']);go('角色资料');page.locator('[data-role-id="actor-a.png"]').click();go('主世界书绑定')
  boot(i);expect(page.get_by_role('combobox',name='主世界书',exact=True)).to_have_value('A 世界书');page.get_by_role('combobox',name='主世界书',exact=True).select_option('Lore');go('保存主世界书绑定');expect(page.locator('#status')).to_contain_text('主世界书绑定已保存')
  page.screenshot(path=str(OUT/'17-primary-book.png'));go('放弃主世界书修改');expect(btn('查看已绑定主世界书：Lore')).to_be_visible();mark('actual primary book choice edited and original role preview changed')
  fresh=cmd('restart');origins.add(fresh['origin']);boot(fresh);expect(page.get_by_role('combobox',name='主世界书',exact=True)).to_have_value('Lore');page.get_by_role('combobox',name='主世界书',exact=True).select_option('');go('保存主世界书绑定');expect(page.locator('#status')).to_contain_text('主世界书绑定已保存');go('放弃主世界书修改')
  expect(page.get_by_role('button',name='查看已绑定主世界书：Lore')).to_have_count(0);mark('after actual restart binding remained, explicit unbind returned role without primary book')
  assert not outside and not errors,(outside,errors);assert cmd('snapshot')['providerCalls']==0;ctx.close();browser.close()
 (OUT/'primary-book-results.json').write_text(json.dumps({'cases':cases,'scope':'real Edge + isolated managed native CLI'},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if p.poll() is None:
  try:p.stdin.write('stop\n');p.stdin.flush();p.wait(timeout=10)
  except Exception:p.terminate();p.wait(timeout=10)

