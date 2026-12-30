# Test authoring only. Never creates a junction outside an independently empty synthetic fixture.
[CmdletBinding()]param([Parameter(Mandatory)][ValidatePattern('^Frost-B-Fixture-[a-zA-Z0-9-]{1,48}$')][string]$Fixture)
$ErrorActionPreference='Stop'
$f=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$qa=[IO.Path]::GetFullPath((Join-Path $f 'Cache/S0-QA'))
$s=[IO.Path]::GetFullPath((Join-Path $qa $Fixture))
if([IO.Path]::GetDirectoryName($s) -ne $qa -or -not [IO.Directory]::Exists($s)){throw 'Wrong synthetic fixture'}
function NoLink([string]$p){$x=Get-Item -LiteralPath $p -Force;if($x.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Refuse an aliased fixture control or target'}}
for($i=(Get-Item -LiteralPath $s);$i;$i=$i.Parent){NoLink $i.FullName}
$tag=Join-Path $s '.frost-b-synthetic';$receipt=Join-Path $s '.frost-b-fixture-source.json';NoLink $tag;NoLink $receipt
if([IO.File]::ReadAllText($tag) -cne 'FROST_SYNTHETIC_B_V2'){throw 'not a synthetic B profile'}
$r=Get-Content -LiteralPath $receipt -Raw -Encoding utf8|ConvertFrom-Json
if($r.kind -cne 'created-empty-synthetic-s0' -or $r.noPrivateInput -ne $true -or $r.noExternalEngine -ne $true){throw 'unverified source'}
$cfg=Join-Path $s 'Data/Settings/WebConfig/config.yaml'
if((Get-FileHash -LiteralPath $cfg).Hash.ToLowerInvariant() -cne $r.configSha256){throw 'configuration changed before test'}
$rows=@();foreach($c in @('Web','QQ')){
 $profile=if($c -eq 'Web'){'Data/Settings/Web/default-user'}else{'Data/QQ/Runtime/default-user'}
 foreach($pair in @(,@('characters',"Data/Characters/$c/characters")+,@('User Avatars',"Data/Characters/$c/User Avatars")+,@('chats',"Data/Conversations/$c/chats")+,@('groups',"Data/Conversations/$c/groups")+,@('group chats',"Data/Conversations/$c/group chats")+,@('worlds',"Data/Memories/$c/worlds")+,@('vectors',"Data/Memories/$c/vectors")+,@('user/images',"Library/Images/$c")+,@('user/files',"Library/Audio/$c"))){
  $rows+=@{logical="$profile/$($pair[0])";target=$pair[1]}
 }
}
if($rows.Count -ne 18){throw 'wrong fixture contract'}
$contract=(Get-Content -LiteralPath (Join-Path $PSScriptRoot '../deployment/Operations/layout-v1.contract.json') -Raw -Encoding utf8|ConvertFrom-Json).directories
foreach($row in $rows){
 if($contract.PSObject.Properties[$row.logical].Value -cne $row.target){throw 'data layout contract differs'}
 foreach($v in @($row.logical,$row.target)){
  $vpath=[IO.Path]::GetFullPath((Join-Path $s $v));if(-not $vpath.StartsWith($s+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'outside fixture'}
  for($p=[IO.DirectoryInfo]$vpath;$p -and $p.FullName.Length -ge $s.Length;$p=$p.Parent){if(Test-Path -LiteralPath $p.FullName){NoLink $p.FullName}}
 }
 if(Test-Path -LiteralPath (Join-Path $s $row.logical)){throw 'will not replace an existing fixture directory'}
}
foreach($row in $rows){
 $t=[IO.Path]::GetFullPath((Join-Path $s $row.target));$l=[IO.Path]::GetFullPath((Join-Path $s $row.logical));[IO.Directory]::CreateDirectory($t)|Out-Null;[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($l))|Out-Null
 New-Item -ItemType Junction -Path $l -Target $t -ErrorAction Stop|Out-Null
 $item=Get-Item -LiteralPath $l -Force;if($item.LinkType -ne 'Junction' -or @($item.Target).Count -ne 1 -or @($item.Target)[0] -ine $t){throw 'OS produced a different junction type or target'}
}
$out=Join-Path $s '.frost-s0-business-qa-links.json';if(Test-Path -LiteralPath $out){throw 'immutable fixture report exists'}
[IO.File]::WriteAllText($out,(@{schema=1;fixture=$Fixture;count=$rows.Count;dataOnly=$true;links=$rows}|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
Write-Output "Created $($rows.Count) synthetic data-only S0 junctions. No production path consulted or changed."