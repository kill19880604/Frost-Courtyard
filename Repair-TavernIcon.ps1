$ErrorActionPreference = 'Stop'
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$targetCmd = Join-Path $PSScriptRoot 'Start-Tavern.cmd'
$targetPs1 = Join-Path $PSScriptRoot 'Start-Services.ps1'
$shell = New-Object -ComObject WScript.Shell
$links = @(Get-ChildItem -LiteralPath $desktop -Filter '*Tavern.lnk' -File | ForEach-Object {
    $lnk = $shell.CreateShortcut($_.FullName)
    if ($lnk.TargetPath -eq $targetCmd -or ($lnk.TargetPath -match 'powershell\.exe$' -and $lnk.Arguments -like "*$targetPs1*")) { $lnk }
})
if ($links.Count -ne 1) { throw 'Expected one Tavern shortcut pointing at this installation.' }
$link = $links[0]
$source = Join-Path $PSScriptRoot 'tavern-neko.ico'
$hash = (Get-FileHash -LiteralPath $source).Hash
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'FrostCourtyard\Icons'
[void][IO.Directory]::CreateDirectory($folder)
$icon = Join-Path $folder ('tavern-neko-' + $hash.Substring(0,12) + '.ico')
if (!(Test-Path -LiteralPath $icon)) { Copy-Item -LiteralPath $source -Destination $icon }
if ((Get-FileHash -LiteralPath $icon).Hash -ne $hash) { throw 'Icon hash mismatch' }
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[ComImport,Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellImage { [PreserveSig] int GetImage(System.Drawing.Size s,uint flags,out IntPtr h); }
public static class TavernIcon {
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SHCreateItemFromParsingName(string p,IntPtr bc,ref Guid iid,out IShellImage item);
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] public static extern void SHChangeNotify(int e,uint f,string p,IntPtr arg);
 [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
 public static int Center(string path,int size) {
    IShellImage item;
    var id=typeof(IShellImage).GUID;
    Marshal.ThrowExceptionForHR(SHCreateItemFromParsingName(path,IntPtr.Zero,ref id,out item));
    IntPtr h;
    Marshal.ThrowExceptionForHR(item.GetImage(new System.Drawing.Size(size,size),4,out h));
    try { using(var b=System.Drawing.Image.FromHbitmap(h)) return b.GetPixel(b.Width/2,b.Height/2).ToArgb(); }
    finally { DeleteObject(h); }
 }
}
"@
$before = $link.IconLocation
$props = 'TargetPath','Arguments','WorkingDirectory','WindowStyle','Hotkey','Description'
try {
    $link.IconLocation = "$icon,0"
    $link.Save()
    [TavernIcon]::SHChangeNotify(0x2000,0x1005,$link.FullName,[IntPtr]::Zero)
    $after = $shell.CreateShortcut($link.FullName)
    foreach ($prop in $props) { if ($link.$prop -ne $after.$prop) { throw "Shortcut changed: $prop" } }
    foreach ($size in 16,32,48,64) {
        if ([TavernIcon]::Center($link.FullName,$size) -ne [TavernIcon]::Center($icon,$size)) { throw "Shell icon mismatch at $size" }
        Write-Host "Verified $size px"
    }
} catch {
    $link.IconLocation = $before
    $link.Save()
    [TavernIcon]::SHChangeNotify(0x2000,0x1005,$link.FullName,[IntPtr]::Zero)
    throw
}
