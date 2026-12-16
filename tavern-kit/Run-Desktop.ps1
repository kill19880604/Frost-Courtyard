param([int]$ReadyTimeoutSeconds=180)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$logs=if($env:TAVERN_DATA_DIR){Join-Path $env:TAVERN_DATA_DIR 'logs'}else{Join-Path $root 'logs'}
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$record=Join-Path $logs 'desktop.json'
$previous=Join-Path $logs 'last-exit.json'
$utf8=[Text.UTF8Encoding]::new($false)
function Write-RunState($file,$value) {
 [IO.File]::WriteAllText($file+'.tmp', (ConvertTo-Json $value -Depth 5 -Compress),$utf8)
 if ([IO.File]::Exists($file)) { [IO.File]::Replace($file+'.tmp',$file,($file+'.old')); [IO.File]::Delete($file+'.old') }
 else { [IO.File]::Move($file+'.tmp',$file) }
}
$runId=[guid]::NewGuid().ToString('N')
$stop=Join-Path $logs ('stop-'+$runId)
$focus=Join-Path $logs ('focus-'+$runId)
$ready=Join-Path $logs ('ready-'+$runId)
$boot=Join-Path $logs ('Frost-'+$runId+'.html')
$lock=[Threading.Mutex]::new($false,'Local\FrostCourtyard-Desktop-'+[Convert]::ToBase64String([Security.Cryptography.SHA256]::Create().ComputeHash($utf8.GetBytes($root.ToLowerInvariant()+'|'+$logs+'|'+$env:TAVERN_WEB_PORT))).Replace('/','_'))
try { $owned=$lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
if (!$owned) {
 # Allow the supervisor to acknowledge focus, or hand the lock over after close.
 $active=$null
 if (Test-Path -LiteralPath $record) {
  $active=Get-Content -LiteralPath $record -Raw -Encoding UTF8 -ErrorAction SilentlyContinue | ConvertFrom-Json
 }
 if ($active.run -match '^[a-f0-9]{32}$' -and $active.stage -ne 'stopping') {
  $request=Join-Path $logs ('focus-'+$active.run)
  [IO.File]::WriteAllText($request,'')
  if ($active.stage -eq 'running') {
   for ($i=0; $i -lt 12 -and [IO.File]::Exists($request); $i++) { Start-Sleep -Milliseconds 50 }
  }
 }
 $handoff=if ($active.stage -eq 'stopping' -or ($request -and [IO.File]::Exists($request) -and $active.stage -eq 'running')) { 30000 } else { 120 }
 try { $owned=$lock.WaitOne($handoff) } catch [Threading.AbandonedMutexException] { $owned=$true }
 if (!$owned) { $lock.Dispose(); return }
 if ($request) { [IO.File]::Delete($request) }
}
$reason='startup-error'
$failed=$null
$summary=$null
$job=$null
$window=[IntPtr]::Zero
$web=if($env:TAVERN_WEB_PORT){[int]$env:TAVERN_WEB_PORT}else{8000}
$bridge=if($env:TAVERN_BRIDGE_PORT){[int]$env:TAVERN_BRIDGE_PORT}else{9190}
$origin="http://127.0.0.1:$web"
$state=@{run=$runId;pid=$PID;created=(Get-Process -Id $PID).StartTime.ToUniversalTime().ToString('o');stage='starting'}
try {
 Write-RunState $record $state
 Add-Type -Path (Join-Path $PSScriptRoot 'WindowsRun.cs')
 $job=[TavernRun]::new()
 $chrome=@($env:ProgramW6432,$env:ProgramFiles,[Environment]::GetEnvironmentVariable('ProgramFiles(x86)'),$env:LOCALAPPDATA) |
   Where-Object { $_ } | ForEach-Object { Join-Path $_ 'Google\Chrome\Application\chrome.exe' } |
   Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
 if (!$chrome) { throw 'Chrome.exe not found.' }
 $env:TAVERN_RUN_ID=$runId
 $argsLine='-NoProfile -ExecutionPolicy Bypass -File "'+(Join-Path $root 'Start-Services.ps1')+'" -NoBrowser -ReadyTimeoutSeconds '+$ReadyTimeoutSeconds
 $launcher=$job.Launch((Join-Path $PSHOME 'powershell.exe'),$argsLine,$root)
 Remove-Item Env:\TAVERN_RUN_ID
 $watch=[Diagnostics.Stopwatch]::StartNew()
 while (!(Test-Path -LiteralPath $ready)) {
  if (Test-Path -LiteralPath $stop) { $reason='manual'; return }
  if ($launcher -notin $job.Members() -or $watch.Elapsed.TotalSeconds -gt $ReadyTimeoutSeconds) {
   if (Test-Path -LiteralPath $ready) { break }
   throw 'Chat startup failed. See startup-latest.log.'
  }
  Start-Sleep -Milliseconds 150
 }
 $marker="Frost-$runId"
 $target="$origin/?cw-main=$runId"
 [IO.File]::WriteAllText($boot,"<!doctype html><meta charset=utf-8><title>$marker</title><style>body{background:#faf7ff}</style><meta http-equiv=refresh content='2;url=$target'>",$utf8)
 Start-Process -FilePath $chrome -ArgumentList ('--app='+([uri]$boot).AbsoluteUri) -WindowStyle Normal
 $watch.Restart()
 do {
  Start-Sleep -Milliseconds 60
  $window=[TavernRun]::Find($marker)
 } while ($window -eq [IntPtr]::Zero -and $watch.Elapsed.TotalSeconds -lt 15)
 if ($window -eq [IntPtr]::Zero) { throw 'Could not bind the Chrome app window.' }
 $browser=[TavernRun]::Owner($window)
 $state.stage='running'
 $state.hwnd=$window.ToInt64()
 $state.browser=$browser
 Write-RunState $record $state
 $reason='window-closed'
 while ([TavernRun]::Owner($window) -eq $browser) {
  if (Test-Path -LiteralPath $stop) { $reason='manual'; break }
  if (Test-Path -LiteralPath $focus) { [IO.File]::Delete($focus); [TavernRun]::Focus($window) }
  Start-Sleep -Milliseconds 250
 }
} catch { $failed=$_.Exception.Message }
finally {
 $state.stage='stopping'
 try { Write-RunState $record $state } catch { $failed=$_.Exception.Message }
 $timer=[Diagnostics.Stopwatch]::StartNew()
 $remaining=@()
 $records=@()
 $ownedPids=@()
 if ($job) {
  try {
   $ownedPids=@($job.Members())
   $pidFile=Join-Path $logs 'desktop-processes.json'
   if (Test-Path -LiteralPath $pidFile) {
    $all=Get-Content -LiteralPath $pidFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $records=@($all | Where-Object { $_.pid -in $ownedPids })
   }
   if ('qq' -in $records.name) {
    $summary=Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$bridge/api/shutdown" -Headers @{Origin=$origin} -Body (@{run=$runId} | ConvertTo-Json) -ContentType 'application/json' -TimeoutSec 19
   }
  } catch { $failed='Shutdown: '+$_.Exception.Message }
  try {
   $job.Stop()
   do { $remaining=@($job.Members()); if ($remaining.Count) { Start-Sleep -Milliseconds 100 } } while ($remaining.Count -and $timer.Elapsed.TotalSeconds -lt 25)
  } catch { $failed='Job cleanup: '+$_.Exception.Message } finally { $job.Dispose() }
 }
 $result=@{run=$runId;reason=$reason;durationMs=$timer.ElapsedMilliseconds;error=$failed;remaining=$remaining;owned=$records.name;members=$ownedPids.Count;pending=$summary.pending;drafts=$summary.drafts;time=[DateTime]::UtcNow.ToString('o')}
 Write-RunState $previous $result
 foreach ($file in @($record,$stop,$focus,$boot,$ready)) { [IO.File]::Delete($file) }
 $lock.ReleaseMutex()
 $lock.Dispose()
}
if ($failed -and $reason -eq 'startup-error') {
 Add-Type -AssemblyName System.Windows.Forms
 [Windows.Forms.MessageBox]::Show($failed,'Frost Courtyard') | Out-Null
}
