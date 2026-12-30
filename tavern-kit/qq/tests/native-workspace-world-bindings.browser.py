"""Actual native Edge UI + isolated original world binding fixtures, no real network."""
import json,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--owned'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(x):proc.stdin.write(x+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def mark(x):cases.append(x);print('PASS',x,flush=True)
try:
 info=json.loads(proc.stdout.readline());origins={info['origin']};outside=[];errors=[]
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1080,'height':680})
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(x+'/') for x in origins) else (outside.append(r.request.url),r.abort())[1]);page=ctx.new_page();page.set_default_timeout(12000);page.on('pageerror',lambda e:errors.append(str(e)))
  btn=lambda s:page.get_by_role('button',name=s,exact=True);go=lambda s:btn(s).click()
  def boot(i):page.goto(i['origin']+'/native/#launch='+i['ticket']);expect(page.get_by_text('你好，合成主人',exact=True)).to_be_visible()
  def global_panel():go('世界书');go('管理账号全局世界书');panel=page.locator('[data-world-binding="global"]');expect(panel.get_by_role('heading',name='账号全局世界书绑定')).to_be_visible();return panel
  def persona_panel():go('我的设定');go('管理此人设世界书');panel=page.locator('[data-world-binding="persona"]');expect(panel.get_by_label('人设世界书绑定')).to_be_visible();return panel
  def chat_panel():
   go('角色资料');page.locator('[data-role-id="actor-b.png"]').click();go('查看聊天记录');page.locator('[data-history-id="原历史.jsonl"]').click();go('当前聊天世界书绑定');panel=page.locator('[data-world-binding="chat"]');expect(panel.get_by_label('当前聊天世界书绑定')).to_be_visible();return panel
  boot(info);panel=global_panel();lore=panel.locator('input[value="Lore"]');expect(lore).to_be_visible();lore.check();expect(btn('返回世界书')).to_be_disabled();go('保存账号全局世界书绑定')
  expect(btn('管理账号全局世界书')).to_be_visible();panel=global_panel();expect(panel.locator('input[value="Lore"]')).to_be_checked();page.screenshot(path=str(OUT/'world-global.png'));go('返回世界书');mark('actual account global checkbox, dirty return lock, saved and reopened selection')
  panel=persona_panel();panel.get_by_label('人设世界书绑定').select_option('A 世界书');go('保存人设世界书绑定');expect(btn('管理此人设世界书')).to_be_visible();panel=persona_panel();expect(panel.get_by_label('人设世界书绑定')).to_have_value('A 世界书');page.screenshot(path=str(OUT/'world-persona.png'));go('返回人设')
  mark('actual active persona selection, original mirror saved and reopened via same screen')
  panel=chat_panel();panel.get_by_label('当前聊天世界书绑定').select_option('Lore');expect(btn('返回聊天')).to_be_disabled();go('保存当前聊天世界书绑定');expect(page.locator('#page-title')).to_have_text('原历史.jsonl');panel=chat_panel();expect(panel.get_by_label('当前聊天世界书绑定')).to_have_value('Lore');page.screenshot(path=str(OUT/'world-chat.png'));go('返回聊天');mark('actual direct chat binding saved, current history reopened with fresh revision')
  expect(page.get_by_role('textbox',name='本机合成消息')).to_be_enabled();page.get_by_role('textbox',name='本机合成消息').fill('示例原位绑定验收');go('发送本机测试消息');expect(page.get_by_text('合成回复：示例原位绑定验收',exact=True)).to_be_visible();assert cmd('snapshot')['providerCalls']==1
  fresh=cmd('restart');origins.add(fresh['origin']);boot(fresh);panel=global_panel();expect(panel.locator('input[value="Lore"]')).to_be_checked();go('返回世界书');panel=persona_panel();expect(panel.get_by_label('人设世界书绑定')).to_have_value('A 世界书');go('返回人设');panel=chat_panel();expect(panel.get_by_label('当前聊天世界书绑定')).to_have_value('Lore');go('返回聊天');expect(page.get_by_text('合成回复：示例原位绑定验收',exact=True)).to_be_visible();assert cmd('snapshot')['providerCalls']==0;assert not outside and not errors,(outside,errors);mark('actual native new-run all three binding settings and completed chat reopen, no repeated model calls')
  ctx.close();browser.close()
 (OUT/'world-bindings-edge-results.json').write_text(json.dumps({'scope':'actual Edge plus isolated native owned fixture fake HTTP, not normal installed WebView2','cases':cases,'outside':outside,'errors':errors},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=10)
  except Exception:proc.terminate();proc.wait(timeout=10)
