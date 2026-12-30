"""Actual native managed synthetic app in Edge, never ST/UI mock or outside providers."""
import json,subprocess,sys,time,hashlib
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
p=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[];shots=[];states=[];assets=set();errors=[];outside=[]
def cmd(s):p.stdin.write(s+'\n');p.stdin.flush();return json.loads(p.stdout.readline())
def mark(s):print('PASS',s,flush=True);cases.append(s)
def shot(page,name):page.screenshot(path=str(OUT/(name+'.png')));shots.append(name)
def poll(fn,timeout=20):
 end=time.monotonic()+timeout
 while time.monotonic()<end:
  v=fn()
  if v:return v
  time.sleep(.1)
 raise AssertionError('observable state timeout')
def canvas_hash(locator):
 # Browser reads only the rendered decorative canvas, not screenshots of user chat.
 return locator.evaluate("e=>{const c=e.getContext('2d'),d=c.getImageData(0,0,e.width,e.height).data;let h=2166136261,n=0;for(let i=0;i<d.length;i++){h=Math.imul(h^d[i],16777619);if(i%4===3&&d[i])n++}return [h>>>0,n]}")
def install_guard(ctx,origins):
 def guard(route):
  if any(route.request.url.startswith(o+'/') for o in origins):route.continue_()
  else:outside.append(route.request.url);route.abort()
 ctx.route('**/*',guard)
def attach(page):
 page.on('pageerror',lambda e:(errors.append(str(e)),print('PAGEERROR',str(e),flush=True)))
 page.on('console',lambda msg:print('CONSOLE',msg.type,msg.text[:180],flush=True) if msg.type in ('error','warning') else None)
 page.on('requestfailed',lambda req:print('REQUESTFAILED',req.url.split('/native/')[-1],req.failure,flush=True))
 page.on('response',lambda r:assets.add((r.url.split('/native/')[-1],r.status)) if '/native/' in r.url else None)
 page.set_default_timeout(20000)
def boot(page,info):
 page.goto(info['origin']+'/native/#launch='+info['ticket'])
 expect(page.locator('#page-title')).to_have_text('工作区',timeout=20000)
 expect(page.locator('.cw-native-provider-band canvas')).to_be_visible()
 assert poll(lambda:canvas_hash(page.locator('.cw-native-provider-band canvas'))[1]>0)
try:
 i=json.loads(p.stdout.readline());assert i['withoutST'];origins={i['origin']}
 with sync_playwright() as w:
  # Software WebGL tests exercise actual first-party shaders without starting GPU/media engines.
  browser=w.chromium.launch(channel='msedge',headless=True,args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'])
  ctx=browser.new_context(viewport={'width':1366,'height':768},device_scale_factor=1,reduced_motion='no-preference')
  install_guard(ctx,origins);page=ctx.new_page();attach(page)
  page.add_init_script("window.__cwMaterialResizeTrace=[];const snap=phase=>{if(innerWidth===390)window.__cwMaterialResizeTrace.push({phase,viewport:innerWidth,scroll:document.documentElement.scrollWidth})};addEventListener('resize',()=>{snap('resize-start');requestAnimationFrame(()=>{snap('raf-1');requestAnimationFrame(()=>snap('raf-2'))})},{passive:true});")
  boot(page,i)
  role=page.get_by_role('button',name='角色资料',exact=True);before=role.bounding_box()
  expect(role).to_have_attribute('data-liquid','clear',timeout=35000)
  glass=role.locator('canvas.cw-liquid-button');assert glass.count()==1
  assert glass.evaluate("e=>getComputedStyle(e).pointerEvents")=='none'
  assert canvas_hash(glass)[1]>0
  assert role.bounding_box()==before, (before,role.bounding_box())
  mark('actual resting shared glass canvas has visible pixels without changing the native button hitbox')
  emblem=page.locator('.cw-native-provider-band canvas');baseline=canvas_hash(emblem)
  poll(lambda:('emblem-optics.webp',200) in assets)
  print('OPTICS',emblem.get_attribute('data-cw-optics'),emblem.get_attribute('data-cw-optics-fallback'),page.locator('body').get_attribute('class'),page.locator('html').evaluate("()=>[document.hidden,matchMedia('(prefers-reduced-motion: reduce)').matches,matchMedia('(forced-colors: active)').matches]"),flush=True)
  expect(emblem).to_have_attribute('data-cw-optics','metal-live',timeout=30000)
  poll(lambda:canvas_hash(emblem)[0]!=baseline[0])
  box=emblem.bounding_box();page.mouse.move(box['x']-35,box['y']);page.mouse.move(box['x']+55,box['y']+5,steps=9)
  sweep=canvas_hash(emblem);poll(lambda:canvas_hash(emblem)[0]!=sweep[0]);shot(page,'01-metal-mouse-reflection')
  mark('actual old optics image loaded and live metal canvas changed through pointer sweep and inertia interval')
  # Real normal settings save, no alternate/mock palette assignment. Each provider image/label is UI decoration only.
  for src,model,the,key,label in [('custom','gpt-6.2-sol','high','openai','ChatGPT'),('deepseek','deepseek-v4-pro','high','deepseek','DeepSeek'),('agy','claude-opus-5.5-high','high','claude','Claude'),('agy','gemini-4-pro','auto','gemini','Gemini')]:
   page.get_by_role('button',name='配置',exact=True).click()
   page.get_by_role('combobox',name='连接',exact=True).select_option(src)
   page.get_by_role('textbox',name='模型 ID（保持供应商的原名）').fill(model)
   page.get_by_role('combobox',name='该模型的思考档位').select_option(the)
   with page.expect_response(lambda r:r.url.endswith('/native-api/settings-save')) as saved:
    page.get_by_role('button',name='保存连接',exact=True).click()
   result=saved.value;assert result.status==200,(src,result.status)
   print('ACTUAL SETTINGS SAVE',key,result.status,flush=True)
   expect(page.locator('body')).to_have_attribute('data-cw-provider',key)
   expect(page.locator('.cw-native-provider-name')).to_have_text(label)
   portrait=page.locator('.cw-native-provider-portrait')
   assert '/portraits/'+key+'.webp' in portrait.evaluate("e=>getComputedStyle(e).backgroundImage")
   expect(page.locator('html')).not_to_have_class('cw-theme-changing',timeout=12000)
   page.get_by_role('button',name='返回首页',exact=True).click()
   expect(page.locator('#page-title')).to_have_text('工作区')
   states.append((key,portrait.evaluate("e=>getComputedStyle(e).backgroundImage")))
   shot(page,'02-static-'+key)
  mark('four actual persisted provider selections render exact portrait, original palette and vendor label')
  expect(page.locator('body')).to_have_attribute('data-cw-portrait-motion','off')
  page.get_by_role('button',name='配置',exact=True).click()
  page.get_by_role('tab',name='格式',exact=True).click()
  page.get_by_role('combobox',name='厂商立绘轻微动效').select_option('true')
  with page.expect_response(lambda r:r.url.endswith('/native-api/settings-save')) as saved:
   page.get_by_role('button',name='保存格式',exact=True).click()
  assert saved.value.status==200
  expect(page.locator('body')).to_have_attribute('data-cw-portrait-motion','idle')
  assert page.locator('.cw-native-provider-portrait').evaluate("e=>getComputedStyle(e).animationName")=='cw-native-portrait-speak'
  page.get_by_role('button',name='返回首页',exact=True).click()
  page.get_by_role('button',name='素材库',exact=True).click()
  page.get_by_label('素材类型').select_option('audio')
  page.get_by_role('button',name='静音样本',exact=True).click()
  aud=page.locator('audio');expect(aud).to_be_visible()
  poll(lambda:aud.evaluate("a=>a.duration===1"))
  aud.evaluate("a=>{a.playbackRate=.5;return a.play()}")
  expect(page.locator('body')).to_have_attribute('data-cw-portrait-motion','speaking',timeout=2000)
  aud.evaluate("a=>a.pause()")
  expect(page.locator('body')).to_have_attribute('data-cw-portrait-motion','idle')
  page.get_by_role('button',name='返回首页',exact=True).click()
  mark('actual optional portrait preference and local synthetic silent audio play/pause sync; no TTS or outside execution')
  # The observation at the actual resize event precedes the shader's deferred
  # geometry update, which formerly left a 225px canvas in a 168px mobile button.
  page.set_viewport_size({'width':390,'height':660})
  resize_trace=poll(lambda:page.locator('html').evaluate("()=>window.__cwMaterialResizeTrace.length>=3?window.__cwMaterialResizeTrace:null"))
  assert all(x['scroll']<=x['viewport'] for x in resize_trace),resize_trace
  (OUT/'actual-resize-trace.json').write_text(json.dumps(resize_trace,ensure_ascii=False,indent=2),encoding='utf8')
  mark('live shader resize-start and first two frames never overflow the 390px viewport')
  # Real native controls remain operable by keyboard and pointer. Test resize and reduced motion.
  page.set_viewport_size({'width':1024,'height':600});page.get_by_role('button',name='角色资料',exact=True).focus()
  page.keyboard.press('Enter');expect(page.locator('#page-title')).to_have_text('角色资料')
  page.get_by_role('button',name='返回首页',exact=True).click()
  page.emulate_media(reduced_motion='reduce')
  expect(page.locator('body')).to_have_attribute('data-cw-portrait-motion','off')
  expect(page.locator('button[data-liquid]')).to_have_count(0,timeout=35000)
  fallback=page.get_by_role('button',name='角色资料',exact=True)
  assert 'gradient' in fallback.evaluate("e=>getComputedStyle(e).backgroundImage")
  assert fallback.bounding_box()['height']>=44
  a=canvas_hash(emblem);time.sleep(.4);assert canvas_hash(emblem)==a
  shot(page,'03-reduced-motion-1024')
  page.set_viewport_size({'width':390,'height':600})
  assert page.locator('html').evaluate("e=>e.scrollWidth<=innerWidth")
  assert fallback.bounding_box()['height']>=44
  fallback.click();expect(page.locator('#page-title')).to_have_text('角色资料')
  mark('reduced-motion stops metal animation, CSS static glass remains, keyboard and 390px controls still real')
  state=cmd('snapshot');assert state['providerCalls']==0
  # A genuinely separate browser with WebGL disabled cannot use canvas glass, but can still use ordinary controls.
  ctx.close();browser.close()
  newer=cmd('restart');origins.add(newer['origin']);assert newer['runId']!=i['runId']
  browser=w.chromium.launch(channel='msedge',headless=True,args=['--disable-webgl'])
  ctx=browser.new_context(viewport={'width':1024,'height':600});install_guard(ctx,origins);page=ctx.new_page();attach(page);boot(page,newer)
  assert page.locator('body').get_attribute('data-cw-provider')=='gemini'
  expect(page.locator('body')).to_have_attribute('data-cw-portrait-motion','idle')
  fallback=page.get_by_role('button',name='角色资料',exact=True)
  assert 'gradient' in fallback.evaluate("e=>getComputedStyle(e).backgroundImage")
  assert fallback.bounding_box()['height']>=44;fallback.click();expect(page.locator('#page-title')).to_have_text('角色资料')
  shot(page,'04-webgl-disabled-reopen')
  assert cmd('snapshot')['providerCalls']==0
  assert not outside and not errors,(outside,errors)
  mark('real restart preserves saved theme; explicit WebGL-disabled Edge remains usable with zero provider calls')
  ctx.close();browser.close()
 (OUT/'native-material-results.json').write_text(json.dumps({'cases':cases,'screenshots':shots,'themes':states,'assetStatus':sorted(assets),'mode':'actual managed native synthetic Node+real Edge, not final WebView2 GPU/media execution'},ensure_ascii=False,indent=2),encoding='utf-8')
finally:
 if p.poll() is None:
  try:p.stdin.write('stop\n');p.stdin.flush();p.wait(timeout=10)
  except Exception:p.terminate();p.wait(timeout=10)
