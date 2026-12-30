# Privacy-preserving release diagnostic. Never changes Windows policy, file-zone marks or trust stores.
[CmdletBinding()] param(
 [Parameter(Mandatory)][ValidateSet('Inspect','Verify','SignRelease')][string]$Action,
 [Parameter(Mandatory)][string]$File,
 [string]$ExpectedThumbprint, [uri]$TimestampUrl, [string]$StageRoot
)
Set-StrictMode -Version 3; $ErrorActionPreference='Stop'
function Sdk([string]$name) {
 $base=Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits/10/bin'
 if(!(Test-Path -LiteralPath $base)){throw 'Install the Windows SDK Signing Tools component on the publisher workstation.'}
 $tool=Get-ChildItem -LiteralPath $base -Directory|Where-Object {$_.Name -match '^10\.\d+\.\d+\.\d+$'}|Sort-Object {[version]$_.Name} -Descending|ForEach-Object {Join-Path $_.FullName ('x64/'+$name)}|Where-Object {Test-Path -LiteralPath $_ -PathType Leaf}|Select-Object -First 1
 if(!$tool){throw "Windows SDK tool unavailable: $name"};return $tool
}
$p=(Get-Item -LiteralPath $File -Force).FullName
if([IO.Path]::GetExtension($p) -ne '.exe'){throw 'Expected a Windows executable.'}
function ReadTrust {
 $sig=Get-AuthenticodeSignature -LiteralPath $p
 $streams=@(Get-Item -LiteralPath $p -Stream * |Select-Object -ExpandProperty Stream)
 $zone=if($streams -contains 'Zone.Identifier') { (@(Get-Content -LiteralPath $p -Stream Zone.Identifier) | Where-Object {$_ -match '^ZoneId=\d+$'} | Select-Object -First 1) } else {$null}
 # Do not collect Zone.Identifier source/referrer URLs or account/profile data.
 [ordered]@{file=[IO.Path]::GetFileName($p);sha256=(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant();authenticode=$sig.Status.ToString();signatureType=$sig.SignatureType.ToString();signer=$(if($sig.SignerCertificate){$sig.SignerCertificate.Subject}else{$null});thumbprint=$(if($sig.SignerCertificate){$sig.SignerCertificate.Thumbprint}else{$null});timeStamped=[bool]$sig.TimeStamperCertificate;zoneId=$zone}
}
if($Action -ne 'Inspect'){
 if($ExpectedThumbprint -notmatch '^[A-Fa-f0-9]{40}$'){throw 'A separately verified publisher certificate thumbprint is required. Do not derive this pin from the candidate.'}
 $expected=$ExpectedThumbprint.ToUpperInvariant()
}
if($Action -eq 'SignRelease'){
 # Explicit opt-in for a publisher-operated, fresh staging directory. No default signer or private key export.
 if(!$StageRoot -or !$TimestampUrl -or $TimestampUrl.Scheme -ne 'https' -or $TimestampUrl.UserInfo){throw 'Signing requires an explicit staging root and trusted HTTPS RFC 3161 service.'}
 if([IO.Path]::GetFileName($p) -notin @('frost-courtyard.exe','Frost Courtyard.exe')){throw 'Only sign the reviewed, compiled Frost host here; never third-party binaries.'}
 $r=(Get-Item -LiteralPath $StageRoot -Force).FullName.TrimEnd('\')
 if(![IO.File]::Exists((Join-Path $r '.frost-signing-stage')) -or ![string]::Equals((Split-Path -Parent $p),$r,[StringComparison]::OrdinalIgnoreCase)){throw 'Use a fresh dedicated signing stage with .frost-signing-stage and the reviewed host directly inside it.'}
 $gate=Join-Path $PSScriptRoot '../deployment/Operations/release-trust.ps1'
 $pre=(& $gate -Candidate $p -DestinationParent $r | Out-String)|ConvertFrom-Json
 # Unsigned is expected before signing. A low-integrity or nonlocal signing input is not.
 if($pre.localDevelopment.locationChecksPass -ne $true){throw 'Signing input/parent is not an ordinary protected local staging area; no signer was accessed.'}
 $item=Get-Item -LiteralPath $p -Force;while($item){if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType -eq 'HardLink'){throw 'Refusing linked signing destination.'};$next=Split-Path -Parent $item.FullName;if(!$next -or $next -eq $item.FullName){break};$item=Get-Item -LiteralPath $next -Force}
 if((Get-AuthenticodeSignature -LiteralPath $p).Status.ToString() -ne 'NotSigned'){throw 'Already signed or invalid file. Do not overwrite an existing signature.'}
 $approvedDigest=[IO.File]::ReadAllText((Join-Path $r '.frost-signing-stage')).Trim()
 if($approvedDigest -notmatch '^[a-fA-F0-9]{64}$' -or $approvedDigest -ne (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash){throw 'Unsigned candidate hash differs from the reviewed stage marker.'}
 $cert=Get-Item -LiteralPath ("Cert:\CurrentUser\My\"+$expected)
 if(!$cert.HasPrivateKey -or $cert.NotAfter -lt (Get-Date) -or $cert.NotBefore -gt (Get-Date)){throw 'The explicitly authorized signing identity is unavailable or expired.'}
 $st=Sdk 'signtool.exe'; & $st sign /sha1 $expected /s My /fd SHA256 /tr $TimestampUrl.AbsoluteUri /td SHA256 $p | Out-Host
 if($LASTEXITCODE -ne 0){throw 'Signing or timestamp operation did not complete; discard the staging copy, not the input.'}
}
$trust=ReadTrust
if($Action -ne 'Inspect'){
 if($trust.authenticode -ne 'Valid' -or $trust.signatureType -ne 'Authenticode' -or !$trust.timeStamped -or $trust.thumbprint -ne $expected){throw ('PUBLISHER_GATE: expected trusted embedded signature, timestamp and pinned publisher; actual status='+$trust.authenticode)}
 $st=Sdk 'signtool.exe'; & $st verify /pa /all /tw $p | Out-Host
 if($LASTEXITCODE -ne 0){throw 'PUBLISHER_GATE: Windows Authenticode policy did not pass.'}
}
[pscustomobject]$trust | ConvertTo-Json -Compress
