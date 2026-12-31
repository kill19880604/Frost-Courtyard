// The one Windows OS capability permitted here is inbox curl. Never consult PATH, a user home,
// a user module, an environment-supplied SystemRoot or a downloaded shell. This target uses
// the same fixed Windows system host as deployment/Programs-B/system-windows.mjs.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {validModelSystemTool as validCurlApproval} from '../config/model-system-tool.mjs';
import {FIXED_MODEL_ASSETS,FIXED_MODEL_CHUNK,permittedFixedModelURL} from './fixed-model-assets.mjs';
const win='C:\\Windows',sys=path.win32.join(win,'System32'),psHome=path.win32.join(sys,'WindowsPowerShell','v1.0');
const ps=path.win32.join(psHome,'powershell.exe'),curl=path.win32.join(sys,'curl.exe');
const fixed={SystemRoot:win,WINDIR:win,PATH:sys+';'+win+';'+psHome,PSModulePath:path.win32.join(psHome,'Modules')};
const physical=p=>{
  const s=fs.lstatSync(p);
  if(s.isSymbolicLink()||path.win32.relative(path.win32.resolve(p),fs.realpathSync.native(p))!=='')throw Error('系统程序不是预期的实际文件。');
};
const probe=[
  "$ErrorActionPreference='Stop';",
  "if([Environment]::SystemDirectory -ine 'C:\\Windows\\System32'){throw 'Unexpected system directory'};",
  "$p=[IO.Path]::Combine([Environment]::SystemDirectory,'curl.exe');",
  "$file=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);",
  "try{$sig=Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $p;",
  "$sha=[Security.Cryptography.SHA256]::Create();try{$hash=[BitConverter]::ToString($sha.ComputeHash($file)).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()};",
  "$info=[ordered]@{status=[string]$sig.Status;type=[string]$sig.SignatureType;subject=$sig.SignerCertificate.Subject;thumbprint=$sig.SignerCertificate.Thumbprint;sha256=$hash;bytes=$file.Length;version=[Diagnostics.FileVersionInfo]::GetVersionInfo($p).FileVersion};",
  "[Console]::Out.WriteLine((Microsoft.PowerShell.Utility\\ConvertTo-Json -InputObject $info -Compress));[Console]::Out.Flush();[void][Console]::In.ReadLine()}finally{$file.Dispose()}"
].join('');
export function checkCurlReceipt(s,approval){
  if(s?.status!=='Valid'||!['Catalog','Authenticode'].includes(s.type)
    ||!/^CN=Microsoft Windows, O=Microsoft Corporation(?:,|$)/.test(s.subject??'')
    ||!/^[a-f0-9]{64}$/i.test(s.sha256??'')||!/^[a-f0-9]{40}$/i.test(s.thumbprint??''))throw Error('无法验证 Windows 系统 curl 的发布者。');
  if(approval!==undefined&&(!validCurlApproval(approval)||approval.sha256.toLowerCase()!==s.sha256.toLowerCase()||
      approval.signerThumbprint.toLowerCase()!==s.thumbprint.toLowerCase()||approval.bytes!==s.bytes||approval.version!==s.version)){
    throw Object.assign(Error('Windows curl 与该版本独立审核的收据不一致，未下载模型。'),{code:'ENGINE_UNVERIFIED',statusCode:503});
  }
}
export async function holdVerifiedSystemCurl(approval,signal){
  if(process.platform!=='win32')throw Error('该直连组件只支持 Windows 系统 curl。');
  signal?.throwIfAborted();
  for(const p of [win,sys,psHome,ps,curl])physical(p);
  const guard=spawn(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',probe],{cwd:sys,env:fixed,windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']});
  // Never send data, a command, a URL or a credential to the system verifier. Newline releases
  // the FileShare.Read handle after the byte-checked OS executable and its transfer have closed.
  guard.stdin.on('error',()=>{});
  const close=()=>{if(!guard.stdin.destroyed)guard.stdin.end('\n');};
  try{
    const row=await new Promise((resolve,reject)=>{
      let buf='';const end=e=>{clearTimeout(tm);signal?.removeEventListener('abort',abort);guard.stdout.off('data',data);e?reject(e):resolve(buf.trim());};
      const abort=()=>{guard.kill();end(Error('系统组件检查已取消。'));};
      const tm=setTimeout(()=>{guard.kill();end(Error('系统签名验证超时，未下载。'));},20_000);
      function data(chunk){buf+=chunk.toString('utf8');if(buf.length>2500){end(Error('系统验证结果异常。'));return;}if(buf.includes('\n'))end();}
      guard.once('error',()=>end(Error('系统签名验证器未能启动。')));guard.once('exit',()=>{if(!buf.includes('\n'))end(Error('系统签名验证失败。'));});
      guard.stdout.on('data',data);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    });
    const info=JSON.parse(row);checkCurlReceipt(info,approval);
    // These options contain intentionally no user, proxy, loader, cert-override, curl-home or
    // other inherited variables. -q is always first; the code which constructs args is fixed.
    const invoke=(value,kind,bytes,stop)=>{if(guard.exitCode!==null||guard.signalCode!==null)throw Error('系统文件验证锁已关闭。');
      const u=new URL(value);
      if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash||! /^(?:(?:www|cdn-lfs-cn-[0-9]+)\.)?modelscope\.cn$/i.test(u.hostname)||
         !['head','metadata','weights'].includes(kind)||!Number.isSafeInteger(bytes)||bytes<1||bytes>(kind==='weights'?1024**3:8*1024**2))throw Error('系统 curl 只接受有限的魔搭模型传输。');
      const args=kind==='head'?['--head','--output','NUL','--max-time','25','--write-out','%{response_code}\\n%{redirect_url}\\n'] :
        ['--output','-','--max-filesize',String(bytes),'--max-time',kind==='weights'?'1200':'40','--speed-limit','512','--speed-time','45','--header','Accept-Encoding: identity'];
      args.push('--',u.href);
      return spawn(curl,['-q','--proto','=https','--noproxy','*','--fail','--silent','--show-error','--connect-timeout','15','--max-redirs','0',...args],{cwd:sys,env:fixed,windowsHide:true,shell:false,signal:stop,stdio:['ignore','pipe','ignore']});};
    const invokeFixed=(assetId,value,start,count,stop)=>{
      if(guard.exitCode!==null||guard.signalCode!==null)throw Error('系统文件验证锁已关闭。');
      const a=FIXED_MODEL_ASSETS[assetId],u=permittedFixedModelURL(assetId,value);
      if(!a||!Number.isSafeInteger(start)||!Number.isSafeInteger(count)||start<0||count<1||count>FIXED_MODEL_CHUNK||start+count>a.bytes)throw Error('固定模型分块超出审核清单。');
      // Explicit redirect status is consumed by the fixed-asset code; curl never follows a redirect itself.
      const args=['--range',`${start}-${start+count-1}`,'--output','-','--max-filesize',String(count),'--max-time','240','--speed-limit','2048','--speed-time','35','--header','Accept-Encoding: identity','--write-out','%{stderr}%{response_code}\n%{redirect_url}\n%header{content-range}\n','--',u.href];
      return spawn(curl,['-q','--proto','=https','--noproxy','*','--fail','--silent','--show-error','--connect-timeout','15','--max-redirs','0',...args],{cwd:sys,env:fixed,windowsHide:true,shell:false,signal:stop,stdio:['ignore','pipe','pipe']});
    };
    return {invoke,invokeFixed,close,info};
  }catch(e){close();throw e;}
}

