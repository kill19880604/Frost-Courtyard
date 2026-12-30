# Local migration gate. Read labels/DACL/URLMon and Authenticode without changing any of them.
[CmdletBinding()]param([string]$Candidate,[string]$Reference,[string]$DestinationParent,[string]$ExpectedThumbprint,[string]$ExecutionRoot,[string]$ProgramRoot,[switch]$RequireTrusted,[switch]$BoundaryBatch)
$ErrorActionPreference='Stop'
if(!('FrostTrustRead' -as [type])){
Add-Type -TypeDefinition @"
using System;using System.ComponentModel;using System.Runtime.InteropServices;
[ComImport,Guid("79eac9ee-baf9-11ce-8c82-00aa004ba90b"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFrostTrustZone { [PreserveSig] int SetSecuritySite(IntPtr site); [PreserveSig] int GetSecuritySite(out IntPtr site); [PreserveSig] int MapUrlToZone([MarshalAs(UnmanagedType.LPWStr)] string url,out uint zone,uint flags); }
public static class FrostTrustRead {
 [DllImport("urlmon.dll")]static extern int CoInternetCreateSecurityManager(IntPtr site,out IFrostTrustZone m,uint reserve);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]static extern uint GetNamedSecurityInfoW(string name,int type,uint info,IntPtr owner,IntPtr group,IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]static extern bool ConvertSecurityDescriptorToStringSecurityDescriptorW(IntPtr desc,uint rev,uint info,out IntPtr txt,out uint size);
 [DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr ptr);
 public static uint Zone(string url){IFrostTrustZone m;Marshal.ThrowExceptionForHR(CoInternetCreateSecurityManager(IntPtr.Zero,out m,0));try{uint z;Marshal.ThrowExceptionForHR(m.MapUrlToZone(url,out z,0));return z;}finally{Marshal.ReleaseComObject(m);}}
 public static string Label(string name){IntPtr acl,descriptor;uint e=GetNamedSecurityInfoW(name,1,16,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,out acl,out descriptor);if(e!=0)throw new Win32Exception((int)e);
 try{if(acl==IntPtr.Zero)return "";IntPtr text;uint n;if(!ConvertSecurityDescriptorToStringSecurityDescriptorW(descriptor,1,16,out text,out n))throw new Win32Exception(Marshal.GetLastWin32Error());try{return Marshal.PtrToStringUni(text)??"";}finally{LocalFree(text);}}finally{LocalFree(descriptor);}}
}
"@
}
function Read-ItemTrust([string]$Path){
 $item=Get-Item -LiteralPath $Path -Force;$p=$item.FullName;$sddl=[FrostTrustRead]::Label($p);$level='Medium (implicit)';$low=$false;$inherited=$false;$nw=$true
 $ace=[regex]::Match($sddl,'\(ML;([^;]*);([^;]*);[^;]*;[^;]*;([^)]+)\)')
 if($ace.Success){$sid=$ace.Groups[3].Value;$labels=@{'UN'='Untrusted';'LW'='Low';'ME'='Medium';'MP'='MediumPlus';'HI'='High';'SI'='System';'S-1-16-0'='Untrusted';'S-1-16-4096'='Low';'S-1-16-8192'='Medium';'S-1-16-8448'='MediumPlus';'S-1-16-12288'='High';'S-1-16-16384'='System'};$level=$labels[$sid];if(!$level){$level='Unknown'};$low=$level -in @('Untrusted','Low','Unknown');$inherited=$ace.Groups[1].Value.Contains('ID');$nw=$ace.Groups[2].Value.Contains('NW')}
 $zone=[int][FrostTrustRead]::Zone(([uri]::new($p)).AbsoluteUri)
 $acl=Get-Acl -LiteralPath $p; $constituents=@([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)+@([Security.Principal.WindowsIdentity]::GetCurrent().Groups|ForEach-Object Value)
 $broadSids=@('S-1-1-0','S-1-5-11','S-1-5-32-545','S-1-15-2-1','S-1-15-2-2')
 $broad=$false;$userWrite=$false;$deny=$false
 foreach($a in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  # Summarize only allow/deny presence. No unrelated names or ACLs leave the machine.
  if(($a.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -or ((([long]$a.FileSystemRights -band 0x000D0146) -eq 0))){continue}
  $sid=$a.IdentityReference.Value
  if($a.AccessControlType -eq 'Deny'){if($constituents -contains $sid -or $broadSids -contains $sid){$deny=$true};continue}
  if($broadSids -contains $sid){$broad=$true};if($constituents -contains $sid){$userWrite=$true}
 }
 $potential=($low -or !$nw) -and ($userWrite -or $broad)
 [ordered]@{kind=$(if($item.PSIsContainer){'directory'}else{'file'});name=$item.Name;urlMon=$zone;integrity=$level;inherited=$inherited;noWriteUp=$nw;userOrGroupWriteAce=$userWrite;broadWriteAce=$broad;hasMatchingWriteDeny=$deny;possibleLowIntegrityWriter=$potential}
}
if($BoundaryBatch){
 $request=[Console]::In.ReadToEnd()|ConvertFrom-Json
 $rows=@();foreach($p in $request.paths){
  $i=Get-Item -LiteralPath $p -Force;$v=Read-ItemTrust $i.FullName
  $rows+=@([ordered]@{zone=$v.urlMon;integrity=$v.integrity;noWriteUp=$v.noWriteUp;broadWrite=$v.broadWriteAce;possibleLowWriter=$v.possibleLowIntegrityWriter;reparse=[bool]($i.Attributes -band [IO.FileAttributes]::ReparsePoint)})
 };[ordered]@{rows=$rows}|ConvertTo-Json -Depth 3 -Compress;return
}
if(!$Candidate){throw 'A specific candidate path or read-only boundary batch is required.'}
function Read-HostTrust([string]$path){
 $p=(Get-Item -LiteralPath $path -Force).FullName
 $i=Read-ItemTrust $p;$s=Get-AuthenticodeSignature -LiteralPath $p
 $i.sha256=(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant();$i.signature=$s.Status.ToString();$i.type=$s.SignatureType.ToString()
 $i.thumbprint=$(if($s.SignerCertificate){$s.SignerCertificate.Thumbprint}else{$null});$i.timestamped=[bool]$s.TimeStamperCertificate
 $i.zoneIdentifier=[bool](Get-Item -LiteralPath $p -Stream Zone.Identifier -ea SilentlyContinue);return $i
}
$file=Read-HostTrust $Candidate;$parent=Read-ItemTrust (Split-Path -Parent (Resolve-Path -LiteralPath $Candidate).Path)
$dest=if($DestinationParent){Read-ItemTrust $DestinationParent}else{$null};$base=if($Reference){Read-HostTrust $Reference}else{$null};$problems=@()
foreach($r in @($file,$parent,$dest)|Where-Object {$_}) {
 if($r.urlMon -ne 0){$problems+="NONLOCAL_ZONE:$($r.name):$($r.urlMon)"}
 if($r.integrity -in @('Low','Untrusted','Unknown') -or !$r.noWriteUp){$problems+="INTEGRITY_BOUNDARY:$($r.name):$($r.integrity)"}
 if($r.possibleLowIntegrityWriter){$problems+="POTENTIAL_LOW_WRITER:$($r.name)"}
}
$executionRoots=@()
if($ExecutionRoot -and $ProgramRoot){
 $mapping=@(
  @('node','node',$ProgramRoot),@('bridge','tavern-kit',$ProgramRoot),@('web','SillyTavern',$ProgramRoot),@('workspace','extensions/courtyard-workspace',$ProgramRoot),
  @('bridge-dependencies','tavern-kit/node_modules',$ProgramRoot),@('web-dependencies','SillyTavern/node_modules',$ProgramRoot),
  @('media','Runtime/Media',$ExecutionRoot),@('onebot','Engines/OneBot',$ExecutionRoot),@('comfy','Engines/ComfyUI',$ExecutionRoot),
  @('voice','Engines/GPT-SoVITS',$ExecutionRoot),@('comfy-python','Runtime/Python/ComfyUI',$ExecutionRoot),@('voice-python','Runtime/Python/Voice',$ExecutionRoot),
  @('voice-env','Runtime/Environments/Voice',$ExecutionRoot),@('search-extension','Extensions/Search/chrome-extension',$ExecutionRoot),
  @('web-user-extensions','Data/Settings/Web/default-user/extensions',$ExecutionRoot),@('worker-user-extensions','Data/QQ/Runtime/default-user/extensions',$ExecutionRoot))
 foreach($row in $mapping){
  $p=Join-Path $row[2] $row[1];if(!(Test-Path -LiteralPath $p -PathType Container)){$executionRoots+=@([ordered]@{id=$row[0];present=$false});$problems+="EXECUTION_ROOT_UNACCOUNTED:$($row[0])";continue}
  $item=Get-Item -LiteralPath $p -Force;if($item.LinkType){$item=$item.ResolveLinkTarget($true)};$read=Read-ItemTrust $item.FullName
  $executionRoots+=@([ordered]@{id=$row[0];present=$true;zone=$read.urlMon;integrity=$read.integrity;possibleLowIntegrityWriter=$read.possibleLowIntegrityWriter})
  if($read.urlMon -ne 0 -or $read.integrity -in @('Low','Untrusted','Unknown') -or !$read.noWriteUp -or $read.possibleLowIntegrityWriter){$problems+="UNTRUSTED_EXECUTION_ROOT:$($row[0])"}
 }
}
if($base -and $base.urlMon -eq 0 -and $file.urlMon -ne 0){$problems+='MIGRATION_ZONE_REGRESSION'}
if($base -and $base.signature -eq 'Valid' -and $file.signature -ne 'Valid'){$problems+='MIGRATION_SIGNATURE_REGRESSION'}
if($file.signature -ne 'Valid' -or $file.type -ne 'Authenticode' -or !$file.timestamped){$problems+='UNVERIFIED_PUBLISHER'}
if(!$ExpectedThumbprint -or $ExpectedThumbprint -notmatch '^[a-fA-F0-9]{40}$' -or $file.thumbprint -ne $ExpectedThumbprint){$problems+='PUBLISHER_PIN_REQUIRED_OR_MISMATCH'}
$report=[ordered]@{schema=1;candidate=$file;parent=$parent;receivingParent=$dest;reference=$base;sameBytesAsReference=($null -ne $base -and $base.sha256 -eq $file.sha256);allowed=($problems.Count -eq 0);publicReleaseAllowed=($problems.Count -eq 0);localDevelopment=[ordered]@{locationChecksPass=(@($problems|Where-Object {$_ -notin @('UNVERIFIED_PUBLISHER','PUBLISHER_PIN_REQUIRED_OR_MISMATCH')}).Count -eq 0);requiresPurchasedCertificate=$false;fullCodeChainProvenanceVerifiedByLocationTest=$false};executionRoots=$executionRoots;reasons=$problems;aclScope='Potential from MIC and matching write ACEs; not a live low-token write test.'};$report|ConvertTo-Json -Depth 6
if($RequireTrusted -and $problems.Count){throw "RELEASE_TRUST_BLOCKED: $($problems -join ', '). Keep the candidate in QA; no settings, labels or published files were changed."}
