"""Role and group history rename/plain-text download, explicit reversible deletion using real Edge."""
import subprocess,json,sys,tempfile,re
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
ch=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--owned'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def mark(s):print('PASS',s,flush=True);cases.append(s)
try:
 info=json.loads(ch.stdout.readline());origins={info['origin']};errors=[];outside=[]
 with tempfile.TemporaryDirectory(prefix='frost-history-export-') as d,sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(accept_downloads=True,viewport={'width':1090,'height':790})
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(10000)
  button=lambda x:page.get_by_role('button',name=x,exact=True)
  def go(x):button(x).click()
  page.goto(info['origin']+'/native/#launch='+info['ticket']);go('角色资料');page.locator('[data-role-id="actor-b.png"]').click();go('查看聊天记录');page.locator('[data-history-id="原历史.jsonl"]').click();area=page.get_by_role('textbox',name='本机合成消息');area.fill('改名保留的草稿');go('保存草稿');expect(page.get_by_text('草稿已保存到此角色的当前聊天。',exact=True)).to_be_visible()
  go('导出与分支')
  with page.expect_download() as dl:go('导出纯文本')
  result=Path(d)/'history.txt';dl.value.save_as(str(result));assert 'B 原位消息 4' in result.read_text('utf8')
  page.get_by_label('新的历史文件名称（无需 .jsonl）').fill('B 改名后历史');go('重命名这份历史');expect(page.locator('#page-title')).to_have_text('B 改名后历史.jsonl');expect(area).to_have_value('改名保留的草稿');go('导出与分支')
  go('删除这份历史…');go('取消删除');expect(button('删除这份历史…')).to_be_enabled();go('删除这份历史…');page.screenshot(path=str(OUT/'11-history-delete-confirm.png'));go('确认删除并保留恢复件');expect(page.locator('#page-title')).to_contain_text('聊天记录');assert page.locator('[data-history-id="B 改名后历史.jsonl"]').count()==0
  mark('role plain text, actual rename retained draft, cancelled then explicit recoverable delete')
  go('最近与群聊');page.locator('[data-native-group="group-fixture"]').click();page.locator('[data-group-history="group-fixture"]').click()
  page.get_by_label('分支保留到第几条（含，0 为仅会话头）').fill('1');go('创建独立分支');expect(page.get_by_role('heading',name=re.compile(r'^分支-.+jsonl$'))).to_be_visible()
  with page.expect_download() as dl:go('导出纯文本')
  result=Path(d)/'group.txt';dl.value.save_as(str(result));assert '群原文件，禁止写' in result.read_text('utf8')
  page.get_by_label('新的历史文件名称（无需 .jsonl）').fill('群分支可见重命名');go('重命名这份历史');expect(page.get_by_role('heading',name='群分支可见重命名.jsonl')).to_be_visible()
  go('删除这份历史…');go('确认删除并保留恢复件');expect(page.locator('[data-group-history="group-fixture"]')).to_be_visible();assert page.locator('[data-group-history="群分支可见重命名"]').count()==0
  mark('group original untouched, explicit branch text export and rename/delete while original remains')
  assert not errors and not outside,(errors,outside);ctx.close();browser.close()
 (OUT/'history-mutations-results.json').write_text(json.dumps({'cases':cases,'scope':'actual Edge over managed isolated CLI'},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if ch.poll() is None:
  try:ch.stdin.write('stop\n');ch.stdin.flush();ch.wait(timeout=10)
  except Exception:ch.terminate();ch.wait(timeout=10)

