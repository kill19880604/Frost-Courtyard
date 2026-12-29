"""Windows real browser and CLI over isolated managed synthetic storage, no local model or paid API."""
import json, subprocess, sys
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
node=Path(r'C:\Program Files\nodejs\node.exe')
child=subprocess.Popen([str(node),str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
checks=[]
def note(s):checks.append(s);print('PASS',s,flush=True)
def cmd(s):child.stdin.write(s+'\n');child.stdin.flush();return json.loads(child.stdout.readline())
try:
 i=json.loads(child.stdout.readline());assert i['withoutST']
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True)
  ctx=browser.new_context(viewport={'width':1120,'height':820});origins={i['origin']};errors=[];outside=[]
  ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith('blob:') or any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(12000)
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):btn(s).click()
  page.goto(i['origin']+'/native/#launch='+i['ticket']);go('创作工具')
  expect(page.get_by_label('绘图模型 / 档位')).to_be_visible()
  assert page.get_by_label('绘图模型 / 档位').locator('option').count()==6
  page.get_by_label('绘图模型 / 档位').select_option('krea2-turbo');expect(page.get_by_label('采样步数')).to_have_value('8')
  page.get_by_label('正向提示词（原样使用）').fill('Synthetic firefly');go('保存草稿');expect(page.get_by_text('草稿已保存到本账号。',exact=True).first).to_be_visible()
  go('编译绘图工作流');expect(btn('查看结果').first).to_be_visible();btn('查看结果').first.click();expect(page.get_by_text('工作流或请求 SHA-256：',exact=False)).to_be_visible()
  note('original model list + actual workflow compiler + draft')
  go('运行合成色卡测试');btn('取消任务').first.click();expect(page.locator('[data-tool-status="cancelled"]').first).to_be_visible()
  go('运行合成色卡测试');expect(page.locator('[data-tool-status="done"]')).to_have_count(2)
  btn('查看结果').first.click();im=page.get_by_role('img',name='合成测试色卡，不是模型生成结果');expect(im).to_be_visible();expect(im).to_have_js_property('naturalWidth',64)
  expect(im).to_have_js_property('naturalHeight',32);im.scroll_into_view_if_needed();page.screenshot(path=str(OUT/'01-native-drawing.png'));note('actual synthetic PNG decode + explicit cancellation')
  go('语音');page.get_by_label('GPT-SoVITS v5 档位').select_option('quality');page.get_by_label('要朗读的文本').fill('只验收语音接口')
  go('保存草稿');go('运行静音片段测试');expect(page.locator('[data-tool-status="done"]')).to_have_count(3)
  btn('查看结果').first.click();audio=page.get_by_label('合成静音测试片段');expect(audio).to_be_visible();expect(audio).to_have_js_property('duration',.125);expect(audio).to_have_js_property('paused',True)
  assert not btn('真实语音合成（未就绪）').is_enabled();audio.scroll_into_view_if_needed();page.screenshot(path=str(OUT/'02-native-voice.png'));note('PCM duration 0.125 seconds and no real speech')
  fresh=cmd('restart');origins.add(fresh['origin']);page.goto(fresh['origin']+'/native/#launch='+fresh['ticket']);go('创作工具');expect(page.get_by_label('正向提示词（原样使用）')).to_have_value('Synthetic firefly')
  go('语音');expect(page.get_by_label('要朗读的文本')).to_have_value('只验收语音接口');assert cmd('snapshot')['providerCalls']==0
  assert not outside and not errors,(outside,errors);note('restart restores separate drafts; zero external requests or provider calls')
  ctx.close();browser.close()
 (OUT/'results.json').write_text(json.dumps({'scope':'real Windows Edge + isolated native CLI, local prepared workflows and fixture only','checks':checks,'screenshots':2,'externalRequests':0,'realModelsInvoked':False},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if child.poll() is None:
  try:child.stdin.write('stop\n');child.stdin.flush();child.wait(timeout=10)
  except Exception:child.terminate();child.wait(timeout=10)

