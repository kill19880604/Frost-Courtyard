# Initialize only a freshly extracted, stand-alone portable. Never replace an existing mapping.
$ErrorActionPreference='Stop'; $base=[IO.Path]::GetFullPath($PSScriptRoot)
if(!(Test-Path -LiteralPath (Join-Path $base '.frost-distribution.json'))){throw 'Distribution receipt required'}
if(Test-Path -LiteralPath (Join-Path $base 'frost-layout-v1')){throw 'For a fresh portable only; the installed App uses release slots instead.'}
$source=Join-Path $base 'extensions/courtyard-workspace';$p=Join-Path $base 'SillyTavern/data/default-user/extensions';$dest=Join-Path $p 'courtyard-workspace'
if(!(Test-Path -LiteralPath (Join-Path $source 'manifest.json'))){throw 'Required frontend missing.'}
foreach($r in 'SillyTavern','SillyTavern/data','SillyTavern/data/default-user','SillyTavern/data/default-user/extensions','extensions','extensions/courtyard-workspace'){
 $d=Join-Path $base $r;if(Test-Path -LiteralPath $d){if((Get-Item -LiteralPath $d -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Refusing an externally mounted portable path.'}}
}
[IO.Directory]::CreateDirectory($p)|Out-Null
$old=Get-Item -LiteralPath $dest -Force -ea SilentlyContinue
if($old){if($old.LinkType -ne 'Junction' -or (Get-Item -LiteralPath $dest).ResolveLinkTarget($true).FullName -ne $source){throw 'An existing path occupies the extension mount. Nothing changed.'}}
else{New-Item -ItemType Junction -Path $dest -Target $source |Out-Null}
Write-Output 'Portable frontend mapped. No existing account, certificate, or Windows setting changed.'
