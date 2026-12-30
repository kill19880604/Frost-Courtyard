param()
$ErrorActionPreference='Stop'
$F=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'));$source=Join-Path $F 'Source'
if(!(Test-Path -LiteralPath "$F/App/frost-layout-v1") -or !(Test-Path -LiteralPath "$source/.git")){throw 'Expected an installed Frost-Courtyard root with Source.'}
$rows=@(
 @('Source/SillyTavern/node_modules','Runtime/Dependencies/Web/node_modules','Cache/DevelopmentDependencies/Web/node_modules'),
 @('Source/tavern-kit/node_modules','Runtime/Dependencies/Bridge/node_modules','Cache/DevelopmentDependencies/Bridge/node_modules'),
 @('Source/tavern-kit/data/k2-editorial','Data/Settings/Bridge/k2-editorial','Cache/DevelopmentDependencies/PrivateTestMedia/k2-editorial')
)
foreach($row in $rows){
 $link=[IO.Path]::GetFullPath((Join-Path $F $row[0]));$seed=[IO.Path]::GetFullPath((Join-Path $F $row[1]));$dest=[IO.Path]::GetFullPath((Join-Path $F $row[2]))
 if(!$link.StartsWith("$source\") -or !$dest.StartsWith("$F\Cache\DevelopmentDependencies\") -or !(Test-Path -LiteralPath $seed -PathType Container)){throw 'Unexpected path'}
 $item=Get-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue
 $itemTarget=if($item){$item.Target -replace '^Global\\(?=[A-Za-z]:\\)',''}else{''}
 if($item -and ($item.LinkType -ne 'Junction' -or ($itemTarget -ne $seed -and $itemTarget -ne $dest))){throw "Developer path occupied: $link"}
 if(!(Test-Path -LiteralPath $dest -PathType Container)){
  $stage="$dest.new-$([guid]::NewGuid().ToString('N'))";[IO.Directory]::CreateDirectory($stage)|Out-Null
  & robocopy.exe $seed $stage /E /XJ /R:0 /W:0 /MT:8 /NFL /NDL /NJH /NJS /NP
  if($LASTEXITCODE -gt 7){throw 'Incomplete dependency copy; old paths unchanged'}
  # Only publish newly assembled directories. Leave edited developer caches untouched.
  [IO.Directory]::Move($stage,$dest)
 }
 if($item -and $itemTarget -eq $dest){continue}
 if($item){[IO.Directory]::Delete($link,$false)} # removes the *verified junction only*; does not recurse into the target
 try{New-Item -ItemType Junction -Path $link -Target $dest -ErrorAction Stop|Out-Null}
 catch{if($item -and !(Get-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue)){New-Item -ItemType Junction -Path $link -Target $seed|Out-Null};throw}
}
Write-Output 'Development uses isolated dependency and private test-media caches, not the live App dependency tree.'

