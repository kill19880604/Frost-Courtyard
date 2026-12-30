"""Ordinary isolated QQ UI operations with a local fake protocol and approved fake summary only."""
import json,subprocess,sys,re,uuid
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
p=subprocess.Popen(['node',str(HERE/'native-workspace-qq-fixture.mjs'),'--operations'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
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
  ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(i['origin']+'/') else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(22000)
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):btn(s).click()
  label=page.get_by_label
  def connect():
   go('准备 QQ 连接');go('确认启动已配置 QQ 连接')
   for k in range(20):
    page.wait_for_timeout(160)
    if page.get_by_text('已连接 QQ 协调器报告的账号',exact=True).is_visible():break
    go('刷新 QQ 本机状态')
   expect(page.get_by_text('已连接 QQ 协调器报告的账号',exact=True)).to_be_visible()
  page.goto(i['origin']+'/native/#launch='+i['ticket']);go('QQ 机器人');connect()
  archive=cmd('archive-state');go('会话与角色绑定');go('添加会话绑定');label('QQ 号或群号').fill('20001');label('会话显示名称').fill('合成旧档案会话');label('绑定角色').select_option('A.png')
  go('读取当前角色预设');expect(label('使用同角色已保存预设').locator('option')).to_have_count(2);label('使用同角色已保存预设').select_option('fixture-same-role');go('填入所选预设')
  expect(label('指定模型 ID（继承可留空）')).to_have_value('fixture-policy-model');expect(label('思考档位')).to_have_value('high');expect(label('语速')).to_have_value('1.2');expect(label('上下文容量（K）')).to_have_value('16')
  label('此会话允许自动回复').check();go('保存会话绑定');go('确认接收方并保存');expect(page.get_by_text('合成旧档案会话 · 私聊 · 已启用',exact=False)).to_be_visible()
  state=cmd('binding-state');binding=state['bindings'][0];assert binding['canAssociateLegacyHistory']
  mark('same-role old preset fills actual binding, explicit save; other role absent')
  go('查看 合成旧档案会话 的 QQ 历史');expect(page.get_by_text('记录总数 0',exact=False)).to_be_visible();go('关联本账号的旧历史');go('确认关联本账号旧历史');expect(page.get_by_text(re.compile('原已关联历史（只读）'))).to_be_visible();expect(page.get_by_text('合成旧历史资料 0，应保留和压缩摘要。',exact=True)).to_be_visible();assert page.get_by_text('另一合成账号专属档案',exact=True).count()==0;assert cmd('archive-state')==archive
  mark('explicitly associated only current-account same role archive, no file bytes/foreign records changed')
  go('查看当前上下文与历史摘要');expect(label('QQ 会话历史摘要')).to_have_value('还没有生成摘要。');go('压缩此会话');go('确认压缩此会话')
  for k in range(45):
   page.wait_for_timeout(180);go('刷新 QQ 本机状态')
   if page.get_by_text(re.compile('历史摘要已写入原会话')).is_visible():break
  expect(page.get_by_text(re.compile('历史摘要已写入原会话'))).to_be_visible();stats=cmd('snapshot');assert stats['modelCalls']==[{'model':'fixture-policy-model','effort':'high','summary':True}];assert stats['sends']==0 and stats['workerStarts']==0;assert cmd('archive-state')==archive
  go('会话与角色绑定');go('查看 合成旧档案会话 的 QQ 历史');go('查看当前上下文与历史摘要');expect(label('QQ 会话历史摘要')).to_have_value('合成旧会话摘要，原档案保留。');page.screenshot(path=str(OUT/'01-qq-summary.png'));mark('actual local fixed-model compaction through canonical queue and original summary reader, old histories unchanged and zero delivery')
  label('人工消息').fill('合成人工接管确认消息');go('人工接管并发送');assert cmd('snapshot')['sends']==0;go('确认人工接管并发送');expect(page.get_by_text('合成人工接管确认消息',exact=True)).to_be_visible();assert cmd('snapshot')['sends']==1;assert cmd('binding-state')['bindings'][0]['enabled'] is False;assert cmd('archive-state')['bSha']==archive['bSha'];assert cmd('archive-state')['a'][:len(archive['a'])]==archive['a'];mark('explicit click sends once only to fake OneBot and pauses the saved session')
  cmd('drop-manual');label('人工消息').fill('合成待核对消息');go('人工接管并发送');go('确认人工接管并发送');expect(page.get_by_text(re.compile('存在尚未明确送达'))).to_be_visible();expect(btn('人工接管并发送')).to_be_disabled();s=cmd('binding-state');assert len(s['manualReview'])==1 and cmd('snapshot')['sends']==2
  params={'account':s['preferenceAccount'],'revision':s['revision'],'id':binding['id'],'operationId':str(uuid.uuid4()),'text':'尝试再次发送合成消息','confirmed':True};blocked=cmd('login-probe '+json.dumps({'op':'manual-start','body':params},ensure_ascii=False));assert blocked['status']==409 and cmd('snapshot')['sends']==2
  go('查看送达核对');go('确认已看到');go('核对人工消息：确认已看到');expect(page.get_by_role('heading',name=re.compile('人工消息待核对'))).to_have_count(0);assert cmd('binding-state')['manualReview']==[];assert cmd('snapshot')['sends']==2;mark('lost fake receipt blocks automatic/new operation until explicit accounting, which never sends')
  i=cmd('restart');page.goto(i['origin']+'/native/#launch='+i['ticket']);go('QQ 机器人');expect(page.get_by_text('QQ 当前未连接',exact=True)).to_be_visible();go('会话与角色绑定');go('查看 合成旧档案会话 的 QQ 历史');expect(page.get_by_text('合成人工接管确认消息',exact=True)).to_be_visible();go('查看当前上下文与历史摘要');expect(label('QQ 会话历史摘要')).to_have_value('合成旧会话摘要，原档案保留。');stats=cmd('snapshot');assert stats['sends']==2 and len(stats['modelCalls'])==1 and stats['transportStarts']==1 and stats['workerStarts']==0;assert cmd('archive-state')['bSha']==archive['bSha'];assert cmd('archive-state')['a'][:len(archive['a'])]==archive['a'];mark('actual restart retains association, summary and one acknowledged fake manual message; no automatic connection/send')
  assert not outside and not errors,(outside,errors);ctx.close();browser.close()
 (OUT/'result.json').write_text(json.dumps({'cases':cases,'networkOutside':outside,'pageErrors':errors,'scope':'actual isolated Edge -> canonical QQ native Bridge; fake local OneBot two explicit attempts (one intentionally unacknowledged); real external sends 0; fake summary one loopback call'},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if p.poll() is None:
  try:p.stdin.write('stop\n');p.stdin.flush();p.wait(timeout=15)
  except Exception:p.terminate();p.wait(timeout=10)
