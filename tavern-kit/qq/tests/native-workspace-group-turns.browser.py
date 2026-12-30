"""Native Edge real DOM, two explicitly selected synthetic Web group members; avoids external model."""
import json,re,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
child=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--owned'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(x):child.stdin.write(x+'\n');child.stdin.flush();return json.loads(child.stdout.readline())
def ok(x):print('PASS',x,flush=True);cases.append(x)
try:
 i=json.loads(child.stdout.readline());origins={i['origin']};errors=[];outside=[]
 with sync_playwright() as p:
  b=p.chromium.launch(channel='msedge',headless=True);ctx=b.new_context(viewport={'width':1110,'height':820})
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(15000)
  btn=lambda x:page.get_by_role('button',name=x,exact=True)
  def go(x):btn(x).click()
  page.goto(i['origin']+'/native/#launch='+i['ticket']);go('最近与群聊');go('新建群聊');page.get_by_label('群名称',exact=True).fill('原生测试双角色群')
  page.locator('input[type=checkbox][value="actor-a.png"]').check();page.locator('input[type=checkbox][value="actor-b.png"]').check();go('保存新群')
  expect(page.get_by_role('heading',name='原生测试双角色群')).to_be_visible();gid=page.locator('[data-group-history]').first.get_attribute('data-group-history');page.locator('[data-group-history="'+gid+'"]').click()
  picker=page.get_by_label('本轮由哪位成员回复');area=page.get_by_role('textbox',name='群消息')
  picker.select_option('actor-a.png');area.fill('角色 A 请发言');go('发送本机测试消息');expect(page.get_by_text('合成回复：角色 A 请发言',exact=True)).to_be_visible()
  expect(area).to_have_value('');picker.select_option('actor-b.png');area.fill('角色 B 请发言');go('发送本机测试消息');expect(page.get_by_text('合成回复：角色 B 请发言',exact=True)).to_be_visible();expect(area).to_have_value('');assert cmd('snapshot')['providerCalls']==2
  page.screenshot(path=str(OUT/'09-native-group-talk.png'));ok('two actual selected member turns, streamed and persisted in the visible group, no arbitrary model')
  go('编辑群消息第 2 条');page.get_by_label('群消息正文').fill('校正第一位成员的回复');go('保存群原消息');expect(page.get_by_text('校正第一位成员的回复',exact=True)).to_be_visible()
  picker.select_option('actor-b.png');area.fill('停止这一轮');go('发送本机测试消息');expect(btn('停止生成')).to_be_enabled();go('停止生成');expect(page.locator('#status')).to_contain_text('原输入仍在');expect(area).to_have_value('停止这一轮')
  page.screenshot(path=str(OUT/'10-native-group-cancel.png'));ok('explicit original group message edit and canceled reply retained draft')
  new=cmd('restart');origins.add(new['origin']);page.goto(new['origin']+'/native/#launch='+new['ticket']);go('最近与群聊');page.get_by_role('button',name=re.compile('原生测试双角色群 ·')).first.click() if page.get_by_role('button',name=re.compile('原生测试双角色群 ·')).count() else page.get_by_role('button',name=re.compile('原生测试双角色群')).first.click()
  if page.locator('[data-group-history]').count():page.locator('[data-group-history="'+gid+'"]').click()
  expect(page.get_by_text('校正第一位成员的回复',exact=True)).to_be_visible();expect(area).to_have_value('停止这一轮');assert cmd('snapshot')['providerCalls']==0
  ok('real process restart recovered group edits and unsent draft, never resent')
  assert not errors and not outside,(errors,outside);ctx.close();b.close()
 (OUT/'group-turn-results.json').write_text(json.dumps({'scope':'real Edge, only isolated managed native general model on loopback, no QQ or outside services','cases':cases,'screenshots':2},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if child.poll() is None:
  try:child.stdin.write('stop\n');child.stdin.flush();child.wait(timeout=10)
  except Exception:child.terminate();child.wait(timeout=10)

