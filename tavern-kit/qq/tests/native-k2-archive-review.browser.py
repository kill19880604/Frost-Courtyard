import argparse,json,os,re,subprocess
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
  page.get_by_label('绘图模型 / 档位').select_option('krea2-turbo');arc=page.locator('[data-native-drawing-archive=v1]');arc.locator('summary').click();expect(arc.get_by_text('尚未新增自建角色档案。')).to_be_visible()
  btn('新建角色档案',arc).click();arc.get_by_label('中文角色名').fill('独立合成灯匠');arc.get_by_label('英文角色名').fill('Independent Lightmaker');arc.get_by_label('绘图标签').fill('fixture_independent_lightmaker');arc.get_by_label('发型、发色与眼睛').fill('independent bronze eye pattern');arc.get_by_label('身份与体型').fill('synthetic adult traveler');btn('保存角色档案',arc).click()
  card=arc.locator('[data-archive-id]').filter(has_text='独立合成灯匠');expect(card).to_have_count(1);aid=card.get_attribute('data-archive-id');page.get_by_label('画面需求').fill('独立合成灯匠在铜灯旁阅读');expect(arc.get_by_text('本次自动／主动带入：自动命中 · 独立合成灯匠',exact=True)).to_be_visible();card.get_by_role('checkbox').check();expect(arc.get_by_text('本次自动／主动带入：主动选择 · 独立合成灯匠',exact=True)).to_be_visible();mark('actual custom archive create, auto matching and explicit pin')
  k=page.locator('.cw-k2-motif-browser');k.locator('summary').click();k.locator('.cw-k2-motif-q').fill('copper');motif=k.locator('.cw-k2-motif-card');expect(motif).to_have_count(1);motif.click();expect(page.locator('.cw-k2-selected-bar')).to_contain_text('测试铜灯');page.locator('.cw-k2-char-q').fill('铜灯向导');c=page.locator('.cw-k2-char-card');expect(c).to_have_count(1);btn('带入写词',c).click()
  outfit=page.locator('.cw-k2-outfit-browser');outfit.locator('summary').click();outfit.locator('.cw-k2-outfit-q').fill('蓝外套');outfit.locator('.cw-k2-outfit-chip').click();expect(page.locator('.cw-k2-selected-bar')).to_contain_text('测试蓝外套');page.get_by_label('宽度',exact=True).fill('1344');page.get_by_label('高度',exact=True).fill('768')
  pos=page.get_by_label('正向提示词（原样使用）');neg=page.get_by_label('负向提示词（留空使用模型默认）');pos.fill('original existing');neg.fill('original negative')
  page.get_by_label('白垩光装配篇幅').select_option('compact');btn('本地生成长文').click();expect(pos).to_have_value(re.compile('TEST-LANTERN'));assert 'bronze eye pattern' in pos.input_value().lower() or 'independent lightmaker' in pos.input_value().lower();expect(neg).to_have_value('original negative');assert info('snapshot')['providerCalls']==0;mark('same selected custom + original K2 compact local assembly no provider or negative loss')
  previous=pos.input_value();btn('用已选模型写提示词').click();done=page.locator('[data-writer-status=done]').first;expect(done).to_be_visible(timeout=15000);request=[x['body'] for x in wire if x['route']=='/native-api/tools-writer-start'][-1];assert request['frame']=={'width':1344,'height':768} and request['archiveSelection']['ids']==[aid] and request['k2Selection']['characterIds']==['k2:fixture_copper'];expect(pos).to_have_value(previous);assert info('snapshot')['providerCalls']==1;mark('actual native UI submitted exact frame/selected K2/private synthetic archive to one fake writer only')
  apply=btn('应用到当前工作流草稿',done);expect(apply).to_be_enabled();page.get_by_label('宽度',exact=True).fill('1328');apply.click();expect(page.locator('#status')).to_contain_text('该结果属于其他绘图档位、画幅或 LoRA 选择');expect(pos).to_have_value(previous)
  page.get_by_label('宽度',exact=True).fill('1344');apply.click();expect(pos).to_have_value(re.compile('A quiet library at dusk'));expect(neg).to_have_value('original negative');mark('actual amended width refuses result; restored exact frame applies and preserves negative')
  btn('删除档案…',card).click();btn('取消删除',arc).click();expect(card).to_have_count(1);btn('删除档案…',card).click();btn('确认删除该角色档案',arc).click();expect(card).to_have_count(0);btn('撤销最近删除…',arc).click();btn('确认恢复已删除档案',arc).click();expect(card).to_have_count(1);assert card.get_attribute('data-archive-id')==aid;mark('explicit delete cancel, actual deletion and exact same record undo')
  state=info('restart');origin=state['origin'];page.goto(origin+'/native/#launch='+state['ticket']);expect(page.locator('#page-title')).to_have_text('工作区');page.locator('[data-page=tools]').click();arc=page.locator('[data-native-drawing-archive=v1]');arc.locator('summary').click();card=arc.locator('[data-archive-id]').filter(has_text='独立合成灯匠');expect(card).to_be_visible();assert card.get_attribute('data-archive-id')==aid;mark('independent fresh native process reopened exact original synthetic record')
  assert not outside and not errors;assert not any(x['route'] in ['/native-api/tools-run','/native-api/tools-comparison-start'] for x in wire);ctx.close();browser.close()
 (out/'result.json').write_text(json.dumps({'scope':'actual sandboxed headless browser and isolated native owned + K2 synthetic fake SSE','cases':cases,'outside':outside,'errors':errors,'providerCallsBeforeRestart':1,'gpuCalls':0,'routes':sorted(set(x['route'] for x in wire)),'frame':request['frame']},ensure_ascii=False,indent=2),'utf8');print(json.dumps({'passed':len(cases)}))
except Exception as e:
 (out/'red.json').write_text(json.dumps({'error':str(e),'cases':cases,'errors':errors,'outside':outside},ensure_ascii=False,indent=2),'utf8');raise
finally:
 if proc.poll() is None:
  proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close()
  try:proc.wait(timeout=20)
  except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=8)

