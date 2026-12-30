"""Actual isolated Edge + canonical QQ coordinator + synthetic loopback model and local media. No real QQ/network/model."""
import json,subprocess,sys,re
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
p=subprocess.Popen(['node',str(HERE/'native-workspace-qq-fixture.mjs'),'--policy'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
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
  browser=w.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1140,'height':840})
  ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(i['origin']+'/') or r.request.url.startswith('blob:'+i['origin']+'/') else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(18000)
  page.on('response',lambda response:response.status>=400 and print('HTTP',response.status,response.url,flush=True))
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):
   try:btn(s).click()
   except Exception:
    (OUT/'failure.txt').write_text(page.locator('body').inner_text()+'\n'+json.dumps({'outside':outside,'errors':errors},ensure_ascii=False),encoding='utf8');page.screenshot(path=str(OUT/'failure.png'));raise
  def label(s):return page.get_by_label(s)
  def refresh():go('刷新 QQ 本机状态')
  page.goto(i['origin']+'/native/#launch='+i['ticket']);page.wait_for_timeout(1100);page.screenshot(path=str(OUT/'00-initial.png'));(OUT/'00-initial.txt').write_text(page.locator('body').inner_text(),encoding='utf8');go('QQ 机器人');expect(page.get_by_text('QQ 当前未连接',exact=True)).to_be_visible();assert cmd('snapshot')['transportStarts']==0
  go('准备 QQ 连接');go('确认启动已配置 QQ 连接')
  for k in range(14):
   page.wait_for_timeout(180)
   if page.get_by_text('已连接 QQ 协调器报告的账号',exact=True).is_visible():break
   refresh()
  expect(page.get_by_text('已连接 QQ 协调器报告的账号',exact=True)).to_be_visible()
  go('会话与角色绑定');go('添加会话绑定')
  label('QQ 号或群号').fill('20001');label('会话显示名称').fill('合成会话策略');label('绑定角色').select_option('A.png');label('模型连接').select_option('custom');label('指定模型 ID（继承可留空）').fill('fixture-policy-model');label('思考档位').select_option('high')
  label('启用会话策略（默认关闭）').check();label('明确深度推理时的档位').select_option('max');label('每日绘图次数（0 不限）').fill('3');label('每日语音次数（0 不限）').fill('4')
  def candidate(s,source,model,effort):
   label(s+' · 连接').select_option(source);label(s+' · 模型 ID').fill(model);label(s+' · 档位').select_option(effort)
  candidate('图片消息候选','agy','fixture-vision','high');candidate('额度不足候选 1','work','fixture-work','max');candidate('额度不足候选 2','deepseek','fixture-deepseek','none')
  go('保存会话绑定');expect(page.get_by_role('heading',name='核对将接收消息的模型连接')).to_be_visible()
  expect(page.get_by_text(re.compile('默认模型：custom / fixture-policy-model'))).to_be_visible();expect(page.get_by_text(re.compile('图片消息候选：Antigravity'))).to_be_visible();expect(page.get_by_text(re.compile('额度不足有序候选：ChatGPT Work'))).to_be_visible();expect(page.get_by_text(re.compile('额度不足有序候选：DeepSeek'))).to_be_visible()
  assert cmd('binding-state')['bindings']==[];page.screenshot(path=str(OUT/'01-policy-disclosure.png'));go('确认接收方并保存')
  expect(page.get_by_text('合成会话策略 · 私聊 · 已暂停',exact=False)).to_be_visible();s=cmd('binding-state');policy=s['bindings'][0]['policy'];assert policy=={'enabled':True,'reasoningEffort':'max','visionFallback':{'source':'agy','model':'fixture-vision','effort':'high'},'quotaFallbacks':[{'source':'work','model':'fixture-work','effort':'max'},{'source':'deepseek','model':'fixture-deepseek','effort':'none'}],'dailyImageLimit':3,'dailyVoiceLimit':4};assert not cmd('snapshot')['modelCalls']
  mark('actual provider disclosure before saving; ordered policy and daily caps stored without model calls')
  i=cmd('restart');page.goto(i['origin']+'/native/#launch='+i['ticket']);go('QQ 机器人');expect(page.get_by_text('QQ 当前未连接',exact=True)).to_be_visible();go('会话与角色绑定')
  page.locator('[data-qq-binding]').click();expect(label('启用会话策略（默认关闭）')).to_be_checked();expect(label('明确深度推理时的档位')).to_have_value('max');expect(label('额度不足候选 1 · 模型 ID')).to_have_value('fixture-work');expect(label('额度不足候选 2 · 模型 ID')).to_have_value('fixture-deepseek');expect(label('每日语音次数（0 不限）')).to_have_value('4');go('放弃会话编辑')
  assert cmd('binding-state')['bindings'][0]['policy']==policy;assert cmd('snapshot')['transportStarts']==1
  mark('actual closed/reopened coordinator retains exact policy and stays offline')
  expect(btn('启动工具自检')).to_be_enabled();go('启动工具自检');go('确认运行本机工具自检')
  for k in range(60):
   page.wait_for_timeout(150);refresh()
   if btn('清理自检结果').is_visible():break
  expect(btn('清理自检结果')).to_be_visible();s=cmd('binding-state');j=next(x for x in s['jobs'] if x['operation']=='agent-test')
  stats=cmd('snapshot');assert j['status']=='done',j;assert [x['tool'] for x in j['toolRuns'] if x['status']=='done']==['tavern_plan','tavern_search','tavern_image','tavern_speech'],j
  assert len(stats['modelCalls'])==5 and {x['model'] for x in stats['modelCalls']}=={'fixture-policy-model'} and {x['effort'] for x in stats['modelCalls']}=={'high'}
  assert stats['artifactCount']==2 and stats['transportStarts']==1 and stats['workerStarts']==0 and stats['sends']==0
  expect(page.get_by_text(re.compile('实际媒体回执：图片、语音'))).to_be_visible();go('查看本机自检图片');expect(page.get_by_role('img',name='本机自检生成图片')).to_be_visible();page.wait_for_function("document.querySelector('img[alt=\"本机自检生成图片\"]')?.naturalWidth>0");go('播放本机自检语音');expect(page.get_by_label('本机自检语音')).to_be_visible();page.wait_for_function("document.querySelector('audio[aria-label=\"本机自检语音\"]')?.duration>0");page.screenshot(path=str(OUT/'02-tools-real-local-receipts.png'));mark('explicit offline self-test uses saved model via actual five SSE exchanges and all three canonical tools; no QQ transport or sends')
  go('清理自检结果');go('确认清理自检结果');expect(page.locator('[data-qq-job]')).to_have_count(0)
  stats=cmd('snapshot');assert stats['artifactCount']==0 and len(stats['modelCalls'])==5 and stats['sends']==0 and stats['workerStarts']==0;assert cmd('binding-state')['bindings'][0]['policy']==policy
  mark('clear actual diagnostic files and owned job; original policy unchanged')
  assert not outside and not errors,(outside,errors);ctx.close();browser.close()
 (OUT/'result.json').write_text(json.dumps({'scope':'actual separate Edge, canonical isolated coordinator, strictly local fake SSE and local media, no external QQ/real model','cases':cases,'networkOutside':outside,'pageErrors':errors},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if p.poll() is None:
  try:p.stdin.write('stop\n');p.stdin.flush();p.wait(timeout=15)
  except Exception:p.terminate();p.wait(timeout=10)
