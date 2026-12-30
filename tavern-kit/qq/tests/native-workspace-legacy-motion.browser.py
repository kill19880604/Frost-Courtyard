"""Actual native fixture in headless Edge, original optics/command/range parity. No user UI."""
import json,subprocess,sys,time
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[];errors=[];outside=[];assets=set()
def command(s):proc.stdin.write(s+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def mark(s):cases.append(s);print('PASS',s,flush=True)
def poll(fn,timeout=16):
 end=time.monotonic()+timeout
 while time.monotonic()<end:
  v=fn()
  if v:return v
  time.sleep(.08)
 raise AssertionError('observable state did not settle')
try:
 i=json.loads(proc.stdout.readline());assert i['withoutST'];origins={i['origin']}
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True,args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'])
  ctx=browser.new_context(viewport={'width':1050,'height':760},device_scale_factor=1,reduced_motion='no-preference')
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.set_default_timeout(26000)
  page.on('pageerror',lambda e:(errors.append(str(e)),print('PAGEERROR',str(e),flush=True)))
  page.on('response',lambda r:(assets.add((r.url.split('/native/')[-1],r.status)),print('ASSET',r.url.split('/native/')[-1],r.status,flush=True) if r.status>=400 else None) if '/native/' in r.url else None)
  page.on('console',lambda m:print('CONSOLE',m.type,m.text[:160],flush=True) if m.type=='error' else None)
  page.add_init_script("window.__legacyMotionResize=[];const s=phase=>{if(innerWidth===390)window.__legacyMotionResize.push({phase,w:innerWidth,scroll:document.documentElement.scrollWidth})};addEventListener('resize',()=>{s('resize');requestAnimationFrame(()=>{s('raf-1');requestAnimationFrame(()=>s('raf-2'))})},{passive:true});")
  page.goto(i['origin']+'/native/#launch='+i['ticket']);expect(page.locator('#page-title')).to_have_text('工作区',timeout=25000)
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  sheet=page.locator('#cw-cmd-palette');field=page.get_by_role('searchbox',name='搜索快捷命令')
  expect(sheet).to_be_hidden();btn('角色资料').focus()
  # Actual native keyboard dispatch and exact old IME guard in the real component.
  page.locator('html').evaluate("()=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,isComposing:true,bubbles:true,cancelable:true}))")
  expect(sheet).to_be_hidden()
  page.keyboard.press('Control+k');expect(sheet).to_be_visible();expect(field).to_be_focused()
  page.keyboard.press('Tab');expect(field).to_be_focused()
  field.fill('素材');expect(page.get_by_role('option',name='打开素材库 按已有索引查看图音素材')).to_be_visible()
  page.keyboard.press('Escape');expect(sheet).to_be_hidden();expect(btn('角色资料')).to_be_focused()
  page.keyboard.press('Meta+k');expect(sheet).to_be_visible();field.fill('世界书');page.keyboard.press('ArrowDown');page.keyboard.press('ArrowUp');page.keyboard.press('Enter')
  expect(sheet).to_be_hidden();expect(page.locator('#page-title')).to_have_text('世界书');expect(btn('角色资料')).to_be_enabled(timeout=25000)
  page.keyboard.press('Control+k');expect(sheet).to_be_visible();field.fill('角色');page.get_by_role('option').filter(has_text='切换角色与聊天记录').click();expect(page.locator('#page-title')).to_have_text('角色资料')
  mark('original Ctrl/Meta+K searchable commands, IME event ignored, keyboard/mouse actions, focus restore and trap')
  # The same original command list discovers the actually installed new pages,
  # not fake callbacks. Each target must still be the real enabled navigation.
  for navPage,needle,target in [('memory','记忆','打开统一记忆中心与本地资料'),('tasks','任务','定位运行任务与模型管理'),('space','空间','打开空间清理'),('presets','预设','打开角色预设')]:
   item=page.locator('button[data-page="'+navPage+'"]')
   if item.count() and item.is_visible():
    expect(item).to_be_enabled(timeout=25000)
    page.keyboard.press('Control+k');expect(sheet).to_be_visible();field.fill(needle)
    expect(page.get_by_role('option').filter(has_text=target)).to_be_visible()
    page.keyboard.press('Escape')
  # Real menu save lock: a dirty settings form cannot be navigated via the palette.
  btn('配置').click();page.get_by_role('textbox',name='模型 ID（保持供应商的原名）').fill('未保存合成草稿')
  page.keyboard.press('Control+k');expect(sheet).to_be_hidden()
  assert '未保存' in page.locator('#status').inner_text() or '先完成' in page.locator('#status').inner_text()
  btn('放弃草稿并重新读取').click();expect(btn('角色资料')).to_be_enabled(timeout=25000)
  page.keyboard.press('Control+k');expect(sheet).to_be_visible();page.keyboard.press('Escape')
  mark('existing dirty-form lock prevents command navigation until actual cancel')
  # Choose the actual account model before its sampling sliders: no fake settings path.
  page.get_by_role('combobox',name='连接',exact=True).select_option('deepseek')
  page.get_by_role('textbox',name='模型 ID（保持供应商的原名）').fill('deepseek-v4-pro')
  with page.expect_response(lambda r:r.url.endswith('/native-api/settings-save')) as saved:btn('保存连接').click()
  assert saved.value.status==200
  page.get_by_role('tab',name='参数',exact=True).click()
  # The synthetic profile intentionally has no preselected context/output; set
  # the required original fields explicitly before an actual settings save.
  page.get_by_role('spinbutton',name='上下文长度（token）').fill('8192')
  page.get_by_role('spinbutton',name='预留输出（token）').fill('512')
  number=page.locator('input[type=number][data-cw-range]').first;expect(number).to_be_visible()
  slider=number.locator('xpath=following-sibling::input[@type="range"][1]');expect(slider).to_be_visible()
  # Optional unset sampling values remain unset until an actual user range event.
  if not number.input_value():
   slider.focus();page.keyboard.press('ArrowRight');assert number.input_value()!=''
  before=float(number.input_value());slider.focus();page.keyboard.press('ArrowRight')
  after=float(number.input_value());assert before!=after and abs(float(slider.input_value())-after)<1e-8,(before,after)
  assert slider.bounding_box()['height']>=44 and slider.evaluate("e=>getComputedStyle(e).getPropertyValue('--cw-fraction')")!=''
  # Actual native pointer down/up on the range. Its paired number remains the one
  # authoritative saved field and a single actual save request follows.
  b=slider.bounding_box();page.mouse.click(b['x']+b['width']*.3,b['y']+b['height']/2)
  assert abs(float(slider.input_value())-float(number.input_value()))<1e-8
  invalid=page.locator('#cw-native-settings-page form').evaluate("f=>Array.from(f.querySelectorAll(':invalid')).map(x=>[x.name,x.validationMessage])");assert not invalid,invalid
  with page.expect_response(lambda r:r.url.endswith('/native-api/settings-save')) as saved:btn('保存参数').click()
  assert saved.value.status==200
  mark('original liquid range fill/knob real 44px slider, keyboard/click updates number and actual settings save')
  btn('工作区首页').click()
  nav=page.locator('.cw-native-nav');pill=nav.locator('.cw-nav-selection');expect(pill).to_have_count(1);expect(pill).to_be_visible()
  def aligned():
   a=page.locator('.cw-native-nav button[aria-current=page]').bounding_box();b=pill.bounding_box()
   return a and b and abs(a['x']-b['x'])<2 and abs(a['y']-b['y'])<2 and abs(a['width']-b['width'])<2
  poll(aligned);old=pill.bounding_box();btn('角色资料').click();poll(aligned)
  assert pill.bounding_box()['y']!=old['y'] and pill.evaluate("e=>getComputedStyle(e).pointerEvents")=='none'
  expect(nav.locator('button[aria-current=page]')).to_have_count(1)
  assert nav.locator('button[aria-current=page]').evaluate("e=>getComputedStyle(e).color")=='rgb(253, 252, 255)'
  header=page.locator('#courtyard-header');expect(header).to_have_attribute('data-cw-glass-lens','worker',timeout=30000)
  expect(nav).to_have_attribute('data-cw-glass-lens','worker',timeout=30000)
  assert 'blur(20px)' in header.evaluate("e=>getComputedStyle(e).backdropFilter")
  assert 'url(' in header.evaluate("e=>getComputedStyle(e).backdropFilter")
  assert ('glass-optics-worker.js',200) in assets
  glint=header.locator('canvas.cw-glass-glint');assert glint.count()==1 and glint.evaluate("e=>getComputedStyle(e).pointerEvents")=='none'
  header.scroll_into_view_if_needed()
  r=header.bounding_box();x=r['x']+r['width']*.45;y=r['y']+18
  assert page.locator('html').evaluate("(e,xy)=>Boolean(document.elementFromPoint(xy[0],xy[1])?.closest('#courtyard-header'))",[x,y]),r
  page.mouse.move(x,y)
  poll(lambda:glint.evaluate("e=>e.getContext('2d').getImageData(Math.round(e.width*.45),18,1,1).data[3]>0"))
  page.screenshot(path=str(OUT/'01-live-surface-nav.png'))
  mark('single old navigation lens follows exact selected button; old perimeter worker, actual backdrop and pointer glint')
  # Composer is a real dynamic surface, not ST or a static fake.
  page.locator('[data-role-id="actor-a.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click()
  composer=page.locator('[data-cw-composer]');expect(composer).to_have_count(1);expect(composer).to_have_attribute('data-cw-glass-lens','worker',timeout=30000)
  expect(composer.locator('.cw-glass-glint')).to_have_count(1)
  count=page.locator('filter[id^="cw-lens-"]').count();btn('工作区首页').click();expect(composer).to_have_count(0)
  poll(lambda:page.locator('filter[id^="cw-lens-"]').count()==count-1)
  mark('actual composer surface lazy mount and release, no duplicate filters or leaked dynamic glint')
  page.set_viewport_size({'width':390,'height':660})
  trace=poll(lambda:page.locator('html').evaluate("()=>window.__legacyMotionResize.length>=3?window.__legacyMotionResize:null"))
  assert all(x['scroll']<=x['w'] for x in trace),trace
  poll(aligned);page.emulate_media(reduced_motion='reduce')
  expect(header).to_have_attribute('data-cw-glass-lens','off');expect(nav).to_have_attribute('data-cw-glass-lens','off')
  assert glint.evaluate("e=>getComputedStyle(e).display")=='none'
  assert pill.evaluate("e=>getComputedStyle(e).transitionDuration")=='0s'
  btn('角色资料').click();expect(page.locator('#page-title')).to_have_text('角色资料')
  assert btn('角色资料').bounding_box()['height']>=44
  page.screenshot(path=str(OUT/'02-mobile-reduced.png'))
  mark('actual resize event/rAF no horizontal overflow, reduced glass/lens motion off, native actions retained')
  page.emulate_media(forced_colors='active')
  btn('配置').click();page.get_by_role('tab',name='参数',exact=True).click()
  systemRange=page.locator('input[type=range].cw-native-range').first;expect(systemRange).to_be_visible()
  assert systemRange.evaluate("e=>getComputedStyle(e).appearance")=='auto'
  assert systemRange.bounding_box()['height']>=44
  assert header.evaluate("e=>getComputedStyle(e).backdropFilter")=='none'
  page.keyboard.press('Control+k');expect(sheet).to_be_visible();page.keyboard.press('Escape')
  assert not errors and not outside,(errors,outside);assert command('snapshot')['providerCalls']==0
  mark('actual forced-colors system range and palette remain operable, no optical distortion')
  ctx.close();browser.close()
 (OUT/'legacy-motion-results.json').write_text(json.dumps({'cases':cases,'resize':trace,'assets':sorted(assets),'scope':'actual native managed synthetic Node + headless Edge, no user window or providers'},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=12)
  except Exception:proc.terminate();proc.wait(timeout=10)
