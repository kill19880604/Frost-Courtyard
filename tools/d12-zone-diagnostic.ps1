# Read-only: ask URLMon for the actual file zone rather than inferring it from ADS alone.
[CmdletBinding()]param([Parameter(Mandatory)][string[]]$Item)
$ErrorActionPreference='Stop'
if(!('FrostReadOnlyZone' -as [type])){
 Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[ComImport,Guid("79eac9ee-baf9-11ce-8c82-00aa004ba90b"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFrostUrlZoneReader {
 [PreserveSig] int SetSecuritySite(IntPtr site);
 [PreserveSig] int GetSecuritySite(out IntPtr site);
 [PreserveSig] int MapUrlToZone([MarshalAs(UnmanagedType.LPWStr)] string url,out uint zone,uint flags);
}
public static class FrostReadOnlyZone {
 [DllImport("urlmon.dll")] static extern int CoInternetCreateSecurityManager(IntPtr site, out IFrostUrlZoneReader manager, uint reserved);
 public static uint Read(string value){IFrostUrlZoneReader manager;Marshal.ThrowExceptionForHR(CoInternetCreateSecurityManager(IntPtr.Zero,out manager,0));
  try{uint zone;Marshal.ThrowExceptionForHR(manager.MapUrlToZone(value,out zone,0));return zone;}finally{Marshal.ReleaseComObject(manager);}}
}
"@
}
foreach($target in $Item){
 $p=(Get-Item -Force -LiteralPath $target).FullName;$zone=[FrostReadOnlyZone]::Read(([uri]::new($p)).AbsoluteUri)
 # Report just mandatory levels/inheritance (not user names or the rest of the DACL).
 $raw=(& "$env:WINDIR/System32/icacls.exe" $p | Out-String)
 $labels=@([regex]::Matches($raw,'(?im)(?:Mandatory Label\\[^\r\n]*?Mandatory Level|强制标签\\[^\r\n]*?强制级别|强制标签\\[^\r\n]*?强制性级别)(?::[^\r\n]+)?')|ForEach-Object {$_.Value.Trim()})
 $zoneName=@('MyComputer','LocalIntranet','TrustedSites','Internet','RestrictedSites')
 [pscustomobject]@{name=(Split-Path -Leaf $p);urlMon=[int]$zone;zoneName=$(if($zone -le 4){$zoneName[$zone]}else{'Unknown'});mandatoryLabel=$labels;zoneIdentifier=[bool](Get-Item -LiteralPath $p -Stream Zone.Identifier -ea SilentlyContinue)}
}
