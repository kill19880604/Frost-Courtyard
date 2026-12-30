"""Real isolated Edge: original Frost new-chat sheet, ordinary role and group. Synthetic only."""
import json,subprocess,sys,shutil,time
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
nodeArg=sys.argv[sys.argv.index('--node')+1] if '--node' in sys.argv else shutil.which('node')
if not nodeArg:raise RuntimeError('Supply reviewed Node via --node')
child=subprocess.Popen([str(Path(nodeArg).resolve(strict=True)),str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
cases=[];wire=[];errors=[];outside=[]
def mark(s):cases.append(s);print('PASS',s,flush=True)
try:
 line=child.stdout.readline()
 if not line:raise RuntimeError('fixture failed: '+child.stderr.read()[:1000])
 info=json.loads(line);origin=info['origin']
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True,args=['--mute-audio']);ctx=browser.new_context(viewport={'width':1120,'height':820});ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') or r.request.url.startswith('blob:') else (outside.append(r.request.url),r.abort())[1]);page=ctx.new_page();page.set_default_timeout(20000);page.on('pageerror',lambda e:errors.append(str(e)));page.on('response',lambda r:print('HTTP',r.status,r.url.split('/')[-1],flush=True) if r.status>=400 else None)
  def recorded(req):
   if req.method=='POST' and req.url.startswith(origin+'/native-api/'):
    route=req.url.rsplit('/',1)[-1]
    if route in ('chat-create','group-chat-new','group-choose','history-delete','history-window','group-window','history-recovery-list'):wire.append({'route':route,'body':req.post_data_json})
  page.on('request',recorded);btn=lambda n:page.get_by_role('button',name=n,exact=True);dialog=page.locator('#cw-new-chat-dialog');delbox=dialog.get_by_label('同时删除这段旧聊天');cancel=dialog.get_by_role('button',name='取消',exact=True)
  def countwrites():return sum(x['route'] in ('chat-create','group-chat-new','group-choose','history-delete') for x in wire)
  def show_sheet(opener):
   opener.click();expect(dialog).to_be_visible();expect(cancel).to_be_focused();expect(delbox).not_to_be_checked()
  page.goto(origin+'/native/#launch='+info['ticket']);expect(page.locator('#page-title')).to_have_text('工作区',timeout=24000);btn('角色资料').click();page.locator('[data-role-id="actor-a.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click();expect(page.get_by_text('A 原位消息 42',exact=True)).to_be_visible()
  opener=btn('新建聊天');initial=countwrites();show_sheet(opener);page.keyboard.press('Shift+Tab');expect(delbox).to_be_focused();page.keyboard.press('Shift+Tab');expect(dialog.get_by_role('button',name='新建聊天',exact=True)).to_be_focused();page.keyboard.press('Escape');expect(dialog).to_have_count(0);expect(opener).to_be_focused();assert countwrites()==initial
  page.set_viewport_size({'width':390,'height':660});show_sheet(opener);assert dialog.evaluate('d=>{const r=d.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&d.scrollWidth<=d.clientWidth}');delbox.check();expect(dialog.get_by_role('button',name='新建并删除旧聊天')).to_be_visible();cancel.click();expect(dialog).to_have_count(0);assert countwrites()==initial;page.set_viewport_size({'width':1120,'height':820});mark('old accessible sheet: default unchecked, focus cycle, Esc/cancel no mutation, 390px bounds')
  show_sheet(opener);dialog.get_by_role('button',name='新建聊天',exact=True).click();expect(dialog).to_have_count(0);expect(page.get_by_text('合成开场 A',exact=True)).to_be_visible();created=page.locator('#page-title').inner_text();assert created.startswith('新聊天-');assert sum(x['route']=='history-delete' for x in wire)==0;btn('返回历史列表').click();expect(page.locator('[data-history-id="原历史.jsonl"]')).to_be_visible();expect(page.locator('[data-history-id="'+created+'"]')).to_be_visible();mark('single-role default keep, new original and old filename both available')
  page.locator('[data-history-id="原历史.jsonl"]').click();show_sheet(btn('新建聊天'));delbox.check();dialog.get_by_role('button',name='新建并删除旧聊天').click();expect(dialog).to_have_count(0);new_id=page.locator('#page-title').inner_text();assert new_id.startswith('新聊天-') and new_id!=created;
  target=[x for x in wire if x['route']=='history-delete'][-1]['body'];assert target['roleId']=='actor-a.png' and target['historyId']=='原历史.jsonl' and target['confirm'] is True
  btn('返回历史列表').click();expect(page.locator('[data-history-id="原历史.jsonl"]')).to_have_count(0);expect(page.locator('[data-history-id="'+created+'"]')).to_be_visible();btn('导入与恢复角色历史').click();btn('查看已删除历史').click();expect(page.get_by_text('原历史.jsonl',exact=True)).to_be_visible();mark('explicit single delete applies exact old only after new creation; old recovery entry available')
  btn('最近与群聊').click();page.locator('[data-native-group="group-fixture"]').click();group_open=btn('新建群会话');show_sheet(group_open);cancel.click();expect(dialog).to_have_count(0);expect(group_open).to_be_focused();show_sheet(group_open);dialog.get_by_role('button',name='新建聊天',exact=True).click();expect(dialog).to_have_count(0);expect(btn('返回群会话列表')).to_be_visible();group_create=[x for x in wire if x['route']=='group-chat-new'][-1]['body'];new_group='新聊天-'+group_create['operationId'];assert [x for x in wire if x['route']=='group-choose'][-1]['body']['historyId']==new_group+'.jsonl';btn('返回群会话列表').click();expect(page.locator('[data-group-history="group-fixture"]')).to_be_visible();expect(page.locator('[data-group-history="'+new_group+'"]').filter(has_text='（当前）')).to_be_visible();mark('group list uses same confirmation: cancel returns focus, keep creates and selects verified new group session')
  page.locator('[data-group-history="group-fixture"]').click();show_sheet(btn('新建群会话'));delbox.check();dialog.get_by_role('button',name='新建并删除旧聊天').click();expect(dialog).to_have_count(0);expect(btn('返回群会话列表')).to_be_visible();target=[x for x in wire if x['route']=='history-delete'][-1]['body'];assert target['groupId']=='group-fixture' and target['historyId']=='group-fixture.jsonl' and 'roleId' not in target and target['confirm'] is True
  group_new=[x for x in wire if x['route']=='group-chat-new'][-1]['body'];new_group2='新聊天-'+group_new['operationId'];btn('返回群会话列表').click();expect(page.locator('[data-group-history="group-fixture"]')).to_have_count(0);expect(page.locator('[data-group-history="'+new_group+'"]').filter(has_text=new_group)).to_be_visible();expect(page.locator('[data-group-history="'+new_group2+'"]').filter(has_text='（当前）')).to_be_visible();btn('查看已删除历史').click();expect(page.get_by_text('group-fixture.jsonl',exact=True)).to_be_visible();mark('group active history explicit delete: independently verified new active and old recoverable, prior retained sibling unchanged')
  assert not errors and not outside,(errors,outside);ctx.close();browser.close()
 (OUT/'results.json').write_text(json.dumps({'cases':cases,'actualOwnedSheet':True,'externalRequests':len(outside),'pageErrors':len(errors),'realModelOrQQCalls':0,'syntheticOnly':True},ensure_ascii=False,indent=2),encoding='utf8')
except Exception:
 print('browser errors',errors,'outside count',len(outside),flush=True);raise
finally:
 if child.poll() is None:
  try:child.stdin.write('stop\n');child.stdin.flush();child.wait(timeout=12)
  except Exception:child.terminate();child.wait(timeout=10)
