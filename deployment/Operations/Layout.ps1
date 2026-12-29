# Shared by install and repair. All relative paths are resolved from this install, never from cwd.
$ErrorActionPreference='Stop'
$F=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
# One machine-readable contract for repair, candidate verification and upgrade.
$contract=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'layout-v1.contract.json') -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
if(!(Test-Path -LiteralPath (Join-Path $F 'App/frost-layout-v1'))){$F=[IO.Path]::GetFullPath((Join-Path $F '..'))}
$layout=$contract.directories
function Connect-LayoutDirectory([string]$at,[string]$to){
 $link=Join-Path $F $at
 $dest=[IO.Path]::GetFullPath((Join-Path $F $to))
 if(![IO.Directory]::Exists($dest)){throw "Missing target $dest"}
 $item=Get-Item -Force -LiteralPath $link -ErrorAction SilentlyContinue
 if($item){
  if($item.LinkType -ne 'Junction' -or ($item.Target -replace '^Global\\(?=[A-Za-z]:\\)','') -ne $dest){ throw "Path occupied: $link" }
  return
 }
 [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($link)) | Out-Null
 New-Item -ItemType Junction -Path $link -Target $dest | Out-Null
}


