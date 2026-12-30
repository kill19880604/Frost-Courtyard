"""Independent local synthetic actual Edge model-manager lifecycle check."""
import argparse,json,os,subprocess,time
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
p=argparse.ArgumentParser();p.add_argument('--node',required=True);p.add_argument('--out',required=True);a=p.parse_args()
root=Path(__file__).resolve().parents[3];out=Path(a.out).absolute();out.mkdir(parents=False,exist_ok=False)
node=Path(a.node).resolve(strict=True)
env={k:os.environ[k] for k in ('SystemRoot','WINDIR','ComSpec','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData') if k in os.environ}
env['PATH']=str(node.parent)+r';C:\Windows\System32;C:\Windows';env['FROST_MANAGED_INSTALL']='1'
proc=subprocess.Popen([str(node),str(root/'tavern-kit/qq/tests/native-workspace-voice-review-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8',env=env,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
obs={};errors=[];outside=[];prohibited=[];wire=[]
def read():
 line=proc.stdout.readline();assert line,proc.stderr.read()[:1200];return json.loads(line)
try:
 info=read();origin=info['origin'];assert origin.startswith('http://127.0.0.1:')
 with sync_playwright() as pw:
  browser=pw.chromium.launch(channel='msedge',headless=True,chromium_sandbox=True,env=env,args=['--disable-background-networking','--disable-component-update','--no-first-run','--disable-gpu','--mute-audio'])
  ctx=browser.new_context(viewport={'width':1120,'height':820});ctx.add_init_script("if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:()=>{throw Error('no capture')},configurable:true});")
  def guard(r):
   if r.request.url.startswith(origin+'/'):
    if r.request.method=='POST' and '/native-api/' in r.request.url:
     op=r.request.url.rsplit('/',1)[-1];wire.append(op)
     if op in ('turn-start','tools-run','provider-admin-action','qq-prepare','qq-login-action','qq-job','maintenance-model-download','maintenance-model-unload'):
      prohibited.append(op);r.abort();return
    r.continue_()
   elif r.request.url.startswith(('blob:','data:')):r.continue_()
   else:outside.append(r.request.url.split('?')[0]);r.abort()
  ctx.route('**/*',guard);page=ctx.new_page();page.set_default_timeout(15000);page.on('pageerror',lambda e:errors.append(str(e)))
  cdp=ctx.new_cdp_session(page);cdp.send('Runtime.enable')
  def handlers():
   obj=cdp.send('Runtime.evaluate',{'expression':'document'})['result']['objectId']
   rs=cdp.send('DOMDebugger.getEventListeners',{'objectId':obj})['listeners']
   return sum(x['type']=='cw:panel-open' for x in rs)
  def btn(n):return page.get_by_role('button',name=n,exact=True)
  def tab(n):return page.get_by_role('tab',name=n,exact=True)
  def model():return btn('连接与额度')
  def go_tasks():btn('任务与运行').click();expect(page.get_by_role('tablist',name='任务与模型视图')).to_be_visible()
  def ensure_models():
   if tab('模型与模块').get_attribute('aria-selected')!='true':tab('模型与模块').click()
   expect(model()).to_be_visible()
  page.goto(origin+'/native/#launch='+info['ticket']);expect(page.locator('#page-title')).to_have_text('工作区',timeout=24000)
  obs['initialDocumentReturnListeners']=handlers()
  go_tasks();ensure_models();expect(model()).to_be_visible();model().click();expect(page.get_by_role('tablist',name='对话配置')).to_be_visible()
  obs['afterLeavingFirstInstance']=handlers()
  go_tasks();expect(tab('模型与模块')).to_have_attribute('aria-selected','true');expect(model()).to_be_focused();obs['firstReturnModelsSelected']=tab('模型与模块').get_attribute('aria-selected')=='true';obs['firstReturnFocusExact']=model().count()==1 and model().evaluate('e=>document.activeElement===e')
  ensure_models();model().click();expect(page.get_by_role('tablist',name='对话配置')).to_be_visible();obs['afterLeavingSecondInstance']=handlers()
  go_tasks();expect(tab('模型与模块')).to_have_attribute('aria-selected','true');expect(model()).to_be_focused();obs['secondReturnModelsSelected']=tab('模型与模块').get_attribute('aria-selected')=='true';obs['secondReturnFocusExact']=model().count()==1 and model().evaluate('e=>document.activeElement===e')
  # A provider-specific target must resolve its newly created button, not
  # another provider or the generic connection button.
  provider=page.locator('[data-cw-model-return="provider:agy"]')
  expect(provider).to_be_visible();provider.click();expect(page.get_by_role('tablist',name='对话配置')).to_be_visible();go_tasks();expect(tab('模型与模块')).to_have_attribute('aria-selected','true');expect(provider).to_be_focused()
  obs['providerExactFocus']=provider.evaluate('e=>document.activeElement===e')
  # Visiting an unrelated native page must discard this transient intent.
  model().click();expect(page.get_by_role('tablist',name='对话配置')).to_be_visible();btn('工作区首页').click();expect(page.locator('#page-title')).to_have_text('工作区');go_tasks();expect(tab('运行任务')).to_have_attribute('aria-selected','true')
  obs['unrelatedNavigationReturnsDefaultRuntime']=tab('运行任务').get_attribute('aria-selected')=='true'
  obs['afterUnrelatedNavigation']=handlers()
  # Actual shared legacy module, mounted temporarily in this synthetic page;
  # the old host keeps the same panel instance and emits cw:panel-open.
  # No external bridge/model is invoked and no ST shell is started.
  page.evaluate("""async()=>{const {createModelManagerPanel}=await import('/native/model-manager-panel.js');const holder=document.createElement('section');holder.id='qa-f11-legacy-model';document.body.append(holder);const button=(label,_icon,fn)=>{const b=document.createElement('button');b.textContent=label;b.addEventListener('click',fn);return b;};window.__qaLegacyModel=createModelManagerPanel({button,tell(){},bridge(){throw Error('legacy fixture must not access bridge')},subscribe(){return ()=>{}},openExternalUrl(){throw Error('external forbidden')},goSettings(){},goQQ(){}});holder.append(window.__qaLegacyModel.root);}""")
  legacy=page.locator('#qa-f11-legacy-model').get_by_role('button',name='连接与额度',exact=True)
  legacy.click();obs['legacyFirstPending']=handlers();legacy.click();obs['legacySecondPending']=handlers()
  page.evaluate("()=>document.dispatchEvent(new CustomEvent('cw:panel-open',{detail:'cw-tasks'}))")
  expect(legacy).to_be_focused();obs['legacyExplicitReturnFocus']=legacy.evaluate('e=>document.activeElement===e');obs['legacyAfterReturn']=handlers()
  legacy.click();obs['legacyBeforeDispose']=handlers()
  page.evaluate("()=>{window.__qaLegacyModel.dispose();document.getElementById('qa-f11-legacy-model').remove();delete window.__qaLegacyModel;}")
  obs['legacyAfterDispose']=handlers()
  assert not errors and not outside and not prohibited,(errors,outside,prohibited)
  n=obs['initialDocumentReturnListeners']
  assert obs['afterLeavingFirstInstance']==n==obs['afterLeavingSecondInstance']==obs['afterUnrelatedNavigation'],obs
  assert obs['firstReturnModelsSelected'] and obs['firstReturnFocusExact'] and obs['secondReturnModelsSelected'] and obs['secondReturnFocusExact'] and obs['providerExactFocus'] and obs['unrelatedNavigationReturnsDefaultRuntime'],obs
  assert obs['legacyFirstPending']==n+1==obs['legacySecondPending']==obs['legacyBeforeDispose'] and obs['legacyAfterReturn']==n==obs['legacyAfterDispose'] and obs['legacyExplicitReturnFocus'],obs
  cdp.detach();ctx.close();browser.close()
 (out/'receipt.json').write_text(json.dumps({'expected':'fixed','actualSyntheticEdge':True,'observations':obs,'outside':outside,'prohibited':prohibited,'errors':errors,'observedNativeOperations':sorted(set(wire)),'actualExternalOrCapture':False},ensure_ascii=False,indent=2),'utf8');print(json.dumps(obs,ensure_ascii=False))
except Exception as e:
 (out/'red-partial.json').write_text(json.dumps({'error':str(e),'observation':obs,'outside':outside,'prohibited':prohibited,'errors':errors},ensure_ascii=False,indent=2),'utf8');raise
finally:
 if proc.poll() is None:
  proc.stdin.write('stop\n');proc.stdin.flush()
  try:proc.wait(timeout=15)
  except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=5)
