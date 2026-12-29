$ErrorActionPreference = 'Stop'
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$installed = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../App'))
$appRoot = if (Test-Path -LiteralPath "$installed/frost-layout-v1") { $installed } else { $PSScriptRoot }
$targetExe = Join-Path $appRoot 'Frost Courtyard.exe'
if (!(Test-Path -LiteralPath $targetExe -PathType Leaf)) {
    throw "未找到桌面端可执行文件：$targetExe"
}
$shell = New-Object -ComObject WScript.Shell
$links = @(Get-ChildItem -LiteralPath $desktop -Filter '*.lnk' -File | ForEach-Object {
    $lnk = $shell.CreateShortcut($_.FullName)
    if ($lnk.TargetPath -eq $targetExe) { $lnk }
})
if ($links.Count -eq 0) {
    $linkPath = Join-Path $desktop '霜庭酒馆.lnk'
    $link = $shell.CreateShortcut($linkPath)
    $link.TargetPath = $targetExe
    $link.WorkingDirectory = $appRoot
    $link.Description = '霜庭酒馆 · Frost Courtyard'
} else {
    $link = $links[0]
}
$source = Join-Path $appRoot 'tavern-neko.ico'
$icon = $source
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)]
public struct TavernSize { public int cx; public int cy; }
[ComImport,Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellImage { [PreserveSig] int GetImage(TavernSize s,uint flags,out IntPtr h); }
public static class TavernIcon {
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SHCreateItemFromParsingName(string p,IntPtr bc,ref Guid iid,out IShellImage item);
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] public static extern void SHChangeNotify(int e,uint f,string p,IntPtr arg);
 [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
 [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc,IntPtr h);
 [DllImport("gdi32.dll")] static extern uint GetPixel(IntPtr hdc,int x,int y);
 [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
 [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
 public static uint Center(string path,int size) {
    IShellImage item;
    var id=typeof(IShellImage).GUID;
    Marshal.ThrowExceptionForHR(SHCreateItemFromParsingName(path,IntPtr.Zero,ref id,out item));
    IntPtr h;
    var sz = new TavernSize { cx = size, cy = size };
    Marshal.ThrowExceptionForHR(item.GetImage(sz,4,out h));
    IntPtr dc = CreateCompatibleDC(IntPtr.Zero);
    IntPtr old = SelectObject(dc, h);
    try { return GetPixel(dc, size / 2, size / 2); }
    finally { SelectObject(dc, old); DeleteDC(dc); DeleteObject(h); }
 }
}
"@
$link.TargetPath = $targetExe
$link.Arguments = ''
$link.WorkingDirectory = $appRoot
$link.Description = '霜庭酒馆 · Frost Courtyard'
$link.IconLocation = "$targetExe,0"
$link.Save()
[TavernIcon]::SHChangeNotify(0x2000, 0x1005, $link.FullName, [IntPtr]::Zero)
foreach ($size in 16, 32, 48, 64) {
    if ([TavernIcon]::Center($link.FullName, $size) -ne [TavernIcon]::Center($icon, $size)) {
        throw "Shell icon mismatch at $size"
    }
    Write-Host "Verified $size px"
}
Write-Host ("Shortcut ready: " + $link.FullName + " -> " + $link.TargetPath)
