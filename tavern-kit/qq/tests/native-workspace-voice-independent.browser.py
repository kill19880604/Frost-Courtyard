"""Independent actual Edge/native backend review. Synthetic profile and fake capture only."""
import json,subprocess,sys,os,time,wave,shutil
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
PROBE='--probe-red' in sys.argv
nodeArg=sys.argv[sys.argv.index('--node')+1] if '--node' in sys.argv else shutil.which('node')
if not nodeArg:raise RuntimeError('Supply the reviewed Node host via --node')
node=Path(nodeArg).resolve(strict=True)
proc=subprocess.Popen([str(node),str(HERE/'native-workspace-voice-review-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8')
cases=[];wire=[];errors=[];outside=[]
def cmd(s):proc.stdin.write(s+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def mark(s):cases.append(s);print('PASS',s,flush=True)
def poll(fn,timeout=18):
 end=time.monotonic()+timeout
 while time.monotonic()<end:
  v=fn()
  if v:return v
  time.sleep(.08)
 raise AssertionError('actual observable state did not settle')
try:
 line=proc.stdout.readline()
 if not line:raise RuntimeError('fixture failed: '+proc.stderr.read()[:1000])
 info=json.loads(line);origin=info['origin']
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
  ctx=browser.new_context(viewport={'width':1120,'height':820})
  ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') or r.request.url.startswith('blob:') else (outside.append(r.request.url),r.abort())[1])
  # Suppress any real capture even if an unexpected UI path tries it.
  ctx.add_init_script("window.__forbiddenCapture=0;const no=()=>{window.__forbiddenCapture++;throw Error('real capture forbidden')};if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:no,configurable:true});window.SpeechRecognition=window.webkitSpeechRecognition=class{constructor(){no()}};")
  page=ctx.new_page();page.set_default_timeout(16000);page.on('pageerror',lambda e:errors.append(str(e)))
  def record(req):
   if req.url.startswith(origin+'/native-api/') and req.method=='POST':
    name=req.url.rsplit('/',1)[-1]
    if name in ('voice-latest','voice-message-text','tools-run','voice-profile-add','voice-profile-activate','voice-profile-delete','voice-profile-audio'):wire.append({'route':name,'body':req.post_data_json})
  page.on('request',record)
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  palette=page.locator('#cw-cmd-palette');search=page.get_by_role('searchbox',name='搜索快捷命令')
  def shortcut():
   page.keyboard.press('Control+k');expect(palette).to_be_visible();search.fill('朗读')
   return page.get_by_role('option').filter(has_text='朗读上一条回复')
  page.goto(origin+'/native/#launch='+info['ticket']);expect(page.locator('#page-title')).to_have_text('工作区',timeout=24000)
  btn('最近与群聊').click();page.locator('[data-native-group="group-fixture"]').click();page.locator('[data-group-history="group-fixture"]').click()
  expect(page.get_by_text('群最新带思考合成回复',exact=True)).to_be_visible()
  play3=btn('合成试听第 3 条');expect(play3).to_be_enabled()
  system=btn('合成试听第 4 条')
  marked=page.locator('[data-native-command="voice-last"]')
  if not PROBE:expect(marked).to_be_enabled()
  option=shortcut();actual={'groupLastCommandCount':option.count(),'groupMarkerCount':marked.count(),'groupSystemVoiceButtonCount':system.count(),'groupSystemVoiceEnabled':system.is_enabled() if system.count() else False};page.keyboard.press('Escape')
  if PROBE:
   if actual['groupSystemVoiceEnabled']:
    before=len([x for x in wire if x['route']=='tools-run'])
    with page.expect_response(lambda r:r.url.endswith('/native-api/voice-message-text')) as denied:system.click()
    actual['systemActualStatus']=denied.value.status;actual['toolsRunsAfterSystemDenied']=len([x for x in wire if x['route']=='tools-run'])-before
   btn('角色资料').click();page.locator('[data-role-id="actor-a.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click()
   expect(page.get_by_text('助手末条带思考的合成正文',exact=True)).to_be_visible()
   markRow=page.locator('[data-native-command="voice-last"]');actual['soloMarkerRows']=markRow.evaluate_all("xs=>xs.map(x=>x.closest('[data-message-number]')?.dataset.messageNumber)")
   assert actual['groupLastCommandCount']==0 and actual['groupSystemVoiceEnabled'] and actual['systemActualStatus']==422 and actual['toolsRunsAfterSystemDenied']==0 and actual['soloMarkerRows']!=['43'],actual
   (OUT/'actual-red.json').write_text(json.dumps(actual,ensure_ascii=False,indent=2),encoding='utf8');print('REPRODUCED',json.dumps(actual,ensure_ascii=False),flush=True)
   assert not errors and not outside and page.evaluate('window.__forbiddenCapture')==0
   ctx.close();browser.close()
  else:
   assert actual['groupLastCommandCount']==1 and actual['groupMarkerCount']==1 and actual['groupSystemVoiceButtonCount']==0,actual
   expect(marked).to_be_enabled();assert marked.evaluate("e=>e.closest('[data-message-number]').dataset.messageNumber")=='3'
   option=shortcut();option.click()
   aud=page.get_by_label('静音合成测试片段（非语音合成）');expect(aud).to_be_visible()
   v=[x['body'] for x in wire if x['route']=='voice-message-text'][-1]
   assert v['groupId']=='group-fixture' and v['line']==3 and 'roleId' not in v
   assert [x['body'] for x in wire if x['route']=='tools-run'][-1]['recipe']['text']=='群最新带思考合成回复'
   btn('停止语音').click();expect(aud).to_have_count(0)
   mark('group shortcut targets latest permitted assistant even after trailing user/system and reasoning metadata; no system voice false entry')
   btn('角色资料').click();page.locator('[data-role-id="actor-a.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click()
   expect(page.get_by_text('助手末条带思考的合成正文',exact=True)).to_be_visible()
   markRow=page.locator('[data-native-command="voice-last"]');expect(markRow).to_be_enabled();assert markRow.evaluate("e=>e.closest('[data-message-number]').dataset.messageNumber")=='43'
   option=shortcut();option.click();expect(page.get_by_label('静音合成测试片段（非语音合成）')).to_be_visible()
   v=[x['body'] for x in wire if x['route']=='voice-message-text'][-1];assert v['roleId']=='actor-a.png' and v['line']==43 and 'groupId' not in v
   btn('停止语音').click();btn('更早消息').click();expect(page.locator('.cw-native-latest-voice [data-native-command="voice-last"]')).to_be_enabled()
   expect(page.locator('[data-message-number] [data-native-command="voice-last"]')).to_have_count(0)
   opt=shortcut();opt.click();expect(page.get_by_label('静音合成测试片段（非语音合成）')).to_be_visible()
   v=[x['body'] for x in wire if x['route']=='voice-message-text'][-1];assert v['line']==43 and v['roleId']=='actor-a.png'
   btn('停止语音').click();mark('solo shortcut exact latest eligible voice; old page explicit off-page target, never relabels old row')
   btn('返回历史列表').click();page.locator('[data-history-id="跨页语音.jsonl"]').click()
   fallback=page.locator('.cw-native-latest-voice [data-native-command="voice-last"]');expect(fallback).to_be_enabled();expect(page.get_by_text('最近角色回复（第 33 条，不在当前页）')).to_be_visible()
   expect(page.locator('[data-message-number="33"]')).to_have_count(0);expect(btn('合成试听第 104 条')).to_be_enabled()
   opt=shortcut();opt.click();expect(page.get_by_label('静音合成测试片段（非语音合成）')).to_be_visible()
   v=[x['body'] for x in wire if x['route']=='voice-message-text'][-1];assert v['line']==33 and v['roleId']=='actor-a.png' and v['historyId']=='跨页语音.jsonl'
   assert [x['body'] for x in wire if x['route']=='tools-run'][-1]['recipe']['text']=='跨页单角合法合成回复'
   btn('停止语音').click();btn('更早消息').click();expect(fallback).to_be_enabled();expect(page.locator('[data-message-number] [data-native-command="voice-last"]')).to_have_count(0)
   # Real narrow mobile display; off-page control remains within viewport.
   page.set_viewport_size({'width':390,'height':660});expect(fallback).to_be_enabled();assert page.evaluate('document.documentElement.scrollWidth <= innerWidth');page.set_viewport_size({'width':1120,'height':820})
   mark('70+ trailing non-assistant/media rows: single-chat shortcut resolves original line 33 across multiple pages, not current media row')
   btn('最近与群聊').click();page.locator('[data-native-group="group-fixture"]').click();page.locator('[data-group-history="group-voice-long"]').click()
   expect(fallback).to_be_enabled();expect(page.locator('[data-message-number="33"]')).to_have_count(0);opt=shortcut();opt.click();expect(page.get_by_label('静音合成测试片段（非语音合成）')).to_be_visible()
   v=[x['body'] for x in wire if x['route']=='voice-message-text'][-1];assert v['line']==33 and v['groupId']=='group-fixture' and v['historyId']=='group-voice-long.jsonl' and 'roleId' not in v
   assert [x['body'] for x in wire if x['route']=='tools-run'][-1]['recipe']['text']=='跨页群角色合法合成回复'
   btn('停止语音').click();btn('更早的群消息').click();expect(fallback).to_be_enabled();assert not [x for x in wire if x['route']=='voice-latest' and 'line' in x['body']]
   mark('70+ trailing rows: verified group scope and revision shortcut remains line 33 across pages, metadata request does not nominate line')
   # Model manager uses actual native maintenance/voice host routes and canonical synthetic ledger.
   btn('任务与运行').click();page.get_by_role('tab',name='模型与模块').click()
   card=page.locator('.cw-mm-card.cw-mm-voice');expect(card).to_be_visible()
   expect(card.get_by_text('暂无已保存的参考音色',exact=False)).to_be_visible(timeout=20000)
   stats=cmd('snapshot');assert stats['noAbsoluteFixturePath'] and stats['noFullSyntheticSecret'] and stats['engineCalls']==0 and stats['modelCalls']>=1
   # Independent synthetic data, never user's reference clip. True standard 3s PCM.
   wav=OUT/'synthetic-three-second.wav'
   with wave.open(str(wav),'wb') as f:f.setnchannels(1);f.setsampwidth(2);f.setframerate(8000);f.writeframes(bytes(8000*2*3))
   def add(name):
    card.get_by_text('+ 新增参考音色',exact=True).click()
    card.get_by_label('音色名称').fill(name);card.get_by_label('WAV 音频（3–10 秒）').set_input_files(str(wav));card.get_by_label('音频原文').fill('纯合成静音文件，不是个人录音')
    with page.expect_response(lambda r:r.url.endswith('/native-api/voice-profile-add')) as saved:card.get_by_role('button',name='保存并启用').click()
    assert saved.value.status==200
    item=card.locator('.cw-mm-voice-item').filter(has_text=name);expect(item).to_be_visible();expect(item.get_by_text('待引擎确认',exact=True)).to_be_visible();return item
   first=add('独立合成音色A');second=add('独立合成音色B')
   stats=cmd('snapshot');assert stats['profiles']==2 and stats['desiredId'] and not stats['appliedId'] and stats['engineCalls']==0
   first=card.locator('.cw-mm-voice-item').filter(has_text='独立合成音色A');first.get_by_role('button',name='试听').click()
   audible=first.locator('audio');expect(audible).to_be_visible();expect(audible).to_have_js_property('duration',3)
   assert cmd('wrong-id')['errors']==[404,404,404]
   # The current offline selection is desired, not applied. Switching explicitly must not lie.
   first.get_by_role('button',name='启用此音色').click();expect(first.get_by_text('待引擎确认',exact=True)).to_be_visible()
   second=card.locator('.cw-mm-voice-item').filter(has_text='独立合成音色B');second.get_by_role('button',name='删除').click()
   page.get_by_role('button',name='确认删除',exact=True).click();expect(second).to_have_count(0);expect(first).to_be_visible()
   final=cmd('snapshot');assert final['profiles']==1 and final['engineCalls']==0 and final['originalHistoryUnchanged'] and not final['appliedId']
   card.screenshot(path=str(OUT/'01-synthetic-voice-panel.png'))
   mark('actual model manager canonical add/desired pending/preview/activate/delete, wrong IDs rejected, no raw path/full secret or engine')
   # Use actual local recognizer adapter in-browser with strictly synthetic tracks.
   mic=page.evaluate("""async()=>{const {createSpeechRecognizer}=await import('/native/speech-input.js');let pending=[],starts=0,stops=0,fetches=0,results=0;Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:()=>new Promise(y=>pending.push(y))});const streams=()=>{let listeners={};const track={stop:()=>stops++,addEventListener:(n,f)=>listeners[n]=f};return {getTracks:()=>[track],getAudioTracks:()=>[track],listeners}};const orig=window.MediaRecorder;window.MediaRecorder=class{constructor(){this.state='inactive'}start(){starts++;this.state='recording'}stop(){this.state='inactive';this.onstop?.()}};const realFetch=window.fetch;window.fetch=async()=>{fetches++;throw Error('independent fake mic never networks')};let a=createSpeechRecognizer({customEndpoint:'http://127.0.0.1:1/transcribe'}),b=createSpeechRecognizer({customEndpoint:'http://127.0.0.1:1/transcribe'});const x=a.start({onFinal:()=>results++});a.stop({discard:true});const y=b.start({onFinal:()=>results++});b.stop({discard:false});pending[1](streams());pending[0](streams());await Promise.all([x,y]);let c=createSpeechRecognizer({customEndpoint:'http://127.0.0.1:1/transcribe'});let z=c.start({onFinal:()=>results++});const st=streams();pending[2](st);await z;c.stop({discard:true});st.listeners.ended?.();window.MediaRecorder=orig;window.fetch=realFetch;return {starts,stops,fetches,results};}""")
   assert mic['starts']==1 and mic['stops']>=3 and mic['fetches']==0 and mic['results']==0,mic
   mark('actual Edge local recognizer reversed late permission order, cancellation, ended tracks; no real mic/network or stale transcript')
   assert not errors and not outside,(errors,outside);assert page.evaluate('window.__forbiddenCapture')==0
   ctx.close();browser.close()
   (OUT/'independent-results.json').write_text(json.dumps({'cases':cases,'scope':'actual native HTTP canonical synthetic voice/maintenance; no ordinary Shell','engineCalls':0,'realCaptureCalls':0,'externalRequests':0,'syntheticHostAggregateMetricsPresent':final['hostHardwareMetricsPresent']},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if proc.poll() is None:
  try:proc.stdin.write('stop\n');proc.stdin.flush();proc.wait(timeout=12)
  except Exception:proc.terminate();proc.wait(timeout=10)
