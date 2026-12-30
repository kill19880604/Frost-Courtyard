"""Actual isolated QQ contacts filter, cached AGY directory, output history media preview and reversible recovery."""
import json,subprocess,sys,re
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
p=subprocess.Popen(['node',str(HERE/'native-workspace-qq-fixture.mjs'),'--media'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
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
  browser=w.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1120,'height':840})
  ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(i['origin']+'/') or r.request.url.startswith('blob:'+i['origin']+'/') else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(26000);page.on('response',lambda r:r.status>=400 and print('HTTP',r.status,r.url,flush=True))
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):
   try:btn(s).click()
   except Exception:
    (OUT/'failure.txt').write_text(page.locator('body').inner_text()+'\n'+json.dumps({'outside':outside,'errors':errors},ensure_ascii=False),encoding='utf8');page.screenshot(path=str(OUT/'failure.png'));raise
  page.goto(i['origin']+'/native/#launch='+i['ticket']);page.wait_for_timeout(900);go('QQ 机器人');go('准备 QQ 连接');go('确认启动已配置 QQ 连接')
  for k in range(18):
   page.wait_for_timeout(160)
   if page.get_by_text('已连接 QQ 协调器报告的账号',exact=True).is_visible():break
   go('刷新 QQ 本机状态')
  expect(page.get_by_text('已连接 QQ 协调器报告的账号',exact=True)).to_be_visible()
  assert cmd('media-state')['quotaReads']==0;go('会话与角色绑定');go('显式同步 QQ 联系人');go('确认同步当前 QQ 联系人')
  expect(btn('合成好友 · 20001')).to_be_visible();expect(btn('合成群 · 30123')).to_be_visible();search=page.get_by_label('搜索 QQ 好友或群名称、号码');kind=page.get_by_label('联系人类别')
  search.fill('30123');expect(btn('合成群 · 30123')).to_be_visible();expect(btn('合成好友 · 20001')).to_have_count(0);expect(page.locator('[data-qq-binding]')).to_have_count(1);search.fill('合成好友');expect(btn('合成好友 · 20001')).to_be_visible();expect(btn('合成群 · 30123')).to_have_count(0);search.fill('');kind.select_option('group');expect(btn('合成群 · 30123')).to_be_visible();expect(btn('合成好友 · 20001')).to_have_count(0);kind.select_option('private');expect(btn('合成好友 · 20001')).to_be_visible();expect(btn('合成群 · 30123')).to_have_count(0);kind.select_option('all');page.screenshot(path=str(OUT/'01-contact-filter.png'));mark('actual saved and synced QQ contacts filter by number/name and friend/group')
  page.locator('[data-qq-binding]').filter(has_text='合成已生成素材好友').click();assert cmd('media-state')['quotaReads']==0;go('读取已有型号与 AGY 缓存额度');expect(page.get_by_text('5h 剩余：71%',exact=True)).to_be_visible();expect(page.get_by_text('周剩余：45%',exact=True)).to_be_visible();known=page.get_by_label('当前连接已知模型目录');known.select_option('fixture-claude');expect(page.get_by_label('指定模型 ID（继承可留空）')).to_have_value('fixture-claude-max');expect(page.get_by_label('思考档位')).to_have_value('max');expect(page.get_by_text('5h 剩余：22%',exact=True)).to_be_visible();expect(page.get_by_text('当前额度熔断已生效。',exact=True)).to_be_visible();expect(btn('明确刷新 AGY 额度')).to_be_disabled();expect(btn('明确登录 AGY 授权')).to_be_disabled();page.screenshot(path=str(OUT/'02-known-model-quota.png'));go('放弃会话编辑');assert cmd('media-state')['quotaReads']==1;assert next(x for x in cmd('binding-state')['bindings'] if x['target']=='20001')['model']=='fixture-gemini-high';mark('explicit actual localhost provider-status cache through shared sanitizer; verified family and actual effort; no global/account model selection write')
  original=cmd('media-state');go('查看 合成已生成素材好友 的 QQ 历史');expect(page.get_by_text('原输出本机素材',exact=False)).to_be_visible();go('查看角色生成的配图');expect(page.get_by_role('img',name='角色生成的配图')).to_be_visible();page.wait_for_function("document.querySelector('img[alt=\"角色生成的配图\"]')?.naturalWidth>0");go('查看角色生成的语音');expect(page.get_by_label('角色生成的语音')).to_be_visible();page.wait_for_function("document.querySelector('audio[aria-label=\"角色生成的语音\"]')?.duration>0");page.screenshot(path=str(OUT/'03-qq-original-output.png'));assert cmd('media-state')['history']==original['history'];mark('actual original assistant image and previously unindexed WAV decoded from canonical local owner/index; identical QQ history bytes')
  btn('将此原输出移到回收区').first.click();go('确认移到 QQ 素材回收区');expect(btn('查看角色生成的配图')).to_be_enabled();ret=cmd('media-state');assert ret['assets'][0]['actual'] is None and ret['assets'][1]['actual']==original['assets'][1]['expected'] and ret['history']==original['history'];go('查看角色生成的配图');expect(page.get_by_text('本机原件在回收区；原历史仍保留。',exact=True)).to_be_visible();go('恢复此原输出素材');go('确认恢复 QQ 原输出素材');expect(btn('查看角色生成的配图')).to_be_enabled();ret=cmd('media-state');assert [a['actual'] for a in ret['assets']]==[a['expected'] for a in original['assets']] and ret['history']==original['history'];go('查看角色生成的配图');expect(page.get_by_role('img',name='角色生成的配图')).to_be_visible();mark('explicit only selected history output moved to canonical trash and restored byte-for-byte; original journal unchanged')
  page.get_by_label('人工消息').fill('本机未发送合成草稿');go('返回 QQ 绑定列表');go('工作区首页');go('QQ 机器人');go('会话与角色绑定');go('查看 合成已生成素材好友 的 QQ 历史');expect(page.get_by_label('人工消息')).to_have_value('本机未发送合成草稿');page.get_by_label('人工消息').fill('');assert cmd('media-state')['sends']==0;mark('unsent synthetic manual draft survives leaving and reentering QQ pane in memory only')
  assert ret['sends']==0 and ret['workerStarts']==0 and ret['modelCalls']==[] and ret['quotaReads']==1 and not outside and not errors,(outside,errors);ctx.close();browser.close()
 (OUT/'result.json').write_text(json.dumps({'cases':cases,'networkOutside':outside,'pageErrors':errors,'scope':'actual isolated Edge with native QQ canonical fake local OneBot, actual host media owner/trash and local AGY cached response; external operations zero'},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if p.poll() is None:
  try:p.stdin.write('stop\n');p.stdin.flush();p.wait(timeout=15)
  except Exception:p.terminate();p.wait(timeout=10)
