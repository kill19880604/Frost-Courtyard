"""Public synthetic browser fixture, never authenticates a real provider."""
from pathlib import Path
import subprocess,sys,json
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
child=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--owned'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(x): child.stdin.write(x+'\n');child.stdin.flush();return json.loads(child.stdout.readline())
def done(x): print('PASS',x,flush=True);cases.append(x)
try:
 info=json.loads(child.stdout.readline());origins={info['origin']};outside=[];errors=[]
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1080,'height':760})
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(12000)
  def boot(i):
   page.goto(i['origin']+'/native/#launch='+i['ticket'])
   page.locator('[data-page=settings]').click()
   expect(page.get_by_role('heading',name='本机兼容连接')).to_be_visible()
  boot(info)
  addr=page.get_by_label('兼容 API 地址');addr.fill('https://fixture.invalid/v1')
  page.get_by_role('button',name='保存连接地址').click();expect(page.locator('#status')).to_contain_text('已保存本账号连接配置')
  def add(label,value):
   page.get_by_label('密钥备注（仅当前电脑）').fill(label)
   page.get_by_label('新增连接密钥').fill(value)
   page.get_by_role('button',name='添加并使用').click()
   expect(page.get_by_text(label+'（当前使用）',exact=True)).to_be_visible()
   expect(page.get_by_label('新增连接密钥')).to_have_value('')
   assert value not in page.locator('body').inner_text()
  add('第一份合成连接','synthetic-test-secret-one')
  add('第二份合成连接','synthetic-test-secret-two')
  row=page.locator('li').filter(has_text='第一份合成连接')
  row.get_by_role('button',name='使用此密钥').click();expect(page.get_by_text('第一份合成连接（当前使用）',exact=True)).to_be_visible()
  second=page.locator('li').filter(has_text='第二份合成连接')
  second.get_by_role('button',name='移除此密钥…').click();second.get_by_role('button',name='取消',exact=True).click();expect(page.get_by_text('第二份合成连接')).to_be_visible()
  second.get_by_role('button',name='移除此密钥…').click();second.get_by_role('button',name='确认移除此密钥').click();expect(page.get_by_text('第二份合成连接',exact=True)).to_have_count(0)
  page.screenshot(path=str(OUT/'synthetic-connection.png'));done('actual browser saves address, adds two masked keys, selects and explicitly removes only one')
  info=cmd('restart');origins.add(info['origin']);boot(info)
  expect(page.get_by_label('兼容 API 地址')).to_have_value('https://fixture.invalid/v1')
  expect(page.get_by_text('第一份合成连接（当前使用）',exact=True)).to_be_visible()
  assert cmd('snapshot')['providerCalls']==0
  assert not errors and not outside,(errors,outside)
  done('actual service restart preserves key selection and no external calls')
  ctx.close();browser.close()
 (OUT/'results.json').write_text(json.dumps({'cases':cases,'externalRequests':len(outside),'providerCalls':0},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if child.poll() is None:
  try:child.stdin.write('stop\n');child.stdin.flush();child.stdin.close();child.wait(timeout=10)
  except Exception:child.terminate();child.wait(timeout=10)
