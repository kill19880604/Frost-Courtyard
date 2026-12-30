"""Real Edge over managed synthetic S0 data and only loopback; never opens the user's actual program, data or media."""
import json, tempfile, subprocess,sys
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
steps=[]
def mark(s):steps.append(s);print('PASS',s,flush=True)
def cmd(x):proc.stdin.write(x+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def photo(n):page.screenshot(path=str(OUT/(n+'.png')))
try:
 info=json.loads(proc.stdout.readline());assert info['withoutST'];origins={info['origin']};banned=[];errors=[]
 with tempfile.TemporaryDirectory(prefix='frost-native-browser-') as tmp, sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1050,'height':760},accept_downloads=True)
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(o+'/') for o in origins) else (banned.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(8000)
  page.goto(info['origin']+'/native/#launch='+info['ticket'])
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  nav=lambda s:btn(s).click()
  nav('我的设定');nav('编辑设定');page.get_by_label('标题',exact=True).fill('候选夜班');nav('保存人设');expect(page.get_by_text('候选夜班',exact=False)).to_be_visible();mark('native persona editor persists the chosen title')
  nav('世界书');page.get_by_label('选择世界书').select_option('A 世界书');page.get_by_role('button',name='原条目').click();page.get_by_label('条目内容').fill('独立视图已保存原位条目');nav('保存条目');expect(page.locator('#status')).to_have_text('世界书条目已保存。')
  nav('新建世界书');page.get_by_label('新世界书名称').fill('实际新世界书');nav('创建世界书');expect(page.get_by_label('选择世界书')).to_have_value('实际新世界书');nav('新建条目');page.get_by_label('条目标题').fill('合成触发');page.get_by_label('条目内容').fill('新建世界书的实际条目');page.get_by_label('触发词（每行一个）',exact=True).fill('主词');page.get_by_label('次级触发词（每行一个）',exact=True).fill('甲\n乙');page.get_by_text('高级触发与注入规则',exact=True).click();page.get_by_label('次级关键词组合').select_option('3');page.get_by_label('注入位置').select_option('4');page.get_by_label('注入深度（消息数）').fill('2');page.get_by_label('深度消息角色').select_option('1');photo('05-world-advanced');nav('保存条目');expect(page.locator('#status')).to_have_text('世界书条目已保存。');mark('actual blank worldbook created and AND/depth advanced controls saved')
  nav('角色资料');page.locator('[data-role-id="actor-b.png"]').click();nav('主世界书绑定');page.get_by_role('combobox',name='主世界书',exact=True).select_option('实际新世界书');nav('保存主世界书绑定');expect(page.locator('#status')).to_contain_text('主世界书绑定已保存');mark('actual new book bound to selected independent same-name role')
  nav('角色资料');page.locator('[data-role-id="actor-a.png"]').click();nav('附加世界书');page.get_by_label('Lore',exact=True).check();nav('保存附加绑定');expect(page.locator('#status')).to_contain_text('主世界书不变');photo('01-role-world-binding');mark('edit original world entry and bind auxiliary book without changing primary')
  nav('素材库');btn('合成封面').click();im=page.get_by_role('img',name='合成封面');expect(im).to_be_visible();page.wait_for_function("document.querySelector('img[alt]')?.naturalWidth===1")
  nav('关闭预览');page.get_by_label('素材类型').select_option('audio');nav('静音样本');aud=page.locator('audio');expect(aud).to_be_visible();page.wait_for_function("Number.isFinite(document.querySelector('audio')?.duration)");assert aud.evaluate("a=>a.duration")==1;assert aud.evaluate("a=>a.paused");photo('02-confirmed-audio');mark('actual image decode and one-second silent audio metadata; no autoplay')
  nav('角色卡工作台');card={'spec':'chara_card_v3','spec_version':'3.0','data':{'name':'合成副本','description':'测试','extensions':{'preserve':17}}}
  source=Path(tmp)/'input.json';source.write_text(json.dumps(card,ensure_ascii=False),encoding='utf8')
  page.get_by_label('选择 PNG 或 JSON 角色卡').set_input_files(str(source));nav('编辑副本');page.get_by_label('角色描述').fill('独立修改')
  with page.expect_download() as down:nav('导出角色卡副本')
  target=Path(tmp)/'returned.json';down.value.save_as(str(target));back=json.loads(target.read_text('utf8'));assert back['data']['description']=='独立修改' and back['data']['extensions']['preserve']==17;assert json.loads(source.read_text('utf8'))==card;mark('explicit local card copy download retains extension and never overwrites input')
  nav('角色备份与恢复');page.get_by_label('要导出的角色').select_option('actor-a.png')
  with page.expect_download() as down:nav('下载整角色归档')
  archive=Path(tmp)/'role-vault.json';down.value.save_as(str(archive));page.get_by_label('选择本机整角色归档').set_input_files(str(archive))
  restore=btn('确认恢复为独立新角色');expect(restore).to_be_enabled();photo('03-restore-preview');restore.click();expect(page.locator('#status')).to_have_text('已刷新角色列表。')
  nav('角色资料');restored=page.locator('[data-role-id^="role-restored-"]');expect(restored).to_have_count(1);avatar=restored.get_attribute('data-role-id');restored.click();nav('继续已选会话：原历史');expect(page.get_by_text('A 原位消息 42',exact=True)).to_be_visible();mark('explicit preview/restore, original role preserved and active conversation reopens')
  new=cmd('restart');origins.add(new['origin']);page.goto(new['origin']+'/native/#launch='+new['ticket']);nav('我的设定');expect(page.get_by_text('候选夜班',exact=False)).to_be_visible()
  nav('世界书');page.get_by_label('选择世界书').select_option('实际新世界书');page.get_by_role('button',name='合成触发').click();page.get_by_text('高级触发与注入规则',exact=True).click();expect(page.get_by_label('次级关键词组合')).to_have_value('3');expect(page.get_by_label('注入位置')).to_have_value('4');expect(page.get_by_label('注入深度（消息数）')).to_have_value('2');nav('取消编辑');mark('actual restart preserved exact advanced world book controls')
  nav('角色资料');page.locator('[data-role-id="'+avatar+'"]').click();nav('附加世界书');expect(page.get_by_label('Lore',exact=True)).to_be_checked()
  page.set_viewport_size({'width':390,'height':660});assert page.evaluate('document.documentElement.scrollWidth <= innerWidth');photo('04-small-restart');assert not banned and not errors,(banned,errors);assert cmd('snapshot')['providerCalls']==0
  mark('fresh server/port/browser proof: restored persona, aux binding; mobile no overflow and zero outside services')
  ctx.close();browser.close()
 (OUT/'results.json').write_text(json.dumps({'scope':'isolated managed synthetic Windows CLI + real Edge only, not ordinary Shell launch','cases':steps,'screenshots':5},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=12)
  except Exception:proc.terminate();proc.wait(timeout=10)

