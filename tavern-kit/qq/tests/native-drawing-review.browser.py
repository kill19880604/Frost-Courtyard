"""Actual isolated native format review, discussion and repair. No real provider."""
import argparse,json,os,re,struct,subprocess,zlib
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
arg=argparse.ArgumentParser();arg.add_argument('--node',required=True);arg.add_argument('--out',required=True);a=arg.parse_args();out=Path(a.out).resolve();out.mkdir()
root=Path(__file__).resolve().parent;node=Path(a.node).resolve(strict=True)
env={k:os.environ[k] for k in ('SystemRoot','WINDIR','ComSpec','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData') if k in os.environ};env['PATH']=str(node.parent)+r';C:\Windows\System32;C:\Windows';env['FROST_MANAGED_INSTALL']='1'
proc=subprocess.Popen([str(node),str(root/'native-workspace-fixture.mjs'),'--owned','--k2'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8',env=env,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
def info(action=None):
 if action:proc.stdin.write(action+'\n');proc.stdin.flush()
 line=proc.stdout.readline()
 if not line:raise RuntimeError(proc.stderr.read()[:1000])
 d=json.loads(line);assert d['withoutST'] and urlparse(d['origin']).hostname=='127.0.0.1';return d
def chunk(tag,data):return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data)&0xffffffff)
image=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',2,2,8,6,0,0,0))+chunk(b'IDAT',zlib.compress((b'\0'+bytes([14,95,170,255])*2)*2))+chunk(b'IEND',b'')
cases=[];outside=[];errors=[];wire=[]
try:
 first=info();origin=first['origin']
 with sync_playwright() as pw:
  browser=pw.chromium.launch(channel='msedge',headless=True,chromium_sandbox=True,env=env,args=['--disable-background-networking','--disable-gpu','--disable-component-update','--no-first-run','--no-default-browser-check']);ctx=browser.new_context(viewport={'width':1280,'height':860});page=ctx.new_page();page.set_default_timeout(15000)
  def guard(r):
   if r.request.url.startswith((origin+'/','data:','blob:')):r.continue_()
   else:outside.append(r.request.url);r.abort()
  ctx.route('**/*',guard);page.on('pageerror',lambda e:errors.append(str(e)))
  def record(r):
   if r.method=='POST' and r.url.startswith(origin+'/native-api/'):wire.append({'route':urlparse(r.url).path,'body':r.post_data_json})
  page.on('request',record)
  def btn(s,scope=page):return scope.get_by_role('button',name=s,exact=True)
  def mark(s):cases.append(s);page.screenshot(path=str(out/(str(len(cases)).zfill(2)+'.png')),full_page=True)
  page.goto(origin+'/native/#launch='+first['ticket']);expect(page.locator('#page-title')).to_have_text('工作区');page.locator('[data-page=tools]').click();expect(page.get_by_label('绘图模型 / 档位')).to_be_enabled()
  pos=page.get_by_label('正向提示词（原样使用）');neg=page.get_by_label('负向提示词（留空使用模型默认）');review=page.locator('[data-native-drawing-review=v1]');page.get_by_label('绘图模型 / 档位').select_option('krea2-turbo');page.get_by_label('宽度',exact=True).fill('1344');page.get_by_label('高度',exact=True).fill('768');pos.fill('score_9, @ask, (soft light:1.2), a quiet blue room');neg.fill('soft light');page.get_by_label('画面需求').fill('安静房间');expect(review.get_by_label('提示词字数')).to_contain_text('8 词')
  btn('检查提示词',review).click();quick=btn('一键清理为 Krea 2 纯自然英语',review);expect(quick).to_be_enabled();quick.click();expect(pos).to_have_value('soft light, a quiet blue room');expect(neg).to_have_value('soft light');expect(quick).to_have_count(0);assert info('snapshot')['providerCalls']==0;mark('old Krea syntax format/word count exact and local explicit clean, no model')
  pos.fill('[Subject] a quiet blue room');btn('检查提示词',review).click();expect(pos).to_have_attribute('aria-invalid','true');expect(review.get_by_text('请使用纯英文自然语言或标签混合提示词',exact=False)).to_be_visible();pos.fill('a quiet blue room');expect(pos).to_have_attribute('aria-invalid','false');assert info('snapshot')['providerCalls']==0;mark('blocking header visible and invalid state cleared on new draft; warning not misclassified')
  page.get_by_label('绘图模型 / 档位').select_option('anima-turbo');page.get_by_label('宽度',exact=True).fill('1344');page.get_by_label('高度',exact=True).fill('768');pos.fill('original draft to preserve');neg.fill('original negative');page.get_by_label('画面需求').fill('安静图书馆')
  picker=page.locator('.tool-writer input[type=file]').first;picker.set_input_files({'name':'synthetic-reference.png','mimeType':'image/png','buffer':image});discussion=page.locator('[data-native-drawing-discussion=v1]');discussion.locator('summary').click();dinput=discussion.get_by_label('补充画面要求')
  dinput.fill('先给我画面建议');btn('发送给主模型',discussion).click();expect(discussion.get_by_role('log').get_by_text('本机合成建议',exact=False)).to_be_visible();expect(btn('发送给主模型',discussion)).to_be_enabled();dinput.fill('第二轮：改用冷色窗光');btn('发送给主模型',discussion).click();expect(discussion.get_by_role('log').get_by_text('第二轮补充',exact=False)).to_be_visible();expect(btn('用建议写提示词',discussion)).to_be_enabled()
  starts=[x['body'] for x in wire if x['route']=='/native-api/tools-discussion-start'];assert len(starts)==2 and all(x['frame']=={'width':1344,'height':768} for x in starts) and all(len(x['referenceImages'])==1 for x in starts);expect(pos).to_have_value('original draft to preserve');expect(neg).to_have_value('original negative');assert info('snapshot')['providerCalls']==2;assert not [x for x in wire if x['route']=='/native-api/tools-writer-start'];mark('two actual same-model contextual discussion turns with explicit local reference, no draft overwrite/auto writer')
  btn('用建议写提示词',discussion).click();done=page.locator('[data-writer-status=done]').first;expect(done).to_be_visible(timeout=15000);adopt=[x['body'] for x in wire if x['route']=='/native-api/tools-writer-start'][-1];assert adopt['discussionSelection']['sessionId']==starts[0]['sessionId'];expect(pos).to_have_value('original draft to preserve');btn('应用到当前工作流草稿',done).click();expect(pos).to_have_value(re.compile('A quiet library at dusk'));expect(neg).to_have_value('original negative');assert info('snapshot')['providerCalls']==3;mark('explicit old use-advice then second explicit apply; negative remains')
  before='bright daylight and a starry night sky, quiet room';pos.fill(before);btn('检查提示词',review).click();fix=btn('按冲突清单定点纠偏重写',review).first;expect(fix).to_be_enabled();fix.click();expect(page.locator('[data-writer-status=done]')).to_have_count(2,timeout=15000);repaired=page.locator('[data-writer-status=done]').first;repair=[x['body'] for x in wire if x['route']=='/native-api/tools-writer-start'][-1];assert repair['repair']['draft']['prompt']==before and repair['repair']['actionId']=='rewrite-conflicts'
  expect(pos).to_have_value(before);pos.fill('unrelated new draft');btn('应用到当前工作流草稿',repaired).click();expect(page.locator('#status')).to_contain_text('定点修复结果属于之前的原稿');expect(pos).to_have_value('unrelated new draft');pos.fill(before);btn('应用到当前工作流草稿',repaired).click();expect(pos).to_have_value(re.compile('A quiet library at dusk'));expect(neg).to_have_value('original negative');assert info('snapshot')['providerCalls']==4;mark('actual repair original conflict list, explicit apply refuses changed raw draft, restores only exact base')
  new=info('restart');origin=new['origin'];page.goto(origin+'/native/#launch='+new['ticket']);expect(page.locator('#page-title')).to_have_text('工作区');page.locator('[data-page=tools]').click();discussion=page.locator('[data-native-drawing-discussion=v1]');discussion.locator('summary').click();expect(discussion.get_by_role('log')).not_to_be_visible();expect(page.locator('[data-writer-status=done]')).to_have_count(2);assert info('snapshot')['providerCalls']==0;mark('current discussion ephemeral on fresh process; explicit writer receipts persist and no automatic remodelling')
  assert not outside and not errors;assert not any(x['route'] in ['/native-api/tools-run','/native-api/tools-comparison-start'] for x in wire);ctx.close();browser.close()
 (out/'result.json').write_text(json.dumps({'scope':'actual sandboxed headless browser plus isolated native owned fake SSE','cases':cases,'outside':outside,'pageErrors':errors,'actualFakeCallsBeforeRestart':4,'gpuCalls':0,'routes':sorted(set(x['route'] for x in wire))},ensure_ascii=False,indent=2),'utf8');print(json.dumps({'passed':len(cases)}))
except Exception as e:
 (out/'red.json').write_text(json.dumps({'error':str(e),'cases':cases,'errors':errors,'outside':outside},ensure_ascii=False,indent=2),'utf8');raise
finally:
 if proc.poll() is None:
  proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close()
  try:proc.wait(timeout=20)
  except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=8)

