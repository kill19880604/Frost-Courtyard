# Re-link an existing layout-v1 after rebuilding cache. Never invent or overwrite user data.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'Layout.ps1')
if(!(Test-Path -LiteralPath "$F/App/frost-layout-v1")){throw 'Missing layout marker'}
$rebuildable=@('Cache','Cache/Bridge')
foreach($name in $rebuildable){[IO.Directory]::CreateDirectory([IO.Path]::GetFullPath((Join-Path $F $name)))|Out-Null}
& "$F/Source/tools/prepare-dev-layout.ps1"
foreach($row in $layout.GetEnumerator()){Connect-LayoutDirectory $row.Key $row.Value}
foreach($row in $contract.files.GetEnumerator()){
 $link=[IO.Path]::GetFullPath((Join-Path $F $row.Key));$target=[IO.Path]::GetFullPath((Join-Path $F $row.Value))
 if(!$link.StartsWith("$F\App\") -or !$target.StartsWith("$F\Data\") -or !(Test-Path -LiteralPath $target -PathType Leaf)){throw 'Missing or invalid persistent target'}
 if(!(Get-Item -LiteralPath $link -ErrorAction SilentlyContinue)){[IO.Directory]::CreateDirectory((Split-Path $link))|Out-Null;New-Item -ItemType HardLink -Path $link -Target $target -ErrorAction Stop|Out-Null}
}
& "$F/App/node/node.exe" "$F/Docs/Operations/release-slots.mjs" verify
if($LASTEXITCODE -ne 0){throw 'Unexpected path / detached file. No existing data was overwritten; reconcile manually.'}

