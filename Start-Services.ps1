param([switch]$NoBrowser, [int]$ReadyTimeoutSeconds=180)
$ErrorActionPreference='Stop'
$taskRoot=$PSScriptRoot
if ($env:TAVERN_DATA_DIR) { $env:TAVERN_DATA_DIR=[IO.Path]::GetFullPath($env:TAVERN_DATA_DIR) }
if ($env:TAVERN_WEB_DATA_DIR) { $env:TAVERN_WEB_DATA_DIR=[IO.Path]::GetFullPath($env:TAVERN_WEB_DATA_DIR) }
if (!$NoBrowser) {
 $desktop=Join-Path $taskRoot 'tavern-kit\Run-Desktop.ps1'
 Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "'+$desktop+'" -ReadyTimeoutSeconds '+$ReadyTimeoutSeconds)
 return
}
$taskLogs=if($env:TAVERN_DATA_DIR){ Join-Path $env:TAVERN_DATA_DIR 'logs' }else{ Join-Path $taskRoot 'logs' }
$ports=@{web=8000;worker=8001;gateway=9090;comfy=8188;bridge=9190;voice=9880;onebot=9192}
foreach ($key in @($ports.Keys)) {
 $value=[Environment]::GetEnvironmentVariable('TAVERN_'+$key.ToUpperInvariant()+'_PORT')
 if ($value) {
  if ([int]$value -lt 1024 -or [int]$value -gt 65535) { throw ('Invalid port '+$key) }
  $ports[$key]=[int]$value
 }
}
if (($ports.Values | Sort-Object -Unique).Count -ne $ports.Count) { throw 'Duplicate Tavern ports' }
New-Item -ItemType Directory -Force -Path $taskLogs | Out-Null
$taskElapsed=[Diagnostics.Stopwatch]::StartNew()
$taskHash=[System.Security.Cryptography.SHA256]::Create()
$taskHashText=[BitConverter]::ToString($taskHash.ComputeHash([Text.Encoding]::UTF8.GetBytes($taskRoot.ToLowerInvariant()+'|'+$ports.web+'|'+$taskLogs))).Replace('-','').Substring(0,20)
$taskMutex=[System.Threading.Mutex]::new($false,('Local\AI-Tavern-Startup-'+$taskHashText))
$taskLock=$false
try {
 try { $taskLock=$taskMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $taskLock=$true }
 if(-not $taskLock) { Write-Host 'Startup is already in progress.'; exit 0 }
 $taskStartupLog=Join-Path $taskLogs 'startup-latest.log'
 Set-Content -LiteralPath $taskStartupLog -Value ('Started '+(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) -Encoding UTF8
 function Write-TavernProgress([string]$taskMessage) {
  $taskLine=('[{0:N2}s] {1}' -f $taskElapsed.Elapsed.TotalSeconds,$taskMessage)
  Write-Host $taskLine
  Add-Content -LiteralPath $taskStartupLog -Value $taskLine -Encoding UTF8
 }
 $taskNode=(Get-Command node.exe -ErrorAction Stop).Source
 $taskData=if($env:TAVERN_DATA_DIR){ Join-Path $env:TAVERN_DATA_DIR 'data' } else { Join-Path $taskRoot 'tavern-kit\data' }
 New-Item -ItemType Directory -Force -Path $taskData | Out-Null
 Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
 if(-not(Get-Acl -LiteralPath $taskData).AreAccessRulesProtected) {
  Write-TavernProgress 'Initializing credential directory ACL protection...'
  & icacls.exe $taskData /inheritance:r /grant:r ("$($env:USERNAME):(OI)(CI)F") /grant:r "SYSTEM:(OI)(CI)F" 2>$null | Out-Null
  if(-not(Get-Acl -LiteralPath $taskData).AreAccessRulesProtected) { throw 'Credential directory permissions need repair before starting the subscription bridge.' }
 }
 # Keep voice-env portable if the folder was moved to a new path or machine.
 $taskVoicePyDir=Join-Path $taskRoot 'voice-python'
 $taskVoiceCfg=Join-Path $taskRoot 'voice-env\pyvenv.cfg'
 if((Test-Path -LiteralPath (Join-Path $taskVoicePyDir 'python.exe')) -and (Test-Path -LiteralPath $taskVoiceCfg)) {
  $curCfg=Get-Content -LiteralPath $taskVoiceCfg -Raw -ErrorAction SilentlyContinue
  if($curCfg -notmatch [regex]::Escape("home = $taskVoicePyDir")) {
   $utf8NoBom=[System.Text.UTF8Encoding]::new($false)
   $newCfg=@("home = $taskVoicePyDir","include-system-site-packages = false","version = 3.12.14","executable = $(Join-Path $taskVoicePyDir 'python.exe')") -join "`r`n"
   [System.IO.File]::WriteAllText($taskVoiceCfg, $newCfg + "`r`n", $utf8NoBom)
   Write-TavernProgress 'Rebound voice-env to local voice-python runtime.'
  }
 }
 # Rotate old log files automatically (keep newest 30 logs + managed-processes.json + startup-latest.log).
 try {
  $oldLogs=Get-ChildItem -LiteralPath $taskLogs -File -Filter '*.log' -ErrorAction SilentlyContinue |
   Where-Object { $_.Name -ne 'startup-latest.log' } |
   Sort-Object LastWriteTime -Descending | Select-Object -Skip 30
  foreach($old in $oldLogs) { Remove-Item -LiteralPath $old.FullName -Force -ErrorAction SilentlyContinue }
 } catch {}
 $env:NODE_ENV='production'
 $env:PYTHONUNBUFFERED='1'
 $env:PYTHONIOENCODING='utf-8'
 $env:HF_HOME=Join-Path $taskRoot 'cache\huggingface'
 $env:TORCH_HOME=Join-Path $taskRoot 'cache\torch'
 $env:TORCHINDUCTOR_CACHE_DIR=Join-Path $taskRoot 'cache\torchinductor'
 $env:CUDA_CACHE_PATH=Join-Path $taskRoot 'cache\cuda'
 $taskTmp=Join-Path $taskRoot 'cache\tmp'
 New-Item -ItemType Directory -Force -Path $taskTmp | Out-Null
 $env:TEMP=$taskTmp
 $env:TMP=$taskTmp
 $env:SQLITE_TMPDIR=$taskTmp
 $taskRunTag=Get-Date -Format 'yyyyMMdd-HHmmss'
 $taskPidFile=Join-Path $taskLogs $(if($env:TAVERN_RUN_ID){ 'desktop-processes.json' }else{ 'managed-processes.json' })
 $taskRecords=@()
 function Test-TavernService([string]$taskUrl) {
  # Refused localhost connections otherwise cost about two seconds each on Windows.
  $taskUri=[uri]$taskUrl
  $taskSocket=[Net.Sockets.TcpClient]::new()
  try {
   $taskConnect=$taskSocket.ConnectAsync($taskUri.Host,$taskUri.Port)
   if(-not $taskConnect.Wait(100)) { return $false }
  } catch { return $false } finally { $taskSocket.Dispose() }
  $taskResponse=$null
  try {
   $taskRequest=[Net.HttpWebRequest]::Create($taskUri)
   $taskRequest.Proxy=$null
   $taskRequest.Timeout=750
   $taskRequest.ReadWriteTimeout=750
   $taskResponse=$taskRequest.GetResponse()
   return [int]$taskResponse.StatusCode -eq 200
  } catch { return $false } finally { if($taskResponse) { $taskResponse.Close() } }
 }
 function Read-TavernProcessRecords($taskValue) {
  foreach($taskEntry in $taskValue) {
   if($taskEntry -is [array]) { Read-TavernProcessRecords $taskEntry; continue }
   if($taskEntry.value) { Read-TavernProcessRecords $taskEntry.value; continue }
   if($taskEntry.pid -and $taskEntry.exe -and $taskEntry.startTime) {
    $taskExisting=Get-Process -Id $taskEntry.pid -ErrorAction SilentlyContinue
    if($taskExisting -and $taskExisting.Path -eq $taskEntry.exe -and ([datetime]$taskExisting.StartTime).ToUniversalTime().Ticks -eq ([datetime]$taskEntry.startTime).ToUniversalTime().Ticks) { $taskEntry }
   }
  }
 }
 function Add-TavernProcess([string]$taskName,$taskProcess,[string]$taskExe) {
  if($script:taskRecords.pid -contains $taskProcess.Id) { return }
  $script:taskRecords+=@{name=$taskName;pid=$taskProcess.Id;startTime=([datetime]$taskProcess.StartTime).ToUniversalTime().ToString('o');exe=$taskExe}
 }
 function Save-TavernRecords {
  $taskLive=@(Read-TavernProcessRecords $script:taskRecords)
  ConvertTo-Json -InputObject $taskLive -Depth 4 | Set-Content -LiteralPath ($taskPidFile+'.tmp') -Encoding UTF8
  if (Test-Path -LiteralPath $taskPidFile) { [IO.File]::Replace($taskPidFile+'.tmp',$taskPidFile,$taskPidFile+'.old'); [IO.File]::Delete($taskPidFile+'.old') }
  else { [IO.File]::Move($taskPidFile+'.tmp',$taskPidFile) }
 }
 if(!$env:TAVERN_RUN_ID -and (Test-Path -LiteralPath $taskPidFile)) { $taskRecords=@(Read-TavernProcessRecords (Get-Content -LiteralPath $taskPidFile -Raw | ConvertFrom-Json)) }
 $taskComfy=Join-Path $taskRoot 'ComfyUI_windows_portable'
 $taskPython=Join-Path $taskComfy 'python_embeded\python.exe'
 $taskGateway=Join-Path $taskRoot 'tavern-kit\gateway\server.mjs'
 $taskTavern=Join-Path $taskRoot 'SillyTavern\server.js'
 $taskMain=Join-Path $taskComfy 'ComfyUI\main.py'
 $taskVoice=Join-Path $taskRoot 'tavern-kit\voice\server.py'
 $taskQQ=Join-Path $taskRoot 'tavern-kit\qq\server.mjs'
 $webDataArg=if($env:TAVERN_WEB_DATA_DIR){' --dataRoot "'+[IO.Path]::GetFullPath($env:TAVERN_WEB_DATA_DIR)+'"'}else{''}
 $taskServices=@(
  @{name='gateway';exe=$taskNode;arguments=('"'+$taskGateway+'"');dir=(Join-Path $taskRoot 'tavern-kit');marker=$taskGateway;health="http://127.0.0.1:$($ports.gateway)/health"},
  @{name='sillytavern';exe=$taskNode;arguments=('"'+$taskTavern+'" --port '+$ports.web+' --browserLaunchEnabled false'+$webDataArg);dir=(Join-Path $taskRoot 'SillyTavern');marker=$taskTavern;health="http://127.0.0.1:$($ports.web)/"},
  @{name='qq';exe=$taskNode;arguments=('"'+$taskQQ+'"');dir=(Join-Path $taskRoot 'tavern-kit\qq');marker=$taskQQ;health="http://127.0.0.1:$($ports.bridge)/health"}
 )
 if((Test-Path -LiteralPath $taskPython) -and (Test-Path -LiteralPath $taskMain)) {
  $taskServices+=@{name='comfyui';exe=$taskPython;arguments=('-s "'+$taskMain+'" --windows-standalone-build --disable-auto-launch --listen 127.0.0.1 --port '+$ports.comfy+' --disable-partner-nodes --lowvram --enable-dynamic-vram --preview-method latent2rgb');dir=$taskComfy;marker=$taskMain;health="http://127.0.0.1:$($ports.comfy)/system_stats"}
 } else { Write-TavernProgress 'Optional module comfyui not present; continuing in core chat mode.' }
 $taskVoiceExe=Join-Path $taskRoot 'voice-env\Scripts\python.exe'
 if((Test-Path -LiteralPath $taskVoiceExe) -and (Test-Path -LiteralPath $taskVoice) -and (Test-Path -LiteralPath (Join-Path $taskRoot 'GPT-SoVITS'))) {
  $taskServices+=@{name='voice';exe=$taskVoiceExe;arguments=('-u "'+$taskVoice+'"');dir=(Join-Path $taskRoot 'GPT-SoVITS');marker=$taskVoice;health="http://127.0.0.1:$($ports.voice)/health"}
 } else { Write-TavernProgress 'Optional module voice not present; continuing without local TTS.' }
 foreach ($relative in @('extensions\courtyard-workspace','tavern-kit\search\chrome-extension')) {
  $dir=Join-Path $taskRoot $relative
  if (Test-Path -LiteralPath $dir) {
   $runtimeFile=Join-Path $dir 'runtime.json'
   $runtimeJson=ConvertTo-Json $ports -Compress
   if (!(Test-Path -LiteralPath $runtimeFile) -or [IO.File]::ReadAllText($runtimeFile) -ne $runtimeJson) {
    [IO.File]::WriteAllText($runtimeFile,$runtimeJson,[Text.UTF8Encoding]::new($false))
   }
  }
 }
 foreach($optional in @($taskServices | Where-Object { $_.name -in @('comfyui','voice') })) {
  if (Test-TavernService $optional.health) {
   if ($optional.name -eq 'voice') { $env:TAVERN_SHARED_VOICE='1' } else { $env:TAVERN_SHARED_COMFY='1' }
  }
 }
 function Start-TavernComponent($service) {
  $tag=$service.name+'-'+$taskRunTag
  if ($service.retried) { $tag+='-retry' }
  $process=Start-Process -FilePath $service.exe -ArgumentList $service.arguments -WorkingDirectory $service.dir -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskLogs ($tag+'.out.log')) -RedirectStandardError (Join-Path $taskLogs ($tag+'.err.log')) -PassThru
  $service.started=$process
  if (!$process.HasExited) { Add-TavernProcess $service.name $process $service.exe }
  Save-TavernRecords
  Write-TavernProgress ($service.name+' is starting in the background.')
 }
 foreach($taskService in $taskServices) {
  if(Test-TavernService $taskService.health) { Write-TavernProgress ($taskService.name+' is ready.'); continue }
  if(@($taskRecords | Where-Object { $_.name -eq $taskService.name }).Count) { Write-TavernProgress ('Waiting for the existing '+$taskService.name+' process.'); continue }
  Start-TavernComponent $taskService
 }
 Save-TavernRecords
 # Optional Scheme-B managed external OneBot protocol launch (LuckyLilliaBot / NapCatQQ via tavern-kit\qq\backend.json).
 $taskBackendFile=Join-Path $taskRoot 'tavern-kit\qq\backend.json'
 if(Test-Path -LiteralPath $taskBackendFile) {
  try {
   $taskBackend=Get-Content -LiteralPath $taskBackendFile -Raw | ConvertFrom-Json
   $taskExt=$null
   if($taskBackend.PSObject.Properties['launcher']) { $taskExt=$taskBackend.launcher }
   elseif($taskBackend.PSObject.Properties['napcat']) { $taskExt=$taskBackend.napcat }
   if($taskExt -and ($taskExt.autoStart -ne $false) -and $taskExt.exe) {
    $taskQqDir=Join-Path $taskRoot 'tavern-kit\qq'
    $taskExtExe=if([IO.Path]::IsPathRooted($taskExt.exe)) { $taskExt.exe } else { [IO.Path]::GetFullPath((Join-Path $taskQqDir $taskExt.exe)) }
    $taskExtCwd=if($taskExt.cwd) { if([IO.Path]::IsPathRooted($taskExt.cwd)) { $taskExt.cwd } else { [IO.Path]::GetFullPath((Join-Path $taskQqDir $taskExt.cwd)) } } else { Split-Path -Parent $taskExtExe }
    $taskExtAlive=@(Read-TavernProcessRecords @($taskRecords | Where-Object { $_.name -in @('qq-external','napcat') }))
    $existingExt=Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($taskExtExe)) -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $taskExtExe }
    if($taskExtAlive.Count -or $existingExt) {
     Write-TavernProgress 'external QQ protocol backend is already running.'
    } elseif(Test-Path -LiteralPath $taskExtExe -PathType Leaf) {
     $savedProxy=@{}
     foreach($k in @('HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy','NO_PROXY','no_proxy')) {
      $savedProxy[$k]=[Environment]::GetEnvironmentVariable($k,'Process')
      [Environment]::SetEnvironmentVariable($k,$null,'Process')
     }
     [Environment]::SetEnvironmentVariable('NO_PROXY','*','Process')
     [Environment]::SetEnvironmentVariable('no_proxy','*','Process')
     try {
      $taskExtArgs=@($taskExt.args | Where-Object { $_ -ne $null -and $_ -ne '' })
      # Launch via CreateProcess (UseShellExecute=$false) so Windows Attachment Manager never pops
      # an "Open File - Security Warning" dialog when the workspace inherits Low Mandatory Level.
      $taskExtPsi=[Diagnostics.ProcessStartInfo]::new()
      $taskExtPsi.FileName=$taskExtExe
      $taskExtPsi.WorkingDirectory=$taskExtCwd
      $taskExtPsi.UseShellExecute=$false
      $taskExtPsi.CreateNoWindow=$true
      if($taskExtArgs.Count) {
       $taskExtPsi.Arguments=($taskExtArgs | ForEach-Object {
        $s=[string]$_
        if($s -match '[\s"]') { '"' + ($s -replace '"','\"') + '"' } else { $s }
       }) -join ' '
      }
      $taskExtProc=[Diagnostics.Process]::Start($taskExtPsi)
      Add-TavernProcess 'qq-external' $taskExtProc $taskExtExe
      Save-TavernRecords
      Write-TavernProgress ('external QQ backend started with proxy env stripped: '+(Split-Path -Leaf $taskExtExe))
     } finally {
      foreach($k in $savedProxy.Keys) { [Environment]::SetEnvironmentVariable($k,$savedProxy[$k],'Process') }
     }
    } else {
     Write-TavernProgress ('external QQ backend configured but executable not found: '+$taskExtExe)
    }
   }
  } catch { Write-TavernProgress ('external QQ managed launch skipped: '+$_.Exception.Message) }
 }
 $taskWait=[Diagnostics.Stopwatch]::StartNew()
 $taskPending=@($taskServices)
 $taskChatReady=$false
 $unavailable=@()
 while($taskPending.Count) {
  $taskPending=@($taskPending | Where-Object {
   if(Test-TavernService $_.health) {
    Write-TavernProgress ($_.name+' HTTP ready.')
    $false
   } elseif ($_.started -and $_.started.HasExited) {
    $service=$_
    Write-TavernProgress ($service.name+' exited before ready. See '+$service.name+'-'+$taskRunTag+'*.err.log')
    if (!$service.retried) {
     $service.retried=$true
     Start-TavernComponent $service
     $true
    } elseif ($service.name -in @('comfyui','voice')) {
     $unavailable+=$service.name
     Write-TavernProgress ($service.name+' unavailable after retry. See '+$taskLogs)
     $false
    } else {
     throw ($service.name+' exited before it was ready. See '+$taskLogs)
    }
   } else { $true }
  })
  if(-not $taskChatReady -and 'gateway' -notin $taskPending.name -and 'sillytavern' -notin $taskPending.name -and 'qq' -notin $taskPending.name) {
   $taskChatReady=$true
   Write-TavernProgress 'Chat and subscription bridge are ready.'
   if($env:TAVERN_RUN_ID) { [IO.File]::WriteAllText((Join-Path $taskLogs ('ready-'+$env:TAVERN_RUN_ID)),'') }
  }
  if(-not $taskPending.Count) { break }
  if($taskWait.Elapsed.TotalSeconds -ge $ReadyTimeoutSeconds) { throw ('Still waiting for '+(($taskPending.name)-join ', ')+'. See '+$taskLogs+'. No duplicate process was started; run the launcher again to recheck.') }
  Start-Sleep -Milliseconds 250
 }
 # A Windows venv can use a redirector process; record the actual speech server for shutdown.
 if($taskRecords.name -contains 'voice') {
  try {
   $taskVoiceHealth=Invoke-RestMethod -Uri "http://127.0.0.1:$($ports.voice)/health" -TimeoutSec 3
   $taskVoiceProcess=Get-Process -Id $taskVoiceHealth.pid -ErrorAction Stop
   $taskRecords=@($taskRecords | Where-Object { $_.name -ne 'voice' })
   Add-TavernProcess 'voice' $taskVoiceProcess $taskVoiceProcess.Path
   Save-TavernRecords
  } catch {}
 }
 Write-TavernProgress ('Ready: '+(($taskServices.name | Where-Object { $_ -notin $unavailable }) -join ', '))
} catch {
 Write-TavernProgress ('Startup failed: '+$_.Exception.Message)
 throw
} finally {
 if($taskLock) { $taskMutex.ReleaseMutex() }
 $taskMutex.Dispose()
 $taskHash.Dispose()
}
