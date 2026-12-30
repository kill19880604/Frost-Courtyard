# Build a fresh side-by-side distribution. Never promotes a slot or publishes anything.
[CmdletBinding()]param(
 [Parameter(Mandatory)][ValidateSet('QA','SignedRelease')][string]$Mode,
 [Parameter(Mandatory)][string]$HostFile, [Parameter(Mandatory)][string]$Output,
 [Parameter(Mandatory)][string]$NodeExe, [string]$ExpectedThumbprint
)
$ErrorActionPreference='Stop'
$source=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$lock=Get-Content (Join-Path $source 'deployment/release-inputs/build-inputs.lock.json') -Raw -Encoding utf8|ConvertFrom-Json
$dest=[IO.Path]::GetFullPath($Output); if(Test-Path -LiteralPath $dest){throw 'Use a new, unoccupied staging directory.'}
$hostPath=(Get-Item -LiteralPath $HostFile).FullName;$nodePath=(Get-Item -LiteralPath $NodeExe).FullName
& $nodePath (Join-Path $source 'tools/d12-st-inputs.mjs') check | Out-Host;if($LASTEXITCODE -ne 0){throw 'Source inputs differ from the release lock.'}
$nodeTrust=Get-AuthenticodeSignature -LiteralPath $nodePath
if($nodeTrust.Status -ne 'Valid' -or (Get-FileHash -LiteralPath $nodePath -Algorithm SHA256).Hash -ne $lock.nodeWindowsX64Sha256 -or (& $nodePath -v) -ne ('v'+$lock.node)){throw 'Pinned Windows Node distribution or its trusted signature differs.'}
$personal=if($env:FROST_BUILD_PERSONAL_ROOT){$env:FROST_BUILD_PERSONAL_ROOT}else{[Environment]::GetFolderPath([Environment+SpecialFolder]::UserProfile)}
& $nodePath (Join-Path $source 'tools/d12-native-privacy.mjs') scan $hostPath $personal
if($LASTEXITCODE){throw 'Host contains a real builder home path, despite repeatability. Refusing to package.'}
$npmRoot=Split-Path -Parent $nodePath;$license=Join-Path $npmRoot 'LICENSE';$cli=Join-Path $npmRoot 'node_modules/npm/bin/npm-cli.js'
if(!(Test-Path -LiteralPath $license) -or !(Test-Path -LiteralPath $cli) -or (& $nodePath $cli -v) -ne $lock.npm){throw 'Pinned Node license or npm is missing.'}
if($Mode -eq 'SignedRelease'){
 & "$PSScriptRoot/d12-publisher.ps1" Verify -File $hostPath -ExpectedThumbprint $ExpectedThumbprint | Out-Host
}else{Write-Host 'Unsigned QA is NOT a trusted release and must not be published.'}
& $nodePath (Join-Path $source 'tavern-kit/stage-release.mjs') $dest ("--host="+$hostPath)
if($LASTEXITCODE -ne 0){throw 'Assembly failed. Do not promote a partial package.'}
[IO.Directory]::CreateDirectory((Join-Path $dest 'node'))|Out-Null;Copy-Item -LiteralPath $nodePath -Destination (Join-Path $dest 'node/node.exe');Copy-Item -LiteralPath $license -Destination (Join-Path $dest 'node/LICENSE')
foreach($pkg in 'tavern-kit','SillyTavern'){& $nodePath $cli ci --omit=dev --ignore-scripts --no-audit --no-fund --prefix (Join-Path $dest $pkg);if($LASTEXITCODE -ne 0){throw "Locked dependency install failed: $pkg"}}
$hub=Join-Path $dest 'SillyTavern/data/default-user/extensions';[IO.Directory]::CreateDirectory($hub)|Out-Null
# Install-time only: traversal into a junction is not a portable ZIP representation.
& $nodePath (Join-Path $dest 'tavern-kit/build-st-assets.mjs');if($LASTEXITCODE -ne 0){throw 'ST prebuild failed.'}
& $nodePath (Join-Path $source 'tools/d12-default-config.mjs') (Join-Path $dest 'SillyTavern');if($LASTEXITCODE -ne 0){throw 'Default config generation failed.'}
& $nodePath (Join-Path $source 'tools/programs-b-cold-import.mjs') $dest full;if($LASTEXITCODE -ne 0){throw 'Actual managed ST Node cold import failed. Refusing release.'}
Copy-Item -LiteralPath (Join-Path $source 'tools/d12-initialize-portable.ps1') -Destination (Join-Path $dest 'Initialize-Portable.ps1')
if($Mode -eq 'SignedRelease'){& "$PSScriptRoot/d12-publisher.ps1" Verify -File (Join-Path $dest 'Frost Courtyard.exe') -ExpectedThumbprint $ExpectedThumbprint|Out-Host}
& $nodePath (Join-Path $source 'tools/d12-receipt.mjs') write $dest $Mode
if($LASTEXITCODE -ne 0){throw 'Portable inventory gate failed.'}
