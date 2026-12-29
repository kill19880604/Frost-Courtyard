# One disposable GitHub-owned Windows VM only. Never run this on the user's PC.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
   $env:RUNNER_OS -ne 'Windows' -or $env:GITHUB_REPOSITORY -ne 'kill19880604/Frost-Courtyard' -or
   $env:GITHUB_REF -notmatch '^refs/heads/qa/build-s0-hosted-isolation-preflight-[a-z0-9-]+$' -or
   $env:GITHUB_RUN_ID -notmatch '^[0-9]+$' -or $env:FROST_HOSTED_PREFLIGHT_MODE -ne 'preflight-only'){
    throw 'Not the approved disposable hosted preflight job; no changes made'
}
$os=Get-CimInstance Win32_OperatingSystem
if($os.ProductType -ne 3 -or [int]$os.BuildNumber -ne 20348 -or $env:ImageOS -ne 'win22' -or
   $PSVersionTable.PSEdition -ne 'Desktop' -or ![Environment]::Is64BitProcess){throw 'Not the exact Windows Server 2022 hosted image family'}
# The actual sparse working tree must contain no historical application sources or executables.
$workspace=(Get-Item -LiteralPath $env:GITHUB_WORKSPACE).FullName
$sourceDir=Join-Path $workspace 'qa\hosted-s0-preflight'
if($PSScriptRoot -ne $sourceDir -or ((@((Get-ChildItem -LiteralPath $workspace -Force).Name|Sort-Object) -join ';') -ne '.git;qa') -or ((@((Get-ChildItem -LiteralPath (Join-Path $workspace 'qa') -Force).Name) -join ';') -ne 'hosted-s0-preflight')){throw 'Not the exact sparse benign preflight working tree'}
$sourceEntries=@(Get-ChildItem -LiteralPath $sourceDir -Force -Recurse)
if($sourceEntries.Count -ne 3 -or @($sourceEntries|Where-Object{$_.PSIsContainer -or ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)}).Count -ne 0 -or ((@($sourceEntries.Name|Sort-Object) -join ';') -ne 'hosted-preflight-watchdog.ps1;hosted-s0-preflight.ps1;HostedWebViewProbe.cs')){throw 'The preflight source closure was not three ordinary benign files'}
$runner=[Security.Principal.WindowsIdentity]::GetCurrent()
$admin=[Security.Principal.WindowsPrincipal]::new($runner)
if(!$admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Runner does not have required temporary QA rule capability'}
$nonce=[Guid]::NewGuid().ToString('N')
$names=@("FrostS0HostedPreflight-$nonce-v4","FrostS0HostedPreflight-$nonce-v6")
$group="FrostHostedPreflight-$nonce"
$desc="FrostHostedPreflight nonce=$nonce temporary QA only"
$v4=@('0.0.0.0/2','64.0.0.0/3','96.0.0.0/4','112.0.0.0/5','120.0.0.0/6','124.0.0.0/7','126.0.0.0/8','128.0.0.0/1')
$v6=@('::/0')
$ev=Join-Path $env:GITHUB_WORKSPACE 'hosted-preflight-evidence'
if(Test-Path -LiteralPath $ev){throw 'Evidence path was not fresh'}
$null=New-Item -Path $ev -ItemType Directory
$proof=[ordered]@{schema=1;mode='preflight-only';nonce=$nonce;oldApplicationPresent=$false;oldApplicationExecuted=$false;fullRollbackAllowed=$false;runId=$env:GITHUB_RUN_ID;phases=[ordered]@{}}
$script:phase='prerequisites';$script:gateReason=''
function Need([bool]$condition,[string]$reason){
 if(!$condition){$script:gateReason=$reason;throw [InvalidOperationException]::new('preflight condition failed')}
}
function Record([string]$key,$value){$proof.phases[$key]=$value}
function Save-Proof{
 [IO.File]::WriteAllText((Join-Path $ev 'preflight.json'),($proof|ConvertTo-Json -Depth 12),[Text.UTF8Encoding]::new($false))
}
function Plain-Dir([string]$p){
 if(!(Test-Path -LiteralPath $p -PathType Container)){return $false}
 $it=Get-Item -LiteralPath $p
 return (($it.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and $it.FullName -eq $p)
}
function Microsoft-Signed([string]$p){
 Need (Test-Path -LiteralPath $p -PathType Leaf) 'required-binary-missing'
 $s=Get-AuthenticodeSignature -LiteralPath $p
 Need ($s.Status -eq 'Valid' -and $null -ne $s.SignerCertificate -and $s.SignerCertificate.Subject -match '(^|,\s*)O=Microsoft Corporation(,|$)') 'microsoft-signature-not-valid'
}
function Prefix-Key([string]$s){
 if($s -eq 'Any'){return 'Any'}
 $parts=$s.Split('/')
 if($parts.Count -ne 2){throw 'Unexpected firewall address representation'}
 $ip=[Net.IPAddress]::Parse($parts[0])
 if($parts[1] -match '^[0-9]+$'){$bits=[int]$parts[1]}
 else {
  $mask=[Net.IPAddress]::Parse($parts[1])
  $binary=-join @($mask.GetAddressBytes() | ForEach-Object {[Convert]::ToString($_,2).PadLeft(8,'0')})
  if($binary -notmatch '^1*0*$'){throw 'Noncontiguous firewall subnet mask'}
  $bits=@($binary.ToCharArray() | Where-Object {$_ -eq '1'}).Count
 }
 if($bits -lt 0 -or $bits -gt ($ip.GetAddressBytes().Count*8)){throw 'Invalid firewall prefix length'}
 return "$($ip.ToString())/$bits"
}
function Check-Equal-Set($left,$right){
 return ((@($left|Sort-Object -Unique) -join ';') -eq (@($right|Sort-Object -Unique) -join ';'))
}
function Owned-Rules([string]$store){
 return @(Get-NetFirewallRule -PolicyStore $store -ErrorAction Stop | Where-Object {$_.Name -cin $names})
}
function Profiles{
 $p=@(Get-NetFirewallProfile -PolicyStore ActiveStore -ErrorAction Stop)
 Need (Check-Equal-Set @($p.Name) @('Domain','Private','Public')) 'missing-active-firewall-profiles'
 foreach($i in $p){
  Need ($i.Enabled -eq 'True' -and $i.AllowLocalFirewallRules -ne 'False') 'firewall-profile-disabled-or-local-policy-excluded'
 }
 $services=@(Get-Service -Name BFE,MpsSvc -ErrorAction Stop)
 Need (@($services | Where-Object {$_.Status -eq 'Running'}).Count -eq 2) 'firewall-services-not-running'
 return @($p|Sort-Object Name|ForEach-Object{[ordered]@{name=[string]$_.Name;enabled=[string]$_.Enabled;allowLocal=[string]$_.AllowLocalFirewallRules;defaultInbound=[string]$_.DefaultInboundAction;defaultOutbound=[string]$_.DefaultOutboundAction}})
}
function No-Bypass{
 $bypass=@(Get-NetFirewallSecurityFilter -PolicyStore ActiveStore -ErrorAction Stop | Where-Object {$_.OverrideBlockRules -eq 'True'})
 foreach($b in $bypass){
  $r=@(Get-NetFirewallRule -AssociatedNetFirewallSecurityFilter $b -ErrorAction Stop|Where-Object{$_.Enabled -eq 'True' -and $_.Direction -eq 'Outbound'})
  Need ($r.Count -eq 0) 'active-authenticated-outbound-firewall-bypass'
 }
}
function Active-Coverage{
 $rows=@(Owned-Rules 'ActiveStore')
 Need ($rows.Count -eq 2) 'both-rules-not-in-active-policy'
 foreach($r in $rows){
  Need ($r.DisplayName -eq $r.Name -and $r.Group -eq $group -and $r.Description -eq $desc -and
    $r.Enabled -eq 'True' -and $r.Direction -eq 'Outbound' -and $r.Action -eq 'Block' -and $r.Profile -eq 'Any') 'active-rule-contract-mismatch'
  $af=Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $r -ErrorAction Stop
  $pf=Get-NetFirewallPortFilter -AssociatedNetFirewallRule $r -ErrorAction Stop
  $ap=Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $r -ErrorAction Stop
  $sf=Get-NetFirewallServiceFilter -AssociatedNetFirewallRule $r -ErrorAction Stop
  $it=Get-NetFirewallInterfaceTypeFilter -AssociatedNetFirewallRule $r -ErrorAction Stop
  $ifx=Get-NetFirewallInterfaceFilter -AssociatedNetFirewallRule $r -ErrorAction Stop
  $expected=if($r.Name -eq $names[0]){$v4}else{$v6}
  Need (Check-Equal-Set @($af.RemoteAddress|ForEach-Object{Prefix-Key $_}) @($expected)) 'active-address-coverage-not-exact'
  Need (($af.LocalAddress -join ',') -eq 'Any' -and $pf.Protocol -eq 'Any' -and ($pf.LocalPort -join ',') -eq 'Any' -and ($pf.RemotePort -join ',') -eq 'Any' -and
    $ap.Program -eq 'Any' -and $ap.Package -eq 'Any' -and $sf.Service -eq 'Any' -and $it.InterfaceType -eq 'Any' -and ($ifx.InterfaceAlias -join ',') -eq 'Any') 'active-rule-not-global-across-programs-ports-interfaces'
 }
 Record 'activeRules' ([ordered]@{count=2;allProfiles=$true;allPrograms=$true;allProtocols=$true;ipv4Prefixes=$v4;ipv6Prefixes=$v6;loopbackException='IPv4 127/8 only'})
}
function Connect-Tcp([Net.IPAddress]$ip,[int]$port){
 $c=[Net.Sockets.TcpClient]::new($ip.AddressFamily)
 try {
  $t=$c.ConnectAsync($ip,$port)
  return ($t.Wait(2500) -and $c.Connected)
 }catch{return $false}finally{$c.Dispose()}
}
function Public-V4([Net.IPAddress]$ip){
 if($ip.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork){return $false}
 $b=$ip.GetAddressBytes()
 return (!($b[0] -in @(0,10,127) -or $b[0] -ge 224 -or ($b[0] -eq 169 -and $b[1] -eq 254) -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168) -or ($b[0] -eq 100 -and $b[1] -ge 64 -and $b[1] -le 127)))
}
function Wait-For([scriptblock]$test,[int]$seconds){
 $end=[DateTime]::UtcNow.AddSeconds($seconds)
 do{if(&$test){return $true};Start-Sleep -Milliseconds 200}while([DateTime]::UtcNow -lt $end)
 return $false
}

function Write-Json([string]$file,$data){
 [IO.File]::WriteAllText($file,($data|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
}
function New-Watchdog([string]$mode,[string]$name,[int]$after){
 $power=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
 Microsoft-Signed $power
 $q=[char]34
 $taskArgString="-NoLogo -NoProfile -NonInteractive -File $q$watch$q -Mode $mode -Nonce $nonce"
 $action=New-ScheduledTaskAction -Execute $power -Argument $taskArgString
 $trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds($after)
 $principal=New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
 $settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
 $null=Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force -ErrorAction Stop
 $t=Get-ScheduledTask -TaskName $name
 Need ($t.Principal.UserId -in @('SYSTEM','S-1-5-18','NT AUTHORITY\SYSTEM') -and $t.Actions[0].Execute -eq $power -and $t.Actions[0].Arguments -eq $taskArgString -and $t.Settings.Enabled -and $t.Settings.StartWhenAvailable) 'system-watchdog-not-exact'
}
function Add-Blocks{
 Need (@(Owned-Rules 'PersistentStore').Count -eq 0 -and @(Owned-Rules 'ActiveStore').Count -eq 0) 'unexpected-owned-rule-collision'
 $null=New-NetFirewallRule -PolicyStore PersistentStore -Name $names[0] -DisplayName $names[0] -Group $group -Description $desc -Enabled True -Direction Outbound -Action Block -Profile Any -Protocol Any -RemoteAddress $v4 -ErrorAction Stop
 $null=New-NetFirewallRule -PolicyStore PersistentStore -Name $names[1] -DisplayName $names[1] -Group $group -Description $desc -Enabled True -Direction Outbound -Action Block -Profile Any -Protocol Any -RemoteAddress $v6 -ErrorAction Stop
}
function Remove-Owned{
 $count=0
 foreach($r in @(Owned-Rules 'PersistentStore')){
  if($r.Name -notin $names -or $r.Description -ne $desc -or $r.Group -ne $group){throw 'Refuse non-owned firewall removal'}
  $r|Remove-NetFirewallRule -ErrorAction Stop
  $count++
 }
 Need (@(Owned-Rules 'PersistentStore').Count -eq 0 -and @(Owned-Rules 'ActiveStore').Count -eq 0) 'owned-rules-not-restored'
 return $count
}
function Sha256-Text([string]$s){
 $h=[Security.Cryptography.SHA256]::Create()
 try{return ([BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($s)))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}
}
function Start-SanitizedShortcut([string]$shortcut,[string]$syntheticHome,[string]$temp,[int]$port,[string]$runtime){
 $saved=@{};foreach($i in Get-ChildItem Env:){$saved[$i.Name]=$i.Value}
 $allowed=@{SystemRoot=$env:SystemRoot;windir=$env:windir;ComSpec=$env:ComSpec;SystemDrive=$env:SystemDrive;
  ProgramFiles=$env:ProgramFiles;ProgramData=$env:ProgramData;Path=(Join-Path $env:SystemRoot 'System32');
  USERPROFILE=$syntheticHome;HOME=$syntheticHome;HOMEDRIVE=[IO.Path]::GetPathRoot($syntheticHome).TrimEnd('\');HOMEPATH=$syntheticHome.Substring(2);
  LOCALAPPDATA=(Join-Path $syntheticHome 'AppData\Local');APPDATA=(Join-Path $syntheticHome 'AppData\Roaming');TEMP=$temp;TMP=$temp;
  FROST_HOSTED_PROBE_ROOT=$appRoot;FROST_HOSTED_PROBE_NONCE=$nonce;FROST_HOSTED_PROBE_RUNTIME=$runtime;
  FROST_HOSTED_PROBE_PORT=[string]$port;FROST_HOSTED_RUNNER_SID_HASH=(Sha256-Text $runner.User.Value)}
 try{
  foreach($k in @($saved.Keys)){[Environment]::SetEnvironmentVariable($k,$null)}
  foreach($k in $allowed.Keys){[Environment]::SetEnvironmentVariable($k,$allowed[$k])}
  $info=[Diagnostics.ProcessStartInfo]::new()
  $info.FileName=$shortcut;$info.UseShellExecute=$true;$info.WorkingDirectory=$appRoot
  return [Diagnostics.Process]::Start($info)
 }finally{
  foreach($i in Get-ChildItem Env:){[Environment]::SetEnvironmentVariable($i.Name,$null)}
  foreach($k in $saved.Keys){[Environment]::SetEnvironmentVariable($k,$saved[$k])}
 }
}
$root=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)) "FrostS0HostedPreflight-$nonce"
$selfTask="$group-selftest";$restoreTask="$group-restore";$watch=Join-Path $root 'hosted-preflight-watchdog.ps1'
$regTask=$false;$rulePhase=$false;$probe=$null;$tcp=$null;$web=$null;$appRoot=$null;$knownIp=$null
$technical=$false;$restored=$false;$fallbackPass=$false
try{
 Need ([Environment]::UserInteractive -and [Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0) 'runner-process-not-in-interactive-session'
 Need ([string]$env:SESSIONNAME -in @('Console','RDP-Tcp#0','RDP-Tcp#1','RDP-Tcp#2','RDP-Tcp#3') -or @(Get-Process explorer -ErrorAction SilentlyContinue|Where-Object{$_.SessionId -eq [Diagnostics.Process]::GetCurrentProcess().SessionId}).Count -gt 0) 'no-actual-desktop-shell-in-runner-session'
 $initialProfiles=Profiles;Record 'initialProfiles' $initialProfiles
 No-Bypass
 $knownIp=@([Net.Dns]::GetHostAddresses('github.com')|Where-Object{Public-V4 $_}|Sort-Object IPAddressToString)|Select-Object -First 1
 Need ($null -ne $knownIp) 'official-github-public-ip-not-resolved'
 Need ((Connect-Tcp $knownIp 443) -and (Connect-Tcp $knownIp 443)) 'official-github-tcp-positive-baseline-failed'
 Record 'baselinePublicTcp' ([ordered]@{host='github.com';port=443;ip=$knownIp.ToString();sameEndpointThroughout=$true;positiveAttempts=2;protocol='tcp-connect-only-no-http-or-credentials'})
 $tcp=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0);$tcp.Start(64)
 $tcpPort=([Net.IPEndPoint]$tcp.LocalEndpoint).Port
 Need (Connect-Tcp ([Net.IPAddress]::Loopback) $tcpPort) 'baseline-loopback-failed'
 $tmpListen=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0);$tmpListen.Start();$webPort=([Net.IPEndPoint]$tmpListen.LocalEndpoint).Port;$tmpListen.Stop()
 $web=[Net.HttpListener]::new();$web.Prefixes.Add("http://127.0.0.1:$webPort/probe/");$web.Start()
 $script:phase='official-sdk-and-benign-probe'
 $local=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) 'Programs'
 if(!(Test-Path -LiteralPath $local)){ $null=New-Item -ItemType Directory -Path $local }
 Need (Plain-Dir $local) 'programs-root-not-ordinary'
 $appRoot=Join-Path $local "FrostS0HostedPreflight-$nonce"
 Need (!(Test-Path -LiteralPath $appRoot)) 'probe-root-not-fresh'
 $null=New-Item -Path $appRoot -ItemType Directory
 Need (Plain-Dir $appRoot) 'probe-root-not-ordinary'
 $syntheticHome=Join-Path $appRoot 'synthetic-home';$tmp=Join-Path $appRoot 'synthetic-temp'
 foreach($d in @($syntheticHome,$tmp,(Join-Path $syntheticHome 'AppData\Local'),(Join-Path $syntheticHome 'AppData\Roaming'))){$null=New-Item -ItemType Directory -Path $d}
 $runtimeKey='Registry::HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
 $runtime=(Get-ItemProperty -LiteralPath $runtimeKey -Name pv -ErrorAction Stop).pv
 Need ($runtime -match '^\d+\.\d+\.\d+\.\d+$' -and $runtime -ne '0.0.0.0') 'machine-webview2-runtime-not-installed'
 $runtimeExe=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFilesX86)) "Microsoft\EdgeWebView\Application\$runtime\msedgewebview2.exe"
 Microsoft-Signed $runtimeExe
 $sdk=Join-Path $appRoot 'Microsoft.Web.WebView2.1.0.4402.50.nupkg'
 $sdkHash='424rmGU0W+m74G3HM6s+MvPDZa8hGdIsU87vRgVDkzKg67q5Hp2t7quzdEXWqh1KkofUHkcgwHj2dZts1fDR0Q=='
 Invoke-WebRequest -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4402.50/microsoft.web.webview2.1.0.4402.50.nupkg' -OutFile $sdk -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 30
 $h=[Security.Cryptography.SHA512]::Create();$f=[IO.File]::OpenRead($sdk)
 try{$actual=[Convert]::ToBase64String($h.ComputeHash($f))}finally{$h.Dispose();$f.Dispose()}
 Need ($actual -eq $sdkHash -and (Get-Item -LiteralPath $sdk).Length -eq 9837338) 'official-webview2-sdk-digest-mismatch'
 $dotnet=Join-Path $env:ProgramFiles 'dotnet\dotnet.exe';Microsoft-Signed $dotnet
 & $dotnet nuget verify $sdk --all | Out-Null
 Need ($LASTEXITCODE -eq 0) 'official-nuget-signature-verification-failed'
 Add-Type -AssemblyName System.IO.Compression.FileSystem
 $zip=[IO.Compression.ZipFile]::OpenRead($sdk)
 try{
  foreach($entry in @('lib/net462/Microsoft.Web.WebView2.Core.dll','lib/net462/Microsoft.Web.WebView2.WinForms.dll','runtimes/win-x64/native/WebView2Loader.dll')){
   $found=@($zip.Entries|Where-Object{$_.FullName -ceq $entry})
   Need ($found.Count -eq 1) 'sdk-required-entry-not-unique'
   $dst=Join-Path $appRoot ([IO.Path]::GetFileName($entry))
   [IO.Compression.ZipFileExtensions]::ExtractToFile($found[0],$dst,$false)
   Microsoft-Signed $dst
  }
 }finally{$zip.Dispose()}
 $csc=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe';Microsoft-Signed $csc
 $probeExe=Join-Path $appRoot 'HostedWebViewProbe.exe'
 $core=Join-Path $appRoot 'Microsoft.Web.WebView2.Core.dll';$forms=Join-Path $appRoot 'Microsoft.Web.WebView2.WinForms.dll'
 & $csc /nologo /target:winexe /platform:x64 "/out:$probeExe" /reference:System.dll /reference:System.Core.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll /reference:System.Windows.Forms.dll "/reference:$core" "/reference:$forms" (Join-Path $PSScriptRoot 'HostedWebViewProbe.cs') | Out-Null
 Need ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $probeExe)) 'first-party-benign-probe-build-failed'
 $shortcut=Join-Path $appRoot 'HostedWebViewProbe.lnk'
 $shell=New-Object -ComObject WScript.Shell
 $lnk=$shell.CreateShortcut($shortcut);$lnk.TargetPath=$probeExe;$lnk.WorkingDirectory=$appRoot;$lnk.WindowStyle=1;$lnk.Save()
 $verify=$shell.CreateShortcut($shortcut)
 Need ($verify.TargetPath -eq $probeExe -and $verify.Arguments -eq '' -and $verify.WorkingDirectory -eq $appRoot) 'ordinary-shortcut-contract-mismatch'
 Record 'officialRuntimeAndSdk' ([ordered]@{runtime=$runtime;machineRuntimeSigned=$true;sdkVersion='1.0.4402.50';sdkSha512=$sdkHash;sdkVerified=$true;ordinaryShortcut=$true;newProbeOnly=$true})
 $script:phase='watchdog-selftest'
 Need (!(Test-Path -LiteralPath $root)) 'watchdog-root-not-fresh'
 $null=New-Item -Path $root -ItemType Directory
 Need (Plain-Dir $root) 'watchdog-root-not-ordinary'
 $acl=Get-Acl -LiteralPath $root;$acl.SetAccessRuleProtection($true,$false)
 foreach($sid in @('S-1-5-18','S-1-5-32-544')){
  $rule=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow')
  $acl.SetAccessRule($rule)
 }
 Set-Acl -LiteralPath $root -AclObject $acl
 $actualAcl=Get-Acl -LiteralPath $root
 Need ($actualAcl.AreAccessRulesProtected -and (Check-Equal-Set @($actualAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|ForEach-Object {$_.IdentityReference.Value}) @('S-1-5-18','S-1-5-32-544'))) 'watchdog-root-acl-not-local-system-and-admin-only'
 Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'hosted-preflight-watchdog.ps1') -Destination $watch
 Write-Json (Join-Path $root 'marker.json') ([ordered]@{schema=1;nonce=$nonce;mode='hosted-preflight-only';repository='kill19880604/Frost-Courtyard';names=$names;jobRunId=$env:GITHUB_RUN_ID;hostedImage='win22'})
 New-Watchdog 'SelfTest' $selfTask 120
 $regTask=$true;Start-ScheduledTask -TaskName $selfTask
 Need (Wait-For {Test-Path -LiteralPath (Join-Path $root 'watchdog-selftest.json')} 25) 'independent-system-watchdog-selftest-not-observed'
 $self=Get-Content -LiteralPath (Join-Path $root 'watchdog-selftest.json') -Raw|ConvertFrom-Json
 Need ($self.schema -eq 1 -and $self.nonce -eq $nonce -and $self.systemTask -and $self.phase -eq 'self-test-no-firewall-changes') 'system-watchdog-selftest-receipt-not-exact'
 Record 'watchdogSelfTest' $self
 Unregister-ScheduledTask -TaskName $selfTask -Confirm:$false -ErrorAction Stop
 $regTask=$false

 $script:phase='automatic-watchdog-firewall-trial'
 New-Watchdog 'Restore' $restoreTask 80
 $regTask=$true
 $next=(Get-ScheduledTaskInfo -TaskName $restoreTask).NextRunTime
 Need ($next -gt (Get-Date).AddSeconds(40) -and $next -lt (Get-Date).AddSeconds(100)) 'watchdog-automatic-deadline-not-armed'
 Record 'automaticWatchdogDeadlineArmed' $true
 $rulePhase=$true
 Add-Blocks
 Active-Coverage
 No-Bypass
 Need (!(Connect-Tcp $knownIp 443) -and !(Connect-Tcp $knownIp 443)) 'same-github-endpoint-still-reachable-during-block'
 Need (Connect-Tcp ([Net.IPAddress]::Loopback) $tcpPort) 'loopback-did-not-survive-block'
 Record 'blockedPublicTcp' ([ordered]@{negativeAttempts=2;loopbackPositive=$true;noHttpRequest=$true})
 # A previously established remote socket must not be silently counted as isolation.
 # Preserve counts only; no owner names, addresses, command lines, or secrets.
 $oldSockets=@(Get-NetTCPConnection -ErrorAction Stop|Where-Object {$_.State -eq 'Established' -and $_.RemoteAddress -ne '::1' -and $_.RemoteAddress -notmatch '^127\.' -and $_.RemoteAddress -notmatch '^::ffff:127\.'}).Count
 Record 'nonLoopbackEstablishedDuringBlockCount' $oldSockets
 $script:phase='actual-shortcut-webview2-under-firewall'
 $pending=$web.GetContextAsync()
 $probe=Start-SanitizedShortcut $shortcut $syntheticHome $tmp $webPort $runtime
 Need ($pending.Wait(18*1000)) 'visible-shortcut-webview2-did-not-reach-loopback-server'
 $req=$pending.GetAwaiter().GetResult()
 try{
  Need ($req.Request.RemoteEndPoint.Address.Equals([Net.IPAddress]::Loopback) -and $req.Request.HttpMethod -eq 'GET' -and $req.Request.RawUrl -eq '/probe/') 'unexpected-request-to-benign-loopback-server'
  $page="<html><head><meta charset='UTF-8'><title>FROST-PROBE-$nonce</title></head><body>First-party hosted QA only</body></html>"
  $bytes=[Text.Encoding]::UTF8.GetBytes($page);$req.Response.StatusCode=200;$req.Response.ContentType='text/html; charset=UTF-8';$req.Response.ContentLength64=$bytes.Length
  $req.Response.OutputStream.Write($bytes,0,$bytes.Length)
 }finally{$req.Response.Close()}
 $resultPath=Join-Path $appRoot 'probe-result.json'
 Need (Wait-For {Test-Path -LiteralPath $resultPath} 10) 'visible-webview2-result-not-observed'
 $ui=Get-Content -LiteralPath $resultPath -Raw|ConvertFrom-Json
 Need ($ui.schema -eq 1 -and $ui.nonce -eq $nonce) 'probe-receipt-nonce-mismatch'
 Record 'actualProbe' $ui
 Need ($ui.passed -and $ui.windowVisible -and $ui.foregroundOwned -and $ui.loopbackDomExact -and $ui.userDataFolderExact -and
   $ui.syntheticEnvironmentMatched -and $ui.sensitiveEnvironmentCount -eq 0 -and $ui.sessionId -ne 0 -and
   [int]$ui.browserPid -gt 0 -and [int]$ui.probePid -gt 0 -and $ui.runtimeVersion.StartsWith($runtime,[StringComparison]::Ordinal)) 'actual-interactive-webview2-proof-failed'
 $probeChild=Get-Process -Id ([int]$ui.probePid) -ErrorAction Stop
 $browserChild=Get-Process -Id ([int]$ui.browserPid) -ErrorAction Stop
 Need ($probeChild.Path -eq $probeExe -and $browserChild.Path -eq $runtimeExe -and
   $probeChild.SessionId -eq $browserChild.SessionId -and $probeChild.SessionId -eq $ui.sessionId) 'actual-probe-or-webview2-process-image-mismatch'
 Need (@(Owned-Rules 'ActiveStore').Count -eq 2 -and (Connect-Tcp ([Net.IPAddress]::Loopback) $tcpPort)) 'block-or-loopback-lost-before-ui-evidence'
 [IO.File]::WriteAllText((Join-Path $appRoot 'close-probe'),$nonce,[Text.UTF8Encoding]::new($false))
 Need ($probeChild.WaitForExit(10000) -and $probeChild.ExitCode -eq 0) 'benign-probe-did-not-close-normally'
 Need (Wait-For {!(Get-Process -Id ([int]$ui.browserPid) -ErrorAction SilentlyContinue)} 12) 'owned-webview2-browser-process-did-not-exit'
 Record 'probeNormalExit' $true
 $script:phase='automatic-deadline-recovery'
 # No manual Start-ScheduledTask during this trial. The separate SYSTEM timer must
 # restore both rules at its previously verified deadline even if this job loses connectivity.
 $restored=Wait-For {@(Get-ChildItem -LiteralPath $root -Filter 'watchdog-restore-*.json' -File).Count -eq 1 -and @(Owned-Rules 'ActiveStore').Count -eq 0} 105
 Need $restored 'timed-system-watchdog-did-not-independently-remove-both-rules'
 $receipt=@(Get-ChildItem -LiteralPath $root -Filter 'watchdog-restore-*.json' -File)
 Need ($receipt.Count -eq 1) 'automatic-watchdog-receipt-not-unique'
 $auto=Get-Content -LiteralPath $receipt[0].FullName -Raw|ConvertFrom-Json
 $lastInfo=Get-ScheduledTaskInfo -TaskName $restoreTask
 Need ($auto.schema -eq 1 -and $auto.nonce -eq $nonce -and $auto.passed -and $auto.systemTask -and $auto.phase -eq 'restore' -and
   $auto.removed -eq 2 -and @($auto.activeLeft).Count -eq 0 -and $auto.alreadyAbsent -eq 0 -and @($auto.errors).Count -eq 0 -and
   $lastInfo.LastRunTime -ge $next.AddSeconds(-3) -and $lastInfo.LastRunTime -le $next.AddSeconds(50)) 'automatic-watchdog-receipt-not-exact'
 Need (@(Owned-Rules 'PersistentStore').Count -eq 0 -and @(Owned-Rules 'ActiveStore').Count -eq 0) 'automatic-recovery-left-owned-rules'
 Need ((Connect-Tcp $knownIp 443) -and (Connect-Tcp $knownIp 443) -and (Connect-Tcp ([Net.IPAddress]::Loopback) $tcpPort)) 'same-endpoint-not-reachable-after-watchdog'
 Record 'automaticWatchdogRecovery' ([ordered]@{receipt=$auto;deadlineTriggered=$true;samePublicEndpointPositiveAttempts=2;loopbackPositive=$true})
 Unregister-ScheduledTask -TaskName $restoreTask -Confirm:$false -ErrorAction Stop
 $regTask=$false;$rulePhase=$false
 # Second tiny trial performs the main-script finally path while the same SYSTEM
 # deadline rescue is armed independently. No legacy or probe process runs in this trial.
 $script:phase='explicit-finally-recovery-trial'
 New-Watchdog 'Restore' $restoreTask 60
 $regTask=$true
 $next2=(Get-ScheduledTaskInfo -TaskName $restoreTask).NextRunTime
 Need ($next2 -gt (Get-Date).AddSeconds(25)) 'fallback-trial-watchdog-not-armed'
 $rulePhase=$true;$removed=0
 try{
  Add-Blocks;Active-Coverage
  Need (!(Connect-Tcp $knownIp 443) -and (Connect-Tcp ([Net.IPAddress]::Loopback) $tcpPort)) 'fallback-trial-block-not-effective'
 }finally{$removed=Remove-Owned}
 Need ($removed -eq 2 -and @(Owned-Rules 'ActiveStore').Count -eq 0 -and (Connect-Tcp $knownIp 443) -and (Connect-Tcp ([Net.IPAddress]::Loopback) $tcpPort)) 'explicit-finally-recovery-not-proven'
 $fallbackPass=$true;$rulePhase=$false
 Record 'explicitFinallyRecovery' ([ordered]@{removedExactlyTwo=$true;samePublicEndpointPositive=$true;loopbackPositive=$true})
 Unregister-ScheduledTask -TaskName $restoreTask -Confirm:$false -ErrorAction Stop
 $regTask=$false
 $technical=$true
}catch{
 $proof['failure']=[ordered]@{phase=$script:phase;reason=$(if($script:gateReason){$script:gateReason}else{'os-or-api-failure'});type=$_.Exception.GetType().Name}
}finally{
 if($appRoot -and !(Test-Path -LiteralPath (Join-Path $appRoot 'close-probe'))){try{[IO.File]::WriteAllText((Join-Path $appRoot 'close-probe'),$nonce,[Text.UTF8Encoding]::new($false))}catch{}}
 if($web){try{$web.Stop();$web.Close()}catch{}}
 if($tcp){try{$tcp.Stop()}catch{}}
 $clean=$false
 try{
  # Only the unique exact owned names. Never reset policy, turn off the firewall,
  # change system defaults, or delete unrelated rules. Keep SYSTEM rescue if unsure.
  if($rulePhase -or $regTask){$null=Remove-Owned}
  $clean=(@(Owned-Rules 'PersistentStore').Count -eq 0 -and @(Owned-Rules 'ActiveStore').Count -eq 0)
  if($clean -and (Test-Path -LiteralPath $root)){
   foreach($taskName in @($selfTask,$restoreTask)){
    if(Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue){Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction Stop}
   }
  }
 }catch{ $proof['cleanupFailureType']=$_.Exception.GetType().Name }
 $proof['ownedRulesAbsentFinally']=$clean
 try{
  $endProfiles=Profiles
  $proof['firewallProfilesUnchanged']=($proof.phases.Contains('initialProfiles') -and (($proof.phases.initialProfiles|ConvertTo-Json -Depth 5 -Compress) -eq ($endProfiles|ConvertTo-Json -Depth 5 -Compress)))
 }catch{$proof['firewallProfilesUnchanged']=$false}
 $proof['technicalPreflightPassed']=($technical -and $clean -and $fallbackPass -and $proof.firewallProfilesUnchanged)
 $proof['runnerIndependentStandardProfileProven']=($proof.phases.Contains('actualProbe') -and $proof.phases.actualProbe.PSObject.Properties.Name -contains 'independentStandardProfileProven' -and $proof.phases.actualProbe.independentStandardProfileProven)
 $proof['noExistingNonLoopbackTcpSocketsProven']=($proof.phases.Contains('nonLoopbackEstablishedDuringBlockCount') -and $proof.phases.nonLoopbackEstablishedDuringBlockCount -eq 0)
 Save-Proof
}
# This job can NEVER grant approval to launch the actual legacy application.
# Return red when separate standard Windows profile or isolation is not proven.
if(!$proof.technicalPreflightPassed){exit 3}
if(!$proof.runnerIndependentStandardProfileProven -or !$proof.noExistingNonLoopbackTcpSocketsProven){exit 4}
exit 0
