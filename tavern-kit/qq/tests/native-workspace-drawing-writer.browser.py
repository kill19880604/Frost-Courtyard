"""Independent real Edge + actual owned drawing writer -> selected local loopback model fixture."""
import json,subprocess,sys,tempfile,struct,zlib
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--owned'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(x):proc.stdin.write(x+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def ok(x):print('PASS',x,flush=True);cases.append(x)
def png(rgb):
 def chunk(k,d):return struct.pack('>I',len(d))+k+d+struct.pack('>I',zlib.crc32(k+d)&0xffffffff)
 return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',1,1,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(bytes([0,*rgb])))+chunk(b'IEND',b'')
def first():
 line=proc.stdout.readline()
 if not line:raise RuntimeError(proc.stderr.read())
 return json.loads(line)
try:
 info=first();origins={info['origin']};errors=[];outside=[]
 with tempfile.TemporaryDirectory(prefix='frost-drawing-refs-') as tmp,sync_playwright() as w:
  files=[]
  for k,color in enumerate(((10,100,170),(70,130,50))):
   f=Path(tmp)/f'color-{k}.png';f.write_bytes(png(color));files.append(str(f))
  browser=w.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1080,'height':650});ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(17000)
  def go(s):page.get_by_role('button',name=s,exact=True).click()
  def boot(info):page.goto(info['origin']+'/native/#launch='+info['ticket']);go('创作工具')
  boot(info);pos=page.get_by_label('正向提示词（原样使用）',exact=True);neg=page.get_by_label('负向提示词（留空使用模型默认）',exact=True);pos.fill('original positive');neg.fill('original negative');go('保存草稿')
  writer=page.locator('.tool-writer');desc=writer.get_by_label('画面需求');desc.fill('安静图书馆中的一只银色萤火虫');writer.locator('input[type=file]').set_input_files(files);expect(writer.locator('.cw-native-chat-previews img')).to_have_count(2);go('用已选模型写提示词')
  done=writer.locator('[data-writer-status="done"]');expect(done).to_have_count(1,timeout=15000);expect(pos).to_have_value('original positive');expect(neg).to_have_value('original negative')
  data=cmd('writer-wire');assert data==[{'model':'gpt-6.2-sol','effort':'high','imageCount':2,'description':'安静图书馆中的一只银色萤火虫'}],data;page.screenshot(path=str(OUT/'22-drawing-writer-await-apply.png'),full_page=True);ok('actual selected model/effort and exact two reference images at wire; result did not silently overwrite existing positive/negative prompt')
  apply=done.get_by_role('button',name='应用到当前工作流草稿');expect(apply).to_be_enabled();apply.click();expect(pos).to_have_value('A quiet library at dusk, a single silver firefly illuminating a jade figurine, cool layered paper and warm reflected light.');expect(neg).to_have_value('original negative');go('保存草稿')
  saved=pos.input_value();fresh=cmd('restart');origins.add(fresh['origin']);boot(fresh);expect(pos).to_have_value(saved);expect(neg).to_have_value('original negative');assert cmd('writer-wire')==[];go('编译绘图工作流');expect(page.locator('[data-tool-status="done"]').first).to_be_visible();ok('explicit application, actual persisted positive/negative restart and CPU workflow compilation, no replay')
  writer=page.locator('.tool-writer');writer.get_by_label('画面需求').fill('停止写词：中性色卡');go('用已选模型写提示词');stop=page.get_by_role('button',name='停止这次写词',exact=True);expect(stop).to_be_enabled(timeout=10000);stop.click();expect(writer.locator('[data-writer-status="cancelled"]').first).to_be_visible(timeout=10000);expect(pos).to_have_value(saved);expect(neg).to_have_value('original negative');page.set_viewport_size({'width':390,'height':600});assert page.evaluate('document.documentElement.scrollWidth <= innerWidth');page.screenshot(path=str(OUT/'23-drawing-writer-cancel-small.png'),full_page=True)
  assert not errors and not outside,(errors,outside);ok('cancelled writer never changes existing positive/negative draft; mobile no horizontal overflow')
  ctx.close();browser.close()
 (OUT/'drawing-writer-results.json').write_text(json.dumps({'scope':'independent real Edge + exact owned synthetic model loopback + CPU workflow only; no external inference or GPU','cases':cases},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=10)
  except Exception:proc.terminate();proc.wait(timeout=10)

