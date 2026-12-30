"""Actual Edge -> authenticated Web -> canonical QQ Bridge -> local synthetic OneBot. No external QQ."""
import json,subprocess,sys,re
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
p=subprocess.Popen(['node',str(HERE/'native-workspace-qq-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
cases=[]
def receive():
 while True:
  line=p.stdout.readline()
  if not line:raise RuntimeError('fixture closed: '+p.stderr.read())
  try:return json.loads(line)
  except json.JSONDecodeError:continue
def cmd(x):p.stdin.write(x+'\n');p.stdin.flush();return receive()
def mark(x):print('PASS',x,flush=True);cases.append(x)
try:
 i=receive();outside=[];errors=[]
 with sync_playwright() as w:
  browser=w.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1110,'height':820})
  ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(i['origin']+'/') else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(13000)
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):btn(s).click()
  page.goto(i['origin']+'/native/#launch='+i['ticket']);go('QQ 机器人');expect(page.get_by_text('QQ 当前未连接',exact=True)).to_be_visible();assert cmd('snapshot')['transportStarts']==0
  go('准备 QQ 连接');expect(page.get_by_role('heading',name='确认启动已配置 QQ 连接')).to_be_visible();go('确认启动已配置 QQ 连接')
  for k in range(12):
   page.wait_for_timeout(200)
   if page.get_by_text('已连接 QQ 协调器报告的账号',exact=True).is_visible():break
   go('刷新 QQ 本机状态')
  expect(page.get_by_text('已连接 QQ 协调器报告的账号',exact=True)).to_be_visible();expect(page.get_by_text(re.compile('活动账号：10001'))).to_be_visible();assert cmd('snapshot')['transportStarts']==1
  page.screenshot(path=str(OUT/'14-native-qq-connection.png'));mark('cold native QQ status did not prepare anything; explicit confirmed local synthetic connection')
  go('会话与角色绑定');go('显式同步 QQ 联系人');go('确认同步当前 QQ 联系人');go('合成好友 · 20001');page.get_by_label('会话显示名称').fill('人工确认合成绑定');page.get_by_label('绑定角色').select_option('A.png');page.get_by_label('此会话允许自动回复').check();page.get_by_label('模型连接').select_option('custom');page.get_by_label('指定模型 ID（继承可留空）').fill('fixture-no-network');page.get_by_label('思考档位').select_option('high');page.get_by_label('上下文容量（K）').fill('64');go('保存会话绑定');go('确认接收方并保存')
  expect(page.get_by_text('人工确认合成绑定 · 私聊 · 已启用',exact=False)).to_be_visible();page.screenshot(path=str(OUT/'15-native-qq-binding.png'));mark('real canonical QQ contacts and binding persistence, model/effort selected')
  go('账号与连接');go('启用自动回复');go('确认启用回复');expect(page.get_by_text('实际回复：正在接收回复任务；保存意图：开启')).to_be_visible()
  cmd('fixture-message');go('队列与送达核对')
  for k in range(20):
   page.wait_for_timeout(160)
   if page.get_by_text('需人工核对',exact=False).count() or page.get_by_text('暂停待核对',exact=False).count() or page.get_by_text('失败 ·',exact=False).count():break
   go('刷新 QQ 本机状态')
  expect(page.locator('[data-qq-job]').first).to_be_visible();go('诊断原因');expect(page.get_by_role('heading',name='只读诊断')).to_be_visible();expect(page.get_by_text(re.compile('QQ 协议端连接 · QQ 协议端已在线'))).to_be_visible()
  go('取消此任务…');page.get_by_role('heading',name='确认取消此任务').wait_for();go('取消');assert not page.get_by_text('已取消 ·',exact=False).count();go('取消此任务…');go('确认取消此任务');expect(page.get_by_text('已取消 ·',exact=False)).to_be_visible()
  page.screenshot(path=str(OUT/'16-native-qq-queue.png'));go('账号与连接');go('暂停自动回复');go('确认暂停回复');expect(page.get_by_text('实际回复：暂停；保存意图：暂停')).to_be_visible()
  stats=cmd('snapshot');assert stats['sends']==0 and stats['workerStarts']==0;assert not outside and not errors,(outside,errors)
  mark('actual queue review/explicit skip, global pause; no QQ send or old worker startup')
  ctx.close();browser.close()
 (OUT/'qq-panel-results.json').write_text(json.dumps({'cases':cases,'scope':'real Edge authenticated native Web and actual canonical isolated QQ Bridge over dedicated host link; OneBot fake; no outside services'},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if p.poll() is None:
  try:p.stdin.write('stop\n');p.stdin.flush();p.wait(timeout=10)
  except Exception:p.terminate();p.wait(timeout=10)

