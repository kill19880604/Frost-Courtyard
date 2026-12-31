// A Windows driver telemetry capability, not a general process or GPU workload launcher.
import fs from 'node:fs';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
const win='C:\\Windows',sys=path.win32.join(win,'System32'),psHome=path.win32.join(sys,'WindowsPowerShell','v1.0');
const ps=path.win32.join(psHome,'powershell.exe');
export const NVIDIA_SYSTEM_EXE=path.win32.join(sys,'nvidia-smi.exe');
const programFiles='C:\\Program Files';
// NVML resolves the installed driver using the fixed OS Program Files directory. It
// fails without this variable; never inherit an environment-specified path.
const fixedEnv=Object.freeze({SystemRoot:win,WINDIR:win,ProgramFiles:programFiles,PATH:sys+';'+win,PSModulePath:path.win32.join(psHome,'Modules')});
const queryFormat='--format=csv,noheader,nounits';
const queries=Object.freeze({hardware:Object.freeze(['--query-gpu=name,memory.total,memory.used',queryFormat]),free:Object.freeze(['--query-gpu=name,memory.free,memory.total',queryFormat])});
export function gpuQueryArguments(kind){
  if(!Object.hasOwn(queries,kind))throw Error('Only hardware and free-VRAM GPU queries are supported.');
  return queries[kind];
}
const publisher='CN=Microsoft Windows Hardware Compatibility Publisher, O=Microsoft Corporation';
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/i.test(v);
const version=v=>typeof v==='string'&&/^[0-9]+(?:\.[0-9]+){1,3}$/.test(v);
const fail=message=>Object.assign(Error(message),{code:'ENGINE_UNVERIFIED',statusCode:503});
const fileName='nvidia-smi.exe';
export function validGpuSystemTool(r){
  const fields=['state','kind','knownFolder','name','version','bytes','sha256','signerThumbprint','reviewSha256'];
  return !!r&&typeof r==='object'&&!Array.isArray(r)&&Object.keys(r).every(k=>fields.includes(k))&&r.state==='enabled'
    &&r.kind==='windows-nvidia-smi-v1'&&r.knownFolder==='System'&&r.name===fileName&&version(r.version)
    &&Number.isSafeInteger(r.bytes)&&r.bytes>0&&r.bytes<32*1024**2&&hex(r.sha256,64)&&hex(r.signerThumbprint,40)&&hex(r.reviewSha256,64);
}
export function checkGpuReceipt(row,approval){
  if(row?.status!=='Valid'||!['Catalog','Authenticode'].includes(row.type)
    ||!(row.subject===publisher||String(row.subject).startsWith(publisher+','))
    ||row.company!=='NVIDIA Corporation'||!/^NVIDIA-SMI(?: |$)/.test(row.product??'')||!version(row.version)
    ||!Number.isSafeInteger(row.bytes)||row.bytes<1||!hex(row.sha256,64)||!hex(row.thumbprint,40))
    throw fail('无法验证系统 NVIDIA 设备探测程序。');
  if(approval!==undefined&&(!validGpuSystemTool(approval)||approval.sha256.toLowerCase()!==row.sha256.toLowerCase()
    ||approval.signerThumbprint.toLowerCase()!==row.thumbprint.toLowerCase()||approval.bytes!==row.bytes||approval.version!==row.version))
    throw fail('驱动设备探测程序与当前独立审查的收据不一致，请核验驱动更新。');
}
function physical(p){
  const st=fs.lstatSync(p);
  if(st.isSymbolicLink()||path.win32.relative(p,fs.realpathSync.native(p))!=='')throw fail('系统设备探测路径不是预期的实际文件。');
}
// Fixed built-in Windows verifier. The open read-only file handle disallows replacement or writes
// between the returned receipt and completion of the exact read-only driver query.
const script=[
  "$ErrorActionPreference='Stop';",
  "if([Environment]::SystemDirectory -ine 'C:\\Windows\\System32'){throw 'Unexpected system directory'};",
  "$p=[IO.Path]::Combine([Environment]::SystemDirectory,'nvidia-smi.exe');",
  "$f=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);",
  "try{$s=Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $p;",
  "$sha=[Security.Cryptography.SHA256]::Create();try{$hash=[BitConverter]::ToString($sha.ComputeHash($f)).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()};",
  "$v=[Diagnostics.FileVersionInfo]::GetVersionInfo($p);$i=[ordered]@{status=[string]$s.Status;type=[string]$s.SignatureType;subject=$s.SignerCertificate.Subject;thumbprint=$s.SignerCertificate.Thumbprint;sha256=$hash;bytes=$f.Length;version=$v.FileVersion;company=$v.CompanyName;product=$v.ProductName};",
  "[Console]::Out.WriteLine((Microsoft.PowerShell.Utility\\ConvertTo-Json -InputObject $i -Compress));[Console]::Out.Flush();[void][Console]::In.ReadLine()}finally{$f.Dispose()}"
].join('');
const run=promisify(execFile);
export async function querySystemGpu(kind,{approval,signal,timeoutMs=2000}={}){
  const args=gpuQueryArguments(kind);
  signal?.throwIfAborted?.();
  if(process.platform!=='win32')throw Object.assign(Error('Windows NVIDIA device probe unavailable.'),{code:'ENOENT'});
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10_000)throw Error('Invalid GPU query timeout.');
  if(approval!==undefined&&!validGpuSystemTool(approval))throw fail('设备探测的独立收据格式无效。');
  for(const p of [win,sys,programFiles,psHome,ps,NVIDIA_SYSTEM_EXE])physical(p);
  const guard=spawn(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{cwd:sys,env:fixedEnv,windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']});
  guard.stdin.on('error',()=>{});
  const close=()=>{if(!guard.stdin.destroyed)guard.stdin.end('\n');};
  try{
    const row=await new Promise((resolve,reject)=>{
      let buf='',done=false;
      const finish=(error,value)=>{
        if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
        guard.stdout.off('data',onData);error?reject(error):resolve(value);
      };
      function abort(){guard.kill();finish(signal.reason||Object.assign(Error('GPU query aborted'),{name:'AbortError'}));}
      const timer=setTimeout(()=>{guard.kill();finish(fail('系统 NVIDIA 签名检查超时。'));},15_000);
      function onData(chunk){
        buf+=chunk.toString('utf8');
        if(buf.length>3000){guard.kill();finish(fail('异常的系统 NVIDIA 签名检查结果。'));return;}
        if(buf.includes('\n'))finish(null,buf.trim());
      }
      guard.once('error',()=>finish(fail('系统 NVIDIA 签名检查器未启动。')));
      guard.once('exit',()=>finish(fail('系统 NVIDIA 签名检查器提前退出。')));
      guard.stdout.on('data',onData);
      signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    });
    let info;try{info=JSON.parse(row);}catch{throw fail('系统 NVIDIA 签名信息格式无效。');}
    checkGpuReceipt(info,approval);
    signal?.throwIfAborted?.();
    if(guard.exitCode!==null||guard.signalCode!==null)throw fail('系统 NVIDIA 文件验证锁已释放。');
    const {stdout}=await run(NVIDIA_SYSTEM_EXE,[...args],{cwd:sys,env:fixedEnv,windowsHide:true,shell:false,timeout:timeoutMs,signal,encoding:'utf8',maxBuffer:32*1024});
    if(guard.exitCode!==null||guard.signalCode!==null)throw fail('设备探测完成前系统文件验证锁已释放。');
    return stdout;
  }finally{close();}
}
