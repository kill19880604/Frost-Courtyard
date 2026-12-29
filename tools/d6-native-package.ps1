# QA assembly only; run under the normal Windows policy, from an approved source.
# This builds a disposable candidate, NOT a Programs installation or launch authorization.
[CmdletBinding()]param(
 [Parameter(Mandatory)][string]$FrozenSource,
 [Parameter(Mandatory)][string]$ColdPair,
 [Parameter(Mandatory)][string]$NodeSdkArchive,
 [Parameter(Mandatory)][string]$NpmCache,
 [Parameter(Mandatory)][string]$FreshLane,
 [ValidateSet('first','second')][string]$Run='first'
)
$ErrorActionPreference='Stop'
function Require-OK([string]$step) {if($LASTEXITCODE -ne 0){throw "$step failed; do not promote this candidate."}}
function Normal-File([string]$p){$f=Get-Item -LiteralPath $p -Force;if($f.PSIsContainer -or $f.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Expected an ordinary file.'};$f.FullName}
$src=(Get-Item -LiteralPath $FrozenSource).FullName;$pair=(Get-Item -LiteralPath $ColdPair).FullName
$out=[IO.Path]::GetFullPath($FreshLane);if(Test-Path -LiteralPath $out){throw 'A new empty QA lane is required.'}
foreach($p in $src,$pair,$out){if($p -match '(?i)\\(?:Programs\\Frost Courtyard|Data|Models)(?:\\|$)'){throw 'Production/managed directories are not build workspaces.'}}
$receipt=Get-Content -LiteralPath (Normal-File (Join-Path $src '.frost-source.json')) -Raw -Encoding utf8|ConvertFrom-Json -AsHashtable
$locks=Get-Content -LiteralPath (Join-Path $src 'deployment/release-inputs/build-inputs.lock.json') -Raw -Encoding utf8|ConvertFrom-Json
$official=Get-Content -LiteralPath (Join-Path $src 'deployment/Build-B/upstream-build-sources.lock.json') -Raw -Encoding utf8|ConvertFrom-Json
if($receipt.schema -ne 1 -or !$receipt.sourceDigest -or !$receipt.files.Count){throw 'An identified clean source snapshot is required.'}
foreach($item in $receipt.files.GetEnumerator()){
 if($item.Key -match '(?:^|[/\\])\.\.(?:[/\\]|$)|^[A-Z]:|^[/\\]'){throw 'Unsafe source ledger path.'}
 if((Get-FileHash -Algorithm SHA256 -LiteralPath (Normal-File (Join-Path $src $item.Key))).Hash -ne $item.Value){throw "Frozen input drifted: $($item.Key)"}
}
if((Get-FileHash -LiteralPath (Join-Path $src 'tavern-kit/package-lock.json') -Algorithm SHA256).Hash -ne $locks.locks.'tavern-kit/package-lock.json'){throw 'New bridge deps must be independently frozen into the build lock first.'}
$zip=Normal-File $NodeSdkArchive
if((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $official.node.zipSha256){throw 'Node release archive does not match the independently pinned official digest.'}
[IO.Directory]::CreateDirectory($out)|Out-Null
Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $out sdk)
$sdk=Join-Path $out ("sdk/node-v"+$locks.node+"-win-x64");$node=Normal-File (Join-Path $sdk node.exe);$npm=Normal-File (Join-Path $sdk 'node_modules/npm/bin/npm-cli.js')
if((Get-AuthenticodeSignature -LiteralPath $node).Status -ne 'Valid' -or (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -ne $locks.nodeWindowsX64Sha256 -or (& $node -v) -ne ('v'+$locks.node) -or (& $node $npm -v) -ne $locks.npm){throw 'Official Node/npm identity check failed.'}
$hostCheck=& $node (Join-Path $src 'tools/d12-host-inputs.mjs') $pair $src;Require-OK 'Cold pair compared to frozen desktop and toolchain'
$hostRecord=$hostCheck|ConvertFrom-Json;$hostFile=Normal-File (Join-Path $pair ($Run+'-target/release/frost-courtyard.exe'))
if(!$hostRecord.separateFiles -or ((Get-FileHash -LiteralPath $hostFile -Algorithm SHA256).Hash -ne $hostRecord.hostSha256)){throw 'Host is not the identified pair result.'}
& $node (Join-Path $src 'tools/d12-native-privacy.mjs') scan $hostFile ([Environment]::GetFolderPath('UserProfile'));Require-OK 'Desktop private-path check'
$dest=Join-Path $out program
& $node --disable-warning=ExperimentalWarning --experimental-vm-modules (Join-Path $src 'tools/d6-native-projection.mjs') stage $dest;Require-OK 'Positive native graph'
# Reconcile the enumerated native inputs with the separate, previously frozen source inventory.
$native=Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $dest 'tavern-kit/native-workspace/source-inventory.json')|ConvertFrom-Json -AsHashtable
foreach($row in $native.files.GetEnumerator()){if($receipt.files[$row.Key] -ne $row.Value){throw "Native source outside the frozen review: $($row.Key)"}}
[IO.Directory]::CreateDirectory((Join-Path $dest node))|Out-Null
Copy-Item -LiteralPath $hostFile -Destination (Join-Path $dest 'Frost Courtyard.exe')
Copy-Item -LiteralPath $node -Destination (Join-Path $dest node/node.exe)
Copy-Item -LiteralPath (Normal-File (Join-Path $sdk LICENSE)) -Destination (Join-Path $dest node/LICENSE)
& $node $npm ci --ignore-scripts --offline --no-audit --no-fund --cache $NpmCache --prefix (Join-Path $dest tavern-kit);Require-OK 'Native locked runtime dependencies'
& $node (Join-Path $src 'tools/d6-native-cold.mjs') $dest (Join-Path $dest node/node.exe);Require-OK 'Cold Frost services, native libraries and offline WASM'
& $node (Join-Path $src 'tools/d12-receipt.mjs') write-native $dest QA;Require-OK 'Native inventory'
& $node (Join-Path $src 'tools/d12-receipt.mjs') check $dest;Require-OK 'Post-hash inventory'
Write-Output 'Native low-risk QA assembly finished. Nothing was installed or started; G2/normal Shell and release trust are separate.'
