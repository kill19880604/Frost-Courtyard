# Avoid launching one Node test worker per advertised logical CPU in each of two parallel builds.
# Only this temporary shell and its children are limited. No global setting, task priority, or other process is modified.
[CmdletBinding()]param([Parameter(Mandatory)][string]$NodeExe,[Parameter(Mandatory)][string]$Source,[ValidateRange(2,16)][int]$Cpus=4)
# A normal build controller creates only fresh synthetic S0 drive-target junctions.
# A restricted Node child may generate GLOBAL-device junctions; tests must not
# mislabel those as ordinary S0 junctions or weaken the application's guard.
function New-S0DriveFixture {
 $tmp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
 $base=Join-Path $tmp ('frost-s0-drive-'+[Guid]::NewGuid().ToString('N'))
 if(Test-Path -LiteralPath $base){throw 'Unexpected occupied S0 test directory'}
 [IO.Directory]::CreateDirectory($base)|Out-Null
 $storage=Join-Path $base 'storage';$outside=Join-Path $base 'synthetic-nondata';[IO.Directory]::CreateDirectory($outside)|Out-Null
 $enc=[Text.UTF8Encoding]::new($false)
 foreach($channel in 'Web','QQ'){
  $profile=Join-Path $storage $(if($channel -eq 'Web'){'Data\Settings\Web\default-user'}else{'Data\QQ\Runtime\default-user'})
  foreach($row in @(@('characters',('Data\Characters\'+$channel+'\characters')),@('User Avatars',('Data\Characters\'+$channel+'\User Avatars')),@('user\images',('Library\Images\'+$channel)),@('user\files',('Library\Audio\'+$channel)),@('user\wrong',('Library\Images\'+$channel)),@('extensions\courtyard-workspace','@external'))){
   $link=Join-Path $profile $row[0];$target=if($row[1] -eq '@external'){$outside}else{Join-Path $storage $row[1]}
   [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($link))|Out-Null;[IO.Directory]::CreateDirectory($target)|Out-Null
   if($row[0] -notin @('user\wrong','extensions\courtyard-workspace')){[IO.File]::WriteAllText((Join-Path $target 'fixture.png'),'known asset',$enc)}
   $j=New-Item -ItemType Junction -Path $link -Target $target
   if($j.LinkType -ne 'Junction' -or [string]$j.Target -ne $target){throw 'Controller could not create an ordinary drive-target S0 fixture; use a trusted normal test controller, not a looser product policy.'}
  }
 }
 [IO.File]::WriteAllText((Join-Path $base '.frost-s0-junction-fixture'),'FROST_S0_JUNCTION_QA_V1',$enc)
 return $base
}
$ErrorActionPreference='Stop';$previousFixture=$env:FROST_TEST_S0_JUNCTION_BASE;$env:FROST_TEST_S0_JUNCTION_BASE=New-S0DriveFixture;$me=[Diagnostics.Process]::GetCurrentProcess();$prior=$me.ProcessorAffinity
try{
 $available=$prior.ToInt64();$mask=0L;$n=0
 for($i=0;$i -lt 63 -and $n -lt $Cpus;$i++){ $bit=([int64]1 -shl $i);if(($available -band $bit) -ne 0){$mask=$mask -bor $bit;$n++} }
 if($mask -eq 0){throw 'Unable to reserve a bounded test process from the existing affinity mask.'}
 $me.ProcessorAffinity=[IntPtr]$mask;$actual=& $NodeExe -p "require('node:os').availableParallelism()";if([int]$actual -gt $Cpus){throw 'Test workers did not inherit the bounded CPU set.'}
 Write-Output "Functional test host reports $actual available CPUs; timeouts and business assertions are unchanged."
 Push-Location (Get-Item -LiteralPath $Source).FullName
 try{ & $NodeExe tavern-kit/verify.mjs;$rc=$LASTEXITCODE }finally{Pop-Location}
 if($rc -ne 0){throw "Full verification returned $rc"}
}finally{$me.ProcessorAffinity=$prior;$env:FROST_TEST_S0_JUNCTION_BASE=$previousFixture}
