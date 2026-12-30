// Offline Windows desktop SAPI recognizer. Only a fixed Microsoft system
// component receives a bounded, explicitly captured PCM buffer via stdin.
// No script/engine path from the renderer, executable download, files, mic or network access here.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-stt'});};
const MAX_WAV=44+16000*2*30,MAX_OUT=64*1024;
const trust=String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$exe=[Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
$sig=Get-AuthenticodeSignature -LiteralPath $exe
if($sig.Status.ToString() -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Microsoft'){throw 'system host provenance'}
Add-Type -AssemblyName System.Speech
$asm=[System.Speech.Recognition.SpeechRecognitionEngine].Assembly
$stamp=Get-AuthenticodeSignature -LiteralPath $asm.Location
$publicToken=[BitConverter]::ToString($asm.GetName().GetPublicKeyToken()).Replace('-','').ToLowerInvariant()
if(!($asm.GlobalAssemblyCache) -or $publicToken -ne '31bf3856ad364e35' -or !$asm.Location.StartsWith($env:windir+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or $stamp.Status.ToString() -ne 'Valid' -or $stamp.SignerCertificate.Subject -notmatch 'Microsoft'){throw 'system recognizer provenance'}
$list=@([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()|Where-Object {$_.Culture.Name -ceq 'zh-CN' -and $_.Name -ceq 'MS-2052-80-DESK'})
if($list.Count -ne 1){throw 'Chinese recognizer unavailable'}
`;
const probe=trust+String.raw`
[pscustomobject]@{available=$true;engine='windows-desktop-sapi-zh-CN';local=$true}|ConvertTo-Json -Compress
`;
const transcribe=trust+String.raw`
$line=[Console]::ReadLine()
if([string]::IsNullOrEmpty($line) -or $line.Length -gt 1280060){throw 'invalid PCM buffer'}
$raw=[Convert]::FromBase64String($line)
if($raw.Length -gt 960044 -or $raw.Length -lt 46){throw 'invalid PCM length'}
$wav=[IO.MemoryStream]::new($raw,$false)
$rec=[System.Speech.Recognition.SpeechRecognitionEngine]::new($list[0])
$one='frost-result';$done='frost-done';$parts=@();$completed=$false
try{
 $rec.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
 $rec.SetInputToWaveStream($wav)
 $null=Register-ObjectEvent -InputObject $rec -EventName SpeechRecognized -SourceIdentifier $one
 $null=Register-ObjectEvent -InputObject $rec -EventName RecognizeCompleted -SourceIdentifier $done
 $rec.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
 while(!$completed){
  $event=Wait-Event -Timeout 16
  if(!$event){throw 'recognition timeout'}
  if($event.SourceIdentifier -eq $one){
    $r=$event.SourceEventArgs.Result
    if($r.Text -and $parts.Count -lt 32){$parts+=[pscustomobject]@{text=$r.Text;confidence=$r.Confidence}}
  }elseif($event.SourceIdentifier -eq $done){$completed=$true;if($event.SourceEventArgs.Error){throw 'recognition error'}}
  Remove-Event -EventIdentifier $event.EventIdentifier
 }
 [pscustomobject]@{engine='windows-desktop-sapi-zh-CN';segments=@($parts)}|ConvertTo-Json -Compress -Depth 4
} finally {
 Unregister-Event -SourceIdentifier $one -ErrorAction SilentlyContinue
 Unregister-Event -SourceIdentifier $done -ErrorAction SilentlyContinue
 $rec.Dispose();$wav.Dispose()
}
`;
function systemHost(){
 if(process.platform!=='win32')return null;
 const root=path.resolve(process.env.SystemRoot||'');if(!/^[a-z]:\\Windows$/i.test(root))return null;
 const ps=path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
 try{const st=fs.lstatSync(ps);if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync.native(ps).toLowerCase()!==ps.toLowerCase())return null;}catch{return null;}
 return {ps,root};
}
function execute(host,code,input='',signal,ms=22000){
 return new Promise((resolve,reject)=>{
  if(signal?.aborted){reject(Object.assign(Error('已取消语音识别。'),{status:409}));return;}
  const windows=host.root,system=path.join(windows,'System32'),modules=path.join(system,'WindowsPowerShell','v1.0','Modules');
  const proc=spawn(host.ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',code],{cwd:system,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],env:{SystemRoot:windows,WINDIR:windows,SystemDrive:path.parse(windows).root.slice(0,-1),PATH:system+';'+windows,PSModulePath:modules}});
  let settled=false,bytes=0,chunks=[];
  const finish=(err,data)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);if(err){proc.kill();reject(err);}else resolve(data);};
  const abort=()=>finish(Object.assign(Error('已停止本次本机转写。'),{status:409})),timer=setTimeout(()=>finish(Object.assign(Error('本机中文转写超时；未发出或保存语音。'),{status:503})),ms);
  signal?.addEventListener('abort',abort,{once:true});
  proc.on('error',()=>finish(Object.assign(Error('无法启动已安装的本机语音识别。'),{status:503})));
  proc.stdout.on('data',b=>{bytes+=b.length;if(bytes>MAX_OUT)finish(Object.assign(Error('本机语音回执过大。'),{status:503}));else chunks.push(b);});
  proc.stderr.on('data',()=>{});proc.stdin.on('error',()=>{});
  proc.on('close',code=>{if(code!==0){finish(Object.assign(Error('本机中文语音识别组件未通过核验或不能处理本次输入。'),{status:503}));return;}try{const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));finish(null,data);}catch{finish(Object.assign(Error('本机语音回执格式不正确。'),{status:503}));}});
  proc.stdin.end(input+'\n','utf8');
 });
}
export function validateNativeSpeechWav(encoded){
 if(typeof encoded!=='string'||!encoded.length||encoded.length>Math.ceil(MAX_WAV/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))fail(400,'只接受本次捕获的单声道 PCM。');
 const b=Buffer.from(encoded,'base64');if(b.toString('base64')!==encoded||b.length<46||b.length>MAX_WAV||b.toString('ascii',0,4)!=='RIFF'||b.readUInt32LE(4)!==b.length-8||b.toString('ascii',8,16)!=='WAVEfmt '||b.readUInt32LE(16)!==16||b.readUInt16LE(20)!==1||b.readUInt16LE(22)!==1||b.readUInt32LE(24)!==16000||b.readUInt32LE(28)!==32000||b.readUInt16LE(32)!==2||b.readUInt16LE(34)!==16||b.toString('ascii',36,40)!=='data'||b.readUInt32LE(40)!==b.length-44||(b.length-44)%2)fail(422,'只处理完整的 16 kHz / 单声道 / 16 位本机 PCM。');
 return b;
}
export function createNativeStt({enabled=false}={}){
 const host=enabled?systemHost():null;let capability=null,active=null,checking=null;
 async function status(){
  if(!host)return {available:false,local:true,reason:'当前安装没有明确可用的 Windows 本机中文识别组件。'};
  if(capability)return capability;
  if(!checking)checking=execute(host,probe,'',undefined,12000).then(v=>v?.available===true&&v.local===true&&v.engine==='windows-desktop-sapi-zh-CN'?{available:true,local:true,engine:v.engine}:null,()=>null).finally(()=>{checking=null;});
  const value=await checking;if(value)capability=value;
  return value||{available:false,local:true,reason:'Microsoft 本机中文识别组件未经核验或未安装；没有切换到网络识别。'};
 }
 async function recognize(encoded,signal){
  validateNativeSpeechWav(encoded);if(!(await status()).available)fail(503,'本机中文语音识别未通过核验。');
  if(active)fail(409,'上一段语音正在识别，请先完成或取消。');
  const ctl=active=new AbortController(),combined=signal?AbortSignal.any([signal,ctl.signal]):ctl.signal;
  try{const r=await execute(host,transcribe,encoded,combined,26000);if(r?.engine!=='windows-desktop-sapi-zh-CN'||!Array.isArray(r.segments)||r.segments.length>32||r.segments.some(s=>typeof s.text!=='string'||s.text.length>1000||!Number.isFinite(s.confidence)||s.confidence<0||s.confidence>1))fail(503,'本机语音回执无效。');
   const text=r.segments.map(s=>s.text.trim()).filter(Boolean).join('').slice(0,4000);
   return {engine:r.engine,local:true,text,segments:r.segments.length};
  }finally{if(active===ctl)active=null;}
 }
 return {status,recognize,close(){active?.abort();}};
}
