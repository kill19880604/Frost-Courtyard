"""Actual Edge managed synthetic role-card edit and independent JSON import through UI."""
import json,subprocess,tempfile,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(x):proc.stdin.write(x+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def mark(s):print('PASS',s,flush=True);cases.append(s)
try:
 info=json.loads(proc.stdout.readline());origins={info['origin']};errors=[];outside=[]
 with tempfile.TemporaryDirectory(prefix='frost-role-import-') as d,sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1080,'height':810})
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(12000)
  btn=lambda x:page.get_by_role('button',name=x,exact=True)
  def go(x):btn(x).click()
  def boot(info):page.goto(info['origin']+'/native/#launch='+info['ticket']);go('角色资料');page.locator('[data-role-id="actor-a.png"]').click()
  boot(info);go('编辑原角色卡');page.get_by_label('角色描述',exact=True).fill('取消测试文字');go('放弃角色修改');expect(page.get_by_text('角色 A 原位描述',exact=True)).to_be_visible();go('编辑原角色卡');page.get_by_label('角色描述',exact=True).fill('角色 A 原位修改后的描述');page.get_by_label('其他开场白（JSON 文本列表，可留空列表 []）',exact=True).fill('["新开场"]')
  page.screenshot(path=str(OUT/'12-stored-card-edit.png'));go('保存到原角色卡');expect(page.get_by_text('角色 A 原位修改后的描述',exact=True)).to_be_visible();go('查看聊天记录');page.locator('[data-history-id="原历史.jsonl"]').click();expect(page.get_by_text('A 原位消息 42',exact=True)).to_be_visible();mark('actual existing role edit/cancel with unchanged historical identity')
  go('角色卡工作台');f=Path(d)/'test.json';original={'spec':'chara_card_v3','spec_version':'3.0','data':{'name':'独立导入角色','description':'独立角色描述','extensions':{'x':1}}};f.write_text(json.dumps(original,ensure_ascii=False),encoding='utf8')
  page.get_by_label('选择 PNG 或 JSON 角色卡').set_input_files(str(f));go('导入为独立新角色');expect(page.locator('#page-title')).to_have_text('独立导入角色');expect(page.get_by_text('独立角色描述',exact=True)).to_be_visible();assert json.loads(f.read_text('utf8'))==original;mark('actual file chooser JSON imported new independent role, source unchanged')
  fresh=cmd('restart');origins.add(fresh['origin']);boot(fresh);expect(page.get_by_text('角色 A 原位修改后的描述',exact=True)).to_be_visible();go('角色资料');expect(page.locator('[data-role-id^="role-imported-"]')).to_have_count(1);page.locator('[data-role-id^="role-imported-"]').click();expect(page.locator('#page-title')).to_have_text('独立导入角色');page.screenshot(path=str(OUT/'13-imported-card-restart.png'));mark('real service restart preserved original edit and separate imported role')
  assert not errors and not outside,(errors,outside);assert cmd('snapshot')['providerCalls']==0;ctx.close();browser.close()
 (OUT/'role-card-results.json').write_text(json.dumps({'scope':'real Edge no-ST managed synthetic','cases':cases,'screenshots':2},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=10)
  except Exception:proc.terminate();proc.wait(timeout=10)

