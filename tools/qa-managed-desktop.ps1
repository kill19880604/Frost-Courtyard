# Release QA only. Never runs the production profile, changes a real shortcut, or accepts an OS security prompt.
[CmdletBinding()]param([Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._-]{0,78}$')][string]$ReleaseId,[string]$Fixture='Frost-B-Fixture-source-a1',[switch]$Interactions,[ValidateSet(0,3,4,5)][int]$PerformanceSamples=0)
$ErrorActionPreference='Stop'
if($Fixture -notmatch '^Frost-B-Fixture-[a-zA-Z0-9-]{1,48}$' -or $ReleaseId.Contains('..')){throw 'Invalid synthetic identities'}
$local=[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
$f=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$store=[IO.Path]::GetFullPath((Join-Path $f "Cache/S0-QA/$Fixture"))
$p=[IO.Path]::GetFullPath((Join-Path $local "Programs/Frost Courtyard QA/versions/$ReleaseId"))
$exe=Join-Path $p 'Frost Courtyard.exe'
$out=[IO.Path]::GetFullPath((Join-Path $store ('qa-evidence/g2-'+[guid]::NewGuid().ToString('N').Substring(0,12))))
$state=[IO.Path]::GetFullPath((Join-Path $local "Frost Courtyard QA/ManagedState/$ReleaseId"))
& py -3.14 -B -c 'import sys;sys.path.insert(0,sys.argv[1]);from qa_managed_fixture import checked;print("Bound managed synthetic slot:",checked(*sys.argv[2:])["hostSha256"])' $PSScriptRoot $p $store $out
if($LASTEXITCODE){throw 'No installed B synthetic program/approved storage; nothing has been changed'}
$receipt=Get-Content -LiteralPath (Join-Path $state '.frost-managed-state-v2.json') -Raw|ConvertFrom-Json
if($receipt.profile -ne 'synthetic' -or $receipt.stateId -ne $ReleaseId -or $receipt.purpose -ne 'fresh-program-browser-state'){throw 'Not installed synthetic browser state'}
if(Get-Process -Name 'Frost Courtyard' -ErrorAction Ignore){throw 'User or previous app is active; not starting another'}
$ports=@{WEB=28421;BRIDGE=28422;GATEWAY=28423;ONEBOT=28424;WORKER=28425;COMFY=28426;VOICE=28427;CONTROL=28428}
$cdp=28429;foreach($n in (@($ports.Values)+@($cdp))){if(Get-NetTCPConnection -LocalPort $n -State Listen -ErrorAction Ignore){throw "QA port already in use: $n"}}
foreach($n in $ports.Keys){[Environment]::SetEnvironmentVariable(('TAVERN_'+$n+'_PORT'),"$($ports[$n])")}
$env:FROST_QA_CDP_PORT="$cdp";$env:TAVERN_SKIP_EXTERNAL_QQ='1';$env:PYTHONDONTWRITEBYTECODE='1'
$topology=(Get-Content -Raw -LiteralPath (Join-Path $p 'frost-install-v2.json')|ConvertFrom-Json).desktopTopology
$native=$topology -ceq 'native-no-st'
$web=Join-Path $store 'Data/Settings/Web/default-user';$bridge=Join-Path $store 'Data/Settings/Bridge'
[IO.Directory]::CreateDirectory($web)|Out-Null;[IO.Directory]::CreateDirectory($bridge)|Out-Null;[IO.Directory]::CreateDirectory($out)|Out-Null
$setFile=Join-Path $web settings.json
if(!(Test-Path -LiteralPath $setFile)){
 if($native){throw 'Native fixture must already be initialized without ST; no substitute profile'}
 $set=Get-Content -Raw -LiteralPath (Join-Path $p 'SillyTavern/default/content/settings.json')|ConvertFrom-Json -AsHashtable
 $set.firstRun=$false;$set.username='Storage QA';$set.main_api='openai'
 if($set.Contains('oai_settings')){$set.oai_settings.openai_max_context=4096}
 [IO.File]::WriteAllText($setFile,($set|ConvertTo-Json -Depth 90),[Text.UTF8Encoding]::new($false))
}
$expectedName=if($native){'Frost QA Web'}else{'Storage QA'}
$stored=Get-Content -LiteralPath $setFile -Raw|ConvertFrom-Json;if($stored.firstRun -ne $false -or $stored.username -ne $expectedName -or $stored.main_api -eq 'horde'){throw 'Not an initialized, external-provider-free QA profile'}
$prefs=Join-Path $bridge 'desktop-prefs.json';if(!(Test-Path -LiteralPath $prefs)){[IO.File]::WriteAllText($prefs,'{"closeToTray":false}',[Text.UTF8Encoding]::new($false))}
if((Get-Content -Raw -LiteralPath $prefs|ConvertFrom-Json).closeToTray -ne $false){throw 'Synthetic fixture cannot be normally closed'}
$shortcut=Join-Path $state ('G2 QA '+$ReleaseId+'.lnk');$shell=New-Object -ComObject WScript.Shell
if(!(Test-Path -LiteralPath $shortcut)){$lnk=$shell.CreateShortcut($shortcut);$lnk.TargetPath=$exe;$lnk.WorkingDirectory=$p;$lnk.Arguments='';$lnk.Description='Frost Courtyard synthetic acceptance';$lnk.Save()}
$lnk=$shell.CreateShortcut($shortcut);if($lnk.TargetPath -ine $exe -or $lnk.WorkingDirectory -ine $p -or $lnk.Arguments){throw 'QA shortcut mismatch'}
$rows=@();$fail=@();$uiPath=if($native){'extensions/courtyard-workspace/native-workspace/main.js'}else{'extensions/courtyard-workspace/index.js'}
$frozen=(Get-Content -LiteralPath (Join-Path $p '.frost-program-v2.json') -Raw|ConvertFrom-Json -AsHashtable);$frozenUI=$frozen.files[$uiPath].sha256;if(!$frozenUI -or (Get-FileHash -LiteralPath (Join-Path $p $uiPath)).Hash.ToLowerInvariant() -cne $frozenUI){throw 'Frozen UI identity differs before launch'}
$readyPath=if($native){'/health'}else{'/csrf-token'}
$origin='http://127.0.0.1:28421';$debug='http://127.0.0.1:28429'
function Assert-Ownership($port,$hostId){
 $ls=@(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction Stop)
 if(!$ls.Count -or @($ls|Where-Object LocalAddress -notin @('127.0.0.1','::1')).Count){throw 'Non-loopback or missing listener'}
 foreach($l in $ls){$id=[int]$l.OwningProcess;$seen=@{};while($id -gt 0 -and $id -ne $hostId -and !$seen.ContainsKey($id)){$seen[$id]=$true;$w=Get-CimInstance Win32_Process -Filter ("ProcessId="+$id);if(!$w){break};$id=[int]$w.ParentProcessId};if($id -ne $hostId){throw 'Listener is not a descendant of the exact installed synthetic EXE'}}
}
$phases=@('write','reopen');if($PerformanceSamples){$phases+=@(1..$PerformanceSamples|ForEach-Object {"sample-$_"})}
foreach($mode in $phases){
 if(Get-Process -Name 'Frost Courtyard' -ErrorAction Ignore){throw 'An app is already active; never touch another run'}
 $timed=$mode.StartsWith('sample-');$receiptDir=if($timed -or $native){Join-Path $out $mode}else{$out};[void][IO.Directory]::CreateDirectory($receiptDir)
 $observed=@();$watchEvidence=Join-Path $out ("shell-warning-"+$mode+".json")
 $watchArgs=@('-NoProfile','-File',('"{0}"' -f (Join-Path $PSScriptRoot 'watch-qa-launch-warning.ps1')),'-LauncherPid',"$PID",'-Program',('"{0}"' -f $exe),'-Evidence',('"{0}"' -f $watchEvidence),'-TimeoutSeconds','40')
 $watch=Start-Process -FilePath (Get-Command pwsh).Source -ArgumentList $watchArgs -WindowStyle Hidden -PassThru
 $start=[DateTime]::UtcNow
 # This must be the normal Windows Shell launch of the actual .lnk. Do not substitute direct spawn.
 $psi=[Diagnostics.ProcessStartInfo]::new();$psi.FileName=$shortcut;$psi.UseShellExecute=$true;$psi.WorkingDirectory=$p;$null=[Diagnostics.Process]::Start($psi)
 $app=$null;for($i=0;$i -lt 80;$i++){if(Test-Path $watchEvidence){throw 'Windows displayed a warning; QA did not approve it'};$found=@(Get-Process -Name 'Frost Courtyard' -EA Ignore|? {$_.Path -ieq $exe -and $_.StartTime.ToUniversalTime() -ge $start.AddSeconds(-2)});if($found.Count -gt 1){throw 'Ambiguous process'};if($found.Count -eq 1){$app=$found[0];break};Start-Sleep -Milliseconds 250}
 if(!$app){throw 'Expected installed EXE did not start'}
 $ok=$false
 try{
  for($i=0;$i -lt 65;$i++){Start-Sleep 1;if($app.HasExited){throw "Installed app exited $($app.ExitCode)"};try{$webReady=Invoke-WebRequest ($origin+$readyPath) -NoProxy -TimeoutSec 1 -SkipHttpErrorCheck;$bridgeReady=Invoke-WebRequest 'http://127.0.0.1:28422/health' -NoProxy -TimeoutSec 1 -SkipHttpErrorCheck;if($webReady.StatusCode -eq 200 -and $bridgeReady.StatusCode -eq 200){$ok=$true;break}}catch{}}
  if(!$ok){throw 'The frozen installed services did not reach ready state'};foreach($port in @($cdp,28421,28422)){Assert-Ownership $port $app.Id}
  $visibleMode=if($timed){'reopen'}else{$mode}
  if($native){
   $ready=$webReady.Content|ConvertFrom-Json;if($ready.mode -notin @('native-workspace','native-write-fixture','native-readonly')){throw 'Serving something other than the native workspace'}
   $gateway=Get-NetTCPConnection -LocalPort 28423 -State Listen -ErrorAction Ignore;if($gateway){Assert-Ownership 28423 $app.Id}
   if(Get-NetTCPConnection -LocalPort 28425 -State Listen -ErrorAction Ignore){throw 'Unapproved legacy worker port has a listener'}
   & py -3.14 -B "$PSScriptRoot/qa-native-managed-ui.py" --cdp $debug --origin $origin --program $p --profile $store --out $receiptDir --mode $visibleMode
   if($LASTEXITCODE){throw 'Native WebView UI module, initialized fixture or interaction proof failed'}
  }else{
  & py -3.14 -B "$PSScriptRoot/desktop-visible-proof.py" --cdp $debug --origin $origin --program $p --profile $store --out $receiptDir --mode $visibleMode
  if($LASTEXITCODE){throw 'Actual compiled WebView source or initialized identity did not match'}
  if($Interactions -and !$timed){
   if($mode -eq 'write'){& py -3.14 -B "$PSScriptRoot/qa-p01-native-card.py" --cdp $debug --origin $origin --program $p --profile $store --out "$out/card";if($LASTEXITCODE){$fail+='card'}}
   $extraProof=@();if($mode -eq 'write'){$extraProof=@('--verify-group-receipt')}
   & py -3.14 -B "$PSScriptRoot/qa-native-bookmarks-ui.py" --cdp $debug --origin $origin --program $p --profile $store --out "$out/bookmarks" --mode $mode @extraProof
   if($LASTEXITCODE){$fail+="bookmarks:$mode"}else{
    & py -3.14 -B "$PSScriptRoot/qa-f2-managed-slices.py" --cdp $debug --origin $origin --program $p --profile $store --out "$out/f2-slices" --mode $mode
    if($LASTEXITCODE){$fail+="f2-slices:$mode"}
   }
   if($mode -eq 'reopen'){& py -3.14 -B "$PSScriptRoot/qa-d11c-ui.py" --cdp $debug --origin $origin --program $p --qa-root $store --out "$out/media" --extended;if($LASTEXITCODE){$fail+='media'}}
  }
  }
  # Capture only executable descendants of our exact process, never kill anything.
  $all=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name);$owned=@{};$owned[[int]$app.Id]=$true
  for($pass=0;$pass -lt 16;$pass++){ $n=$owned.Count;foreach($proc in $all){if($owned.ContainsKey([int]$proc.ParentProcessId)){$owned[[int]$proc.ProcessId]=$true}};if($n -eq $owned.Count){break} }
  $observed=@($all|Where-Object {$owned.ContainsKey([int]$_.ProcessId) -and $_.ProcessId -ne $app.Id}|ForEach-Object {[pscustomobject]@{Id=[int]$_.ProcessId;Created=$_.CreationDate;Name=$_.Name}})
 }finally{
  if(!$app.HasExited){$null=$app.CloseMainWindow();if(!$app.WaitForExit(20000)){throw 'Synthetic host did not exit on native close; never force-killed user app'}}
 }
 $watch.WaitForExit(42000)|Out-Null;if(!$watch.HasExited -or $watch.ExitCode -ne 0 -or (Test-Path $watchEvidence)){throw 'Normal Windows launch observation did not finish cleanly'}
 $metric=Get-ChildItem -File -LiteralPath "$store/Logs" -Filter "boot-metrics-tauri-$($app.Id)-*.json"|select -Last 1
 if(!$metric){throw 'Exact live PID has no shutdown receipt'};$m=Get-Content -LiteralPath $metric.FullName -Raw|ConvertFrom-Json
 if($null -eq $m.interactiveMs -or $null -eq $m.exitSummary -or $m.exitSummary.pendingWrites -ne 0){throw 'No interactive/pending-write completion receipt'}
 $left=@(foreach($old in $observed){$live=Get-CimInstance Win32_Process -Filter ("ProcessId="+$old.Id);if($live -and $live.CreationDate -eq $old.Created){$old.Name}});if($left.Count){$fail+=("unreaped-descendants:"+$mode+":"+($left -join ','))}
 $rows+=[ordered]@{phase=$mode;descendantCount=$observed.Count;unreaped=$left;programId=$ReleaseId;hostSHA=(Get-FileHash -LiteralPath $exe).Hash;pid=$app.Id;normalShortcutShell=$true;monitoredCallerWarningObserved=$false;realInitializedWebView=$true;frozenUiPath=$uiPath;frozenUiSha256=$frozenUI;topology=$topology;allThreeListenersOwned=$true;noPromptClicked=$true;interactiveMs=$m.interactiveMs;webReadyMs=$m.webReadyMs;exit=$m.exitSummary}
 [ordered]@{complete=$false;phases=$rows;interactionFailures=$fail}|ConvertTo-Json -Depth 12|Set-Content -LiteralPath "$out/managed-g2-progress.json"
}
$timings=@($rows|Where-Object {$_.phase -like 'sample-*'}|ForEach-Object {[double]$_.interactiveMs}|Sort-Object)
$perf=if($timings.Count){$n=$timings.Count;[ordered]@{count=$n;processStartCondition='fresh process, initialized profile, OS file cache not flushed';medianMs=($timings[[int][Math]::Floor(($n-1)/2)]+$timings[[int][Math]::Floor($n/2)])/2;worstMs=$timings[-1]}}else{$null}
[ordered]@{performance=$perf;scope='Installed B synthetic core only, not production';id=$ReleaseId;syntheticStore=$Fixture;desktopTopology=$topology;independentApprovalAuthored=$false;zeroTransientSTStartsProvenByPortChecks=$false;productionChanged=$false;normalShortcut=$true;phases=$rows;interactionFailures=$fail}|ConvertTo-Json -Depth 12|Set-Content -LiteralPath "$out/managed-g2.json"
Write-Host "QA evidence: $out";if($fail.Count){throw ("Interaction failures: "+($fail -join ', '))}
