# Isolated benign fixtures only. No real EXE, link, profile or desktop entry is opened.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../Repair-TavernIcon.ps1') -DefineOnly
$f=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../Cache'))
$q=[IO.Path]::GetFullPath((Join-Path $f ('Shortcut-Repair-QA-'+[guid]::NewGuid().ToString('N'))))
if([IO.Path]::GetDirectoryName($q) -ine $f -or (Test-Path -LiteralPath $q)){throw 'Bad fixture'}
$programs=Join-Path $q 'Programs';$legacy=Join-Path $q 'OldApp';[IO.Directory]::CreateDirectory($legacy)|Out-Null
[IO.File]::WriteAllText((Join-Path $legacy 'Frost Courtyard.exe'),'not executable - legacy fixture')
function resolve { Resolve-FrostRepairSlot -Programs $programs -Legacy $legacy }
function denied {try {$null=resolve}catch{return $true};return $false}
if((resolve).Kind -ne 'legacy'){throw 'Old install stopped resolving'}
$base=Join-Path $programs 'Frost Courtyard';$slot=Join-Path $base 'versions/b2';[IO.Directory]::CreateDirectory($slot)|Out-Null
if(!(denied)){throw 'Incomplete B should never point back to old program'}
function store([string]$p,$v){[IO.File]::WriteAllText($p,($v|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))}
$files=@{};foreach($n in @('Frost Courtyard.exe','tavern-neko.ico')){$p=Join-Path $slot $n;[IO.File]::WriteAllText($p,'plain fixture '+$n);$files[$n]=@{sha256=(Get-FileHash -LiteralPath $p).Hash;bytes=(Get-Item $p).Length}}
$book=Join-Path $slot '.frost-program-v2.json';$digest='b'*64;store $book @{schema=2;profile='production';releaseId='b2';contentDigest=$digest;files=$files}
$state=Join-Path $base 'managed-state-v2.json'
$s=@{schema=2;current='b2';known=@{b2=@{scope='specified-full';bookSha256=(Get-FileHash $book).Hash;contentDigest=$digest}}}
store $state $s;if(!(denied)){throw 'Not accepted must stop'}
$s.accepted=@{releaseId='b2'};store $state $s
if((resolve).Root -ine $slot -or (resolve).Kind -ne 'managed-confirmed'){throw 'Complete accepted slot was not resolved'}
[IO.File]::WriteAllText((Join-Path $slot 'Frost Courtyard.exe'),'changed fixture');if(!(denied)){throw 'Host changed but was accepted'}
$s.current='../old';store $state $s;if(!(denied)){throw 'Invalid state not refused'}
'6/6 isolated shortcut-target checks passed. Did not create a shortcut, run a fixture executable, or touch daily data.'
