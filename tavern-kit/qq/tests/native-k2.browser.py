import argparse,json,os,subprocess
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
arg=argparse.ArgumentParser();arg.add_argument('--node',required=True);arg.add_argument('--out',required=True);a=arg.parse_args()
HERE=Path(__file__).resolve().parent;out=Path(a.out).resolve();out.mkdir(parents=True,exist_ok=False)
proc=subprocess.Popen([a.node,str(HERE/'native-workspace-fixture.mjs'),'--write','--k2'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
def info(action=None):
 if action:proc.stdin.write(action+'\n');proc.stdin.flush()
 line=proc.stdout.readline();assert line,proc.stderr.read();d=json.loads(line);assert d['withoutST'] and urlparse(d['origin']).hostname=='127.0.0.1';return d
first=info();cases=[];outside=[];errors=[];ops=[]
try:
 with sync_playwright() as pw:
  b=pw.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking']);ctx=b.new_context(viewport={'width':1280,'height':860});p=ctx.new_page();p.set_default_timeout(12000);origin=first['origin']
  def guard(r):
   if r.request.url.startswith((origin+'/','data:','blob:')):r.continue_()
   else:outside.append(r.request.url);r.abort()
  p.route('**/*',guard);p.on('pageerror',lambda e:errors.append(str(e)));p.on('request',lambda r:ops.append(urlparse(r.url).path) if r.method=='POST' else None)
  p.goto(origin+'/native/#launch='+first['ticket']);p.locator('[data-page=tools]').click()
  p.get_by_label('绘图模型 / 档位').select_option('krea2-turbo')
  panel=p.locator('.cw-k2-motif-browser');expect(panel.locator('summary')).to_contain_text('2');panel.locator('summary').click()
  expect(panel.locator('.cw-k2-motif-card')).to_have_count(2);panel.locator('.cw-k2-motif-q').fill('copper');expect(panel.locator('.cw-k2-motif-card')).to_have_count(1)
  motif=panel.locator('.cw-k2-motif-card');expect(motif).to_contain_text('测试铜灯');img=motif.locator('img');expect(img).to_have_attribute('src',__import__('re').compile('data:image/webp;base64,'))
  p.wait_for_function("x=>x.complete&&x.naturalWidth>0",arg=img.element_handle());motif.click();expect(p.locator('.cw-k2-selected-bar')).to_contain_text('测试铜灯');cases.append('original K2 search and exact local thumbnail in new native authenticated window')
  char=p.locator('.cw-k2-char-q');char.fill('铜灯向导');expect(p.locator('.cw-k2-char-card')).to_have_count(1);p.locator('.cw-k2-char-card').get_by_role('button',name='带入写词').click();expect(p.locator('.cw-k2-pinned-chips')).to_contain_text('铜灯向导')
  outfit=p.locator('.cw-k2-outfit-browser');outfit.locator('summary').click();outfit.locator('.cw-k2-outfit-q').fill('蓝外套');chip=outfit.locator('.cw-k2-outfit-chip');expect(chip).to_have_count(1);chip.click();expect(p.locator('.cw-k2-selected-bar')).to_contain_text('测试蓝外套');p.get_by_role('button',name='套用横图').click()
  p.wait_for_function("()=>{const controls=[...document.querySelectorAll('.native-tools form label')];const find=n=>Number(controls.find(x=>x.firstElementChild?.textContent===n)?.querySelector('input')?.value);return find('宽度')>find('高度')}")
  cases.append('character pin, original outfit and recommended landscape')
  pos=p.get_by_label('正向提示词（原样使用）');neg=p.get_by_label('负向提示词（留空使用模型默认）');pos.fill('existing original');neg.fill('retain negative')
  p.get_by_label('画面需求').fill('A calm table.');p.get_by_label('白垩光装配篇幅').select_option('compact');p.get_by_role('button',name='本地生成长文').click();expect(pos).to_have_value(__import__('re').compile('TEST-LANTERN'));expect(neg).to_have_value('retain negative')
  assert 'blue jacket' in pos.input_value().lower();assert info('snapshot')['hashes']==first['hashes'];p.screenshot(path=str(out/'01-original-k2-browser.png'),full_page=True);cases.append('original compact local assembler fills only draft, no persistence/inference')
  p.set_viewport_size({'width':390,'height':720});assert p.evaluate('document.documentElement.scrollWidth<=innerWidth');p.screenshot(path=str(out/'02-k2-mobile.png'),full_page=True);cases.append('narrow actual native layout without document overflow')
  assert info('snapshot')['providerCalls']==0 and not errors and not outside;assert not any(x in ops for x in ('/native-api/tools-run','/native-api/tools-writer-start'));ctx.close();b.close()
 (out/'result.json').write_text(json.dumps({'scope':'real isolated Edge and local native Node; invented catalogue only','cases':cases,'providerCalls':0,'outside':outside,'errors':errors,'routes':sorted(set(ops))},ensure_ascii=False,indent=2),'utf8')
except Exception as e:
 (out/'red.json').write_text(json.dumps({'failure':str(e),'cases':cases,'outside':outside,'errors':errors,'routes':ops},ensure_ascii=False,indent=2),'utf8');raise
finally:
 if proc.poll() is None:
  proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close()
  try:proc.wait(timeout=20)
  except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=8)
