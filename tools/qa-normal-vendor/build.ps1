# GitHub-hosted normal-vendor QA only. No installation, application launch, provider, credential, GPU, or shipping artifact.
[CmdletBinding()]param([Parameter(Mandatory)][string]$Checkout,[Parameter(Mandatory)][ValidateSet('first','second')][string]$Lane,[Parameter(Mandatory)][string]$Evidence)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
function Need([bool]$v,[string]$m){if(!$v){throw $m}}
function Hash([string]$f){(Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLowerInvariant()}
function Json([string]$p){Get-Content -Raw -LiteralPath $p -Encoding UTF8|ConvertFrom-Json -AsHashtable}
function NewDir([string]$p){Need (!(Test-Path -LiteralPath $p)) 'Expected a new independent physical directory';[IO.Directory]::CreateDirectory($p)|Out-Null}
function WriteJson([string]$p,$o){[IO.File]::WriteAllText($p,($o|ConvertTo-Json -Depth 100)+"`n",[Text.UTF8Encoding]::new($false))}
function ExactHash([string]$n,[string]$f,[string]$want){Need (Test-Path -LiteralPath $f -PathType Leaf) ('Missing tool/input '+$n);$got=Hash $f;Need ($got -ceq $want) ("Exact $n SHA256 mismatch: expected $want; actual $got");return $got}
function Signature([string]$name,[string]$f){$s=Get-AuthenticodeSignature -LiteralPath $f;Need ($s.Status -eq 'Valid') ("$name Authenticode status is "+$s.Status);return $true}
function FileVersion([string]$p){(Get-Item -LiteralPath $p).VersionInfo.FileVersionRaw.ToString()}
function ExactTool([string]$name,[string]$file,[string]$wantHash,[string]$wantVersion){$h=ExactHash $name $file $wantHash;$v=FileVersion $file;Need ($v -ceq $wantVersion) ("Exact $name file version mismatch: expected $wantVersion; actual $v");$sig=Signature $name $file;return [ordered]@{sha256=$h;fileVersion=$v;authenticodeValid=$sig}}
function RunClear([string]$label,[string]$exe,[string[]]$argvList,[System.Collections.IDictionary]$vars,[string]$cwd,[string]$logs){
 $si=[Diagnostics.ProcessStartInfo]::new();$si.FileName=$exe;$si.WorkingDirectory=$cwd;$si.UseShellExecute=$false;$si.CreateNoWindow=$true;$si.RedirectStandardOutput=$true;$si.RedirectStandardError=$true
 $si.Environment.Clear();foreach($k in $vars.Keys){$si.Environment[[string]$k]=[string]$vars[$k]};foreach($a in $argvList){$si.ArgumentList.Add($a)}
 $p=[Diagnostics.Process]::Start($si);$stdout=$p.StandardOutput.ReadToEndAsync();$stderr=$p.StandardError.ReadToEndAsync();$p.WaitForExit();$o=$stdout.GetAwaiter().GetResult();$e=$stderr.GetAwaiter().GetResult()
 [IO.File]::WriteAllText((Join-Path $logs ($label+'.stdout.log')),$o,[Text.UTF8Encoding]::new($false));[IO.File]::WriteAllText((Join-Path $logs ($label+'.stderr.log')),$e,[Text.UTF8Encoding]::new($false))
 if($p.ExitCode -ne 0){Write-Host ("$label failed with exit "+$p.ExitCode+"; stderr SHA256 "+(Hash (Join-Path $logs ($label+'.stderr.log')))+"; raw local transcript excluded from evidence");throw "$label nonzero; no fallback or substitute"};return $o
}
# VS setup metadata locates candidates only. No discovered installation can relax exact binary/actual-version/signature checks.
function OrdinaryLocalDirectory([string]$path){
 if([string]::IsNullOrWhiteSpace($path) -or ![IO.Path]::IsPathFullyQualified($path) -or $path.StartsWith('\\') -or !(Test-Path -LiteralPath $path -PathType Container)){return $false}
 try{$q=[IO.Path]::GetFullPath($path);while($q){$d=Get-Item -LiteralPath $q -Force -ErrorAction Stop;if($d.Attributes -band [IO.FileAttributes]::ReparsePoint){return $false};$next=[IO.Path]::GetDirectoryName($q);if(!$next -or $next -ceq $q){break};$q=$next};return $true}catch{return $false}
}
function FindMsvcInventory([string[]]$programRoots,[string[]]$setupRoots,[string]$wanted){
 $install=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$versions=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$candidates=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
 foreach($base in $programRoots){if([string]::IsNullOrWhiteSpace($base)){continue};$vs=Join-Path $base 'Microsoft Visual Studio/2022';if(OrdinaryLocalDirectory $vs){foreach($edition in Get-ChildItem -LiteralPath $vs -Directory){if(OrdinaryLocalDirectory $edition.FullName){$null=$install.Add([IO.Path]::GetFullPath($edition.FullName))}}}}
 foreach($setup in $setupRoots){if(OrdinaryLocalDirectory $setup){$null=$install.Add([IO.Path]::GetFullPath($setup))}}
 foreach($edition in $install){$dir=Join-Path $edition 'VC/Tools/MSVC';if(!(OrdinaryLocalDirectory $dir)){continue};foreach($installed in Get-ChildItem -LiteralPath $dir -Directory){if($installed.Name -match '^\d+\.\d+\.\d+$' -and (OrdinaryLocalDirectory $installed.FullName)){$null=$versions.Add($installed.Name);if($installed.Name -ceq $wanted){$null=$candidates.Add([IO.Path]::GetFullPath($installed.FullName))}}}}
 return [ordered]@{candidates=@($candidates|Sort-Object);versions=@($versions|Sort-Object);installationCount=$install.Count}
}
Need ($env:GITHUB_ACTIONS -ceq 'true' -and $env:RUNNER_ENVIRONMENT -ceq 'github-hosted' -and $env:RUNNER_OS -ceq 'Windows' -and $env:GITHUB_REF.StartsWith('refs/heads/qa/build-vendor-')) 'This recipe is only for the isolated GitHub-hosted QA branch'
$Checkout=(Resolve-Path -LiteralPath $Checkout).Path
$Evidence=[IO.Path]::GetFullPath($Evidence);NewDir $Evidence
$status=[ordered]@{schema=1;lane=$Lane;runId=$env:GITHUB_RUN_ID;runAttempt=$env:GITHUB_RUN_ATTEMPT;sourceCommit='4ba289c2ed7f3e3a09004d1e33d443cf04ee1b3b';sourceDigest='daa6b37c5d2a1951bcc2d48a874ecf56b805c47fbce68badd0320c62d61e05a4';phase='starting';success=$false;scope='cloud same-vendor core QA only; normal local B comparison pending separately';productStarted=$false;externalQQSend=$false;providerCalled=$false;gpuUsed=$false;shippingArtifact=$false}
function Phase([string]$s){$status.phase=$s;WriteJson (Join-Path $Evidence 'status.json') $status;Write-Host ("QA stage: "+$s)}
Phase 'source-and-recipe'
try{
 $recipeFile=Join-Path $root 'recipe.json';Need ((Hash $recipeFile) -ceq 'b5e4fb2e9a0f4f9de4e6ee22ce575bbcd0653a7991b6c0d0e739f6800483ce90') 'Portable normal recipe differs'
 $mf=Join-Path $root 'frozen-inputs.json';Need ((Hash $mf) -ceq '8b86cc9349bf590a359185acf65ed7946589004e9f19be7ba4054913612d059d') 'Frozen public source manifest differs'
 $r=Json $recipeFile;$m=Json $mf
 $head=(& git -C $Checkout rev-parse HEAD).Trim();Need ($LASTEXITCODE -eq 0 -and $head -ceq $m.sourceCommit) 'Did not checkout the exact public commit'
 $tree=(& git -C $Checkout rev-parse 'HEAD^{tree}').Trim();Need ($LASTEXITCODE -eq 0 -and $tree -ceq $m.sourceTree) 'Exact public tree differs'
 $tagCommit=(& git -C $Checkout rev-parse 'FETCH_HEAD^{commit}').Trim();Need ($LASTEXITCODE -eq 0 -and $tagCommit -ceq $m.sourceCommit) 'The actually fetched public tag does not peel to the frozen commit'
 Need ($m.sourceFiles.Count -eq 654 -and $m.desktopFiles.Count -eq 40 -and $r.frozenSourceDigest -ceq $m.sourceDigest) 'Frozen source count/digest contract differs'
 $status.publicTag=$m.sourceTag;$status.publicTree=$tree;$status.cargoLockSha256=$r.lock.cargo;$status.npmLockSha256=$r.lock.npm
 # The checked-in historic ST lock names a previous Cargo hash. This native-only lane follows the separately reviewed exact Cargo.lock and npm lock bytes in the native portable recipe.
 Phase 'exact-msvc-sdk-gate'
 $windows=$env:SystemRoot;$system32=Join-Path $windows 'System32';$program64=$env:ProgramFiles;$program86=${env:ProgramFiles(x86)}
 Need ($env:PROCESSOR_ARCHITECTURE -ceq 'AMD64' -and $env:SystemDrive -ceq 'C:') 'Expected normal x64 Windows C: system drive'
 $programRoots=@($program64,$program86)|Where-Object {$_}|Select-Object -Unique
 $setupRoots=@();$discovery='not-available';$discoveryLogs=Join-Path $Evidence 'vswhere-local-logs'
 $vswhere=Join-Path $program86 'Microsoft Visual Studio/Installer/vswhere.exe'
 # Only the standard trusted absolute Microsoft setup executable may enumerate additional VS 17.x installations. Its output is untrusted metadata; no paths are included in uploaded observations.
 if((OrdinaryLocalDirectory (Split-Path $vswhere -Parent)) -and (Test-Path -LiteralPath $vswhere -PathType Leaf) -and !((Get-Item -LiteralPath $vswhere -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){
  $sig=Get-AuthenticodeSignature -LiteralPath $vswhere
  if($sig.Status -eq 'Valid' -and $sig.SignerCertificate -and $sig.SignerCertificate.Subject -match '(?:^|,\s*)CN=Microsoft Corporation(?:,|$)'){
   try{
    NewDir $discoveryLogs
    $setupVars=[ordered]@{SystemRoot=$windows;WINDIR=$windows;SystemDrive='C:';COMSPEC=(Join-Path $system32 'cmd.exe');PATH=$system32;ProgramFiles=$program64;'ProgramFiles(x86)'=$program86;ProgramData=$env:ProgramData;TEMP=$discoveryLogs;TMP=$discoveryLogs}
    $raw=RunClear 'vswhere-discovery' ([IO.Path]::GetFullPath($vswhere)) @('-products','*','-version','[17.0,18.0)','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-format','json','-utf8') $setupVars $discoveryLogs $discoveryLogs
    foreach($entry in @($raw|ConvertFrom-Json -AsHashtable)){if($entry -and $entry['isComplete'] -eq $true -and $entry['installationVersion'] -match '^17\.' -and (OrdinaryLocalDirectory $entry['installationPath'])){$setupRoots+=,[string]$entry['installationPath']}}
    $discovery='signed-microsoft-setup-metadata'
   }catch{$discovery='setup-metadata-unavailable'}
  }else{$discovery='setup-signature-untrusted'}
 }
 $inventory=FindMsvcInventory $programRoots $setupRoots $r.rust.msvcToolsDirectoryVersion
 $vcCandidates=$inventory.candidates
 if($vcCandidates.Count -eq 0){WriteJson (Join-Path $Evidence 'msvc-observations.json') @{expectedDirectory=$r.rust.msvcToolsDirectoryVersion;hostedDirectories=$inventory.versions;standardRootCount=$programRoots.Count;installationCount=$inventory.installationCount;setupDiscovery=$discovery;missingExact=$true};throw ('Hosted image lacks exact MSVC directory '+$r.rust.msvcToolsDirectoryVersion+'; actual '+($inventory.versions -join ','))}
 $msvc=$null;$observations=@()
 foreach($candidate in $vcCandidates){
  $bin=Join-Path $candidate 'bin/Hostx64/x64';$got=[ordered]@{}
  foreach($name in 'cl','link','lib','cvtres'){$f=Join-Path $bin ($name+'.exe');$got[$name]=if(Test-Path -LiteralPath $f -PathType Leaf){[ordered]@{sha256=(Hash $f);fileVersion=(FileVersion $f)}}else{@{missing=$true}}}
  $match=$true
  foreach($name in 'cl','link','lib','cvtres'){$wantV=if($name -eq 'cl'){$r.rust.msvcActualClFileVersion}else{$r.rust.msvcActualLinkLibCvtresVersion};if($got[$name]['sha256'] -cne $r.rust.toolBinarySha256[$name] -or $got[$name]['fileVersion'] -cne $wantV){$match=$false}}
  if($match){foreach($name in 'cl','link','lib','cvtres'){$f=Join-Path $bin ($name+'.exe');$got[$name]['authenticodeValid']=((Get-AuthenticodeSignature -LiteralPath $f).Status -eq 'Valid');if(!$got[$name]['authenticodeValid']){$match=$false}}}
  $observations+=,$got;if($match){$msvc=$candidate;break}
 }
 WriteJson (Join-Path $Evidence 'msvc-observations.json') @{expected=$r.rust.toolBinarySha256;expectedClVersion=$r.rust.msvcActualClFileVersion;expectedOtherVersion=$r.rust.msvcActualLinkLibCvtresVersion;standardRootCount=$programRoots.Count;installationCount=$inventory.installationCount;setupDiscovery=$discovery;hostedDirectories=$inventory.versions;candidates=$observations}
 Need ($null -ne $msvc) 'Hosted image does not have the exact pinned MSVC binaries and versions; no replacement can satisfy same-byte recovery'
 $msvc=[IO.Path]::GetFullPath($msvc);$vc=Split-Path (Split-Path (Split-Path $msvc -Parent) -Parent) -Parent;$bin=Join-Path $msvc 'bin/Hostx64/x64';$sdkRoot=[IO.Path]::GetFullPath((Join-Path $program86 'Windows Kits/10'));$sdkBin=Join-Path $sdkRoot ('bin/'+$r.rust.sdkDirectoryVersion+'/x64');if(!(Test-Path -LiteralPath $sdkBin)){throw ('Hosted image lacks exact SDK '+$r.rust.sdkDirectoryVersion+'; actual '+((Get-ChildItem -LiteralPath (Join-Path $sdkRoot 'bin') -Directory -ErrorAction SilentlyContinue|Select-Object -ExpandProperty Name) -join ','))}
 $tools=[ordered]@{};foreach($n in 'cl','link','lib','cvtres'){$v=if($n -eq 'cl'){$r.rust.msvcActualClFileVersion}else{$r.rust.msvcActualLinkLibCvtresVersion};$tools[$n]=ExactTool $n (Join-Path $bin ($n+'.exe')) $r.rust.toolBinarySha256[$n] $v}
 foreach($n in 'rc','mt'){$tools[$n]=ExactTool $n (Join-Path $sdkBin ($n+'.exe')) $r.rust.toolBinarySha256[$n] $r.rust.sdkActualRcMtFileVersion}
 foreach($n in @('include','lib/x64')){Need (Test-Path -LiteralPath (Join-Path $msvc $n) -PathType Container) 'Missing exact MSVC headers/libraries'}
 foreach($n in @('ucrt','um','shared','winrt','cppwinrt')){Need (Test-Path -LiteralPath (Join-Path $sdkRoot ('Include/'+$r.rust.sdkDirectoryVersion+'/'+$n)) -PathType Container) 'Missing exact Windows SDK headers'}
 foreach($n in @('ucrt','um')){Need (Test-Path -LiteralPath (Join-Path $sdkRoot ('Lib/'+$r.rust.sdkDirectoryVersion+'/'+$n+'/x64')) -PathType Container) 'Missing exact Windows SDK libraries'}
 WriteJson (Join-Path $Evidence 'compiler-tools.json') $tools
 Phase 'fresh-official-vendor-and-npm-archive-acquisition'
 $base=Join-Path $env:LOCALAPPDATA ('FrostVendorHosted-'+$env:GITHUB_RUN_ID+'-'+$env:GITHUB_RUN_ATTEMPT+'-'+$Lane);NewDir $base
 $base=(Resolve-Path -LiteralPath $base).Path
 Need (OrdinaryLocalDirectory $env:RUNNER_TOOL_CACHE) 'GitHub-hosted RUNNER_TOOL_CACHE is absent or not an ordinary absolute local directory';$toolcache=[IO.Path]::GetFullPath($env:RUNNER_TOOL_CACHE);$pythonHome=Join-Path $toolcache 'Python';Need (OrdinaryLocalDirectory $pythonHome) 'GitHub-hosted official Python toolcache is absent'
 $pythonCandidates=@(Get-ChildItem -LiteralPath $pythonHome -Directory|Where-Object {$_.Name -match '^3\.(?:1[1-9]|[2-9][0-9])\.\d+$'}|Sort-Object {[version]$_.Name} -Descending|ForEach-Object {Join-Path $_.FullName 'x64/python.exe'}|Where-Object {Test-Path -LiteralPath $_ -PathType Leaf})
 Need ($pythonCandidates.Count -gt 0) 'GitHub-hosted toolcache lacks Python >=3.11 x64 required for data-only TOML/ZIP/TAR helpers'
 $py=[IO.Path]::GetFullPath($pythonCandidates[0])
 $bootstrap=[ordered]@{SystemRoot=$windows;WINDIR=$windows;SystemDrive='C:';COMSPEC=(Join-Path $system32 'cmd.exe');PATHEXT='.COM;.EXE;.BAT;.CMD';PATH=(Split-Path $py -Parent)+';'+$system32;TEMP=$base;TMP=$base;PYTHONDONTWRITEBYTECODE='1'}
 $controlLog=Join-Path $Evidence 'prepare-local-logs';NewDir $controlLog
 # Local process logs remain outside uploaded paths. The official source/lock/evidence receipt is uploaded separately.
 $pyInfo=RunClear 'python-helper-version' $py @('-I','-B','-S','-c',"import sys,os,json,struct; assert sys.version_info >= (3,11) and os.name=='nt' and struct.calcsize('P')==8; print(json.dumps({'version':'.'.join(str(v) for v in sys.version_info[:3]),'host':'windows-x64','isolated':bool(sys.flags.isolated)}))") $bootstrap $base $controlLog
 [IO.File]::WriteAllText((Join-Path $Evidence 'python-helper.json'),$pyInfo,[Text.UTF8Encoding]::new($false))
 RunClear 'prepare' $py @('-I','-B','-S',(Join-Path $root 'prepare.py'),'--checkout',$Checkout,'--lane',$base) $bootstrap $base $controlLog|Out-Null
 Copy-Item -LiteralPath (Join-Path $base 'input-receipt.json') -Destination (Join-Path $Evidence 'input-receipt.json')
 $logs=Join-Path $base 'logs';NewDir $logs
 Phase 'fresh-official-rust-toolchain'
 # Rustup is the hosted runner's preinstalled bootstrap, not an exact compiler pin.
 $rustup=[IO.Path]::GetFullPath((Join-Path $env:USERPROFILE '.cargo/bin/rustup.exe'))
 Need (Test-Path -LiteralPath $rustup -PathType Leaf) 'Expected GitHub-hosted preinstalled Rustup bootstrap absent'
 $rustupItem=Get-Item -LiteralPath $rustup -Force
 Need (!(($rustupItem.Attributes -band [IO.FileAttributes]::ReparsePoint))) 'Rustup bootstrap is a reparse point'
 $rustupSha=Hash $rustup
 $rustupSignature=(Get-AuthenticodeSignature -LiteralPath $rustup).Status.ToString()
 $rustBootstrap=[ordered]@{SystemRoot=$windows;WINDIR=$windows;SystemDrive='C:';COMSPEC=(Join-Path $system32 'cmd.exe');PATHEXT='.COM;.EXE;.BAT;.CMD';PATH=(Split-Path $rustup -Parent)+';'+$system32;HOME=(Join-Path $base 'home');USERPROFILE=(Join-Path $base 'home');LOCALAPPDATA=(Join-Path $base 'local');APPDATA=(Join-Path $base 'roaming');TEMP=(Join-Path $base 'tmp');TMP=(Join-Path $base 'tmp');RUSTUP_HOME=(Join-Path $base 'rustup-home');CARGO_HOME=(Join-Path $base 'rustup-cargo');RUSTUP_DIST_SERVER='https://static.rust-lang.org';RUSTUP_UPDATE_ROOT='https://static.rust-lang.org/rustup'}
 $bootstrapVersion=(RunClear 'rustup-bootstrap-version' $rustup @('--version') $rustBootstrap $base $logs).Trim()
 Need ($bootstrapVersion.StartsWith('rustup ')) 'Hosted Rustup bootstrap version is invalid'
 $tools['rustupBootstrap']=@{sha256=$rustupSha;signatureStatus=$rustupSignature;version=($bootstrapVersion.Split([char]10)[0].Trim());authority='GitHub-hosted preinstalled bootstrap; exact resulting Cargo/Rustc pins required'}
 $toolchain=$r.rust.version+'-'+$r.rust.host
 RunClear 'rustup-official' $rustup @('toolchain','install',$toolchain,'--profile','minimal','--no-self-update') $rustBootstrap $base $logs|Out-Null
 $rustRoot=[IO.Path]::GetFullPath((Join-Path $base ('rustup-home/toolchains/'+$toolchain)));$cargo=Join-Path $rustRoot 'bin/cargo.exe';$rustc=Join-Path $rustRoot 'bin/rustc.exe'
 $cargoPin=ExactHash 'cargo' $cargo $r.rust.cargoSha256;$rustcPin=ExactHash 'rustc' $rustc $r.rust.rustcSha256
 if(Test-Path -LiteralPath (Join-Path $base 'cargo-home/registry')){throw 'Unexpected Cargo registry cache'}
 $rustOut=RunClear 'rustc-version' $rustc @('-vV') $rustBootstrap $base $logs;$cargoOut=(RunClear 'cargo-version' $cargo @('--version') $rustBootstrap $base $logs).Trim()
 Need ($cargoOut -ceq ('cargo '+$r.rust.cargo)) ('Official cargo actual version differs: '+$cargoOut)
 $rv=@{};foreach($line in $rustOut.Split("`n")){if($line -match '^([^:]+):\s*(.+)$'){$rv[$Matches[1]]=$Matches[2].Trim()}}
 Need ($rv['release'] -ceq $r.rust.version -and $rv['commit-hash'] -ceq $r.rust.commit -and $rv['host'] -ceq $r.rust.host -and $rv['LLVM version'] -ceq $r.rust.llvm) 'Official rustc actual commit, release, host or LLVM differs'
 $tools['cargo']=@{sha256=$cargoPin;version=$cargoOut};$tools['rustc']=@{sha256=$rustcPin;release=$rv.release;commit=$rv['commit-hash'];host=$rv.host;llvm=$rv['LLVM version']}
 WriteJson (Join-Path $Evidence 'compiler-tools.json') $tools
 Phase 'exact-offline-normal-cargo'
 $builder=[IO.Path]::GetFullPath($env:USERPROFILE)
 $roots=[ordered]@{WINDOWS_ROOT=$windows;MSVC_TOOLS=$msvc;SDK_ROOT=$sdkRoot;VC_ROOT=$vc;RUST_TOOLCHAIN=$rustRoot;RUST_TOOLCHAIN_FWD=$rustRoot.Replace('\','/');BUILD_USER_PROFILE=$builder;BUILD_USER_PROFILE_FWD=$builder.Replace('\','/');LANE=$base;LANE_FWD=$base.Replace('\','/')}
 function ExpandPortable([string]$s){foreach($k in $roots.Keys){$s=$s.Replace(('${'+$k+'}'),[string]$roots[$k])};Need (!$s.Contains('${')) 'Unexpanded portable recipe placeholder';return $s}
 $vars=[ordered]@{};foreach($k in $r.coldCargo.environment.Keys){$vars[$k]=ExpandPortable $r.coldCargo.environment[$k]}
 $argv=@($r.coldCargo.argv|ForEach-Object {ExpandPortable $_});$cwd=ExpandPortable $r.coldCargo.cwd
 Need ($vars.Count -eq $r.coldCargo.environment.Count -and $vars['CARGO_ENCODED_RUSTFLAGS'].Split([char]31).Count -eq 23 -and $vars['SOURCE_DATE_EPOCH'] -ceq '1789412494' -and $vars['CARGO_NET_OFFLINE'] -ceq 'true') 'Normal direct Cargo invocation differs'
 Need (!(Get-ChildItem -LiteralPath (Join-Path $base 'target') -Force)) 'Cold Cargo target not empty'
 # Cargo config search extends beyond CARGO_HOME into the working directory and each ancestor.
 $scan=''+$cwd;$scanned=0
 while($scan){
   foreach($leaf in @('.cargo/config','.cargo/config.toml')){
     if(Test-Path -LiteralPath (Join-Path $scan $leaf) -ErrorAction Stop){throw 'Ambient Cargo ancestor configuration present; refuse potentially different recipe'}
   }
   $scanned++;$parent=[IO.Directory]::GetParent($scan);if($null -eq $parent){break};$scan=$parent.FullName
 }
 Need ($scanned -ge 2) 'Cargo ancestor configuration scope not examined'
 $freshCfg=Join-Path $base 'cargo-home/config.toml';Need (Test-Path -LiteralPath $freshCfg -PathType Leaf) 'Exact fresh Cargo config missing'
 Need (!(Test-Path -LiteralPath (Join-Path $base 'cargo-home/config') -ErrorAction Stop)) 'Unexpected legacy Cargo home config'
 $expectedCfg=$r.normalVendor.cargoConfig.Replace('${LANE_TOML_ESCAPED}',$base.Replace('\','\\'))
 Need (!$expectedCfg.Contains('${')) 'Unexpanded fresh Cargo configuration'
 $actualCfgBytes=[IO.File]::ReadAllBytes($freshCfg);$expectedCfgBytes=[Text.Encoding]::UTF8.GetBytes($expectedCfg)
 Need ([Convert]::ToBase64String($actualCfgBytes) -ceq [Convert]::ToBase64String($expectedCfgBytes)) 'Fresh Cargo configuration differs from exact portable render'
 $cfgSha=Hash $freshCfg
 RunClear 'cargo-direct-normal-vendor' $cargo $argv $vars $cwd $logs|Out-Null
 $exe=Join-Path $base 'target/release/frost-courtyard.exe';Need (Test-Path -LiteralPath $exe -PathType Leaf) 'Actual host EXE absent';$hostHash=Hash $exe;$hostBytes=(Get-Item -LiteralPath $exe).Length
 WriteJson (Join-Path $Evidence 'cargo-output.json') @{schema=1;sourceDigest=$m.sourceDigest;offline=$true;locked=$true;jobs=3;sourceEpoch=$vars.SOURCE_DATE_EPOCH;vendorAlias='frost-f9-approved-vendor';ancestorConfigScan=@{directories=$scanned;ambient=0;freshConfigSha256=$cfgSha;exactRender=$true};flagsTemplate=$r.coldCargo.environment.CARGO_ENCODED_RUSTFLAGS;flagsUnitSeparatorCount=($vars.CARGO_ENCODED_RUSTFLAGS.Split([char]31).Count-1);hostSha256=$hostHash;hostBytes=$hostBytes;compilerOutputLogSha256=@{stdout=(Hash (Join-Path $logs 'cargo-direct-normal-vendor.stdout.log'));stderr=(Hash (Join-Path $logs 'cargo-direct-normal-vendor.stderr.log'))};executableStarted=$false}
 Phase 'exact-node-sdk-and-offline-npm'
 $sdk=Join-Path $base 'sdk';$node=Join-Path $sdk 'node.exe';$npm=Join-Path $sdk 'node_modules/npm/bin/npm-cli.js';$nodehash=ExactHash 'node.exe' $node $r.node.nodeExeSha256;$npmhash=ExactHash 'npm-cli.js' $npm $r.node.npmCliSha256;$license=ExactHash 'Node LICENSE' (Join-Path $sdk 'LICENSE') $r.node.licenseSha256;$nodeSig=Signature 'Node' $node
 $nh=Join-Path $base 'native-build-home';$cache=Join-Path $base 'npm-cache-native';$uc=Join-Path $nh 'empty-user.npmrc';$gc=Join-Path $nh 'empty-global.npmrc'
 $native=[ordered]@{SystemRoot=$windows;WINDIR=$windows;SystemDrive='C:';COMSPEC=(Join-Path $system32 'cmd.exe');PATH=$sdk+';'+$system32;HOME=$nh;USERPROFILE=$nh;LOCALAPPDATA=(Join-Path $nh 'local');APPDATA=(Join-Path $nh 'roaming');TEMP=(Join-Path $nh 'tmp');TMP=(Join-Path $nh 'tmp');npm_config_cache=$cache;npm_config_userconfig=$uc;npm_config_globalconfig=$gc;npm_config_offline='true';npm_config_ignore_scripts='true';npm_config_update_notifier='false';TAVERN_SKIP_EXTERNAL_QQ='1'}
 $nodeVersion=(RunClear 'node-version' $node @('--version') $native $base $logs).Trim();$npmVersion=(RunClear 'npm-version' $node @($npm,'--version') $native $base $logs).Trim();Need ($nodeVersion -ceq 'v24.20.0' -and $npmVersion -ceq '11.19.0') ('Actual Node/npm version mismatch: '+$nodeVersion+'/'+$npmVersion)
 WriteJson (Join-Path $Evidence 'node-tools.json') @{nodeSha256=$nodehash;npmCliSha256=$npmhash;licenseSha256=$license;nodeVersion=$nodeVersion;npmVersion=$npmVersion;authenticodeValid=$nodeSig}
 $source=Join-Path $base 'source'
 RunClear 'npm-seed-readback' $node @((Join-Path $root 'seed-npm.mjs'),$base) $native $base $logs|Out-Null
 Copy-Item -LiteralPath (Join-Path $logs 'npm-seed-readback.stdout.log') -Destination (Join-Path $Evidence 'npm-seed.json')
 Phase 'normal-native-core-package-and-cold-load'
 $out=Join-Path $base 'program';$projection=Join-Path $source 'tools/d6-native-projection.mjs'
 RunClear 'native-projection' $node @('--disable-warning=ExperimentalWarning','--experimental-vm-modules',$projection,'stage',$out) $native $source $logs|Out-Null
 NewDir (Join-Path $out 'node');Copy-Item -LiteralPath $exe -Destination (Join-Path $out 'Frost Courtyard.exe');Copy-Item -LiteralPath $node -Destination (Join-Path $out 'node/node.exe');Copy-Item -LiteralPath (Join-Path $sdk 'LICENSE') -Destination (Join-Path $out 'node/LICENSE')
 Need ((Hash (Join-Path $out 'Frost Courtyard.exe')) -ceq $hostHash) 'Fresh same-lane host changed during copy'
 RunClear 'native-privacy' $node @((Join-Path $source 'tools/d12-native-privacy.mjs'),'scan',(Join-Path $out 'Frost Courtyard.exe'),$builder) $native $source $logs|Out-Null
 RunClear 'npm-ci-offline' $node @($npm,'ci','--prefix',(Join-Path $out 'tavern-kit'),'--omit=dev','--ignore-scripts','--offline','--cache',$cache,'--userconfig',$uc,'--globalconfig',$gc,'--no-audit','--no-fund') $native $source $logs|Out-Null
 $cold=RunClear 'actual-bounded-native-cold' $node @((Join-Path $source 'tools/d6-native-cold.mjs'),$out,(Join-Path $out 'node/node.exe')) $native $source $logs
 [IO.File]::WriteAllText((Join-Path $Evidence 'native-cold.json'),$cold,[Text.UTF8Encoding]::new($false))
 $receipt=Join-Path $source 'tools/d12-receipt.mjs';RunClear 'native-receipt' $node @($receipt,'write-native',$out,'QA') $native $source $logs|Out-Null;RunClear 'native-receipt-check' $node @($receipt,'check',$out) $native $source $logs|Out-Null
 RunClear 'physical-ledger' $node @((Join-Path $root 'physical-ledger.mjs'),$source,$out,(Join-Path $Evidence 'physical-ledger.json')) $native $source $logs|Out-Null
 Copy-Item -LiteralPath (Join-Path $out '.frost-distribution.json') -Destination (Join-Path $Evidence 'native-inventory.json')
 $result=Json (Join-Path $Evidence 'physical-ledger.json');Need ($result.hostSha256 -ceq $hostHash -and $result.nodeSha256 -ceq $nodehash) 'Package did not keep the exact same-lane host and official Node'
 $status.success=$true;$status.hostSha256=$result.hostSha256;$status.distributionDigest=$result.distributionDigest;$status.physicalLedgerDigest=$result.physicalLedgerDigest
 Phase 'cloud-lane-complete'
}catch{
 # Diagnostics contain the exact tool/version gate when available. Uploaded status deliberately excludes absolute local paths and raw process transcripts.
 $status.success=$false;$status.errorCategory=$_.Exception.GetType().Name;WriteJson (Join-Path $Evidence 'status.json') $status
 throw
}
