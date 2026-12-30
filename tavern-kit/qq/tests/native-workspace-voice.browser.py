"""Real isolated Edge: adjacent history voice fixture, disabled real STT and explicit mock-recognizer UI lifecycle. No actual microphone or engine."""
import json, os, subprocess, sys
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
node=Path(os.environ['LOCALAPPDATA'])/'Frost Courtyard BuildInputs'/'toolchains'/'node-v24.20.0-win-x64'/'node.exe'
child=subprocess.Popen([str(node),str(HERE/'native-workspace-fixture.mjs'),'--write'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8')
cases=[]
def cmd(x):child.stdin.write(x+'\n');child.stdin.flush();return json.loads(child.stdout.readline())
def yes(label):cases.append(label);print('PASS',label,flush=True)
try:
 info=json.loads(child.stdout.readline());origins={info['origin']};outside=[];errors=[];wire=[]
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
  ctx=browser.new_context(viewport={'width':1120,'height':820})
  ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith('blob:') or any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  ctx.add_init_script("""window.__forbiddenMicCalls=0;const reject=()=>{window.__forbiddenMicCalls++;throw new Error('real capture forbidden');};if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:reject});window.SpeechRecognition=window.webkitSpeechRecognition=class{constructor(){reject();}};""")
  page=ctx.new_page();page.set_default_timeout(12000);page.on('pageerror',lambda e:errors.append(str(e)))
  def record(req):
   if req.url.startswith(info['origin']+'/native-api/') and req.method=='POST':
    name=req.url.rsplit('/',1)[-1]
    if name in ('voice-message-text','tools-run','tools-cancel'):wire.append({'route':name,'body':req.post_data_json})
  page.on('request',record)
  button=lambda s:page.get_by_role('button',name=s,exact=True)
  page.goto(info['origin']+'/native/#launch='+info['ticket']);button('最近与群聊').click();button('actor-b · 原历史').click()
  expect(page.get_by_text('B 原位消息 4',exact=True)).to_be_visible()
  hold=page.get_by_role('button',name='按住说话',exact=True);continuous=page.get_by_text('连续语音对话',exact=True)
  expect(hold).to_be_disabled();expect(continuous).to_be_visible();expect(page.get_by_label('连续语音对话')).to_be_disabled();assert page.evaluate('window.__forbiddenMicCalls')==0
  play=button('合成试听第 4 条');expect(play).to_be_enabled();play.click()
  audio=page.get_by_label('静音合成测试片段（非语音合成）');expect(audio).to_be_visible();expect(audio).to_have_js_property('duration',.125)
  selected=next(x['body'] for x in wire if x['route']=='voice-message-text');assert selected['roleId']=='actor-b.png' and selected['line']==4 and selected['historyId']=='原历史.jsonl'
  run=next(x['body'] for x in wire if x['route']=='tools-run');assert run['mode']=='fixture' and run['kind']=='voice' and run['recipe']['text']=='B 原位消息 4'
  page.screenshot(path=str(OUT/'01-adjacent-voice.png'));button('停止语音').click();expect(audio).to_have_count(0)
  play=button('合成试听第 3 条');expect(play).to_be_enabled();play.click();expect(button('停止语音')).to_be_visible();button('停止语音').click();expect(play).to_be_enabled()
  expect(page.get_by_label('静音合成测试片段（非语音合成）')).to_have_count(0)
  assert page.evaluate('window.__forbiddenMicCalls')==0
  yes('real adjacent same-role voice fixture selects exact original row, labels non-inference and stops; real STT disabled without capture')
  page.get_by_role('button',name='最近与群聊').click();page.locator('[data-native-group="group-fixture"]').click();page.locator('[data-group-history="group-fixture"]').click()
  play=button('合成试听第 1 条');expect(play).to_be_enabled();play.click();audio=page.get_by_label('静音合成测试片段（非语音合成）');expect(audio).to_be_visible()
  selected=[x['body'] for x in wire if x['route']=='voice-message-text'][-1];assert selected['groupId']=='group-fixture' and selected['line']==1 and 'roleId' not in selected
  run=[x['body'] for x in wire if x['route']=='tools-run'][-1];assert run['recipe']['text']=='群原文件，禁止写'
  page.screenshot(path=str(OUT/'02-group-voice.png'));button('停止语音').click();expect(audio).to_have_count(0)
  yes('real group history same selected group and line, no cross-role text or real synthesis')
  # Explicit test-only injection of recognizer and media receipt. No actual STT/network/mic use.
  page.evaluate("""async()=>{
   const {createNativeVoiceUI}=await import('/native/voice-panel.js');const root=document.createElement('section');root.id='voice-qa-isolated';const box=document.createElement('div'),area=document.createElement('textarea');area.maxLength=100000;area.value='初始草稿';area.setAttribute('aria-label','QA语音草稿');root.append(area,box);document.body.prepend(root);
   const q=window.__voiceQA={starts:0,stops:[],callbacks:[],inputEvents:0,apiCalls:[]};area.addEventListener('input',()=>q.inputEvents++);
   const wav=new Uint8Array(44+16000*2*5),dv=new DataView(wav.buffer),tag=(n,str)=>{for(let i=0;i<str.length;i++)wav[n+i]=str.charCodeAt(i);};tag(0,'RIFF');dv.setUint32(4,wav.length-8,true);tag(8,'WAVE');tag(12,'fmt ');dv.setUint32(16,16,true);dv.setUint16(20,1,true);dv.setUint16(22,1,true);dv.setUint32(24,16000,true);dv.setUint32(28,32000,true);dv.setUint16(32,2,true);dv.setUint16(34,16,true);tag(36,'data');dv.setUint32(40,wav.length-44,true);
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',wav)),x=>x.toString(16).padStart(2,'0')).join('');let encoded='';for(let i=0;i<wav.length;i+=8000)encoded+=String.fromCharCode(...wav.subarray(i,i+8000));encoded=btoa(encoded);
   const state={synthetic:true,resources:{capabilities:{voice:false}},drafts:{voice:{recipe:{mode:'preview',speed:1}}},recent:[]};let requestId;
   const api=async(n,b)=>{q.apiCalls.push(n);if(n==='tools-state')return state;if(n==='voice-message-text')return {line:1,revision:'v',text:'本地合成测试正文',originalLength:8,truncated:false};if(n==='tools-run'){requestId=b.requestId;return {id:requestId,kind:'voice',mode:'fixture',status:'done'};}if(n==='tools-result')return {task:{id:requestId,kind:'voice',mode:'fixture'},result:{inference:false,media:{type:'audio/wav',bytes:wav.length,sha256:digest,base64:encoded}}};if(n==='tools-cancel')return {cancelled:true};throw Error(n);};
   const ui=createNativeVoiceUI({api,say:()=>{},isSynthetic:()=>true,isSttAvailable:()=>true,recognizerFactory:()=>({available:true,start(cb){q.starts++;q.callbacks.push(cb);},stop(o){q.stops.push(o.discard);}})});
   const row=ui.messageControl({number:1,mes:'本地合成测试正文',voiceEligible:true,voiceAssistant:true},{scope:{roleId:'synthetic.png',historyId:'fixture.jsonl',revision:'v'},alive:()=>root.isConnected});root.prepend(row);ui.mountSpeechInput(box,{area,alive:()=>root.isConnected});q.root=root;q.area=area;q.ui=ui;
  }""")
  qa=page.locator('#voice-qa-isolated');field=qa.get_by_label('QA语音草稿');mic=qa.get_by_role('button',name='按住说话',exact=True);expect(mic).to_be_enabled()
  # Hold via actual pointer events in headless Edge. Then fake callback represents
  # an admitted local recognizer response; no microphone/backend is invoked.
  mic.scroll_into_view_if_needed();bb=mic.bounding_box();page.mouse.move(bb['x']+bb['width']/2,bb['y']+bb['height']/2);page.mouse.down();expect(qa.get_by_role('button',name='正在聆听…')).to_be_visible();page.mouse.up()
  page.evaluate("()=>{const c=window.__voiceQA.callbacks[0];c.onInterim('候选');c.onFinal('合成转写一');c.onEnd();}")
  expect(field).to_have_value('初始草稿 合成转写一');assert page.evaluate('window.__voiceQA.inputEvents')==1
  mic=qa.get_by_role('button',name='按住说话',exact=True);mic.press('Space');assert page.evaluate('window.__voiceQA.starts')==2
  qa.get_by_role('button',name='取消语音输入',exact=True).click()
  page.evaluate("()=>{const c=window.__voiceQA.callbacks[1];c.onFinal('不应写入');c.onEnd();}")
  expect(field).to_have_value('初始草稿 合成转写一');assert page.evaluate('window.__voiceQA.stops.at(-1)') is True
  yes('injected recognizer hold/release puts editable result in composer only; explicit cancel discards late result')
  cont=qa.get_by_label('连续语音对话');cont.check();assert page.evaluate('window.__voiceQA.starts')==3
  page.evaluate("()=>{const c=window.__voiceQA.callbacks[2];c.onFinal('合成连续');c.onEnd();}")
  expect(field).to_have_value('初始草稿 合成转写一 合成连续')
  expect(qa.get_by_role('button',name='正在聆听…')).to_be_visible(timeout=4000);assert page.evaluate('window.__voiceQA.starts')==4
  page.evaluate("()=>window.dispatchEvent(new Event('blur'))")
  page.evaluate("()=>{const c=window.__voiceQA.callbacks[3];c.onFinal('失焦后不应写入');c.onEnd();}")
  expect(cont).not_to_be_checked();expect(field).to_have_value('初始草稿 合成转写一 合成连续')
  qa.get_by_role('button',name='合成试听第 1 条',exact=True).click()
  playback=qa.get_by_label('静音合成测试片段（非语音合成）');expect(playback).to_be_visible();expect(playback).to_have_js_property('duration',5)
  playback.evaluate('(a)=>a.play()');expect(playback).to_have_js_property('paused',False)
  qa.get_by_role('button',name='按住说话',exact=True).press('Space');expect(playback).to_have_count(0);assert page.evaluate('window.__voiceQA.starts')==5
  qa.get_by_role('button',name='取消语音输入',exact=True).click();page.screenshot(path=str(OUT/'03-speech-injected-controls.png'))
  page.evaluate("()=>{window.__voiceQA.root.remove();window.__voiceQA.ui.dispose();}");assert page.evaluate('window.__forbiddenMicCalls')==0
  yes('explicit continuous restart, blur discard, real silent playback barge-in and view disposal using mock recognizer only')
  after=cmd('snapshot');assert after['providerCalls']==0 and after['hashes']==info['hashes'];assert not errors and not outside,(errors,outside)
  ctx.close();browser.close()
 (OUT/'results.json').write_text(json.dumps({'scope':'real headless Edge/native isolated CLI; explicit test-only injected recognizer, no real capture','cases':cases,'screenshots':3,'externalRequests':0,'providerCalls':0,'realMicCalls':0,'sourceDataHashesUnchanged':True},ensure_ascii=False,indent=2),encoding='utf-8')
finally:
 if child.poll() is None:
  try:child.stdin.write('stop\n');child.stdin.flush();child.wait(timeout=10)
  except Exception:child.terminate();child.wait(timeout=10)
