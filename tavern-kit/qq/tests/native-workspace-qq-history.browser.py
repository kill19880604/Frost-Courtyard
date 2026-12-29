"""Real native Web -> canonical QQ bridge, pre-existing Work binding and already-associated history."""
import json,subprocess,sys,re
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
p=subprocess.Popen(['node',str(HERE/'native-workspace-qq-fixture.mjs'),'--history'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
cases=[]
def receive():
 while True:
  x=p.stdout.readline()
  if not x:raise RuntimeError(p.stderr.read())
  try:return json.loads(x)
  except json.JSONDecodeError:pass
def cmd(x):p.stdin.write(x+'\n');p.stdin.flush();return receive()
def mark(s):print('PASS',s,flush=True);cases.append(s)
try:
 i=receive();outside=[];errors=[]
 with sync_playwright() as w:
  b=w.chromium.launch(channel='msedge',headless=True);ctx=b.new_context(viewport={'width':1090,'height':780})
  ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(i['origin']+'/') else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(13000)
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):btn(s).click()
  page.goto(i['origin']+'/native/#launch='+i['ticket']);go('QQ 机器人')
  expect(page.locator('[data-qq-login="synthetic-disabled"]')).to_be_visible();expect(page.get_by_role('button',name='本机组件登录入口暂不可用',exact=True)).to_be_disabled();expect(page.locator('[data-qq-login] a')).to_have_count(0);assert cmd('snapshot')['transportStarts']==0;page.screenshot(path=str(OUT/'26-native-qq-login-isolated.png'));mark('synthetic QQ component login status clearly disabled, no login link, starting transport or external navigation')
  go('会话与角色绑定')
  go('查看 已保存的Work群 的 QQ 历史');expect(page.get_by_text('已关联的原群历史一',exact=True)).to_be_visible();expect(page.get_by_text('旧群的历史回复',exact=True)).to_be_visible();expect(page.get_by_text(re.compile('原已关联历史（只读）'))).to_be_visible();expect(page.get_by_text('另一账号历史不可见',exact=True)).to_have_count(0)
  go('收到的 QQ 图片 1');im=page.get_by_role('img',name='收到的 QQ 图片 1');expect(im).to_be_visible()
  for k in range(25):
   if im.evaluate('x=>x.naturalWidth')==1:break
   page.wait_for_timeout(100)
  assert im.evaluate('x=>x.naturalWidth')==1
  assert cmd('snapshot')['transportStarts']==0;page.screenshot(path=str(OUT/'20-native-qq-associated-history.png'));mark('cold offline selected saved account associated history and actual local image, other account invisible, no prepare')
  go('返回 QQ 绑定列表');go('账号与连接');go('准备 QQ 连接');go('确认启动已配置 QQ 连接')
  for k in range(20):
   page.wait_for_timeout(150)
   if page.get_by_text('已连接 QQ 协调器报告的账号',exact=True).is_visible():break
   go('刷新 QQ 本机状态')
  expect(page.get_by_text('已连接 QQ 协调器报告的账号',exact=True)).to_be_visible();go('会话与角色绑定');page.locator('[data-qq-binding]').click()
  expect(page.get_by_label('模型连接')).to_have_value('work');expect(page.get_by_label('指定模型 ID（继承可留空）')).to_have_value('gpt-6.2-astra');expect(page.get_by_label('思考档位')).to_have_value('max')
  page.get_by_label('会话显示名称').fill('修改了标签的Work群');go('保存会话绑定');expect(page.get_by_text('修改了标签的Work群 · 群聊 · 已暂停',exact=False)).to_be_visible()
  state=cmd('binding-state');work=state['bindings'][0];assert work['source']=='work' and work['model']=='gpt-6.2-astra' and work['effort']=='max'
  page.locator('[data-qq-binding]').click();expect(page.get_by_label('模型连接')).to_have_value('work');expect(page.get_by_label('思考档位')).to_have_value('max');page.screenshot(path=str(OUT/'21-native-qq-saved-work.png'));go('放弃会话编辑')
  go('查看 修改了标签的Work群 的 QQ 历史');expect(page.get_by_text('旧群的历史回复',exact=True)).to_be_visible();assert cmd('snapshot')['sends']==0;assert cmd('snapshot')['workerStarts']==0
  mark('saved existing Work binding reopened exact model/effort, modified label through canonical store and retained original associated chat')
  assert not outside and not errors,(outside,errors);ctx.close();b.close()
 (OUT/'qq-history-work-results.json').write_text(json.dumps({'scope':'real Edge, canonical isolated local QQ backend, actual old account association and incoming image; fake OneBot only','cases':cases},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if p.poll() is None:
  try:p.stdin.write('stop\n');p.stdin.flush();p.wait(timeout=10)
  except Exception:p.terminate();p.wait(timeout=10)

