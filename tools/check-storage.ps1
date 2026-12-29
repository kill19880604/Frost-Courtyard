param([switch]$IncludeDesktop)
$ErrorActionPreference='Stop'
$F=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
if(!(Test-Path -LiteralPath "$F/App/frost-layout-v1")){throw 'Installed Frost-Courtyard folder required'}
$qa=Join-Path $F 'Cache/S0-QA';[IO.Directory]::CreateDirectory($qa)|Out-Null
$env:TMP=$env:TEMP=$qa
$env:PATH="$F\App\node;C:\Program Files\Git\cmd;$env:PATH"
& "$F/Source/tools/prepare-dev-layout.ps1"
& "$F/App/node/node.exe" "$F/Source/tavern-kit/verify.mjs"
if($LASTEXITCODE -ne 0){throw 'Project verification failed'}
$tests=@(Get-ChildItem -LiteralPath "$F/Source/tools" -Filter '*.test.mjs' -File | ForEach-Object FullName)
& "$F/App/node/node.exe" --test @tests
if($LASTEXITCODE -ne 0){throw 'Storage/handoff verification failed'}
& "$F/App/node/node.exe" "$F/Docs/Operations/release-slots.mjs" verify
if($LASTEXITCODE -ne 0){throw 'Installation invariant mismatch'}
if($IncludeDesktop){& "$F/Source/tools/verify-installed-storage.ps1"}
