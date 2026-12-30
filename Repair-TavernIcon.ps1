param([switch]$DefineOnly)
# Read-only lookup. No alternate trust source. The caller decides whether a matching desktop link can be edited.
function Resolve-FrostRepairSlot([Parameter(Mandatory)][string]$Programs,[Parameter(Mandatory)][string]$Legacy) {
    $base=[IO.Path]::GetFullPath((Join-Path $Programs 'Frost Courtyard'));$stateFile=Join-Path $base 'managed-state-v2.json'
    function Assert-Ordinary([string]$p,[bool]$directory=$false) {
        $o=Get-Item -Force -LiteralPath $p -EA Stop
        if([bool]$o.PSIsContainer -ne $directory -or ($o.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw '拒绝未知类型或重解析点。'}
    }
    if(!(Test-Path -LiteralPath $base)){
        $fallback=[IO.Path]::GetFullPath($Legacy)
        Assert-Ordinary (Join-Path $fallback 'Frost Courtyard.exe')
        return [pscustomobject]@{Root=$fallback;Kind='legacy'}
    }
    Assert-Ordinary $base $true;Assert-Ordinary $stateFile
    $s=Get-Content -LiteralPath $stateFile -Raw -Encoding utf8|ConvertFrom-Json
    $id=[string]$s.current
    if($s.schema -ne 2 -or $id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,78}$' -or $id.Contains('..') -or $id.EndsWith('.') -or $id -match '^(?:CON|AUX|NUL|PRN|(?:COM|LPT)[0-9])(?:\.|$)' -or $s.accepted.releaseId -cne $id){throw '正式 B 安装尚未验收或登记异常；原快捷方式未改动。'}
    $known=$s.known.PSObject.Properties[$id].Value
    if(!$known -or $known.scope -ne 'specified-full' -or [string]$known.bookSha256 -notmatch '^[0-9a-fA-F]{64}$'){throw '未找到已批准的完整正式程序。'}
    $vers=Join-Path $base 'versions';Assert-Ordinary $vers $true;$slot=Join-Path $vers $id;Assert-Ordinary $slot $true
    $book=Join-Path $slot '.frost-program-v2.json';Assert-Ordinary $book
    if((Get-FileHash -Algorithm SHA256 -LiteralPath $book).Hash -ne $known.bookSha256){throw '程序登记清单有变，快捷方式未改动。'}
    $b=Get-Content -LiteralPath $book -Raw -Encoding utf8|ConvertFrom-Json
    if($b.schema -ne 2 -or $b.profile -ne 'production' -or $b.releaseId -cne $id -or $b.contentDigest -ne $known.contentDigest){throw '目标不是受验正式程序。'}
    foreach($n in @('Frost Courtyard.exe','tavern-neko.ico')){
        $file=Join-Path $slot $n;Assert-Ordinary $file;$row=$b.files.PSObject.Properties[$n].Value
        if(!$row -or $row.bytes -ne (Get-Item -LiteralPath $file).Length -or $row.sha256 -ne (Get-FileHash -LiteralPath $file).Hash){throw '正式程序或图标不符合原清单。'}
    }
    return [pscustomobject]@{Root=$slot;Kind='managed-confirmed'}
}

if($DefineOnly){return}
$ErrorActionPreference = 'Stop'
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$installed = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../App'))
$legacy = if (Test-Path -LiteralPath "$installed/frost-layout-v1") { $installed } else { $PSScriptRoot }

$programs=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) 'Programs'
$chosen=Resolve-FrostRepairSlot -Programs $programs -Legacy $legacy
$appRoot=$chosen.Root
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
    $already=Test-Path -LiteralPath $linkPath
    $link = $shell.CreateShortcut($linkPath)
    if ($already -and $link.TargetPath -ine $targetExe) { throw '同名快捷方式指向其他目标，未覆盖。请先检查正式版本入口。' }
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
