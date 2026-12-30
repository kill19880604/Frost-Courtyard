"""Actual Edge fake-file capture -> signed Windows offline Chinese STT.

Only fixed neutral synthetic Microsoft system TTS PCM is generated at test
time, exclusively inside a fresh temporary output directory. Never enable
a real microphone or Web Speech. Headless DOM blur event is an injected
listener test; physical Windows/WebView2 foreground focus is a separate gate.
"""
import argparse,base64,difflib,hashlib,io,json,os,shutil,struct,subprocess,sys,tempfile,time,wave
from pathlib import Path
from playwright.sync_api import sync_playwright,expect

HERE=Path(__file__).resolve().parent
SOURCE=HERE.parents[2]
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('out',type=Path)
parser.add_argument('--node',default=shutil.which('node'))
args=parser.parse_args()
OUT=args.out.resolve();OUT.mkdir(parents=True,exist_ok=True)
for marker in ('receipt.json','progress.json','actual-red.json'):
    if (OUT/marker).exists():raise RuntimeError('use a fresh STT evidence directory')
def skip(reason):
    result={'result':'skipped','scope':'no actual microphone, no provider, no external fallback','reason':reason}
    (OUT/'receipt.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
    print(json.dumps(result,ensure_ascii=False),flush=True)
    raise SystemExit(0)
if sys.platform!='win32':skip('Microsoft Windows desktop recognizer is not installed on this platform')
if not args.node:raise RuntimeError('reviewed Node host required')
NODE=Path(args.node).resolve(strict=True)

SYSTEM_TTS=r"""
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$sig=Get-AuthenticodeSignature -LiteralPath ([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName)
if($sig.Status.ToString() -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Microsoft'){throw 'system host provenance'}
Add-Type -AssemblyName System.Speech
$asm=[System.Speech.Recognition.SpeechRecognitionEngine].Assembly
$stamp=Get-AuthenticodeSignature -LiteralPath $asm.Location
$token=[BitConverter]::ToString($asm.GetName().GetPublicKeyToken()).Replace('-','').ToLowerInvariant()
if(!$asm.GlobalAssemblyCache -or $token -ne '31bf3856ad364e35' -or !$asm.Location.StartsWith($env:windir+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or $stamp.Status.ToString() -ne 'Valid' -or $stamp.SignerCertificate.Subject -notmatch 'Microsoft'){throw 'system recognition provenance'}
$rec=@([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()|Where-Object {$_.Culture.Name -ceq 'zh-CN' -and $_.Name -ceq 'MS-2052-80-DESK'})
if($rec.Count -ne 1){[pscustomobject]@{available=$false;reason='no exact installed Microsoft zh-CN desktop recognizer'}|ConvertTo-Json -Compress;return}
$speech=[System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
 $voice=@($speech.GetInstalledVoices()|Where-Object {$_.Enabled -and $_.VoiceInfo.Culture.Name -ceq 'zh-CN'})
 if($voice.Count -lt 1){[pscustomobject]@{available=$false;reason='no installed local neutral zh-CN test-synthesis voice'}|ConvertTo-Json -Compress;return}
 $speech.SelectVoice($voice[0].VoiceInfo.Name)
 $format=[System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
 $pcm=[IO.MemoryStream]::new()
 try{$speech.SetOutputToAudioStream($pcm,$format);$speech.Speak('请把桌上的书整理好。');$speech.SetOutputToNull();[pscustomobject]@{available=$true;voice=$voice[0].VoiceInfo.Name;pcm=[Convert]::ToBase64String($pcm.ToArray())}|ConvertTo-Json -Compress}
 finally{$pcm.Dispose()}
} finally {$speech.Dispose()}
"""
def synthetic_pcm():
    win=Path(os.environ['SystemRoot']).resolve(strict=True)
    if win.name.lower()!='windows' or win.parent!=Path(win.anchor):raise RuntimeError('unexpected Windows system root')
    system=win/'System32';host=system/'WindowsPowerShell/v1.0/powershell.exe'
    if not host.is_file() or host.is_symlink() or host.resolve(strict=True)!=host:raise RuntimeError('unexpected Windows system PowerShell identity')
    environment={'SystemRoot':str(win),'WINDIR':str(win),'SystemDrive':win.drive,'PATH':str(system)+';'+str(win),'PSModulePath':str(host.parent/'Modules')}
    process=subprocess.run([str(host),'-NoLogo','-NoProfile','-NonInteractive','-Command',SYSTEM_TTS],cwd=system,env=environment,input='',text=True,encoding='utf-8',stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=30)
    if process.returncode:raise RuntimeError('fixed local system TTS preflight failed: '+process.stderr[:400])
    result=json.loads(process.stdout)
    if not result.get('available'):skip(result['reason'])
    raw=base64.b64decode(result['pcm'],validate=True)
    if not raw or len(raw)%2 or len(raw)>15*32000:raise RuntimeError('unexpected neutral system PCM')
    return raw,result['voice']
def wave_bytes(raw):
    buffer=io.BytesIO()
    with wave.open(buffer,'wb') as w:
        w.setnchannels(1);w.setsampwidth(2);w.setframerate(16000);w.writeframes(raw)
    return buffer.getvalue()
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
pcm,synthetic_voice=synthetic_pcm()
source_sha=hashlib.sha256(wave_bytes(pcm)).hexdigest()
scratch=tempfile.TemporaryDirectory(prefix='synthetic-fake-mic-',dir=OUT)
scratch_dir=Path(scratch.name).resolve(strict=True)
if scratch_dir.parent!=OUT:raise RuntimeError('unexpected synthetic test scratch')
FAKE=scratch_dir/'synthetic-neutral-padded.wav'
with FAKE.open('xb') as f:f.write(wave_bytes(pcm+b'\0'*(16000*2*2)))
proc=subprocess.Popen([str(NODE),str(SOURCE/'tavern-kit/qq/tests/native-workspace-fixture.mjs'),'--write','--stt'],cwd=str(SOURCE),stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8')
cases=[];outside=[];errors=[];requests=[];responses=[];capture=[]
def command(s):
    proc.stdin.write(s+'\n');proc.stdin.flush();return json.loads(proc.stdout.readline())
def mark(name,**data):
    cases.append({'name':name,**data});(OUT/'progress.json').write_text(json.dumps(cases,ensure_ascii=False,indent=2),encoding='utf8');print('PASS',name,flush=True)
def wait(fn,seconds=15):
    until=time.monotonic()+seconds
    while time.monotonic()<until:
        v=fn()
        if v:return v
        if "page" in globals():page.wait_for_timeout(80)
        else:time.sleep(.08)
    raise AssertionError('observable state did not settle')
def save(page,n):page.screenshot(path=str(OUT/(n+'.png')))
try:
    line=proc.stdout.readline();assert line,proc.stderr.read()[:600]
    info=json.loads(line);origin=info['origin'];initial=info['hashes']
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge',headless=True,args=['--mute-audio','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+str(FAKE)])
        ctx=browser.new_context(viewport={'width':1120,'height':820})
        ctx.grant_permissions(['microphone'],origin=origin)
        def route(r):
            if r.request.url.startswith(origin+'/') or r.request.url.startswith('blob:'):r.continue_()
            else:outside.append(r.request.url.split('?')[0]);r.abort()
        ctx.route('**/*',route)
        ctx.add_init_script("""window.__captureChecks={calls:0,webSpeech:0,tracks:[],blurs:0};window.addEventListener('blur',()=>window.__captureChecks.blurs++);
          const device=navigator.mediaDevices,real=device?.getUserMedia?.bind(device);
          if(real){Object.defineProperty(device,'getUserMedia',{configurable:true,value:async (...a)=>{window.__captureChecks.calls++;const stream=await real(...a);const tracks=stream.getTracks();if(tracks.some(t=>!/fake/i.test(t.label))){tracks.forEach(t=>t.stop());throw Error('unexpected non-fake capture label')}window.__captureChecks.tracks.push(...tracks);return stream}});}
          window.SpeechRecognition=window.webkitSpeechRecognition=class{constructor(){window.__captureChecks.webSpeech++;throw Error('cloud/browser recognition is not part of this QA')}}
        """)
        page=ctx.new_page();page.set_default_timeout(20000);page.on('pageerror',lambda e:errors.append(str(e)))
        def request(r):
            if not r.url.startswith(origin+'/native-api/') or r.method!='POST':return
            name=r.url.rsplit('/',1)[-1]
            if name in ('voice-input-status','voice-input-transcribe','turn-start','draft-put','group-draft-put'):
                item={'route':name}
                if name=='voice-input-transcribe':
                    body=r.post_data_json;data=base64.b64decode(body['audio'],validate=True)
                    item|={'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),'sampleRate':struct.unpack_from('<I',data,24)[0],'channels':struct.unpack_from('<H',data,22)[0],'bits':struct.unpack_from('<H',data,34)[0],'bodyKeys':sorted(body)}
                    assert data[:4]==b'RIFF' and data[8:16]==b'WAVEfmt ' and item['sampleRate']==16000 and item['channels']==1 and item['bits']==16
                requests.append(item)
        page.on('request',request)
        def response(r):
            if not r.url.endswith('/native-api/voice-input-transcribe'):return
            item={'route':'voice-input-transcribe','status':r.status}
            if r.status==200:item['data']=r.json()['data']
            responses.append(item)
        page.on('response',response)
        recognized=lambda:[x['data']['text'] for x in responses if x['status']==200 and 'data' in x]
        target='请把桌上的书整理好'
        score=lambda text:round(difflib.SequenceMatcher(None,target,text).ratio(),3)
        btn=lambda label:page.get_by_role('button',name=label,exact=True)
        state=lambda:page.evaluate("()=>{const x=window.__captureChecks;return {calls:x.calls,webSpeech:x.webSpeech,blurs:x.blurs,tracks:x.tracks.map(t=>({label:t.label,state:t.readyState}))}}")
        all_ended=lambda: all(t['state']=='ended' for t in state()['tracks'])
        live=lambda:any(t['state']=='live' for t in state()['tracks'])
        count=lambda:sum(x['route']=='voice-input-transcribe' for x in requests)
        page.goto(origin+'/native/#launch='+info['ticket']);expect(page.locator('#page-title')).to_have_text('工作区',timeout=24000)
        btn('角色资料').click();page.locator('[data-role-id="actor-a.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click()
        hold=btn('按住说话');cancel=btn('取消语音输入');continuous=page.locator('.cw-speech-continuous');area=page.get_by_role('textbox',name='本机合成消息');expect(hold).to_be_enabled();expect(area).to_be_editable()
        assert state()['calls']==0 and count()==0
        mark('local recognizer admitted on initialized account without auto-capture or browser STT',capture=state());save(page,'01-cold-no-capture')
        area.fill('原草稿');expect(page.get_by_text('草稿已保存到此角色的当前聊天。',exact=True)).to_be_visible()
        hold.hover();page.mouse.down();wait(live);page.wait_for_timeout(3400);page.mouse.up()
        wait(lambda:len(recognized())>=1,22)
        first=recognized()[0];assert first.strip()
        expect(area).to_have_value('原草稿 '+first,timeout=20000);assert all_ended();assert count()==1
        expect(page.get_by_text('草稿已保存到此角色的当前聊天。',exact=True)).to_be_visible()
        assert not any(x['route']=='turn-start' for x in requests)
        mark('genuine Edge fake-file mic PCM -> actual Windows local recognizer, appends only to prior draft, no send',capture=state(),requests=count(),draft=area.input_value(),recognized=first,lexicalScore=score(first));save(page,'02-hold-release-local-result')
        before=area.input_value();n=count()
        hold.focus();page.keyboard.down('Space');wait(live)
        cancel.click();page.keyboard.up('Space');wait(all_ended)
        page.wait_for_timeout(1200);assert count()==n and area.input_value()==before
        mark('explicit cancel while fake capture is live stops all tracks, sends no WAV, preserves draft',capture=state());save(page,'03-cancel')
        hold.focus();page.keyboard.down('Space');wait(live);page.wait_for_timeout(500);previous=state()['blurs']
        page.evaluate("window.dispatchEvent(new Event('blur'))")  # event injection: not physical OS focus
        wait(lambda:state()['blurs']>previous);wait(all_ended);page.keyboard.up('Space');page.wait_for_timeout(1200)
        assert count()==n and area.input_value()==before
        mark('DOM blur event injected in actual Edge stops track and sends no WAV (actual OS foreground focus not established)',capture=state());save(page,'04-blur-event-cancel')
        hold.focus();page.keyboard.down('Space');wait(live)
        nav=btn('角色资料');nav.focus();page.keyboard.press('Enter')
        expect(page.locator('[data-role-id="actor-a.png"]')).to_be_visible();wait(all_ended);page.keyboard.up('Space');page.wait_for_timeout(600);assert count()==n
        page.locator('[data-role-id="actor-a.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click()
        expect(hold).to_be_enabled();expect(area).to_have_value(before);assert all_ended() and count()==n
        mark('real ordinary native view departure disposes live capture, returns unchanged original draft',capture=state());save(page,'05-view-dispose')
        countBeforeContinuous=state()['calls'];continuous.check();wait(live);wait(lambda:count()>n,15)
        wait(lambda:len(recognized())>=2,22)
        secondText=recognized()[1];assert secondText.strip()
        expect(area).to_have_value(before+' '+secondText,timeout=20000)
        wait(lambda:state()['calls']>=countBeforeContinuous+2 and live());continuous.uncheck();wait(all_ended);page.wait_for_timeout(1100)
        assert count()==n+1 and not continuous.is_checked()
        mark('explicit continuous mode detects fake silence, appends recognized text and restarts locally; switch off stops next track',capture=state(),draft=area.input_value(),requests=count(),recognized=secondText,lexicalScore=score(secondText));save(page,'06-continuous-local')
        final=command('snapshot');assert final['providerCalls']==0 and final['hashes']==initial and final['withoutST'] and not outside and not errors
        assert state()['webSpeech']==0 and all_ended()
        result={'scope':'ordinary actual Edge headless with explicit fake-device and generated neutral synthetic PCM; actual initialized native server and signed local Windows recognizer; no physical microphone or outbound send','physicalForegroundBlurProven':False,'fakeAudio':{'sha256':sha(FAKE),'bytes':FAKE.stat().st_size,'sourceSha256':source_sha,'sourceVoice':synthetic_voice},'cases':cases,'requests':requests,'responses':responses,'capture':state(),'originalFilesUnchanged':final['hashes']==initial,'providerCalls':final['providerCalls'],'outside':outside,'errors':errors,'withoutST':final['withoutST']}
        (OUT/'receipt.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
        print(json.dumps({'result':'passed','cases':len(cases)},ensure_ascii=False),flush=True)
        ctx.close();browser.close()
except Exception as e:
    try:
        try:lastCapture=state()
        except Exception:lastCapture=None
        red={'error':str(e),'cases':cases,'requests':requests,'responses':responses,'outside':outside,'pageErrors':errors,'capture':lastCapture}
        (OUT/'actual-red.json').write_text(json.dumps(red,ensure_ascii=False,indent=2),encoding='utf8')
        try:save(page,'red-last')
        except Exception:pass
    except Exception:pass
    raise
finally:
    try:proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close();proc.wait(timeout=20)
    except Exception:
        proc.terminate();proc.wait(timeout=10)
    finally:scratch.cleanup()
