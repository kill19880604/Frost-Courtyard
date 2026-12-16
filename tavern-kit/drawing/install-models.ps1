param(
    [ValidateSet('anima38b','anima38bEncoder','mossEncoder','mossVae','mossInt8','krea2Vae','krea2Encoder','krea2TurboInt8','krea2TurboFp8','krea2RawInt8','krea2','krea2Fp8','krea2Raw','krea2All','all','modelscope')][string]$Asset = 'modelscope',
    [ValidateRange(8,256)][int]$ChunkMiB = 64,
    [string]$MossModelScopeRepo = ''
)

$ErrorActionPreference = 'Stop'
# Force direct Mainland China download; never route large model weights through a proxy.
foreach ($var in 'HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy') {
    Remove-Item "Env:$var" -ErrorAction SilentlyContinue
}

$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$comfy = Join-Path $project 'ComfyUI_windows_portable/ComfyUI/models'
$models = [ordered]@{
    mossVae         = @('modelscope', 'Comfy-Org/MOSS-Image', 'vae/flux2-vae.safetensors', 'vae/flux2-vae.safetensors', 336211292L, '868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3')
    anima38bEncoder = @('modelscope', 'lylogummy/Anima-3.8B', 'text_encoders/qwen35_4b.safetensors', 'text_encoders/qwen35_4b.safetensors', 4779016600L, 'ea289be7c916726d09953c7db9971c82b280e694b5d7c47f8ad9ffad6acb54ba')
    anima38b        = @('modelscope', 'lylogummy/Anima-3.8B', 'difussion_models/Anima-3.8B-v1.1.safetensors', 'diffusion_models/Anima-3.8B-v1.1.safetensors', 8809227318L, '4a458d26b21efa350073422f756d521b4397d9ca5964da4dc6bd9ae258a29629')
    mossEncoder     = @('modelscope', 'Comfy-Org/MOSS-Image', 'text_encoders/qwen3.5_9b_bf16.safetensors', 'text_encoders/qwen3.5_9b_bf16.safetensors', 19306312328L, '7e6e9f08d598f829cb940e60ac0c698e1f1c27a47daffd7e598cd78c78b4cc53')
    mossInt8        = @('hf-mirror',  'SumomoLee/MossYume-int8', 'diffusion_models/MossYume_v01_int8_convrot.safetensors', 'diffusion_models/MossYume_v01_int8_convrot.safetensors', 5413698934L, '66e48d87ebea81aa7742b900c7e1f623ecd11b82345f6c91f50161c9faa4d159')
    krea2Vae        = @('modelscope', 'Comfy-Org/Krea-2', 'vae/qwen_image_vae.safetensors', 'vae/qwen_image_vae.safetensors', 253806246L, 'a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f')
    krea2Encoder    = @('modelscope', 'Comfy-Org/Krea-2', 'text_encoders/qwen3vl_4b_fp8_scaled.safetensors', 'text_encoders/qwen3vl_4b_fp8_scaled.safetensors', 5242467968L, '54bd5144df0bbc25dd6ccadfcb826b521445a1b06ae5a42570bdd2974ca87094')
    krea2TurboInt8  = @('modelscope', 'Comfy-Org/Krea-2', 'diffusion_models/krea2_turbo_int8_convrot.safetensors', 'diffusion_models/krea2_turbo_int8_convrot.safetensors', 13492686496L, '8e4eeda70dd5037ab1ba2bef6b417f9f901e26093117cf397f741fc1fdaaf3f1')
    krea2TurboFp8   = @('modelscope', 'Comfy-Org/Krea-2', 'diffusion_models/krea2_turbo_fp8_scaled.safetensors', 'diffusion_models/krea2_turbo_fp8_scaled.safetensors', 13141730784L, 'eb4dd8c612cfd10f64f25b057e6e6bbcb5737c94a7372177e456dbf7579502f1')
    krea2RawInt8    = @('modelscope', 'Comfy-Org/Krea-2', 'diffusion_models/krea2_raw_int8_convrot.safetensors', 'diffusion_models/krea2_raw_int8_convrot.safetensors', 13492686496L, '5585a4a38c4bcfb6fde2d480a4aa6edf7f665721ebde56d30662c35a45f5fa5c')
}

$assets = switch ($Asset) {
    'all'        { @('mossVae', 'anima38bEncoder', 'anima38b', 'mossEncoder', 'mossInt8', 'krea2Vae', 'krea2Encoder', 'krea2TurboInt8') }
    'modelscope' { @('mossVae', 'anima38bEncoder', 'anima38b', 'mossEncoder') }
    'krea2'      { @('krea2Vae', 'krea2Encoder', 'krea2TurboInt8') }
    'krea2Fp8'   { @('krea2Vae', 'krea2Encoder', 'krea2TurboFp8') }
    'krea2Raw'   { @('krea2Vae', 'krea2Encoder', 'krea2RawInt8') }
    'krea2All'   { @('krea2Vae', 'krea2Encoder', 'krea2TurboInt8', 'krea2RawInt8') }
    default      { @($Asset) }
}

foreach ($id in $assets) {
    $provider, $repo, $remoteFile, $localRel, $size, $sha = $models[$id]
    if ($id -eq 'mossInt8' -and $MossModelScopeRepo.Trim()) {
        $provider = 'modelscope'
        $repo = $MossModelScopeRepo.Trim().Trim('/')
    }
    $encodedPath = ($remoteFile.Split('/') | ForEach-Object { [Uri]::EscapeDataString($_) }) -join '/'
    $url = if ($provider -eq 'hf-mirror') {
        "https://hf-mirror.com/$repo/resolve/main/$encodedPath"
    } else {
        "https://modelscope.cn/models/$repo/resolve/master/$encodedPath"
    }
    $target = Join-Path $comfy $localRel
    $part = $target + '.part'
    if (Test-Path -LiteralPath $target) {
        if ((Get-Item -LiteralPath $target).Length -ne $size) {
            throw "Size mismatch in existing file: $target"
        }
        if ($sha -and (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ine $sha) {
            throw "Checksum mismatch in existing file: $target"
        }
        Write-Output "Verified $id ($localRel)"
        continue
    }
    New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
    $rangeFile = $part + '.range'
    $stalled = 0
    $reported = -1
    while ($true) {
        $before = if (Test-Path -LiteralPath $part) { (Get-Item -LiteralPath $part).Length } else { 0L }
        if ($before -ge $size) { break }
        $bucket = [math]::Floor($before / 512MB)
        if ($bucket -ne $reported) {
            Write-Output ('{0}: {1:N1} / {2:N1} MiB' -f $id, ($before / 1MB), ($size / 1MB))
            $reported = $bucket
        }
        $count = [math]::Min([long]($ChunkMiB * 1MB), [long]($size - $before))
        $range = '{0}-{1}' -f $before, ($before + $count - 1)
        $code = & "$env:SystemRoot/System32/curl.exe" '--noproxy=*' --fail --location --silent --show-error --range $range --max-filesize $count --connect-timeout 15 --speed-limit 2048 --speed-time 35 --max-time 240 --output $rangeFile --write-out '%{response_code}' $url
        if ($LASTEXITCODE -ne 0 -or $code -ne '206' -or -not (Test-Path -LiteralPath $rangeFile) -or (Get-Item -LiteralPath $rangeFile).Length -ne $count) {
            $stalled++
            if ($stalled -ge 8) { throw "Download stalled on $id at $before bytes (HTTP $code). Restart this command to resume." }
            Start-Sleep -Seconds 2
            continue
        }
        $in = [IO.File]::OpenRead($rangeFile)
        try {
            $out = [IO.File]::Open($part, [IO.FileMode]::Append)
            try { $in.CopyTo($out) } finally { $out.Dispose() }
        } finally { $in.Dispose() }
        Remove-Item -LiteralPath $rangeFile -Force -ErrorAction SilentlyContinue
        $stalled = 0
    }
    if ((Get-Item -LiteralPath $part).Length -ne $size) {
        throw "Downloaded file size mismatch: $part"
    }
    if ($sha -and (Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -ine $sha) {
        throw "Downloaded file failed SHA256 verification: $part"
    }
    Move-Item -LiteralPath $part -Destination $target -ErrorAction Stop
    Write-Output "Verified $id ($localRel)"
}
Write-Output 'Selected model assets downloaded and verified (direct Mainland China).'
