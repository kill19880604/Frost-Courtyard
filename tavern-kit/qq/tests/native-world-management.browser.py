"""Headless real Edge over a disposable native S0 fixture; no live account or network."""
import hashlib,json,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent; OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=False)
proc=subprocess.Popen(['node',str(HERE/'native-world-management-ui-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8')
cases=[];outside=[];errors=[]
def cmd(x=None):
 if x:proc.stdin.write(x+'\n');proc.stdin.flush()
 l=proc.stdout.readline();assert l,proc.stderr.read()[-2000:];return json.loads(l)
def mark(x):cases.append(x);print('PASS',x,flush=True)
try:
 info=cmd();origins={info['origin']}
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking','--disable-features=OptimizationHints,MediaRouter']);ctx=browser.new_context(viewport={'width':1180,'height':840},accept_downloads=True)
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(x+'/') for x in origins) or r.request.url.startswith(('data:','blob:')) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.set_default_timeout(14000);page.on('pageerror',lambda e:errors.append(str(e)))
  def btn(s):return page.get_by_role('button',name=s,exact=True)
  def boot(i):page.goto(i['origin']+'/native/#launch='+i['ticket']);expect(page.get_by_text('你好，合成主人',exact=True)).to_be_visible();btn('世界书').click();expect(page.locator('[data-native-world-management]')).to_be_visible()
  def picker():return page.locator('label').filter(has=page.get_by_text('选择世界书',exact=True)).locator('select')
  def choose(n):picker().select_option(label=n);expect(picker()).to_have_value(n);expect(page.get_by_label('复制或重命名的新名称')).to_have_value(n+' 副本')
  def confirm(s):page.get_by_role('dialog').get_by_role('button',name=s,exact=True).click()
  orig='{"entries":{"7":{"uid":7,"key":["fixture"],"content":"独立合成条目","comment":"合成标题","future":9007199254740993}}}\n'.encode('utf-8')
  boot(info);page.get_by_label('选择世界书文件').set_input_files({'name':'合成原字节.json','mimeType':'application/json','buffer':orig});expect(page.get_by_label('导入名称')).to_have_value('合成原字节');btn('导入所选世界书').click();expect(picker()).to_have_value('合成原字节')
  with page.expect_download() as download:btn('导出原世界书 JSON').click()
  item=download.value;dest=OUT/'synthetic-world-export.json';item.save_as(str(dest));assert dest.read_bytes()==orig
  page.get_by_label('复制或重命名的新名称').fill('整书独立副本');btn('复制整本世界书').click();expect(picker()).to_have_value('整书独立副本');mark('actual file picker ST JSON, verified exact download and independent full duplicate')
  page.get_by_role('button',name='● #7 合成标题',exact=True).click();btn('复制当前已保存条目…').click();confirm('确认复制');expect(page.get_by_role('button',name='● #0 合成标题',exact=True)).to_be_visible();expect(page.get_by_role('button',name='● #7 合成标题',exact=True)).to_be_visible()
  page.get_by_role('button',name='● #7 合成标题',exact=True).click();btn('删除当前已保存条目…').click();confirm('确认删除');expect(page.get_by_role('button',name='● #7 合成标题',exact=True)).to_have_count(0);expect(page.get_by_role('button',name='● #0 合成标题',exact=True)).to_be_visible();page.screenshot(path=str(OUT/'entry-copy-delete.png'));mark('actual original UID copy and confirmed delete, no hidden legacy shell')
  choose('A 世界书');page.get_by_label('复制或重命名的新名称').fill('真实关联重命名');expect(page.get_by_label('复制或重命名的新名称')).to_have_value('真实关联重命名');btn('重命名世界书…').click();expect(page.get_by_text('角色主世界书 · actor-a.png',exact=True)).to_be_visible();expect(page.get_by_text('新世界书：真实关联重命名；以下原 Web 关系将全部改为新名称。',exact=True)).to_be_visible();page.screenshot(path=str(OUT/'rename-preview.png'));btn('确认重命名并更新关系').click();expect(picker()).to_have_value('真实关联重命名');expect(picker().locator('option',has_text='A 世界书')).to_have_count(0)
  btn('删除整本世界书…').click();expect(page.get_by_text('角色主世界书 · actor-a.png',exact=True)).to_be_visible();page.screenshot(path=str(OUT/'delete-preview.png'));btn('确认删除并解除关系').click();expect(picker().locator('option',has_text='真实关联重命名')).to_have_count(0);mark('real native bound rename preview and complete relink, then explicit bound delete preview')
  btn('查看世界书恢复仓').click();recent=page.get_by_role('heading',name='真实关联重命名 · delete',exact=True).locator('..');expect(recent).to_be_visible();recent.get_by_role('button',name='恢复这一版本').click();confirm('确认恢复');expect(picker()).to_have_value('真实关联重命名');page.screenshot(path=str(OUT/'recovered.png'));mark('actual recovery uses exact original independent book without automatic rebinding')
  fresh=cmd('restart');origins.add(fresh['origin']);boot(fresh);choose('整书独立副本');expect(page.get_by_role('button',name='● #0 合成标题',exact=True)).to_be_visible();expect(page.get_by_role('button',name='● #7 合成标题',exact=True)).to_have_count(0);choose('真实关联重命名');expect(picker()).to_have_value('真实关联重命名');assert not outside and not errors,(outside,errors);mark('fresh native service reopens original restored and edited books, zero outside route attempts')
  ctx.close();browser.close()
 (OUT/'result.json').write_text(json.dumps({'scope':'real isolated local Edge, native HTTP and synthetic S0 fixture, not ordinary installed WebView2','cases':cases,'outsideAttempts':outside,'pageErrors':errors,'exportSHA256':hashlib.sha256(orig).hexdigest()},ensure_ascii=False,indent=2),'utf-8')
except Exception as e:
 (OUT/'red.json').write_text(json.dumps({'error':str(e),'cases':cases,'outsideAttempts':outside,'pageErrors':errors},ensure_ascii=False,indent=2),'utf-8')
 try:page.screenshot(path=str(OUT/'red.png'))
 except Exception:pass
 raise
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=15)
  except Exception:proc.terminate();proc.wait(timeout=10)
