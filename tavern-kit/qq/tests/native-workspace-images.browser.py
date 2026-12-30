"""Real Edge file-picker, neutral synthetic PNGs, native local Wire/JSONL and retained preview on Stop."""
import json,subprocess,sys,tempfile,struct,zlib
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
proc=subprocess.Popen(['node',str(HERE/'native-workspace-fixture.mjs'),'--owned'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
cases=[]
def cmd(s):proc.stdin.write(s+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def mark(s):print('PASS',s,flush=True);cases.append(s)
def png(rgb):
 def chunk(k,d):return struct.pack('>I',len(d))+k+d+struct.pack('>I',zlib.crc32(k+d)&0xffffffff)
 return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',1,1,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(bytes([0,*rgb])))+chunk(b'IEND',b'')
try:
 i=json.loads(proc.stdout.readline());origins={i['origin']};errors=[];outside=[]
 with tempfile.TemporaryDirectory(prefix='frost-local-images-') as tmp,sync_playwright() as w:
  files=[]
  for index,color in enumerate(((20,90,170),(120,30,80),(70,160,90))):
   x=Path(tmp)/f'neutral-{index}.png';x.write_bytes(png(color));files.append(str(x))
  browser=w.chromium.launch(channel='msedge',headless=True);ctx=browser.new_context(viewport={'width':1100,'height':840})
  ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(17000)
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):btn(s).click()
  def open_role(i,role='actor-b.png'):
   page.goto(i['origin']+'/native/#launch='+i['ticket']);go('角色资料');page.locator('[data-role-id="'+role+'"]').click();go('查看聊天记录');page.locator('[data-history-id="原历史.jsonl"]').click()
  open_role(i);area=page.get_by_role('textbox',name='本机合成消息');file=page.locator('input[type=file]');file.set_input_files(files)
  previews=page.locator('.cw-native-chat-previews img');expect(previews).to_have_count(3);go('移除第 2 张图片');expect(previews).to_have_count(2);assert cmd('snapshot')['providerCalls']==0
  page.screenshot(path=str(OUT/'18-picker-neutral-selection.png'));mark('real OS-file input and previews, one remove, no provider before user send')
  area.fill('两张中性合成图片');go('发送本机测试消息');expect(page.get_by_text('合成回复：两张中性合成图片',exact=True)).to_be_visible(timeout=15000);expect(previews).to_have_count(0)
  assert cmd('snapshot')['providerCalls']==1;photos=page.get_by_role('button',name='查看原图片',exact=True);expect(photos).to_have_count(2);photos.nth(0).click();photos.nth(1).click()
  expect(page.locator('.cw-native-history-media img')).to_have_count(2);
  for _ in range(30):
   if all(page.locator('.cw-native-history-media img').nth(k).evaluate('im=>im.naturalWidth')==1 for k in range(2)):break
   page.wait_for_timeout(100)
  assert all(page.locator('.cw-native-history-media img').nth(k).evaluate('im=>im.naturalWidth')==1 for k in range(2))
  page.screenshot(path=str(OUT/'19-persisted-selected-images.png'));mark('actual local wire model response committed two images; actual browser decodes stored original bytes')
  file.set_input_files(files[:1]);expect(previews).to_have_count(1);area.fill('停止这张图');go('发送本机测试消息');expect(btn('停止生成')).to_be_enabled();go('停止生成');expect(page.locator('#status')).to_contain_text('原输入仍在');expect(previews).to_have_count(1);expect(area).to_have_value('停止这张图');go('移除第 1 张图片')
  expect(previews).to_have_count(0);mark('cancel retains selected current draft until explicit removal')
  fresh=cmd('restart');origins.add(fresh['origin']);open_role(fresh);expect(page.get_by_text('合成回复：两张中性合成图片',exact=True)).to_be_visible();expect(photos).to_have_count(2);photos.nth(0).click();expect(page.locator('.cw-native-history-media img').first).to_be_visible();
  for _ in range(30):
   if page.locator('.cw-native-history-media img').first.evaluate('im=>im.naturalWidth')==1:break
   page.wait_for_timeout(100)
  assert page.locator('.cw-native-history-media img').first.evaluate('im=>im.naturalWidth')==1
  assert cmd('snapshot')['providerCalls']==0;go('角色资料');page.locator('[data-role-id="actor-a.png"]').click();go('查看聊天记录');page.locator('[data-history-id="原历史.jsonl"]').click();expect(photos).to_have_count(0);assert not errors and not outside,(errors,outside)
  mark('server restart recovered two committed images; separate same-name role got no staged/committed media')
  ctx.close();browser.close()
 (OUT/'native-image-results.json').write_text(json.dumps({'scope':'real Edge + managed synthetic no-ST, local SSE only','cases':cases,'screenshots':2},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=10)
  except Exception:proc.terminate();proc.wait(timeout=10)

