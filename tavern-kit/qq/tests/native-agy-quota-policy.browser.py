"""Actual Edge QQ and native connection settings use one local canonical AGY quota guard, no external provider."""
import json,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
p=subprocess.Popen(['node',str(HERE/'native-workspace-qq-fixture.mjs'),'--quota-policy'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
cases=[]
def receive():
 while True:
  x=p.stdout.readline()
  if not x:raise RuntimeError(p.stderr.read())
  try:return json.loads(x)
  except json.JSONDecodeError:continue
def cmd(x):p.stdin.write(x+'\n');p.stdin.flush();return receive()
def mark(s):print('PASS',s,flush=True);cases.append(s)
try:
 i=receive();outside=[];errors=[]
 with sync_playwright() as w:
  browser=w.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1150,'height':840})
  ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(i['origin']+'/') else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(25000)
  page.on('response',lambda r:r.status>=400 and print('HTTP',r.status,r.url,flush=True))
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):btn(s).click()
  def panel():return page.get_by_role('region',name='AGY 全局额度与QQ群策略')
  def controls():
   card=panel();return [card.get_by_label(s) for s in ['启用 AGY 双窗口额度熔断','手动 AGY 熔断','允许 AGY 用于QQ群聊','AGY 5h 剩余额度阈值（%）','AGY 周剩余额度阈值（%）']]
  def readstate():
   s=cmd('quota-policy-state');assert s['quotaRemoteCalls']==0 and s['sends']==0 and s['workerStarts']==0;return s
  def qq_form():
   go('QQ 机器人');go('会话与角色绑定');page.locator('[data-qq-binding]').filter(has_text='合成已生成素材好友').click();expect(panel()).to_be_visible()
  page.goto(i['origin']+'/native/#launch='+i['ticket']);page.wait_for_timeout(900);start=readstate();bindings=cmd('binding-state')['bindings'];qq_form()
  auto,manual,group,short,week=controls();expect(auto).to_be_checked();expect(manual).not_to_be_checked();expect(group).not_to_be_checked();expect(short).to_have_value('10');expect(week).to_have_value('15');before=readstate();assert before['file']==start['file'] and before['quotaPolicyWrites']==0 and before['quotaPolicyReads']>=1;assert cmd('snapshot')['transportStarts']==0
  mark('cold QQ policy opening automatically reads actual local config only, no transport/remote refresh/write')
  short.fill('100');expect(btn('保存 AGY 额度策略')).to_be_disabled();short.fill('22');week.fill('55');auto.uncheck();manual.check();group.check()
  go('保存 AGY 额度策略');expect(btn('确认保存 AGY 全局额度策略')).to_be_visible();assert readstate()['file']==before['file'];go('取消保存');assert readstate()['quotaPolicyWrites']==0;go('保存 AGY 额度策略');go('确认保存 AGY 全局额度策略')
  expect(panel().get_by_text('AGY全局额度策略已保存。没有向外部服务发送请求。',exact=True)).to_be_visible();first=readstate();assert first['file']=={'fuseEnabled':False,'manualFuse':True,'groupEnabled':True,'fiveHourMinRemainingPct':22,'weeklyMinRemainingPct':55,'defaultModel':'fixture-gemini-high','defaultEffort':'high','fixtureUnknown':{'preserve':'synthetic'}};assert first['quotaPolicyWrites']==1 and first['settingsSha']==start['settingsSha'];assert cmd('binding-state')['bindings']==bindings
  page.screenshot(path=str(OUT/'01-qq-policy.png'));mark('QQ five fields explicit validated save uses canonical file; invalid threshold cannot submit, cancel no write, model/bindings unchanged')
  go('放弃会话编辑');go('配置');expect(panel()).to_be_visible();auto,manual,group,short,week=controls();expect(auto).not_to_be_checked();expect(manual).to_be_checked();expect(group).to_be_checked();expect(short).to_have_value('22');expect(week).to_have_value('55')
  manual.uncheck();auto.check();group.uncheck();week.fill('60');go('保存 AGY 额度策略');go('确认保存 AGY 全局额度策略');expect(panel().get_by_text('AGY全局额度策略已保存。没有向外部服务发送请求。',exact=True)).to_be_visible();second=readstate();assert second['quotaPolicyWrites']==2 and second['policy']['policy']=={'fuseEnabled':True,'manualFuse':False,'groupEnabled':False,'fiveHourMinRemainingPct':22,'weeklyMinRemainingPct':60};assert second['settingsSha']==start['settingsSha'] and cmd('binding-state')['bindings']==bindings
  page.screenshot(path=str(OUT/'02-shared-global-panel.png'));mark('same settings-side controls read QQ save, write the same actual file with unchanged current Web and QQ model/binding')
  probe={'op':'quota-policy-save','body':{'provider':'agy','revision':first['policy']['revision'],'policy':first['policy']['policy'],'confirmed':True}};assert cmd('quota-policy-probe '+json.dumps(probe))['status']==409
  probe['body']['revision']=second['policy']['revision'];probe['body']['policy']['weeklyMinRemainingPct']=100;assert cmd('quota-policy-probe '+json.dumps(probe))['status']==400;assert readstate()['file']==second['file']
  i=cmd('restart');page.goto(i['origin']+'/native/#launch='+i['ticket']);go('配置');expect(panel()).to_be_visible();auto,manual,group,short,week=controls();expect(auto).to_be_checked();expect(manual).not_to_be_checked();expect(group).not_to_be_checked();expect(short).to_have_value('22');expect(week).to_have_value('60');final=readstate();assert final['file']==second['file'] and final['settingsSha']==start['settingsSha'] and cmd('binding-state')['bindings']==bindings and cmd('snapshot')['transportStarts']==0;assert not outside and not errors,(outside,errors)
  page.screenshot(path=str(OUT/'03-after-restart.png'));mark('stale/illegal policy rejected, restart rebuilt actual canonical guard from disk; no real model/network/QQ activity')
  ctx.close();browser.close()
 (OUT/'result.json').write_text(json.dumps({'cases':cases,'networkOutside':outside,'pageErrors':errors,'scope':'actual isolated Edge, existing provider-admin private local HTTP + canonical createAgyQuotaGuard config file; two local writes, zero external usage/send, original models/bindings unchanged'},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if p.poll() is None:
  try:p.stdin.write('stop\n');p.stdin.flush();p.wait(timeout=15)
  except Exception:p.terminate();p.wait(timeout=10)
