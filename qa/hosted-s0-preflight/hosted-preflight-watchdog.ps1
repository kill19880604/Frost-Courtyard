# Disposable hosted Windows QA only. Remove exactly the two nonce-owned block rules.
[CmdletBinding()]
param(
 [Parameter(Mandatory)][ValidateSet('SelfTest','Restore')][string]$Mode,
 [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Nonce
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$os=Get-CimInstance Win32_OperatingSystem
if($os.ProductType -ne 3 -or [int]$os.BuildNumber -ne 20348){throw 'Watchdog refuses non hosted Windows Server 2022 image family'}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if($identity.User.Value -ne 'S-1-5-18'){throw 'Watchdog must run as the local SYSTEM scheduled task'}
$base=[Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
$root=Join-Path $base "FrostS0HostedPreflight-$Nonce"
if(!(Test-Path -LiteralPath $root -PathType Container)){throw 'No prepared watchdog root'}
$item=Get-Item -LiteralPath $root
if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $item.FullName-ne $root){throw 'Watchdog root not ordinary'}
$marker=Get-Content -LiteralPath (Join-Path $root 'marker.json') -Raw|ConvertFrom-Json
$expected=@("FrostS0HostedPreflight-$Nonce-v4","FrostS0HostedPreflight-$Nonce-v6")
if($marker.schema-ne 1-or $marker.nonce-ne $Nonce-or $marker.mode-ne 'hosted-preflight-only'-or $marker.repository-ne 'kill19880604/Frost-Courtyard'-or $marker.jobRunId-notmatch '^[0-9]+$'-or $marker.hostedImage-ne 'win22'-or (($marker.names -join ',')-ne ($expected -join ','))){throw 'Watchdog marker not exact'}
function Save-Receipt($name,$value){
 $f=Join-Path $root $name
 $pending=$f+'.pending-'+[Guid]::NewGuid().ToString('N')
 $s=$value|ConvertTo-Json -Depth 6
 $out=[IO.File]::Open($pending,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{ $buf=[Text.UTF8Encoding]::new($false).GetBytes($s);$out.Write($buf,0,$buf.Length);$out.Flush($true) }finally{$out.Dispose()}
 [IO.File]::Move($pending,$f)
}
if($Mode-eq'SelfTest'){
 Save-Receipt 'watchdog-selftest.json' ([ordered]@{schema=1;nonce=$Nonce;systemTask=$true;phase='self-test-no-firewall-changes';whenUtc=[DateTime]::UtcNow.ToString('o')})
 exit 0
}
$removed=0
$missing=@()
$errors=@()
foreach($n in $expected){
 try{
  $rules=@(Get-NetFirewallRule -PolicyStore PersistentStore -ErrorAction Stop | Where-Object {$_.Name -ceq $n})
  if($rules.Count -eq 0){$missing+=$n;continue}
  if($rules.Count -ne 1-or $rules[0].Description-ne "FrostHostedPreflight nonce=$Nonce temporary QA only"-or $rules[0].Group-ne "FrostHostedPreflight-$Nonce"){throw 'Refuse removal of any non-owned rule'}
  $rules[0]|Remove-NetFirewallRule -ErrorAction Stop
  if(Get-NetFirewallRule -PolicyStore PersistentStore -ErrorAction Stop | Where-Object {$_.Name -ceq $n}){throw 'Owned rule remains persistent'}
  $removed++
 }catch{$errors+=@{rule=$n;kind=$_.Exception.GetType().Name}}
}
$activeLeft=@(foreach($n in $expected){if(Get-NetFirewallRule -PolicyStore ActiveStore -ErrorAction Stop | Where-Object {$_.Name -ceq $n}){$n}})
$ok=$errors.Count-eq 0-and $activeLeft.Count-eq 0
# Do not replace a prior receipt; automatic deadline and manual early rescue are distinguishable.
Save-Receipt ("watchdog-restore-"+[Guid]::NewGuid().ToString('N')+'.json') ([ordered]@{schema=1;nonce=$Nonce;systemTask=$true;phase='restore';whenUtc=[DateTime]::UtcNow.ToString('o');removed=$removed;alreadyAbsent=$missing.Count;activeLeft=$activeLeft;errors=$errors;passed=$ok})
if(!$ok){exit 3}
exit 0

