# Historical S0 program recovery (beta.4)

This folder is a **sanitized rollback-source input**, not an installed release. It reconstructs the historical S0 program's exact ordinary first-party and ST source under a fresh local directory from the present allowlist, the official pinned SillyTavern commit and lockfiles. The accompanying SillyTavern AGPLv3 text and notice identify the full pinned corresponding modified source. It excludes the old EXE, private voice profile/reference audio, accounts, chats, model weights and all local Git history. The original PE embedded a Windows build-account path and must not be uploaded; a freshly remapped compiler output has a different hash by design. All user data remains external and is required for a real rollback.

1. Use the independently pinned official Node 24.20.0, pinned Git for Windows 2.56.1 and Rust 1.100.1, a standard MSVC/SDK environment, and an ordinary new directory. Use `node restore.mjs <absolute-new-folder>`. The script fetches only the pinned official HTTPS commit, isolates Git configuration/templates/hooks/credentials and never reads a local repository. It creates no user workspace.
2. From the recovered directory, run official npm `ci --ignore-scripts` from the two locked roots `tavern-kit` and `SillyTavern`, then rebuild the old ST assets using `node tavern-kit/build-st-assets.mjs` and regenerate bundle CSS by the original build helper. The old desktop source has Cargo.lock but no desktop npm lock. Its manifest has no package-level custom-protocol feature; the functional recovery uses the Tauri **dependency** production feature instead. The actual plain historical build retained one local Tauri source path even with remapping; this exact production command and path privacy scan succeeded for the reconstructed source on Windows. From the public repository root, with the pinned official Node/Rust tools and a newly selected verified Cargo registry directory:

```powershell
$src = (Resolve-Path -LiteralPath '<new-restored-source>').Path
$target = '<new-empty-cargo-target>'
$homePath = [Environment]::GetFolderPath('UserProfile')
$rustHome = (rustc --print sysroot).Trim()
$env:CARGO_TARGET_DIR = $target
$env:CARGO_ENCODED_RUSTFLAGS = & node .\tools\d12-native-privacy.mjs flags $homePath $src $target $env:CARGO_HOME $rustHome
if ($LASTEXITCODE -or !$env:CARGO_ENCODED_RUSTFLAGS) { throw 'Privacy flags were not prepared.' }
cargo fetch --locked --manifest-path "$src\desktop-app\src-tauri\Cargo.toml"
if ($LASTEXITCODE) { throw 'Official locked dependency fetch failed.' }
cargo build --release --features tauri/custom-protocol --offline --locked --manifest-path "$src\desktop-app\src-tauri\Cargo.toml"
if ($LASTEXITCODE) { throw 'Locked host compilation failed.' }
node .\tools\d12-native-privacy.mjs scan "$target\release\frost-courtyard.exe" $homePath
if ($LASTEXITCODE) { throw 'Historical host privacy gate failed.' }
```

Set CARGO_HOME to a fresh official-registry cache, or an independently verified inert archive cache for an explicitly labeled local rehearsal. Failed verification or any embedded local path blocks that rebuilt program; do not upload the original PE or the rebuilt PE as source. The old CSS generated identically, but ST prebuilt library bytes and historical EXE bytes may differ because the clean build tool/path policy has changed. Preserve the pinned input fingerprint and test actual old behavior/format, not the old private PE hash. The old program binary, installed npm modules and ST prebuilt bundle are produced by this recovery, not part of source uploads.
3. The legacy program can automatically prepare OneBot and warm AGY/Work quota, therefore never launch it within the owner's normal environment as a smoke test. A separate clean Windows environment with no real credentials, explicit scoped loopback endpoints, no ambient provider executable/history/PATH, disabled automatic external QQ, empty synthetic account folders, and outbound network isolation is required. Test both explicit isolated Web/bridge data overrides and a separate S0 v1 layout with the real original directory contract. Place only the two verified public workflow seed files from `recovery-public-seeds/` into the new synthetic Web account `default-user/user/workflows/` with no-overwrite copies, and point that synthetic account extension link to the reconstructed `extensions/courtyard-workspace` directory. Never apply this to the current user's Data. A fresh rollback shell must not read or rewrite the production links until selected and approved. No unrelated app/security policies may be changed.
4. Voice's historical `profile.json` is deliberately not distributed. The actual private profile and models must remain in the user's separately retained local data directory and be restored by the local authorized storage-mapping procedure; never manufacture an actual user's voice. A synthetic rollback fixture keeps external engines disabled.
5. Only when this exact remote source, a clean independently built program, startup, dual synthetic data contracts, and old/new compatibility have all been verified can this serve as a stable rollback. Do not assume it authorizes deleting the only old installed program or any user data.
