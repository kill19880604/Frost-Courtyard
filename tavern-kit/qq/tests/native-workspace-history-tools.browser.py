"""G1 local Edge UI over the no-ST isolated managed CLI, group and recent/history tools."""
import json, subprocess,sys,tempfile,re
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
child=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(x):child.stdin.write(x+'\n');child.stdin.flush();return json.loads(child.stdout.readline())
def yes(x):cases.append(x);print('PASS',x,flush=True)
try:
 i=json.loads(child.stdout.readline());origins={i['origin']};outside=[];errors=[]
 with tempfile.TemporaryDirectory(prefix='frost-history-qa-') as tmp,sync_playwright() as p:
  b=p.chromium.launch(channel='msedge',headless=True);ctx=b.new_context(viewport={'width':1100,'height':760},accept_downloads=True)
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(10000)
  button=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):button(s).click()
  def start(i):page.goto(i['origin']+'/native/#launch='+i['ticket']);go('最近与群聊')
  start(i);page.locator('[data-native-group="group-fixture"]').click();page.get_by_label('群显示名称').fill('独立群会话可见测试');go('保存群名')
  page.locator('[data-group-history="group-fixture"]').click();expect(page.get_by_text('群原文件，禁止写',exact=True)).to_be_visible()
  with page.expect_download() as d:go('导出这个版本的原始 JSONL')
  file=Path(tmp)/'group.jsonl';d.value.save_as(str(file));raw=file.read_text('utf8');assert '群原文件，禁止写' in raw
  page.get_by_label('分支保留到第几条（含，0 为仅会话头）').fill('1');go('创建独立分支');expect(page.get_by_role('heading',name=re.compile(r'^分支-.+jsonl$'))).to_be_visible()
  go('设为群当前会话');expect(page.locator('#status')).to_have_text('群当前会话已更改。');go('返回群会话列表');chosen=page.locator('[data-group-history^="分支-"]').inner_text();assert chosen.endswith('（当前）')
  page.get_by_label('选择要作为独立会话导入的 JSONL').set_input_files(str(file));go('确认导入为新会话');expect(page.get_by_role('heading',name=re.compile(r'^导入-.+jsonl$'))).to_be_visible()
  page.screenshot(path=str(OUT/'07-native-group-history.png'));yes('group original export, rename visible name, new branch, explicit group current and import')
  start_info=cmd('snapshot');assert start_info['providerCalls']==0;assert start_info['hashes']['9']==i['hashes']['9']
  fresh=cmd('restart');origins.add(fresh['origin']);start(fresh);page.locator('[data-native-group="group-fixture"]').click();expect(page.get_by_label('群显示名称')).to_have_value('独立群会话可见测试');expect(page.locator('[data-group-history^="分支-"]')).to_have_text(chosen);assert page.locator('[data-group-history^="导入-"]').count()==1
  go('返回最近与群聊');page.get_by_role('button',name='actor-b · 原历史',exact=True).click();expect(page.get_by_text('B 原位消息 4',exact=True)).to_be_visible();go('导出与分支');page.get_by_label('分支保留到第几条（含，0 为仅会话头）').fill('1');go('创建独立分支');expect(page.get_by_text('B 原位消息 1',exact=True)).to_be_visible();expect(page.get_by_text('B 原位消息 2',exact=True)).to_have_count(0)
  page.screenshot(path=str(OUT/'08-recent-role-branch.png'));yes('restart kept original group state; recent item directly opened same-name selected role, exact line branch')
  assert not errors and not outside,(errors,outside);assert cmd('snapshot')['providerCalls']==0
  ctx.close();b.close()
 (OUT/'group-history-results.json').write_text(json.dumps({'scope':'real Edge isolated managed CLI','cases':cases,'screenshots':2},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if child.poll() is None:
  try:child.stdin.write('stop\n');child.stdin.flush();child.wait(timeout=10)
  except Exception:child.terminate();child.wait(timeout=10)

