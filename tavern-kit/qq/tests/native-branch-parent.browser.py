"""Actual isolated Edge: exact per-row branch and original parent navigation."""
import json,subprocess,sys,shutil
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
nodeArg=sys.argv[sys.argv.index('--node')+1] if '--node' in sys.argv else shutil.which('node')
if not nodeArg:raise RuntimeError('Supply reviewed Node via --node')
child=subprocess.Popen([str(Path(nodeArg).resolve(strict=True)),str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
cases=[];outside=[];errors=[]
def mark(s):cases.append(s);print('PASS',s,flush=True)
try:
 line=child.stdout.readline()
 if not line:raise RuntimeError(child.stderr.read()[:1000])
 info=json.loads(line);origin=info['origin']
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1120,'height':820});ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') or r.request.url.startswith('blob:') else (outside.append(r.request.url),r.abort())[1]);page=ctx.new_page();page.set_default_timeout(20000);page.on('pageerror',lambda e:errors.append(str(e)))
  btn=lambda n:page.get_by_role('button',name=n,exact=True);title=page.locator('#page-title');field=page.get_by_label('分支保留到第几条（含，0 为仅会话头）')
  page.goto(origin+'/native/#launch='+info['ticket']);expect(title).to_have_text('工作区',timeout=25000);btn('角色资料').click();page.locator('[data-role-id="actor-b.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click();btn('从第 2 条建立分支…').click();expect(field).to_have_value('2');btn('创建独立分支').click();expect(page.get_by_text('B 原位消息 2',exact=True)).to_be_visible();expect(page.get_by_text('B 原位消息 3',exact=True)).to_have_count(0);childId=title.inner_text();assert childId.startswith('分支-');expect(btn('返回父聊天')).to_be_enabled();btn('返回父聊天').click();expect(title).to_have_text('原历史.jsonl');expect(page.get_by_text('B 原位消息 4',exact=True)).to_be_visible();mark('actual per-row solo branch exactly 2 and parent original reopens with full tail')
  btn('导出与分支').click();page.get_by_label('新的历史文件名称（无需 .jsonl）').fill('改名后原父聊天');btn('重命名这份历史').click();expect(title).to_have_text('改名后原父聊天.jsonl');btn('返回历史列表').click();page.locator('[data-history-id="'+childId+'"]').click();expect(btn('返回父聊天')).to_be_enabled();btn('返回父聊天').click();expect(title).to_have_text('改名后原父聊天.jsonl');expect(page.get_by_text('B 原位消息 4',exact=True)).to_be_visible();mark('same role parent rename follows original stable alias, not stale file name')
  btn('最近与群聊').click();page.locator('[data-native-group="group-fixture"]').click();page.locator('[data-group-history="group-fixture"]').click();btn('从第 1 条建立分支…').click();expect(field).to_have_value('1');btn('创建独立分支').click();expect(page.get_by_text('群原文件，禁止写',exact=True)).to_be_visible();expect(btn('返回父聊天')).to_be_enabled();btn('设为群当前会话').click();expect(btn('返回父聊天')).to_be_enabled();btn('返回父聊天').click();expect(page.get_by_role('heading',name='group-fixture.jsonl',exact=True)).to_be_visible();btn('返回群会话列表').click();expect(page.locator('[data-group-history="group-fixture"]')).to_have_text('group-fixture（当前）');mark('actual exact group branch and return makes verified original the current same-group chat')
  assert not outside and not errors,(outside,errors);ctx.close();browser.close()
 (OUT/'results.json').write_text(json.dumps({'cases':cases,'outsideRequests':len(outside),'pageErrors':len(errors),'syntheticOnly':True},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if child.poll() is None:
  try:child.stdin.write('stop\n');child.stdin.flush();child.wait(timeout=12)
  except Exception:child.terminate();child.wait(timeout=10)
