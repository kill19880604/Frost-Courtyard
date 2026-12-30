import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {createNativeStt,validateNativeSpeechWav} from '../../native-workspace/native-stt.mjs';
import {encodeSpeechWav} from '../../../extensions/courtyard-workspace/native-workspace/native-speech-input.js';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
const enc=b=>Buffer.from(b).toString('base64');
test('native microphone transport contracts: exact PCM only, no machine recognizer without the explicit managed switch',async()=>{
 const input=new Float32Array(48000).map((_,i)=>Math.sin(i/20)*.05),wav=encodeSpeechWav([input],48000),raw=validateNativeSpeechWav(enc(wav));
 assert.equal(raw.length,32044);assert.equal(raw.readUInt32LE(24),16000);assert.equal(raw.readUInt16LE(22),1);
 const bad=Buffer.from(wav);bad.writeUInt32LE(8000,24);assert.throws(()=>validateNativeSpeechWav(enc(bad)),{status:422});
 assert.throws(()=>validateNativeSpeechWav(enc(wav.subarray(0,-2))),{status:422});assert.throws(()=>validateNativeSpeechWav('invalid!'),{status:400});
 const stt=createNativeStt();assert.equal((await stt.status()).available,false);await assert.rejects(stt.recognize(enc(wav)),{status:503});
});
// The test material is newly generated with the installed Microsoft system TTS
// directly in memory, never the user's recordings, and never played. Clean CI
// images without the optional Chinese language component explicitly skip this test.
function syntheticSpeech(){
 const power=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=String.raw`
$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$zh=[Globalization.CultureInfo]::GetCultureInfo('zh-CN')
$tts=[System.Speech.Synthesis.SpeechSynthesizer]::new()
$voice=@($tts.GetInstalledVoices()|Where-Object {$_.Enabled -and $_.VoiceInfo.Culture.Name -ceq 'zh-CN'})
if(!$voice.Count){$tts.Dispose();exit 3}
$tts.SelectVoice($voice[0].VoiceInfo.Name)
$format=[System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
$mem=[IO.MemoryStream]::new()
$tts.SetOutputToAudioStream($mem,$format);$tts.Speak('你好，今天天气很好。');$tts.Speak('今天我们一起学习。');$tts.SetOutputToNull()
$raw=$mem.ToArray();$tts.Dispose();$mem.Dispose();[Console]::Write([Convert]::ToBase64String($raw))
`;
 const r=spawnSync(power,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,encoding:'utf8',timeout:20000,maxBuffer:2*1024*1024});
 if(r.status===3)return null;assert.equal(r.status,0,'Synthetic system TTS failed');
 const b=Buffer.from(r.stdout.trim(),'base64');let raw;
 if(b.toString('ascii',0,4)==='RIFF'){assert.equal(b.readUInt32LE(24),16000);const data=b.indexOf(Buffer.from('data'),12);assert.ok(data>0);raw=b.subarray(data+8,data+8+b.readUInt32LE(data+4));}else raw=b;
 assert.ok(raw.length>32000&&raw.length%2===0);const floats=new Float32Array(raw.length/2);for(let i=0;i<floats.length;i++)floats[i]=raw.readInt16LE(i*2)/32768;
 return enc(encodeSpeechWav([floats],16000));
}
test('actual signed Windows zh-CN synthetic speech -> authenticated native PCM recognition, privacy and cancellation', {timeout:90000},async t=>{
 if(process.platform!=='win32'){t.skip('Windows desktop Chinese SAPI absent on this platform');return;}
 const local=createNativeStt({enabled:true}),state=await local.status();if(!state.available){t.skip('Optional signed Windows Chinese desktop recognizer absent on this runner');return;}
 const audio=syntheticSpeech();if(!audio){t.skip('Optional Windows Chinese TTS synthetic fixture voice is not installed');return;}
 t.after(()=>local.close());const immediate=new AbortController();immediate.abort();await assert.rejects(local.recognize(audio,immediate.signal),{status:409});
 const one=local.recognize(audio);await assert.rejects(local.recognize(audio),{status:409});local.close();await assert.rejects(one,{status:409});
 const f=createFixture({write:true,stt:true}),before=f.snapshot(),s=await startFixture(f);t.after(async()=>{await s.stop();f.cleanup();});
 const headers={Origin:s.origin,'Content-Type':'application/json'},raw=(route,b={})=>fetch(s.origin+'/native-api/'+route,{method:'POST',headers,body:JSON.stringify({version:1,account:'default-user',...b})});
 assert.equal((await raw('voice-input-transcribe',{audio})).status,401);
 const first=await raw('session',{ticket:s.ticket});headers.Cookie=first.headers.get('set-cookie').split(';')[0];headers['X-Frost-Native-Session']=(await first.json()).proof;
 const get=async(name,b)=>{const r=await raw(name,b),v=await r.json();assert.equal(r.status,200,name);return v.data;};await get('bootstrap');assert.equal((await get('voice-input-status')).available,true);
 const receipt=await get('voice-input-transcribe',{audio});assert.equal(receipt.local,true);assert.equal(receipt.engine,'windows-desktop-sapi-zh-CN');assert.match(receipt.text,/今天天气很好/);assert.match(receipt.text,/今天我们一起学习/);assert.ok(receipt.segments>=2);
 assert.equal((await raw('voice-input-transcribe',{audio,path:'ignored'})).status,400);assert.deepEqual(f.snapshot(),before);assert.equal(s.providerRequests.length,0);
});
