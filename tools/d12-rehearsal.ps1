# WorkRoot must be a NEW local QA location. This rehearsal never writes to App, Data or either source Git index.
[CmdletBinding()]param([Parameter(Mandatory)][ValidateSet('Freeze','Build','Compare')][string]$Action,
 [Parameter(Mandatory)][string]$WorkRoot,[ValidateSet('first','second')][string]$Run='first',
 [string]$NodeExe=(Get-Command node.exe).Source,[string]$ApprovedPublicObjectSource,[string]$VerifiedColdPairRoot,[int]$Jobs=2)
$ErrorActionPreference='Stop';$src=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'));$w=[IO.Path]::GetFullPath($WorkRoot)
if($w -eq $src -or $w.StartsWith($src+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Use a fresh QA directory outside Source.'}
function Run-OK([string]$Exe,[string[]]$A){& $Exe @A;if($LASTEXITCODE -ne 0){throw "$([IO.Path]::GetFileName($Exe)) returned $LASTEXITCODE"}}
$node=(Get-Item -LiteralPath $NodeExe).FullName;$npm=Join-Path (Split-Path -Parent $node) 'node_modules/npm/bin/npm-cli.js'
$git=if(Test-Path 'C:/Program Files/Git/cmd/git.exe'){'C:/Program Files/Git/cmd/git.exe'}else{'git'}
$env:Path="$(Split-Path -Parent $node);$(Split-Path -Parent $git);$env:Path"
if($Action -eq 'Freeze'){
 if(Test-Path -LiteralPath $w){throw 'Choose a new rehearsal root.'}
 [IO.Directory]::CreateDirectory($w)|Out-Null
 Run-OK $node @((Join-Path $src 'tools/d12-st-inputs.mjs'),'check-working')
 Run-OK $node @((Join-Path $src 'tools/d12-clean-snapshot.mjs'),(Join-Path $w 'freeze'))
 return
}
$freeze=Join-Path $w 'freeze'
$receipt=Get-Content -LiteralPath "$freeze/.frost-source.json" -Raw|ConvertFrom-Json -AsHashtable
if($receipt.source -ne 'working-tree-snapshot'){throw 'Missing a reviewed frozen-input receipt'}
if($Action -eq 'Compare'){
 foreach($r in 'first','second'){Run-OK $node @((Join-Path $src 'tools/d12-receipt.mjs'),'check',(Join-Path $w "$r-package"))}
 Run-OK $node @((Join-Path $src 'tools/d12-receipt.mjs'),'compare',(Join-Path $w 'first-package'),(Join-Path $w 'second-package'))
 return
}
$dir=Join-Path $w $Run;if(Test-Path -LiteralPath $dir){throw 'Cannot merge over a previously attempted build.'}
Copy-Item -LiteralPath $freeze -Destination $dir -Recurse
foreach($k in $receipt.files.Keys){if((Get-FileHash -LiteralPath (Join-Path $dir $k) -Algorithm SHA256).Hash -ne $receipt.files[$k]){throw "Source snapshot drifted: $k"}}
$lock=Get-Content -LiteralPath "$dir/deployment/release-inputs/build-inputs.lock.json" -Raw|ConvertFrom-Json
if((& $node -v) -ne ('v'+$lock.node) -or (& $node $npm -v) -ne $lock.npm -or (rustc -V) -notmatch [regex]::Escape('rustc '+$lock.rust+' ')){throw 'Pinned build tool version mismatch.'}
# Git may read the exact public upstream commit from a local object store to avoid a network fetch.
# No files from that working tree, dirty fork commit or its refs are used as checkout sources.
$origin=if($ApprovedPublicObjectSource){(Get-Item -LiteralPath $ApprovedPublicObjectSource).FullName}else{$lock.st.repository}
$st=Join-Path $dir 'SillyTavern'
Run-OK $git @('init','--quiet',$st)
Run-OK $git @('-C',$st,'fetch','--quiet','--no-tags','--depth=1',$origin,$lock.st.upstream)
Run-OK $git @('-C',$st,'-c','core.autocrlf=false','checkout','--quiet','--detach','FETCH_HEAD')
$env:TEMP=$env:TMP=Join-Path $w "$Run-tmp";[IO.Directory]::CreateDirectory($env:TEMP)|Out-Null
$env:SOURCE_DATE_EPOCH=(& $git -C $st show -s '--format=%ct' HEAD).Trim()
$env:CARGO_TARGET_DIR=Join-Path $w "$Run-target"
$env:RUSTFLAGS=('--remap-path-prefix="'+$dir+'=/frost" -C link-arg=/Brepro')
# Prefer the encoded form so paths containing spaces remain a single rustc argument.
Remove-Item Env:RUSTFLAGS
# native-path-policy-v2: broad user root plus exact registry/compiler/source/target; do not log personal roots.
$nativeHome=if($env:FROST_BUILD_PERSONAL_ROOT){$env:FROST_BUILD_PERSONAL_ROOT}else{[Environment]::GetFolderPath([Environment+SpecialFolder]::UserProfile)}
$cargoHome=if($env:CARGO_HOME){$env:CARGO_HOME}else{Join-Path $nativeHome '.cargo'}
$rustBin=(Get-Command rustc.exe -ErrorAction Stop).Source;$rustRoot=Split-Path (Split-Path $rustBin -Parent) -Parent
$env:CARGO_ENCODED_RUSTFLAGS=(& $node (Join-Path $dir 'tools/d12-native-privacy.mjs') flags $nativeHome $dir $env:CARGO_TARGET_DIR $cargoHome $rustRoot)
if($LASTEXITCODE -or !$env:CARGO_ENCODED_RUSTFLAGS){throw 'Could not fix anonymous native build paths.'}
$env:TAVERN_QQ_BACKEND='external';$env:TAVERN_SKIP_EXTERNAL_QQ='1'
Push-Location $dir
try{
 Run-OK $node @('tools/d12-st-inputs.mjs','prepare');Run-OK $node @('tools/d12-test-media.mjs')
 foreach($p in 'tavern-kit','SillyTavern','desktop-app'){Run-OK $node @($npm,'ci','--prefix',$p,'--ignore-scripts','--no-audit','--no-fund')}
 if($VerifiedColdPairRoot){
  $prior=(Get-Item -LiteralPath $VerifiedColdPairRoot).FullName
  $proof=& $node tools/d12-host-inputs.mjs $prior $dir
  if($LASTEXITCODE -ne 0){throw 'Cannot reuse nonidentical build inputs or two different cold binary outputs.'}
  $proof|Set-Content -LiteralPath (Join-Path $w "$Run-host-equivalence.json") -Encoding utf8NoBOM
  $hostExe=Join-Path $prior "$Run-target/release/frost-courtyard.exe"
 }else{
 Run-OK 'cargo' @('build','--release','--features','custom-protocol','--offline','--locked','--jobs',$Jobs,'--manifest-path','desktop-app/src-tauri/Cargo.toml')
 $hostExe=Join-Path $env:CARGO_TARGET_DIR 'release/frost-courtyard.exe'
 }
 Run-OK $node @('tools/d12-native-privacy.mjs','scan',$hostExe,$nativeHome)
 Copy-Item -LiteralPath $hostExe -Destination 'Frost Courtyard.exe'
 # Two real compiles rotate a legitimate previous copy for the corruption/rollback gate.
 Run-OK $node @('tavern-kit/build-st-assets.mjs');Run-OK $node @('tavern-kit/build-st-assets.mjs')
 Run-OK $node @('tools/d12-st-inputs.mjs','check')
 Run-OK $node @('--test','tools/d12-release.test.mjs','tools/d12-native-privacy.test.mjs','tools/d12-slot.test.mjs','tools/d12-frozen-adapter.test.mjs','tools/d12-text.test.mjs','tools/storage-layout.test.mjs')
 & (Join-Path $src 'tools/d12-bounded-verify.ps1') -NodeExe $node -Source $dir
 & ./tools/d12-package.ps1 -Mode QA -HostFile $hostExe -NodeExe $node -Output (Join-Path $w "$Run-package")
 Run-OK $node @('tools/d12-receipt.mjs','check',(Join-Path $w "$Run-package"))
}finally{Pop-Location}
