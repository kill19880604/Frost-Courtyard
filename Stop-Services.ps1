$ErrorActionPreference = 'Stop'
$logs = if ($env:TAVERN_DATA_DIR) { Join-Path $env:TAVERN_DATA_DIR 'logs' } else { Join-Path $PSScriptRoot 'logs' }
$desktop = Join-Path $logs 'desktop.json'
if (Test-Path -LiteralPath $desktop) {
    $state = Get-Content -LiteralPath $desktop -Encoding UTF8 -Raw | ConvertFrom-Json
    $supervisor = Get-Process -Id $state.pid -ErrorAction SilentlyContinue
    if ($state.run -match '^[a-f0-9]{32}$' -and $supervisor -and $supervisor.StartTime.ToUniversalTime().Ticks -eq ([datetime]$state.created).ToUniversalTime().Ticks) {
        [IO.File]::WriteAllText((Join-Path $logs ('stop-'+$state.run)),'')
        if (!$supervisor.WaitForExit(30000)) { throw 'Desktop shutdown timed out.' }
        $result = Get-Content -LiteralPath (Join-Path $logs 'last-exit.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($result.error -or $result.remaining.Count -or $result.run -ne $state.run) { throw ('Incomplete exit: '+$result.error) }
        Write-Host 'All owned services have exited.'
        return
    }
}
$taskPidFile = Join-Path $logs 'managed-processes.json'
if (-not (Test-Path -LiteralPath $taskPidFile)) {
    Write-Host 'No services started by this launcher were recorded.'
    exit 0
}

function Read-TavernProcessRecords($taskValue) {
    foreach ($taskEntry in $taskValue) {
        if ($taskEntry -is [array]) { Read-TavernProcessRecords $taskEntry; continue }
        if ($taskEntry.value) { Read-TavernProcessRecords $taskEntry.value; continue }
        if ($taskEntry.pid -and $taskEntry.exe -and $taskEntry.startTime) { $taskEntry }
    }
}

function Test-PortListening([int]$port) {
    $client = [Net.Sockets.TcpClient]::new()
    try {
        $conn = $client.ConnectAsync('127.0.0.1', $port)
        return $conn.Wait(150) -and $client.Connected
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

$managedPorts = [ordered]@{
    gateway     = 9090
    sillytavern = 8000
    comfyui     = 8188
    voice       = 9880
    qq          = 9190
}

foreach ($key in @($managedPorts.Keys)) {
    $name = @{sillytavern='WEB';gateway='GATEWAY';qq='BRIDGE';comfyui='COMFY';voice='VOICE'}[$key]
    $value = [Environment]::GetEnvironmentVariable('TAVERN_'+$name+'_PORT')
    if ($value) { $managedPorts[$key]=[int]$value }
}
$stopped = [System.Collections.Generic.List[string]]::new()
$stillRunning = [System.Collections.Generic.List[string]]::new()
$warnings = [System.Collections.Generic.List[string]]::new()

$taskRecordData = Get-Content -LiteralPath $taskPidFile -Raw | ConvertFrom-Json
foreach ($taskRecord in @(Read-TavernProcessRecords $taskRecordData | Sort-Object { $_.name -ne 'qq' })) {
    $taskProcess = Get-Process -Id $taskRecord.pid -ErrorAction SilentlyContinue
    if (-not $taskProcess) { continue }
    $taskActualStart = ([datetime]$taskProcess.StartTime).ToUniversalTime()
    $taskExpectedStart = ([datetime]$taskRecord.startTime).ToUniversalTime()
    if ($taskActualStart.Ticks -ne $taskExpectedStart.Ticks) { continue }
    if ($taskProcess.Path -ne $taskRecord.exe) { continue }

    if ($taskRecord.name -eq 'qq') {
        try {
            Invoke-RestMethod -Uri "http://127.0.0.1:$($managedPorts.qq)/api/shutdown" -Method Post -Headers @{ Origin = "http://127.0.0.1:$($managedPorts.sillytavern)" } -ContentType 'application/json' -Body '{}' -TimeoutSec 15 | Out-Null
            Write-Host 'QQ and its background runtime stopped.'
            $stopped.Add('qq')
        } catch {
            $msg = 'QQ is busy or its managed processes could not stop cleanly. Stop QQ tasks in the QQ page first.'
            Write-Host $msg
            $warnings.Add($msg)
            $stillRunning.Add('qq')
        }
        continue
    }

    if ($taskRecord.name -in @('qq-external', 'napcat')) {
        try {
            & taskkill.exe /PID $taskProcess.Id /T /F 2>$null | Out-Null
            Write-Host ($taskRecord.name + ' stopped.')
            $stopped.Add($taskRecord.name)
        } catch {
            $msg = ($taskRecord.name + ' failed to stop: ' + $_.Exception.Message)
            Write-Host $msg
            $warnings.Add($msg)
            $stillRunning.Add($taskRecord.name)
        }
        continue
    }

    if ($taskRecord.name -eq 'comfyui') {
        try {
            $taskQueue = Invoke-RestMethod -Uri "http://127.0.0.1:$($managedPorts.comfyui)/queue" -TimeoutSec 3
            if ($taskQueue.queue_running.Count -or $taskQueue.queue_pending.Count) {
                $msg = 'ComfyUI is generating. Wait for it to finish before stopping.'
                Write-Host $msg
                $warnings.Add($msg)
                $stillRunning.Add('comfyui')
                continue
            }
            # Best-effort model & memory unload before terminating ComfyUI.
            try {
                Invoke-RestMethod -Uri "http://127.0.0.1:$($managedPorts.comfyui)/free" -Method Post -ContentType 'application/json' -Body '{"unload_models":true,"free_memory":true}' -TimeoutSec 5 | Out-Null
            } catch {}
        } catch {}
    }

    if ($taskRecord.name -eq 'voice') {
        try {
            $taskSpeech = Invoke-RestMethod -Uri "http://127.0.0.1:$($managedPorts.voice)/health" -TimeoutSec 3
            if ($taskSpeech.busy) {
                $msg = 'Speech is generating. Stop it in the voice panel before stopping this service.'
                Write-Host $msg
                $warnings.Add($msg)
                $stillRunning.Add('voice')
                continue
            }
        } catch {}
    }

    try {
        Stop-Process -Id $taskProcess.Id -ErrorAction Stop
        Write-Host ($taskRecord.name + ' stopped.')
        $stopped.Add($taskRecord.name)
    } catch {
        $msg = ($taskRecord.name + ' failed to stop: ' + $_.Exception.Message)
        Write-Host $msg
        $warnings.Add($msg)
        $stillRunning.Add($taskRecord.name)
    }
}

# Wait briefly for stopped processes to release ports, then verify all 5 managed ports.
Start-Sleep -Milliseconds 900
foreach ($entry in $managedPorts.GetEnumerator()) {
    if ((Test-PortListening $entry.Value) -and -not $stillRunning.Contains($entry.Key)) {
        $stillRunning.Add("$($entry.Key)(port $($entry.Value))")
    }
}

if ($stopped.Count) { Write-Host ('Stopped: ' + ($stopped -join ', ')) }
if ($stillRunning.Count) {
    Write-Host ('Still running: ' + ($stillRunning -join ', '))
    exit 1
}
Write-Host 'All managed services stopped cleanly.'
exit 0
