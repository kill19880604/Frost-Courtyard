# Cold-start a disposable GitHub Windows runner only. Never starts the developer's installed app and never accepts a security prompt.
[CmdletBinding()]param([Parameter(Mandatory)][string]$Package,[int]$TimeoutSeconds=90)
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -or !$env:RUNNER_TEMP -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted'){throw 'Only disposable, GitHub-hosted Windows runners are eligible. For a workstation use the separately supervised isolated acceptance.'}
$base=(Get-Item -LiteralPath $Package).FullName;$tmp=(Get-Item -LiteralPath $env:RUNNER_TEMP).FullName
if(!$base.StartsWith($tmp.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Expected a newly staged QA under the disposable runner temp root.'}
$r=Get-Content -LiteralPath (Join-Path $base '.frost-distribution.json') -Raw|ConvertFrom-Json -AsHashtable
if($r.channel -ne 'QA'){throw 'CI must not operate on a public or installed release'}
$safe=Join-Path $tmp ('frost-host-smoke-'+[guid]::NewGuid().ToString('N'));[IO.Directory]::CreateDirectory($safe)|Out-Null
$copy=Join-Path $safe 'Portable';Copy-Item -LiteralPath $base -Destination $copy -Recurse -ErrorAction Stop
& (Join-Path $copy 'Initialize-Portable.ps1')|Out-Null
$user=Join-Path $safe 'Isolated';$env:TAVERN_ROOT=$copy;$env:TAVERN_DATA_DIR=$user;$env:TAVERN_WEB_DATA_DIR=Join-Path $copy 'SillyTavern/data';$env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $safe 'WebView2'
$env:TAVERN_QQ_BACKEND='external';$env:TAVERN_SKIP_EXTERNAL_QQ='1';$env:TAVERN_EAGER_PYTHON='0'
$exe=Join-Path $copy 'Frost Courtyard.exe'
if((Get-FileHash -LiteralPath $exe).Hash -ne $r.files['Frost Courtyard.exe']){throw 'Copied host does not match its package'}
# Do not dispatch with elevated privileges, change signing/zone flags, or dismiss warnings.
$proc=Start-Process -FilePath $exe -WorkingDirectory $copy -WindowStyle Hidden -PassThru
try{
 if($proc.MainModule.FileName -ne $exe){throw 'Unexpected runtime host'}
 $timer=[Diagnostics.Stopwatch]::StartNew();$passed=$false;$rt=Join-Path $user 'data/runtime.json'
 while($timer.Elapsed.TotalSeconds -lt $TimeoutSeconds -and !$proc.HasExited){
  if(Test-Path -LiteralPath $rt){
   try{$v=Get-Content -LiteralPath $rt -Raw|ConvertFrom-Json;$newRun=$v.runId -like "tauri-$($proc.Id)-*"
    if($newRun){$gw=Invoke-RestMethod "http://127.0.0.1:$($v.gateway)/health" -TimeoutSec 2;$bridge=Invoke-RestMethod "http://127.0.0.1:$($v.bridge)/health" -TimeoutSec 2
     if($gw -and $bridge){$passed=$true;break}}}catch{}
  }
  Start-Sleep -Milliseconds 400
 }
 if(!$passed){throw 'No fresh run ID plus both local health responses for the expected packaged EXE. A Windows warning or missing runtime must be inspected, never automatically accepted.'}
 [pscustomobject]@{exeSha256=$r.files['Frost Courtyard.exe'];uiSha256=$r.files['extensions/courtyard-workspace/app.js'];health=@('gateway','bridge');isolated=$true;realQQ=$false;gpu=$false}|ConvertTo-Json
}finally{if(!$proc.HasExited -and $proc.MainModule.FileName -eq $exe){$proc.Kill($true);$proc.WaitForExit(10000)|Out-Null}}
