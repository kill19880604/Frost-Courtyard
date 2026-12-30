"""Actual headless Edge with isolated native data; only local settings operations."""
import json,subprocess,sys,shutil
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
nodeArg=sys.argv[sys.argv.index('--node')+1] if '--node' in sys.argv else shutil.which('node')
if not nodeArg:raise RuntimeError('Supply reviewed Node via --node')
child=subprocess.Popen([str(Path(nodeArg).resolve(strict=True)),str(HERE/'native-workspace-fixture.mjs'),'--owned'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
cases=[];wire=[];outside=[];errors=[]
def cmd(x):child.stdin.write(x+'\n');child.stdin.flush();return json.loads(child.stdout.readline())
def mark(s):cases.append(s);print('PASS',s,flush=True)
try:
 info=json.loads(child.stdout.readline());origin=info['origin']
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True,args=['--mute-audio']);ctx=browser.new_context(viewport={'width':1120,'height':820});ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') or r.request.url.startswith('blob:') else (outside.append(r.request.url),r.abort())[1]);page=ctx.new_page();page.set_default_timeout(20000);page.on('pageerror',lambda e:errors.append(str(e)));page.on('response',lambda r:print('HTTP',r.status,r.url.split('/')[-1],flush=True) if r.status>=400 else None)
  def record(r):
   if r.method=='POST' and r.url.startswith(origin+'/native-api/'):
    name=r.url.rsplit('/',1)[-1]
    if name in ('settings-save','turn-start','provider-admin-action','provider-admin-status','connection-check'):wire.append({'route':name,'body':r.post_data_json})
  page.on('request',record);btn=lambda s:page.get_by_role('button',name=s,exact=True);box=page.get_by_role('dialog',name='模型与思考强度');caption=page.locator('.cw-native-chat-model p');title=page.locator('#page-title')
  page.goto(origin+'/native/#launch='+info['ticket']);expect(title).to_have_text('工作区',timeout=25000);btn('角色资料').click();page.locator('[data-role-id="actor-a.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click();expect(caption).to_contain_text('gpt-6.2-sol / high');opener=btn('模型与思考强度');draft=page.get_by_label('本机合成消息',exact=True);expect(draft).to_be_enabled();draft.fill('合成草稿必须保留');btn('保存草稿').click()
  def open_menu():opener.click();expect(box).to_be_visible();expect(box.get_by_label('准确模型 ID')).to_be_visible()
  open_menu();expect(box.get_by_label('准确模型 ID')).to_have_value('gpt-6.2-sol');expect(box.get_by_label('思考强度')).to_have_value('high');assert not [x for x in wire if x['route']=='connection-check'];box.get_by_role('button',name='检查连接',exact=True).click();expect(box.get_by_text('隔离资料不查询真实供应商。',exact=True)).to_be_visible();assert len([x for x in wire if x['route']=='connection-check'])==1;box.get_by_label('思考强度').select_option('max');page.keyboard.press('Escape');expect(box).to_have_count(0);expect(opener).to_be_focused();assert not [x for x in wire if x['route']=='settings-save'];expect(draft).to_have_value('合成草稿必须保留');mark('header opens saved model/effort, only explicit connection-check reaches synthetic endpoint, escape retains settings and draft')
  open_menu();box.get_by_label('连接',exact=True).select_option('deepseek');box.get_by_label('准确模型 ID').fill('deepseek-v4-pro');box.get_by_label('思考强度').select_option('medium');box.get_by_role('button',name='保存并返回聊天').click();expect(box).to_have_count(0);expect(caption).to_contain_text('deepseek-v4-pro / medium');expect(title).to_have_text('原历史.jsonl');expect(draft).to_have_value('合成草稿必须保留');assert page.locator('body').get_attribute('data-cw-provider')=='deepseek';assert not [x for x in wire if x['route'] in ('turn-start','provider-admin-action','provider-admin-status')];mark('explicit same-role model switch saves canonical connection and updates theme without sending or leaving current chat')
  open_menu();box.get_by_label('连接',exact=True).select_option('custom');expect(box.get_by_label('准确模型 ID')).to_have_value('gpt-6.2-sol');box.get_by_label('思考强度').select_option('high');box.get_by_role('button',name='保存并返回聊天').click();expect(box).to_have_count(0);expect(caption).to_contain_text('gpt-6.2-sol / high')
  page.keyboard.press('Control+k');page.get_by_role('searchbox',name='搜索快捷命令').fill('模型');page.get_by_role('option').filter(has_text='切换对话模型').click();expect(box).to_be_visible();expect(title).to_have_text('原历史.jsonl');box.get_by_label('连接',exact=True).select_option('deepseek');expect(box.get_by_label('准确模型 ID')).to_have_value('deepseek-v4-pro');expect(box.get_by_label('思考强度')).to_have_value('medium');box.get_by_role('button',name='取消').click();expect(box).to_have_count(0);mark('old Ctrl+K command resolves in-chat quick chooser, switch-back remembers same provider model and old effort')
  btn('最近与群聊').click();page.locator('[data-native-group="group-fixture"]').click();page.locator('[data-group-history="group-fixture"]').click();expect(caption).to_contain_text('gpt-6.2-sol / high');page.set_viewport_size({'width':390,'height':660});open_menu();assert box.evaluate('d=>{const r=d.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight}');box.get_by_label('思考强度').select_option('max');box.get_by_role('button',name='保存并返回聊天').click();expect(box).to_have_count(0);expect(caption).to_contain_text('gpt-6.2-sol / max');expect(page.get_by_text('群原文件，禁止写',exact=True)).to_be_visible();open_menu();box.get_by_label('连接',exact=True).select_option('work');box.get_by_label('准确模型 ID').fill('gpt-6.2-sol');box.get_by_role('button',name='保存并返回聊天').click();expect(box).to_have_count(0);open_menu();box.get_by_role('button',name='刷新额度',exact=True).click();expect(box.get_by_text('隔离资料不查询真实供应商或额度。',exact=True)).to_be_visible();assert not [x for x in wire if x['route']=='provider-admin-action'];box.get_by_role('button',name='取消',exact=True).click();after=cmd('snapshot');assert after['providerCalls']==0 and all(after['hashes'][k]==v for k,v in info['hashes'].items() if k!='0');assert not outside and not errors;mark('group same account header at 390px: explicit quota refresh forbids real call, role/group originals and draft preserved')
  ctx.close();browser.close()
 (OUT/'results.json').write_text(json.dumps({'cases':cases,'externalRequests':len(outside),'pageErrors':len(errors),'providerCalls':0},ensure_ascii=False,indent=2),encoding='utf8')
except Exception:
 print('browser errors',errors,'outside count',len(outside),flush=True);raise
finally:
 if child.poll() is None:
  try:child.stdin.write('stop\n');child.stdin.flush();child.wait(timeout=12)
  except Exception:child.terminate();child.wait(timeout=10)
