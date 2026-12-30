param([ValidatePattern('^[A-Za-z0-9_-]{1,80}$')][string]$Candidate,
 [switch]$VerifyVisible, [switch]$VerifyCard, [switch]$ObserveShell,[switch]$ExtendedP07,[switch]$SupplementMediaOnly,
 [ValidateSet('Baseline','Media','History','All')][string]$VisibleCases='Baseline')
$ErrorActionPreference='Stop'
$F=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'));$P=Join-Path $F App
if ($Candidate) {
 $qa=Join-Path $F "Cache/S0-QA/$Candidate"
 $P=Join-Path $qa App
 $receipt=Get-Content -LiteralPath "$qa/qa-candidate.json" -Raw | ConvertFrom-Json
 if ($receipt.id -ne $Candidate -or (Get-FileHash -LiteralPath "$P/Frost Courtyard.exe").Hash -ne $receipt.host) {throw 'Candidate receipt mismatch'}
 if ((Get-Item -LiteralPath $P).LinkType -or (Get-Item -LiteralPath $qa).LinkType) {throw 'Unexpected candidate alias'}
 foreach ($rel in 'SillyTavern/data','tavern-kit/data','tavern-kit/qq/store','tavern-kit/qq/backend.json') {
  if (Test-Path -LiteralPath "$P/$rel") {throw 'Candidate already contains a profile'}
 }
}
if($VerifyCard -and !$VerifyVisible){throw 'Role card UI requires verified synthetic visible case.'}
if($VerifyVisible -and !$Candidate){throw 'Visible instrumentation is restricted to a verified synthetic QA copy.'}
if(!$VerifyVisible -and $VisibleCases -ne 'Baseline'){throw 'Visible cases require -VerifyVisible.'}
if($ExtendedP07 -and (!$VerifyVisible -or $VisibleCases -notin @('All','Media'))){throw 'Extended P07 requires a visible Media or All QA case.'}
if($SupplementMediaOnly -and (!$VerifyVisible -or $VisibleCases -ne 'Media')){throw 'Supplement only supports -VerifyVisible -VisibleCases Media.'}
if(Get-Process 'Frost Courtyard' -ErrorAction Ignore){throw 'User application is active. Not starting isolation test.'}
$smoke=Join-Path $F ('Cache/S0-QA/isolated-'+[guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory("$smoke/data")|Out-Null
[IO.Directory]::CreateDirectory("$smoke/web/default-user/extensions")|Out-Null
Set-Content -LiteralPath "$smoke/synthetic-s0.marker" -Value 'No production profile.'
New-Item -ItemType Junction -Path "$smoke/web/default-user/extensions/courtyard-workspace" -Target "$P/extensions/courtyard-workspace"|Out-Null
Set-Content -LiteralPath "$smoke/data/desktop-prefs.json" -Value '{"closeToTray":false}'
$cfg=Get-Content -LiteralPath "$P/SillyTavern/default/content/settings.json" -Raw | ConvertFrom-Json -AsHashtable
$cfg.firstRun=$false;$cfg.username='Storage QA';$cfg|ConvertTo-Json -Depth 90|Set-Content "$smoke/web/default-user/settings.json"
$env:TEMP=$env:TMP=$smoke
$env:WEBVIEW2_USER_DATA_FOLDER="$smoke/WebView2"
$env:TAVERN_ROOT=$P;$env:TAVERN_DATA_DIR=$smoke;$env:TAVERN_WEB_DATA_DIR="$smoke/web";$env:TAVERN_SKIP_EXTERNAL_QQ='1'
$ports=@{'WEB'=18421;'BRIDGE'=18422;'GATEWAY'=18423;'ONEBOT'=18424;'WORKER'=18425;'COMFY'=18426;'VOICE'=18427;'CONTROL'=18428}
foreach($name in $ports.Keys){$port=$ports[$name];if(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue){throw "Port in use $port"};[Environment]::SetEnvironmentVariable("TAVERN_"+$name+"_PORT","$port")}
$env:TAVERN_QQ_TRANSPORT='reverse';$env:TAVERN_QQ_ONEBOT_URL='ws://127.0.0.1:18424/onebot/v11/ws';$env:TAVERN_QQ_ONEBOT_TOKEN='s0-isolated-not-a-credential'
if($VerifyVisible){
 $debugPort=18429
 if(Get-NetTCPConnection -LocalPort $debugPort -State Listen -ErrorAction SilentlyContinue){throw 'QA debugging port is in use.'}
 $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-address=127.0.0.1 --remote-debugging-port=$debugPort --disable-background-networking"
 $out=Join-Path $smoke 'visible-evidence'
 $caseOut=Join-Path (Join-Path $qa 'visible-evidence') ([IO.Path]::GetFileName($smoke))
 # Capture what the person's normal launcher currently targets, but never start their live profile.
 $shortcut=Join-Path ([Environment]::GetFolderPath('Desktop')) '霜庭酒馆.lnk'
 $target=if(Test-Path -LiteralPath $shortcut){(New-Object -ComObject WScript.Shell).CreateShortcut($shortcut).TargetPath}else{''}
 $normal=[IO.Path]::GetFullPath((Join-Path $F 'App/Frost Courtyard.exe'))
 [IO.Directory]::CreateDirectory($out)|Out-Null
 [IO.Directory]::CreateDirectory($caseOut)|Out-Null
 $publicEntry=[ordered]@{shortcutExists=(Test-Path -LiteralPath $shortcut);shortcutMatchesInstalledHost=($target -ieq $normal);productionHostSHA=(Get-FileHash -LiteralPath $normal).Hash;qaCandidate=$Candidate;qaHostSHA=$receipt.host;testAccount='initialized synthetic';productionProfileRun=$false}
 $publicEntry|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $out 'launcher.json')
}
$caseErrors=[Collections.Generic.List[string]]::new()
$modes=if($SupplementMediaOnly){@('write')}else{@('write','reopen')}
foreach($mode in $modes){
 if($ObserveShell -and $VerifyVisible -and $mode -eq 'write'){
  $watchArgs=@('-NoProfile','-File',('"{0}"' -f "$PSScriptRoot/watch-qa-launch-warning.ps1"),'-LauncherPid',$PID,'-Program',('"{0}"' -f "$P/Frost Courtyard.exe".Replace('/','\')),'-Evidence',('"{0}"' -f "$out/shell-prompt.json"))
  $watch=Start-Process -FilePath (Get-Command pwsh).Source -ArgumentList $watchArgs -WindowStyle Hidden -PassThru
 }
 $app=Start-Process -FilePath "$P/Frost Courtyard.exe" -WorkingDirectory $P -WindowStyle Hidden -PassThru
 try{
  $ok=$false
  for($i=0;$i -lt 45;$i++){Start-Sleep 1;if($app.HasExited){throw "EXIT $($app.ExitCode)"};try{$r=Invoke-WebRequest 'http://127.0.0.1:18421/csrf-token' -NoProxy -TimeoutSec 2 -SkipHttpErrorCheck;$r2=Invoke-WebRequest 'http://127.0.0.1:18422/health' -NoProxy -TimeoutSec 2 -SkipHttpErrorCheck;if($r.StatusCode -eq 200 -and $r2.StatusCode -eq 200){$ok=$true;break}}catch{}}
  if(!$ok){throw 'Service did not reach ready state'}
  Start-Sleep 5
  if($VerifyVisible){
   if($app.Path -ine [IO.Path]::GetFullPath((Join-Path $P 'Frost Courtyard.exe'))){throw 'Wrong process binary'}
   $listener=@(Get-NetTCPConnection -LocalPort $debugPort -State Listen -EA Stop)
   if (!$listener.Count -or @($listener|Where-Object LocalAddress -notin @('127.0.0.1','::1')).Count){throw 'QA debug endpoint is not loopback only'}
   foreach($l in $listener){
    $n=[int]$l.OwningProcess
    $seen=@{}
    while($n -ne $app.Id -and $n -gt 0 -and !$seen[$n]){$seen[$n]=$true;$proc=Get-CimInstance Win32_Process -Filter "ProcessId=$n";if(!$proc){break};$n=[int]$proc.ParentProcessId}
    if($n -ne $app.Id){throw 'QA debug endpoint is not owned by our candidate'}
   }
   & py -3.14 -X utf8 "$PSScriptRoot/desktop-visible-proof.py" --cdp "http://127.0.0.1:$debugPort" --origin "http://127.0.0.1:18421" --program $P --profile $smoke --out $out --mode $mode
   if($LASTEXITCODE){throw "Compiled UI / initialized identity check failed in $mode"}
   if($VerifyCard -and $mode -eq 'write'){
    & py -3.14 -X utf8 "$PSScriptRoot/qa-p01-native-card.py" --cdp "http://127.0.0.1:$debugPort" --origin "http://127.0.0.1:18421" --profile $smoke --out "$caseOut/card" --program $P
    if($LASTEXITCODE){$caseErrors.Add("Card:$mode");Write-Warning 'Native role card QA failed'}
   }
   if($VisibleCases -in @('All','History') -and !($mode -eq 'reopen' -and $caseErrors.Contains('History:write'))){
    & py -3.14 -X utf8 "$PSScriptRoot/qa-d11a2-ui.py" --cdp "http://127.0.0.1:$debugPort" --origin "http://127.0.0.1:18421" --profile $smoke --out "$caseOut/history" --mode $mode
    if($LASTEXITCODE){$caseErrors.Add("History:$mode");Write-Warning "History UI acceptance failed in $mode"}
    elseif(!($mode -eq 'reopen' -and $caseErrors.Contains('Group:write'))){
     & py -3.14 -X utf8 "$PSScriptRoot/qa-d11a2-group-ui.py" --cdp "http://127.0.0.1:$debugPort" --origin "http://127.0.0.1:18421" --profile $smoke --out "$caseOut/history-group" --mode $mode
     if($LASTEXITCODE){$caseErrors.Add("Group:$mode"); Write-Warning "Group history acceptance failed in $mode"}
    }
   }
   if(($mode -eq 'reopen' -or $SupplementMediaOnly) -and $VisibleCases -in @('All','Media')){
    $extraArgs=@();if($ExtendedP07){$extraArgs+=('--extended')}
    & py -3.14 -X utf8 "$PSScriptRoot/qa-d11c-ui.py" --cdp "http://127.0.0.1:$debugPort" --origin "http://127.0.0.1:18421" --qa-root $qa --out "$caseOut/media" @extraArgs
    if($LASTEXITCODE){$caseErrors.Add("Media:$mode");Write-Warning 'Media UI acceptance failed'}
   }
  }
  & "$P/node/node.exe" "$PSScriptRoot/storage-runtime-check.mjs" $mode $smoke $Candidate
  if($LASTEXITCODE -ne 0){throw "API probe failed: $mode"}
 }finally{
  if(!$app.HasExited){$null=$app.CloseMainWindow();if(!$app.WaitForExit(20000)){throw 'Test instance did not exit normally'}}
 }
 $m=Get-ChildItem "$smoke/logs" -Filter "boot-metrics-tauri-$($app.Id)-*.json"|Select-Object -Last 1
 if(!$m){throw 'Missing metrics'};$d=Get-Content -LiteralPath $m.FullName -Raw|ConvertFrom-Json
 if($null -eq $d.interactiveMs -or $null -eq $d.exitSummary -or $d.exitSummary.pendingWrites -ne 0){throw 'No interactive or clean exit receipt'}
 [PSCustomObject]@{mode=$mode;interactiveMs=$d.interactiveMs;webReadyMs=$d.webReadyMs;reapedGraceful=$d.exitSummary.reapedGraceful;pendingWrites=$d.exitSummary.pendingWrites} |ConvertTo-Json -Compress
}
if($VerifyVisible){Write-Host "Independent UI identity evidence: $out ; interaction evidence (if selected): $caseOut"}
Write-Host 'Production data was not used.'
if($caseErrors.Count){throw ("G2 failed (other selected cases were still run): "+($caseErrors -join ', '))}
