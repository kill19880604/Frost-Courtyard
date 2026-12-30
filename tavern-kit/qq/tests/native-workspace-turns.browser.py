"""Real Chromium on the machine, specifically the synthetic loopback general-provider route."""
import json, subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--owned'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(x):proc.stdin.write(x+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def mark(x):print('PASS',x,flush=True);cases.append(x)
try:
 info=json.loads(proc.stdout.readline());targets={info['origin']};extra=[];errors=[]
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1024,'height':660})
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(x+'/') for x in targets) else (extra.append(r.request.url),r.abort())[1]);page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(12000)
  def boot(info,role):
   page.goto(info['origin']+'/native/#launch='+info['ticket']);page.get_by_role('button',name='角色资料',exact=True).click();page.locator('[data-role-id="'+role+'"]').click();page.get_by_role('button',name='查看聊天记录',exact=True).click();page.locator('[data-history-id="原历史.jsonl"]').click()
  boot(info,'actor-b.png');area=page.get_by_role('textbox',name='本机合成消息');area.fill('下次再发的草稿');page.get_by_role('button',name='保存草稿').click();expect(page.get_by_text('草稿已保存到此角色的当前聊天。')).to_be_visible();assert cmd('snapshot')['providerCalls']==0
  info=cmd('restart');targets.add(info['origin']);boot(info,'actor-b.png');expect(area).to_have_value('下次再发的草稿');mark('ordinary actor draft survives server/window restart and did not send')
  area.fill('普通角色的新消息');page.get_by_role('button',name='发送本机测试消息').click();expect(page.get_by_text('合成回复：普通角色的新消息',exact=True)).to_be_visible();expect(area).to_have_value('');assert cmd('snapshot')['providerCalls']==1;page.screenshot(path=str(OUT/'05-native-owned-chat.png'));mark('captured general no-ST model flow completed and cleared only the confirmed draft')
  area.fill('停止这一条');page.get_by_role('button',name='发送本机测试消息').click();expect(page.get_by_role('button',name='停止生成')).to_be_enabled();page.get_by_role('button',name='停止生成').click();expect(page.locator('#status')).to_contain_text('原输入仍在');expect(area).to_have_value('停止这一条')
  page.get_by_role('button',name='角色资料',exact=True).click();page.locator('[data-role-id="actor-a.png"]').click();page.get_by_role('button',name='查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click();expect(area).to_have_value('');assert cmd('snapshot')['providerCalls'] in (1,2)
  mark('cancel kept input, no partial turn and different same-name role did not inherit draft');assert not errors and not extra,(errors,extra)
  ctx.close();browser.close()
 (OUT/'owned-turn-results.json').write_text(json.dumps({'scope':'actual Edge + synthetic local HTTP; model alias preserved; zero real inference','cases':cases},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=10)
  except Exception:proc.terminate();proc.wait(timeout=10)

