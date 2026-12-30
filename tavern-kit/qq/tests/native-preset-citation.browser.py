"""Real isolated Edge, production native HTTP routes + local fake peer, no external account."""
import json,subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-preset-citation-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(x):
 proc.stdin.write(x+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def mark(x):
 cases.append(x);print('PASS '+x,flush=True)
try:
 info=json.loads(proc.stdout.readline());origins={info['origin']};outside=[];errors=[]
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1100,'height':780})
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(x+'/') for x in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.set_default_timeout(12000);page.on('pageerror',lambda e:errors.append(str(e)))
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def boot(i):page.goto(i['origin']+'/native/#launch='+i['ticket']);expect(page.get_by_text('你好，合成主人',exact=True)).to_be_visible()
  def management():
   btn('会话预设').click();expect(btn('新建角色预设')).to_be_enabled();return page.locator('[data-native-presets="v1"]')
  def create(panel,name,model,effort,default=False,drawing=False):
   panel.get_by_role('button',name='新建角色预设').click();form=panel.locator('form');form.get_by_label('预设名称').fill(name);form.get_by_label('所属角色').select_option('actor-b.png');form.get_by_label('模型连接').select_option('custom');form.get_by_label('模型 ID').fill(model);form.get_by_label('思考强度').select_option(effort)
   if default:form.get_by_label('设为角色默认').check()
   if drawing:form.get_by_label('工作台绘图引擎').select_option('anima-aesthetic');form.get_by_label('工作台画面母题').select_option('misty-shore')
   form.get_by_role('button',name='保存组合').click();expect(panel.get_by_role('heading',name=name+('（角色默认）' if default else ''))).to_be_visible()
  def history():
   btn('角色资料').click();page.locator('[data-role-id="actor-b.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click();expect(page.get_by_role('button',name='发送本机测试消息')).to_be_enabled();return page.locator('[data-turn-preset="v1"]')
  def send(text):
   page.get_by_role('textbox',name='本机合成消息').fill(text);btn('发送本机测试消息').click();expect(page.get_by_text(text,exact=True)).to_be_visible();expect(btn('发送本机测试消息')).to_be_enabled();expect(page.get_by_role('textbox',name='本机合成消息')).to_have_value('')
  boot(info);panel=management();create(panel,'默认实例','gpt-6.2-astra','high',True);create(panel,'会话实例','gpt-6.2-sol-fixture','medium');create(panel,'仅本轮实例','gpt-6.2-sol','max',drawing=True)
  entry=panel.locator('section').filter(has=page.get_by_role('heading',name='仅本轮实例',exact=True));entry.get_by_role('button',name='编辑预设').click();form=panel.locator('form');form.get_by_label('预设名称').fill('本轮实例改名');form.get_by_role('button',name='保存组合').click();expect(panel.get_by_role('heading',name='本轮实例改名',exact=True)).to_be_visible()
  page.screenshot(path=str(OUT/'presets-catalog.png'));mark('actual native management create/edit three scoped combinations and default')
  preset=history();expect(preset.get_by_role('status')).to_contain_text('gpt-6.2-astra');send('实际默认回合');assert cmd('snapshot')['calls'][-1]=={'model':'gpt-6.2-astra','effort':'high','reference':False}
  select=preset.get_by_label('本次对话预设');select.select_option(label='会话实例');expect(preset.get_by_role('status')).to_contain_text('gpt-6.2-sol-fixture');preset.get_by_role('button',name='应用所选组合到此会话').click();expect(preset.get_by_role('status')).to_contain_text('会话');expect(select).to_have_value('')
  send('实际会话覆盖回合');assert cmd('snapshot')['calls'][-1]['model']=='gpt-6.2-sol-fixture';assert cmd('snapshot')['calls'][-1]['effort']=='medium'
  mark('actual role default/session UI applies exact different local model and effort without account changes')
  select=preset.get_by_label('本次对话预设');select.select_option(label='本轮实例改名');expect(preset.get_by_role('status')).to_contain_text('gpt-6.2-sol · max');page.screenshot(path=str(OUT/'preset-turn-selection.png'))
  send('仅本轮显式组合');assert cmd('snapshot')['calls'][-1]['model']=='gpt-6.2-sol';assert cmd('snapshot')['calls'][-1]['effort']=='max'
  expect(preset.get_by_role('status')).to_contain_text('gpt-6.2-sol-fixture');expect(preset.get_by_label('本次对话预设')).to_have_value('');send('下一轮恢复会话组合');assert cmd('snapshot')['calls'][-1]['model']=='gpt-6.2-sol-fixture';mark('single-turn override actual model wire, next turn resets to session')
  preset.get_by_label('本次对话预设').select_option(label='本轮实例改名');expect(preset.get_by_role('status')).to_contain_text('gpt-6.2-sol · max');draft=page.get_by_role('textbox',name='本机合成消息');draft.fill('保留未发送的会话创作稿');expect(page.get_by_text('草稿已保存到此角色的当前聊天。',exact=True)).to_be_visible();btn('使用会话预设进入创作工具').click()
  scoped=page.get_by_role('region',name='已选会话预设');expect(scoped).to_contain_text('gpt-6.2-sol / max');before=len(cmd('snapshot')['calls']);scoped.get_by_role('button',name='明确应用会话预设到当前创作草稿').click();expect(page.get_by_label('绘图模型 / 档位')).to_have_value('anima-aesthetic');expect(page.get_by_label('画面母题')).to_have_value('misty-shore');assert len(cmd('snapshot')['calls'])==before
  existing=page.get_by_label('正向提示词（原样使用）').input_value();page.get_by_label('画面需求').fill('原创成年人阅读，薄雾水岸构图。');btn('用已选模型写提示词').click();expect(page.locator('[data-writer-status="done"]')).to_be_visible();expect(page.get_by_label('正向提示词（原样使用）')).to_have_value(existing);assert cmd('snapshot')['calls'][-1]=={'model':'gpt-6.2-sol','effort':'max','reference':False,'motif':'misty-shore'};page.screenshot(path=str(OUT/'scoped-workbench-writer.png'))
  preset=history();expect(page.get_by_role('textbox',name='本机合成消息')).to_have_value('保留未发送的会话创作稿');expect(preset.get_by_role('status')).to_contain_text('gpt-6.2-sol-fixture');btn('创作工具').click();expect(page.get_by_text('已选 gpt-6.2-sol / high（custom）',exact=True)).to_be_visible();expect(page.get_by_role('region',name='已选会话预设')).to_have_count(0);mark('actual scoped workbench entry, explicit engine/motif and legacy writer wire, no auto run or overwrite; unsent chat retained, ordinary account writer unaffected')
  fresh=cmd('restart');origins.add(fresh['origin']);boot(fresh);preset=history();expect(preset.get_by_role('status')).to_contain_text('gpt-6.2-sol-fixture');expect(page.get_by_text('仅本轮显式组合',exact=True)).to_be_visible();preset.get_by_role('button',name='清除当前会话覆盖').click();expect(preset.get_by_role('status')).to_contain_text('gpt-6.2-astra');panel=management()
  entry=panel.locator('section').filter(has=page.get_by_role('heading',name='本轮实例改名',exact=True));entry.get_by_role('button',name='删除预设').click();page.get_by_role('dialog').get_by_role('button',name='删除预设').click();expect(panel.get_by_role('heading',name='本轮实例改名',exact=True)).to_have_count(0);assert cmd('snapshot')['calls']==[]
  assert not outside and not errors,(outside,errors);page.screenshot(path=str(OUT/'presets-reopened.png'));mark('new native run proves original physical presets/session/history persist; clear and explicit remove no model replay')
  ctx.close();browser.close()
 (OUT/'presets-edge-results.json').write_text(json.dumps({'scope':'real local Edge + actual native HTTP + protected synthetic backend + local fake SSE (not installed WebView2)', 'cases':cases,'outside':outside,'errors':errors},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=10)
  except Exception:proc.terminate();proc.wait(timeout=10)
