param([switch]$NoBrowser, [int]$ReadyTimeoutSeconds=180)
$ErrorActionPreference='Stop'
$taskRoot=$PSScriptRoot
$taskLogs=Join-Path $taskRoot 'logs'
New-Item -ItemType Directory -Force -Path $taskLogs | Out-Null
$taskElapsed=[Diagnostics.Stopwatch]::StartNew()
$taskHash=[System.Security.Cryptography.SHA256]::Create()
$taskHashText=[BitConverter]::ToString($taskHash.ComputeHash([Text.Encoding]::UTF8.GetBytes($taskRoot.ToLowerInvariant()))).Replace('-','').Substring(0,20)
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
 $taskRunTag=Get-Date -Format 'yyyyMMdd-HHmmss'
 $taskPidFile=Join-Path $taskLogs 'managed-processes.json'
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
 function Open-TavernBrowser {
  if($NoBrowser) { return }
  $taskBrowser = foreach($taskPath in @(
   'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'
   'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'
   'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'
  )) {
   $taskKey=Get-Item -LiteralPath $taskPath -ErrorAction SilentlyContinue
   if($taskKey) {
    $taskCandidate=$taskKey.GetValue('')
    if($taskCandidate -and (Test-Path -LiteralPath $taskCandidate -PathType Leaf)) { $taskCandidate; break }
   }
  }
  if(-not $taskBrowser) {
   $taskBrowser = @($env:ProgramW6432, $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) |
    Where-Object { $_ } | ForEach-Object { Join-Path $_ 'Google\Chrome\Application\chrome.exe' } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
  }
  if(-not $taskBrowser) { Write-Warning 'Google Chrome was not found. Open http://127.0.0.1:8000/ in Chrome once installed.'; return }
  try { Start-Process -FilePath $taskBrowser -ArgumentList 'http://127.0.0.1:8000/' -WindowStyle Normal }
  catch { Write-Warning ('Could not open Chrome. Open http://127.0.0.1:8000/ in Chrome. '+$_.Exception.Message) }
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
  ConvertTo-Json -InputObject $taskLive -Depth 4 | Set-Content -LiteralPath $taskPidFile -Encoding UTF8
 }
 if(Test-Path -LiteralPath $taskPidFile) { $taskRecords=@(Read-TavernProcessRecords (Get-Content -LiteralPath $taskPidFile -Raw | ConvertFrom-Json)) }
 $taskComfy=Join-Path $taskRoot 'ComfyUI_windows_portable'
 $taskPython=Join-Path $taskComfy 'python_embeded\python.exe'
 $taskGateway=Join-Path $taskRoot 'tavern-kit\gateway\server.mjs'
 $taskTavern=Join-Path $taskRoot 'SillyTavern\server.js'
 $taskMain=Join-Path $taskComfy 'ComfyUI\main.py'
 $taskVoice=Join-Path $taskRoot 'tavern-kit\voice\server.py'
 $taskQQ=Join-Path $taskRoot 'tavern-kit\qq\server.mjs'
 $taskServices=@(
  @{name='gateway';exe=$taskNode;arguments=('"'+$taskGateway+'"');dir=(Join-Path $taskRoot 'tavern-kit');marker=$taskGateway;health='http://127.0.0.1:9090/health'},
  @{name='sillytavern';exe=$taskNode;arguments=('"'+$taskTavern+'"');dir=(Join-Path $taskRoot 'SillyTavern');marker=$taskTavern;health='http://127.0.0.1:8000/'},
  @{name='qq';exe=$taskNode;arguments=('"'+$taskQQ+'"');dir=(Join-Path $taskRoot 'tavern-kit\qq');marker=$taskQQ;health='http://127.0.0.1:9190/health'}
 )
 if((Test-Path -LiteralPath $taskPython) -and (Test-Path -LiteralPath $taskMain)) {
  $taskServices+=@{name='comfyui';exe=$taskPython;arguments=('-s "'+$taskMain+'" --windows-standalone-build --disable-auto-launch --listen 127.0.0.1 --port 8188 --disable-partner-nodes --lowvram --enable-dynamic-vram --preview-method latent2rgb');dir=$taskComfy;marker=$taskMain;health='http://127.0.0.1:8188/system_stats'}
 } else { Write-TavernProgress 'Optional module comfyui not present; continuing in core chat mode.' }
 $taskVoiceExe=Join-Path $taskRoot 'voice-env\Scripts\python.exe'
 if((Test-Path -LiteralPath $taskVoiceExe) -and (Test-Path -LiteralPath $taskVoice) -and (Test-Path -LiteralPath (Join-Path $taskRoot 'GPT-SoVITS'))) {
  $taskServices+=@{name='voice';exe=$taskVoiceExe;arguments=('-u "'+$taskVoice+'"');dir=(Join-Path $taskRoot 'GPT-SoVITS');marker=$taskVoice;health='http://127.0.0.1:9880/health'}
 } else { Write-TavernProgress 'Optional module voice not present; continuing without local TTS.' }
 # Reuse our processes while they are importing, before their HTTP port is ready.
 try { $taskInventory=@(Get-CimInstance Win32_Process -Filter "name = 'python.exe' OR name = 'node.exe'") } catch { $taskInventory=@() }
 # QQ runs the same server.js with its own data root; it is not the main chat server.
 $taskWorkerPids=@($taskInventory | Where-Object {
  $_.CommandLine -and $_.CommandLine.IndexOf($taskTavern,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and $_.CommandLine -match '(?i)(?:^|\s)--dataRoot(?:\s|=)'
 } | Select-Object -ExpandProperty ProcessId)
 $taskRecords=@($taskRecords | Where-Object { $_.name -ne 'sillytavern' -or $_.pid -notin $taskWorkerPids })
 foreach($taskService in $taskServices) {
  foreach($taskEntry in $taskInventory) {
   if($taskService.name -eq 'sillytavern' -and $taskEntry.ProcessId -in $taskWorkerPids) { continue }
   if($taskEntry.ExecutablePath -eq $taskService.exe -and $taskEntry.CommandLine -and $taskEntry.CommandLine.IndexOf($taskService.marker,[StringComparison]::OrdinalIgnoreCase) -ge 0) {
    $taskExisting=Get-Process -Id $taskEntry.ProcessId -ErrorAction SilentlyContinue
    if($taskExisting) { Add-TavernProcess $taskService.name $taskExisting $taskService.exe }
   }
  }
  if(Test-TavernService $taskService.health) { Write-TavernProgress ($taskService.name+' is ready.'); continue }
  if(@($taskRecords | Where-Object { $_.name -eq $taskService.name }).Count) { Write-TavernProgress ('Waiting for the existing '+$taskService.name+' process.'); continue }
  $taskProcess=Start-Process -FilePath $taskService.exe -ArgumentList $taskService.arguments -WorkingDirectory $taskService.dir -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskLogs ($taskService.name+'-'+$taskRunTag+'.out.log')) -RedirectStandardError (Join-Path $taskLogs ($taskService.name+'-'+$taskRunTag+'.err.log')) -PassThru
  Add-TavernProcess $taskService.name $taskProcess $taskService.exe
  Save-TavernRecords
  Write-TavernProgress ($taskService.name+' is starting in the background.')
 }
 Save-TavernRecords
 $taskWait=[Diagnostics.Stopwatch]::StartNew()
 $taskPending=@($taskServices)
 $taskChatReady=$false
 while($taskPending.Count) {
  $taskPending=@($taskPending | Where-Object {
   if(Test-TavernService $_.health) { Write-TavernProgress ($_.name+' HTTP ready.'); $false } else { $true }
  })
  if(-not $taskChatReady -and 'gateway' -notin $taskPending.name -and 'sillytavern' -notin $taskPending.name) {
   $taskChatReady=$true
   Write-TavernProgress 'Chat and subscription bridge are ready.'
   if(-not $NoBrowser) {
    if($taskPending.Count) { Write-TavernProgress 'Opening Chrome. Image and speech services continue starting in the background.' }
    else { Write-TavernProgress 'Opening Chrome.' }
   }
   Open-TavernBrowser
  }
  if(-not $taskPending.Count) { break }
  foreach($taskService in $taskPending) {
   $taskAlive=@(Read-TavernProcessRecords @($taskRecords | Where-Object { $_.name -eq $taskService.name }))
   if(-not $taskAlive.Count) { throw ($taskService.name+' exited before it was ready. See the newest '+$taskService.name+' log in '+$taskLogs) }
  }
  if($taskWait.Elapsed.TotalSeconds -ge $ReadyTimeoutSeconds) { throw ('Still waiting for '+(($taskPending.name)-join ', ')+'. See '+$taskLogs+'. No duplicate process was started; run the launcher again to recheck.') }
  Start-Sleep -Milliseconds 250
 }
 # A Windows venv can use a redirector process; record the actual speech server for shutdown.
 if($taskServices.name -contains 'voice') {
  try {
   $taskVoiceHealth=Invoke-RestMethod -Uri 'http://127.0.0.1:9880/health' -TimeoutSec 3
   $taskVoiceProcess=Get-Process -Id $taskVoiceHealth.pid -ErrorAction Stop
   $taskRecords=@($taskRecords | Where-Object { $_.name -ne 'voice' })
   Add-TavernProcess 'voice' $taskVoiceProcess $taskVoiceProcess.Path
   Save-TavernRecords
  } catch {}
 }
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
    if($taskExtAlive.Count) {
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
      $taskExtProc=if($taskExtArgs.Count) {
       Start-Process -FilePath $taskExtExe -ArgumentList $taskExtArgs -WorkingDirectory $taskExtCwd -WindowStyle Minimized -PassThru
      } else {
       Start-Process -FilePath $taskExtExe -WorkingDirectory $taskExtCwd -WindowStyle Minimized -PassThru
      }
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
 Write-TavernProgress 'Ready: chat, subscription bridge, local image generation, and local speech are responding.'
} finally {
 if($taskLock) { $taskMutex.ReleaseMutex() }
 $taskMutex.Dispose()
 $taskHash.Dispose()
}
