# Large approved program members only. The caller has separately verified this trusted installer, provenance, slot and destinations.
# FileShare.Read denies writers, replacement and delete during BOTH passes. No policy, security descriptor or certificate operations.
[CmdletBinding()]param([Parameter(Mandatory)][string]$Source,[Parameter(Mandatory)][string]$Destination,[Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$Sha256,[Parameter(Mandatory)][long]$Length)
$ErrorActionPreference='Stop'
if($Length -le 0 -or $Source -eq $Destination -or (Test-Path -LiteralPath $Destination)){throw 'New, separate destination required'}
$sourceInfo=Get-Item -LiteralPath $Source -Force;if($sourceInfo.PSIsContainer -or ($sourceInfo.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Expected physical program file'}
$sourceStream=[IO.File]::Open($sourceInfo.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 if($sourceStream.Length -ne $Length){throw 'Approved length differs'}
 $h=[Security.Cryptography.SHA256]::Create()
 try{$actual=[BitConverter]::ToString($h.ComputeHash($sourceStream)).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}
 if($actual -cne $Sha256){throw 'Approved digest differs; no output was opened'}
 $sourceStream.Position=0;$out=[IO.File]::Open($Destination,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$sourceStream.CopyTo($out,1048576);$out.Flush($true)}finally{$out.Dispose()}
}finally{$sourceStream.Dispose()}
if((Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Sha256){throw 'Destination failed independent readback; never activate'}
