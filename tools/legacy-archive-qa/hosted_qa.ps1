# Isolated historical S0 QA only; no old Git installer, application launch, private data or production action.
[CmdletBinding()]param([Parameter(Mandatory)][string]$OldCheckout,[Parameter(Mandatory)][string]$NewCheckout,[Parameter(Mandatory)][string]$Work)
Set-StrictMode -Version Latest;$ErrorActionPreference='Stop'
$control=$PSScriptRoot
function Need([bool]$x,[string]$m){if(!$x){throw $m}}
function Hash256QA([string]$p){(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()}
function ReadQAJson([string]$p){Get-Content -Raw -LiteralPath $p -Encoding UTF8|ConvertFrom-Json -AsHashtable}
function NewDir([string]$p){Need (!(Test-Path -LiteralPath $p)) 'Fresh independent physical path required';[IO.Directory]::CreateDirectory($p)|Out-Null}
function WriteQAJson([string]$p,$o){[IO.File]::WriteAllText($p,($o|ConvertTo-Json -Depth 100)+"`n",[Text.UTF8Encoding]::new($false))}
function Pin([string]$name,[string]$p,[string]$want){Need (Test-Path -LiteralPath $p -PathType Leaf) ('Missing exact '+$name);$got=Hash256QA $p;Need ($got -ceq $want) ("$name SHA256 differs expected $want observed $got");return $got}
function RunClear([string]$label,[string]$exe,[string[]]$argvList,[System.Collections.IDictionary]$vars,[string]$cwd,[string]$logs){
 $si=[Diagnostics.ProcessStartInfo]::new();$si.FileName=$exe;$si.WorkingDirectory=$cwd;$si.UseShellExecute=$false;$si.CreateNoWindow=$true;$si.RedirectStandardOutput=$true;$si.RedirectStandardError=$true;$si.StandardOutputEncoding=[Text.UTF8Encoding]::new($false);$si.StandardErrorEncoding=[Text.UTF8Encoding]::new($false)
 $si.Environment.Clear();foreach($k in $vars.Keys){$si.Environment[[string]$k]=[string]$vars[$k]};foreach($a in $argvList){$si.ArgumentList.Add($a)}
 $p=[Diagnostics.Process]::Start($si);$o=$p.StandardOutput.ReadToEndAsync();$e=$p.StandardError.ReadToEndAsync();$p.WaitForExit();$out=$o.GetAwaiter().GetResult();$err=$e.GetAwaiter().GetResult()
 [IO.File]::WriteAllText((Join-Path $logs ($label+'.stdout.log')),$out,[Text.UTF8Encoding]::new($false));$ef=Join-Path $logs ($label+'.stderr.log');[IO.File]::WriteAllText($ef,$err,[Text.UTF8Encoding]::new($false))
 if($p.ExitCode -ne 0){throw ("$label failed exit "+$p.ExitCode+' stderr SHA256 '+(Hash256QA $ef)+'; no raw transcript or fallback')};return $out
}
function CheckLock([string]$name,[string]$root,[string]$hash,[int]$n){
 $f=Join-Path $root 'package-lock.json';$p=Pin ($name+' npm lock') $f $hash;$j=ReadQAJson $f;Need ($j.packages.Count -eq ($n+1)) ('Unexpected locked npm population '+$name)
 foreach($k in $j.packages.Keys){if($k -ceq ''){continue};$entry=$j.packages[$k];$url=[Uri]$entry.resolved;Need ($url.IsAbsoluteUri -and $url.Scheme -ceq 'https' -and $url.Host -ceq 'registry.npmjs.org' -and !$url.UserInfo -and !$url.Query -and !$url.Fragment -and $entry.integrity -match '^sha512-[A-Za-z0-9+/]{86}==$') ('Unexpected npm locked source '+$name)}
 return $p
}
Need ($env:GITHUB_ACTIONS -ceq 'true' -and $env:RUNNER_ENVIRONMENT -ceq 'github-hosted' -and $env:RUNNER_OS -ceq 'Windows' -and $env:GITHUB_REF.StartsWith('refs/heads/qa/build-s0-archive-')) 'Only independent GitHub-hosted archive QA branch may invoke this procedure'
$OldCheckout=(Resolve-Path -LiteralPath $OldCheckout).Path;$NewCheckout=(Resolve-Path -LiteralPath $NewCheckout).Path;$Work=[IO.Path]::GetFullPath($Work)
Need ($Work -ceq [IO.Path]::GetFullPath((Join-Path $env:RUNNER_TEMP 'frost-s0-archive-qa'))) 'Use this runner unique dedicated QA temp root'
NewDir $Work;$evidence=Join-Path $Work 'evidence';NewDir $evidence;$logs=Join-Path $Work 'nonupload-logs';NewDir $logs
$status=[ordered]@{schema=1;scope='official archive inert source recovery, old/new parser compatibility, old asset and PE build QA only';phase='starting';success=$false;oldGitInstalled=$false;oldApplicationStarted=$false;externalQQSend=$false;providerCalled=$false;gpuUsed=$false;normalShellRestoreVerified=$false;productionAccepted=$false;oldProgramRetirementAllowed=$false}
function Phase([string]$s){$status.phase=$s;WriteQAJson (Join-Path $evidence 'status.json') $status;Write-Host ('Archive QA stage: '+$s)}
Phase 'public-tag-tool-and-recovery-pins'
try{
 $oldCommit=(& git -C $OldCheckout rev-parse HEAD).Trim();Need ($LASTEXITCODE -eq 0 -and $oldCommit -ceq '8ff826b813748458307ee2e8b32ed18ef37de940') 'Wrong old reviewed source-only commit'
 $oldTree=(& git -C $OldCheckout rev-parse 'HEAD^{tree}').Trim();Need ($LASTEXITCODE -eq 0 -and $oldTree -ceq '5e52d7c627e7f7fd3495642703e1e43686b02b8a') 'Public old tree differs'
 $oldTag=(& git -C $OldCheckout rev-parse 'FETCH_HEAD^{commit}').Trim();Need ($LASTEXITCODE -eq 0 -and $oldTag -ceq $oldCommit) 'Actual fetched old public tag differs'
 $newCommit=(& git -C $NewCheckout rev-parse HEAD).Trim();Need ($LASTEXITCODE -eq 0 -and $newCommit -ceq '4ba289c2ed7f3e3a09004d1e33d443cf04ee1b3b') 'Wrong final F10 Native commit'
 $newTree=(& git -C $NewCheckout rev-parse 'HEAD^{tree}').Trim();Need ($LASTEXITCODE -eq 0 -and $newTree -ceq 'fef45301d45e3996515f2acb618714c65f2d3be4') 'Final native public tree differs'
 $newTag=(& git -C $NewCheckout rev-parse 'FETCH_HEAD^{commit}').Trim();Need ($LASTEXITCODE -eq 0 -and $newTag -ceq $newCommit) 'Actual fetched F10 public tag differs'
 $pack=Join-Path $OldCheckout 'legacy-recovery/s0';$lock=Join-Path $pack 'recovery.lock.json';$lockhash=Pin 'public old lock' $lock '8726e42b05adc36759db500329626deb1ea4c827e027db0a14c9284f1cd83b41'
 $oldRoute=Pin 'unchanged old Git route' (Join-Path $pack 'restore.mjs') '2b91ba291372e147fe714f60ae93af74a0214ba6ef0bbeaee55cfa0f755e26b6'
 $meta=Pin 'official archive member inventory' (Join-Path $control 'archive-inputs.lock.json') 'f852edd92b7196c44f8ee23dc49bfa0ab82226e54fb3160cdba40d077c8dd04b'
 $restorer=Join-Path $control 'restore_archive.py';$restoreHash=Pin 'reviewed inert archive restorer' $restorer '51bfb0361bde6f611347789f0a5400eb8e45731c9a73762dc83e60b98df58d61'
 $fixture=Join-Path (Split-Path $control -Parent) 'legacy-compatibility-qa.mjs';$fixtureHash=Pin 'hardened compatibility fixture' $fixture 'b76ba40a8287310ff2f88202cc1dd05b22a1476490494dd44abb62393d73ee78'
 $node=(Get-Command node.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source;$nodeDir=Split-Path $node -Parent;$npm=Join-Path $nodeDir 'node_modules/npm/bin/npm-cli.js'
 $nodeHash=Pin 'official Node' $node '5c976096e04e5c2c1f091938926234cc9fbebfe9787ddd149351b3b0ecc707b5';$npmHash=Pin 'official npm CLI' $npm '3ce7cba6f5128dd5f54c98b6a5036b0f850496878cc2e21044b675fe3c594e3e';Need ((Get-AuthenticodeSignature -LiteralPath $node).Status -eq 'Valid') 'Node official signature invalid'
 $tmp=[IO.Path]::GetFullPath($env:RUNNER_TOOL_CACHE);Need ([IO.Path]::IsPathFullyQualified($tmp) -and !$tmp.StartsWith('\\') -and (Test-Path -LiteralPath $tmp -PathType Container)) 'Official hosted Python toolcache absent'
 $python=@(Get-ChildItem -LiteralPath (Join-Path $tmp 'Python') -Directory|Where-Object {$_.Name -match '^3\.(?:1[1-9]|[2-9][0-9])\.\d+$'}|Sort-Object {[version]$_.Name} -Descending|ForEach-Object {Join-Path $_.FullName 'x64/python.exe'}|Where-Object {Test-Path -LiteralPath $_ -PathType Leaf})
 Need ($python.Count -gt 0) 'Official hosted Python 3.11+ x64 absent'
 $py=[IO.Path]::GetFullPath($python[0]);$pySig=Get-AuthenticodeSignature -LiteralPath $py;Need ($pySig.Status -eq 'Valid' -and $pySig.SignerCertificate.Subject -match '(?:^|,\s*)CN=Python Software Foundation(?:,|$)') 'Official signed CPython standard library requires valid Python Software Foundation publisher'
 $system32=Join-Path $env:SystemRoot 'System32';$baseHome=Join-Path $Work 'base-home';NewDir $baseHome;foreach($k in 'local','roaming','tmp'){NewDir (Join-Path $baseHome $k)}
 $envBase=[ordered]@{SystemRoot=$env:SystemRoot;WINDIR=$env:SystemRoot;SystemDrive=$env:SystemDrive;COMSPEC=(Join-Path $system32 'cmd.exe');PATHEXT='.COM;.EXE;.BAT;.CMD';PATH=$nodeDir+';'+$system32;HOME=$baseHome;USERPROFILE=$baseHome;LOCALAPPDATA=(Join-Path $baseHome 'local');APPDATA=(Join-Path $baseHome 'roaming');TEMP=$Work;TMP=$Work;TMPDIR=$Work;TAVERN_SKIP_EXTERNAL_QQ='1';TAVERN_QQ_BACKEND='external';PYTHONDONTWRITEBYTECODE='1'}
 $nodeV=(RunClear 'node-version' $node @('--version') $envBase $Work $logs).Trim();$npmV=(RunClear 'npm-version' $node @($npm,'--version') $envBase $Work $logs).Trim();$pyV=(RunClear 'python-version' $py @('-I','-B','-S','-c',"import sys,struct,os; assert sys.version_info >= (3,11) and struct.calcsize('P')==8 and os.name=='nt' and sys.flags.isolated; print('.'.join(str(x) for x in sys.version_info[:3]))") $envBase $Work $logs).Trim();Need ($nodeV -ceq 'v24.20.0' -and $npmV -ceq '11.19.0') 'Official Node/npm actual versions differ'
 WriteQAJson (Join-Path $evidence 'tool-and-public-source.json') @{oldCommit=$oldCommit;oldTree=$oldTree;oldTag='qa-legacy-s0-recovery-20261229-8726e42b';oldRouteUnchangedSha256=$oldRoute;oldLockSha256=$lockhash;finalNativeCommit=$newCommit;finalNativeTree=$newTree;nativeTag='qa-native-20261229-daa6b37c';approvedNativeSourceDigest='daa6b37c5d2a1951bcc2d48a874ecf56b805c47fbce68badd0320c62d61e05a4';approvedNativeSourceFiles=654;fixtureSha256=$fixtureHash;archiveManifestSha256=$meta;restorerSha256=$restoreHash;nodeSha256=$nodeHash;npmCliSha256=$npmHash;nodeVersion=$nodeV;npmVersion=$npmV;pythonVersion=$pyV;pythonSha256=(Hash256QA $py);pythonSignatureValid=$true;pythonIsolatedStandardLibrary=$true}
 Phase 'inert-fresh-official-archive-reconstruction'
 $old=Join-Path $Work 'legacy-program';$archive=Join-Path $Work 'official-st-commit.tar.gz'
 $raw=RunClear 'official-archive-inert-restore' $py @('-I','-B','-S',$restorer,'--pack',$pack,'--archive',$archive,'--out',$old,'--download') $envBase $Work $logs
 $source=Join-Path $evidence 'source.json';[IO.File]::WriteAllText($source,$raw,[Text.UTF8Encoding]::new($false));$receipt=ReadQAJson $source
 Need ($receipt.officialArchiveFreshDownloadThisInvocation -eq $true -and $receipt.archiveSha256 -ceq 'd3c5b32e7a1b649366d7d35eaaf877b06376864aacd8713ee8e670ff8ee4099c' -and $receipt.archiveBytes -eq 38087675 -and $receipt.physicalFiles -eq 1271 -and $receipt.physicalBytes -eq 70065557 -and $receipt.physicalLedgerDigest -ceq '8b88c4c68b322c8769f487b2db249cbdf5e3ac7eca7d0c13793199de516e7548' -and $receipt.firstParty -eq 258 -and $receipt.stInputs -eq 1009 -and $receipt.originalLineEndingRestored -eq 794 -and $receipt.explicitlyExcludedUpstream -eq 7 -and $receipt.seeds -eq 2 -and $receipt.legal -eq 2 -and $receipt.archiveCodeExecuted -eq $false -and $receipt.oldGitInstalledOrExecuted -eq $false) 'Actual archive result differs from the reviewed official Git source bytes'
 Need (!(Test-Path -LiteralPath (Join-Path $old 'SillyTavern/.git'))) 'No Git metadata may be synthesized in the archive restoration'
 Phase 'three-separate-fresh-npm-locks'
 $oldKit=Join-Path $old 'tavern-kit';$oldST=Join-Path $old 'SillyTavern';$newKit=Join-Path $NewCheckout 'tavern-kit'
 $sets=@(@{label='old-bridge';root=$oldKit;lock='3f52ff983b72c4851c4cc7180bc8b05b5617f8ebee03c0d63f47f14bdfcfd410';count=7},@{label='old-ST';root=$oldST;lock='5f63dcddc2a4ae2d6f16d77e4295c8bdc898acf0fdc8c035b8ec5ad742d2a80c';count=829},@{label='new-native';root=$newKit;lock='5009d2f93fbbd4e2ae701bac452639105d6b3696ebd678774337df350af9eace';count=24});$npmEvidence=@()
 foreach($set in $sets){
  $label=$set.label;$prefix=$set.root;$pin=CheckLock $label $prefix $set.lock $set.count
  Need (!(Test-Path -LiteralPath (Join-Path $prefix 'node_modules'))) ('Old npm modules present before cold install: '+$label)
  $nh=Join-Path $Work ('npm-home-'+$label);$cache=Join-Path $Work ('npm-cache-'+$label);NewDir $nh;NewDir $cache;foreach($k in 'local','roaming','tmp'){NewDir (Join-Path $nh $k)}
  $uc=Join-Path $nh 'empty-user.npmrc';$gc=Join-Path $nh 'empty-global.npmrc';[IO.File]::WriteAllText($uc,'');[IO.File]::WriteAllText($gc,'')
  $nv=[ordered]@{};foreach($k in $envBase.Keys){$nv[$k]=$envBase[$k]};$nv.HOME=$nh;$nv.USERPROFILE=$nh;$nv.LOCALAPPDATA=Join-Path $nh 'local';$nv.APPDATA=Join-Path $nh 'roaming';$nv.TEMP=Join-Path $nh 'tmp';$nv.TMP=$nv.TEMP;$nv.TMPDIR=$nv.TEMP
  $nv['npm_config_cache']=$cache;$nv['npm_config_userconfig']=$uc;$nv['npm_config_globalconfig']=$gc;$nv['npm_config_registry']='https://registry.npmjs.org/';$nv['npm_config_ignore_scripts']='true';$nv['npm_config_update_notifier']='false';$nv['npm_config_audit']='false';$nv['npm_config_fund']='false'
  RunClear ('npm-ci-'+$label) $node @($npm,'ci','--prefix',$prefix,'--cache',$cache,'--userconfig',$uc,'--globalconfig',$gc,'--registry','https://registry.npmjs.org/','--ignore-scripts','--no-audit','--no-fund') $nv $Work $logs|Out-Null
  Need ((Hash256QA (Join-Path $prefix 'package-lock.json')) -ceq $pin -and (Test-Path -LiteralPath (Join-Path $prefix 'node_modules') -PathType Container)) ('Actual cold npm install/lock differs '+$label)
  $npmEvidence+=,@{label=$label;lockSha256=$pin;lockedPackages=$set.count;freshIndependentCache=$true;ignoreScripts=$true;officialRegistryLockedSRI=$true;exitCode=0}
 }
 WriteQAJson (Join-Path $evidence 'npm.json') @{sets=$npmEvidence}
 Phase 'actual-historical-assets-no-old-git'
 # The reviewed build scripts tolerate absent Git metadata. The archive route has no .git and PATH deliberately omits all Git; commit identity is attested by the official archive receipt instead of fabricating Git metadata.
 RunClear 'build-st-assets' $node @((Join-Path $oldKit 'build-st-assets.mjs')) $envBase $old $logs|Out-Null
 RunClear 'build-ui' $node @((Join-Path $oldKit 'build-ui.mjs')) $envBase $old $logs|Out-Null
 $slot=Join-Path $oldST 'dist/prebuilt/current';$m=ReadQAJson (Join-Path $slot 'manifest.json');$css=Hash256QA (Join-Path $old 'extensions/courtyard-workspace/bundle.css');$lib=Hash256QA (Join-Path $slot 'lib.js');$gz=Hash256QA (Join-Path $slot 'lib.js.gz')
 Need ($m.inputFingerprint -ceq '46a937d40f9b01f3830feea931aa3f2f3328fba40d1fb85b8eb95bd36d5e7128' -and $css -ceq 'c6f33917e7916283b0a0226edcb6cc55f41a1bd30abc70d3582cdbd1d0c8a03a' -and $lib -ceq '2d5fb1eedcbefe7062421e8ca54b90a23312f64df8d480c16538714c5157e0bf' -and $gz -ceq '77e970a9aaf8e924c30a568e8e040394af9e86b33b7c1b61746e5b133c0f1ab1' -and $m.files['lib.js'].sha256 -ceq $lib -and $m.files['lib.js.gz'].sha256 -ceq $gz) 'Actual rebuilt legacy Web assets differ from reviewed old source asset bytes'
 Need ($null -eq $m.gitRevision -and $null -eq $m.gitBranch -and $null -eq $m.commitDate) 'Archive build must not borrow or fabricate a Git checkout version'
 WriteQAJson (Join-Path $evidence 'assets.json') @{inputFingerprint=$m.inputFingerprint;cssSha256=$css;libJsSha256=$lib;libGzipSha256=$gz;actualOldBundleMatches=$true;gitMetadata=$null;officialArchiveCommit=$receipt.officialCommit;scope='actual clean locked asset build, archive source provenance separately verified; no desktop startup'}
 Phase 'router-parser-only-old-f10-old-compatibility'
 $compat=RunClear 'hardened-compatibility' $node @($fixture,$old,$NewCheckout) $envBase $Work $logs;$cp=Join-Path $evidence 'compatibility.json';[IO.File]::WriteAllText($cp,$compat,[Text.UTF8Encoding]::new($false));$cr=ReadQAJson $cp
 Need (($cr.guardSelfChecks -join ',') -ceq 'http2.connect,dns.lookup,dns.promises.resolve6,worker_threads.Worker' -and $cr.result -ceq 'passed' -and $cr.mode -ceq 'router-parser-only' -and $cr.networkOrProcessAttempts.Count -eq 0 -and $cr.checks.s0.webAndQQExactBusinessLinks -eq 18 -and $cr.checks.solo.afterRollbackWriteRows -eq 6 -and $cr.checks.group.afterRollbackWriteRows -eq 7) 'Wrong reciprocal old/F10/old synthetic compatibility scope/result'
 Phase 'fresh-rust-old-host-build-without-executing'
 $manifest=Join-Path $old 'desktop-app/src-tauri/Cargo.toml';$cargoLock=Pin 'old exact Cargo.lock' (Join-Path (Split-Path $manifest -Parent) 'Cargo.lock') 'a3108ca3f9401c1e8918296d3485f309cd3b1f9db652aed5d5a7cb18a98563fe'
 $rustup=(Get-Command rustup.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source;$ru=Join-Path $Work 'fresh-rustup-home';$bootstrapCargo=Join-Path $Work 'fresh-rustup-bootstrap-cargo';$ch=Join-Path $Work 'fresh-legacy-cargo';$target=Join-Path $Work 'fresh-legacy-target';foreach($p in $ru,$bootstrapCargo,$ch,$target){NewDir $p}
 $rv=[ordered]@{};foreach($k in $envBase.Keys){$rv[$k]=$envBase[$k]};$rv.PATH=(Split-Path $rustup -Parent)+';'+$nodeDir+';'+$system32;$rv['RUSTUP_HOME']=$ru;$rv['CARGO_HOME']=$bootstrapCargo;$rv['RUSTUP_DIST_SERVER']='https://static.rust-lang.org';$rv['RUSTUP_UPDATE_ROOT']='https://static.rust-lang.org/rustup'
 RunClear 'fresh-rustup-official' $rustup @('toolchain','install','1.100.1-x86_64-pc-windows-msvc','--profile','minimal','--no-self-update') $rv $Work $logs|Out-Null
 $rustRoot=Join-Path $ru 'toolchains/1.100.1-x86_64-pc-windows-msvc';$cargo=Join-Path $rustRoot 'bin/cargo.exe';$rustc=Join-Path $rustRoot 'bin/rustc.exe'
 $cargoHash=Pin 'official Cargo' $cargo '2f6ad610878d6bfcb3440ec9164f4260a009527446dde776917dd5d15ce01786';$rustHash=Pin 'official rustc' $rustc 'f541bdcfb8aa8d620aaefd9d61ef2766261e8aac163f63e210935093d72f92d2'
 $cv=(RunClear 'actual-cargo-version' $cargo @('--version') $rv $Work $logs).Trim();$rvc=RunClear 'actual-rustc-version' $rustc @('-vV') $rv $Work $logs
 Need ($cv -ceq 'cargo 1.100.1 (3acc79c0c 2026-11-05)' -and $rvc -match '(?m)^commit-hash: 20ddd01716a87c0fcf06ae4752d85a4abc15bcdf\r?$' -and $rvc -match '(?m)^host: x86_64-pc-windows-msvc\r?$' -and $rvc -match '(?m)^release: 1\.100\.1\r?$' -and $rvc -match '(?m)^LLVM version: 23\.1\.5\r?$') 'Official Rust actual version/commit/host/LLVM differs'
 $cvEnv=[ordered]@{};foreach($k in $envBase.Keys){$cvEnv[$k]=$envBase[$k]};$cvEnv.PATH=(Join-Path $rustRoot 'bin')+';'+$nodeDir+';'+$system32;$cvEnv['ProgramFiles']=$env:ProgramFiles;$cvEnv['ProgramFiles(x86)']=${env:ProgramFiles(x86)};$cvEnv['ProgramData']=$env:ProgramData;$cvEnv['PROCESSOR_ARCHITECTURE']='AMD64';$cvEnv['CARGO_HOME']=$ch;$cvEnv['CARGO_TARGET_DIR']=$target;$cvEnv['CARGO_INCREMENTAL']='0';$cvEnv['CARGO_TERM_COLOR']='never';$cvEnv['SOURCE_DATE_EPOCH']='1789412494';$cvEnv['RUSTC']=$rustc
 $homePath=[IO.Path]::GetFullPath($env:USERPROFILE);$privacy=Join-Path $NewCheckout 'tools/d12-native-privacy.mjs'
 $flags=RunClear 'reviewed-native-privacy-flags' $node @($privacy,'flags',$homePath,$old,$target,$ch,$rustRoot) $envBase $Work $logs;Need ($flags -and $flags.Contains('/Brepro')) 'Legacy private path remap flags absent';$cvEnv['CARGO_ENCODED_RUSTFLAGS']=$flags
 RunClear 'legacy-cargo-fetch-locked' $cargo @('fetch','--locked','--manifest-path',$manifest) $cvEnv $old $logs|Out-Null
 $cvEnv['CARGO_NET_OFFLINE']='true'
 RunClear 'legacy-cargo-build-offline-locked' $cargo @('build','--release','--features','tauri/custom-protocol','--offline','--locked','--manifest-path',$manifest) $cvEnv $old $logs|Out-Null
 $exe=Join-Path $target 'release/frost-courtyard.exe';Need (Test-Path -LiteralPath $exe -PathType Leaf) 'Actual historical host absent';$b=[IO.File]::ReadAllBytes($exe);Need ($b.Length -gt 512 -and $b[0] -eq 0x4d -and $b[1] -eq 0x5a) 'Actual old host is not PE'
 $off=[BitConverter]::ToInt32($b,0x3c);Need ($off -ge 64 -and $off+6 -le $b.Length -and [BitConverter]::ToUInt32($b,$off) -eq 0x4550 -and [BitConverter]::ToUInt16($b,$off+4) -eq 0x8664) 'Actual old host is not Windows x64 PE'
 $pr=RunClear 'legacy-host-privacy' $node @($privacy,'scan',$exe,$homePath) $envBase $Work $logs;$po=$pr|ConvertFrom-Json -AsHashtable
 Need ($po.pass -eq $true -and $po.accountRootInAscii -eq 0 -and $po.accountRootInUtf16 -eq 0 -and $po.sha256 -ceq (Hash256QA $exe) -and $po.bytes -eq $b.Length) 'Old host private path or bytes failed check'
 $po['machine']='Windows x64 PE';$po['executableStarted']=$false;$po['cargoSha256']=$cargoHash;$po['rustcSha256']=$rustHash;$po['oldCargoLockSha256']=$cargoLock;$po['officialFreshCargoInputs']=$true;$po['scope']='actual rebuilt private-path-clean legacy host QA only; not same old binary, not startup';WriteQAJson (Join-Path $evidence 'host-privacy.json') $po
 $status.success=$true;Phase 'archive-source-compatibility-and-build-qa-complete'
}catch{$status.success=$false;$status.errorCategory=$_.Exception.GetType().Name;WriteQAJson (Join-Path $evidence 'status.json') $status;throw}

