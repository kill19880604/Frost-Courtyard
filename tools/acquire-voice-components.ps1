# Download only the package objects that appear in the frozen publisher lock.
# This does not install/import packages, access the original voice data, or start an engine.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Cache,[long]$MaxArtifactBytes=268435456,[string[]]$Name=@())
$ErrorActionPreference='Stop'
$lockPath=Join-Path $PSScriptRoot '../deployment/release-inputs/voice-windows-cp312.lock.json'
$requirements=Join-Path $PSScriptRoot '../tavern-kit/voice/requirements.lock.txt'
$lock=Get-Content -Raw -LiteralPath $lockPath|ConvertFrom-Json
if($lock.schema -ne 1 -or $lock.target -cne 'CPython 3.12 Windows x64' -or (Get-FileHash $requirements).Hash -ne $lock.requirementsDigest){throw 'Voice source lock does not match this build.'}
if($MaxArtifactBytes -lt 1 -or $MaxArtifactBytes -gt 4294967296){throw 'Choose a positive byte budget up to 4 GiB per object.'}
$cachePath=[IO.Path]::GetFullPath($Cache)
[void][IO.Directory]::CreateDirectory($cachePath)
for($p=[IO.DirectoryInfo]$cachePath;$null -ne $p;$p=$p.Parent){if($p.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Use an ordinary artifact directory, not a junction.'}}
$curl=Join-Path ([Environment]::SystemDirectory) 'curl.exe'
if(-not (Test-Path -LiteralPath $curl -PathType Leaf)){throw 'Windows system curl is required.'}
if($Name.Count -gt 0){foreach($n in $Name){if($n -notin $lock.components.name){throw "Unknown locked package: $n"}}}
$entries=@($lock.components|Where-Object{($Name.Count -eq 0 -or $_.name -in $Name) -and $_.bytes -le $MaxArtifactBytes})
foreach($row in $entries){
  $digest=[string]$row.sha256
  if($digest -cnotmatch '^[a-f0-9]{64}$' -or $row.bytes -lt 1){throw 'Incomplete publisher lock'}
  $final=Join-Path $cachePath $digest
  function Match-ObjectBytes([string]$f) {
    $x=Get-Item -LiteralPath $f -ErrorAction Stop
    if($x.PSIsContainer -or ($x.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Not an ordinary artifact file'}
    return ($x.Length -eq $row.bytes -and (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash -eq $digest)
  }
  if(Test-Path -LiteralPath $final){if(-not(Match-ObjectBytes $final)){throw "Corrupt existing artifact: $($row.name); nothing overwritten."};continue}
  $u=[Uri]$row.url
  if($u.Scheme -cne 'https' -or $u.UserInfo -or $u.Query -or $u.Fragment -or -not $u.IsDefaultPort){throw 'Not a fixed publisher URL'}
  # Use a mainland direct mirror as transport only. Origin identity is always
  # the independently frozen publisher SHA-256, not an HTTP status or a mirror digest.
  if($u.Host -ceq 'files.pythonhosted.org' -and $u.AbsolutePath -cmatch '^/packages/[a-f0-9/]+/[-_.+%a-zA-Z0-9]+$'){
    $remote='https://mirrors.aliyun.com/pypi'+$u.AbsolutePath
  }elseif($u.Host -in @('download-r2.pytorch.org','download.pytorch.org') -and $u.AbsolutePath -cmatch '^/whl/cu128/[-_.+%a-zA-Z0-9]+$'){
    $remote='https://mirrors.aliyun.com/pytorch-wheels/cu128/'+$u.Segments[-1]
  }else{throw "Unrecognized upstream source for $($row.name)"}
  $partial=$final+'.'+[guid]::NewGuid().ToString('N')+'.partial'
  try{
    & $curl -q --noproxy '*' --proto '=https' --silent --show-error --fail --connect-timeout 15 --max-time 1800 --max-filesize ([string]$row.bytes) -o $partial $remote
    if($LASTEXITCODE -ne 0){throw "Direct fetch failed for $($row.name); no proxy or alternate unpinned source used."}
    if(-not(Match-ObjectBytes $partial)){throw "Publisher size or digest mismatch: $($row.name)"}
    [IO.File]::Move($partial,$final)
  }finally{if([IO.File]::Exists($partial)){[IO.File]::Delete($partial)}}
}
[pscustomobject]@{schema=1; verified=$entries.Count; matchingTotal=@($lock.components|Where-Object{$Name.Count -eq 0 -or $_.name -in $Name}).Count; skippedOverBudget=@($lock.components|Where-Object{($Name.Count -eq 0 -or $_.name -in $Name) -and $_.bytes -gt $MaxArtifactBytes}).Count; executed=$false}

