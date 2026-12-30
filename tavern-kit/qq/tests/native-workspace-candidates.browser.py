"""Actual Edge + native owned synthetic fixture: candidate controls, search, stop, reopen."""
import json,subprocess,sys,time
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--owned'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(x):proc.stdin.write(x+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def mark(s):cases.append(s);print('PASS',s,flush=True)
try:
 info=json.loads(proc.stdout.readline());origins={info['origin']};outside=[];errors=[]
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1080,'height':680})
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(x+'/') for x in origins) else (outside.append(r.request.url),r.abort())[1]);page=ctx.new_page();page.set_default_timeout(12000);page.on('pageerror',lambda e:errors.append(str(e)))
  btn=lambda s:page.get_by_role('button',name=s,exact=True);go=lambda s:btn(s).click()
  def boot(i):
   page.goto(i['origin']+'/native/#launch='+i['ticket']);go('角色资料');page.locator('[data-role-id="actor-b.png"]').click();go('查看聊天记录');page.locator('[data-history-id="原历史.jsonl"]').click()
  boot(info);area=page.get_by_role('textbox',name='本机合成消息')
  area.fill('F11候选UI正常问题');go('发送本机测试消息');expect(page.get_by_text('合成回复：F11候选UI正常问题',exact=True)).to_be_visible();expect(area).to_have_value('')
  assert cmd('snapshot')['providerCalls']==1
  area.fill('应保留的未发送草稿');go('保存草稿');expect(page.get_by_text('草稿已保存到此角色的当前聊天。')).to_be_visible()
  go('重生成最后一条回复');expect(page.get_by_text('候选 2 / 2',exact=True)).to_be_visible();expect(area).to_have_value('应保留的未发送草稿');assert cmd('snapshot')['providerCalls']==2
  row=page.locator('[data-message-number]').last;line=row.get_attribute('data-message-number')
  row.get_by_role('button',name='上一候选第 '+line+' 条',exact=True).click();expect(page.get_by_text('候选 1 / 2',exact=True)).to_be_visible();expect(area).to_have_value('应保留的未发送草稿')
  row=page.locator('[data-message-number]').last;row.get_by_role('button',name='下一候选第 '+line+' 条',exact=True).click();expect(page.get_by_text('候选 2 / 2',exact=True)).to_be_visible();assert cmd('snapshot')['providerCalls']==2
  page.screenshot(path=str(OUT/'f11-real-edge-candidate-controls.png'));mark('actual native WebView candidate 1/2 to 2/2, true model regenerate, draft retained')
  page.get_by_label('搜索当前会话正文').fill('F11候选UI正常问题');go('查找消息正文');matches=page.locator('[data-message-match]');expect(matches).to_have_count(2);matches.first.click();expect(page.get_by_text('F11候选UI正常问题',exact=True)).to_be_visible();page.screenshot(path=str(OUT/'f11-real-edge-message-search.png'));mark('actual message body search returns user and assistant and locates original row')
  area.fill('停止F11重生成本问题');go('发送本机测试消息');expect(page.get_by_text('合成回复：停止F11重生成本问题',exact=True)).to_be_visible();expect(area).to_have_value('')
  before=cmd('snapshot');assert before['providerCalls']==3
  go('重生成最后一条回复');expect(btn('停止生成')).to_be_enabled();end=time.monotonic()+4
  while cmd('snapshot')['providerCalls']<4 and time.monotonic()<end:page.wait_for_timeout(60)
  assert cmd('snapshot')['providerCalls']==4;go('停止生成');expect(page.locator('#status')).to_contain_text('原回复和草稿未变')
  after=cmd('snapshot');assert after['hashes']==before['hashes'];page.screenshot(path=str(OUT/'f11-real-edge-stop-regenerate.png'))
  fresh=cmd('restart');origins.add(fresh['origin']);boot(fresh);expect(page.get_by_text('候选 2 / 2',exact=True)).to_be_visible();expect(page.get_by_text('合成回复：停止F11重生成本问题',exact=True)).to_be_visible();assert cmd('snapshot')['providerCalls']==0
  assert not errors and not outside,(errors,outside);mark('actual cancelled regeneration unchanged raw registered files, reopen prior candidate and normal reply, zero replay')
  ctx.close();browser.close()
 (OUT/'f11-candidates-edge-results.json').write_text(json.dumps({'scope':'actual Edge + isolated native CLI owned loopback fake; no actual WebView2 or real external provider','cases':cases,'external':outside,'errors':errors},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=10)
  except Exception:proc.terminate();proc.wait(timeout=10)
