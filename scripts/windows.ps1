param([guid]$SmokeId)
# Bundle a copy: Tauri marks the installer executable in-place. Never patch the portable EXE.
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
$version = (Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
$cargo = Get-Content -Raw src-tauri/Cargo.toml
if ($version -notmatch '^\d+\.\d+\.\d+$' -or $version -ne (Get-Content -Raw package.json | ConvertFrom-Json).version -or
    $cargo -notmatch ('(?m)^version\s*=\s*"' + [regex]::Escape($version) + '"\s*$')) { throw 'Inconsistent DH versions' }
if ($env:GITHUB_ACTIONS -and ($env:GITHUB_REF_NAME -ne "v$version" -or !$env:DH_UPDATE_REPO -or !$env:DH_UPDATE_PUBLIC_KEY)) {
    throw 'Release tag or update configuration is missing or inconsistent'
}
# The installer and portable archive must embed the same frontend we tested.
# Check Vite's content-hashed names before replacing either release artifact.
$assets = @(Get-ChildItem -LiteralPath 'dist/assets' -File | Where-Object { $_.Extension -in '.js', '.css' })
if (!$assets.Count -or !(Test-Path -LiteralPath 'dist/index.html' -PathType Leaf)) { throw 'Build the frontend before packaging' }
$image = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes((Resolve-Path 'DH-Windows/DH.exe').Path))
foreach ($asset in $assets) {
    if (!$image.Contains($asset.Name)) { throw "Stale frontend assets in DH.exe: missing $($asset.Name). Rebuild the desktop binary." }
}
$image = $null
$base = "DH-$version-windows-x64"
$out = (New-Item -Force -ItemType Directory DH-Windows/release).FullName
$work = New-Item -ItemType Directory (Join-Path 'src-tauri/target' ('package-' + [guid]::NewGuid()))
$previous = $env:CARGO_TARGET_DIR
try {
    $bin = (New-Item -ItemType Directory (Join-Path $work.FullName 'release')).FullName
    $arch = (rustc -vV | Select-String '^host: (.+)$').Matches[0].Groups[1].Value
    if ($arch -notlike 'x86_64-pc-windows-*') { throw "Unexpected target: $arch" }
    $files = @('DH-Windows/DH.exe')
    Copy-Item $files[0] (Join-Path $bin 'dh.exe')
    if ($arch -like '*-gnu') {
        $files += 'DH-Windows/WebView2Loader.dll'
        Copy-Item $files[1] $bin
    }
    $env:CARGO_TARGET_DIR = $work.FullName
    # Only local, unconfigured development installers need to replace prior 0.1.x previews.
    $options = @()
    if ($SmokeId) {
        if ($env:GITHUB_ACTIONS) { throw 'Release builds must test the actual installer' }
        $fixture = 'DHSmoke' + $SmokeId.ToString('N')
        $testDir = Join-Path ([IO.Path]::GetTempPath()) "DH smoke $SmokeId"
        $config = Join-Path $work.FullName 'fixture.json'
        @{productName=$fixture; identifier="dev.$fixture.workbench"; bundle=@{publisher=$fixture}} |
            ConvertTo-Json -Compress | Set-Content -Encoding ASCII -LiteralPath $config
        $options = @('--config', $config)
    } elseif ($version -eq '0.1.0' -and !$env:GITHUB_ACTIONS -and !$env:DH_UPDATE_REPO) {
        $devConfig = Join-Path $work.FullName 'dev.json'
        Set-Content -Encoding ASCII -LiteralPath $devConfig -Value '{"bundle":{"windows":{"allowDowngrades":true}}}'
        $options = @('--config', $devConfig)
    }
    & node_modules/.bin/tauri.cmd bundle --bundles nsis --ci @options
    if ($LASTEXITCODE -ne 0) { throw 'NSIS bundling failed' }
    $setup = @(Get-ChildItem "$bin/bundle/nsis/*.exe")
    if ($setup.Count -ne 1 -or $setup[0].Length -lt 1MB) { throw 'Expected exactly one NSIS installer' }
    if ($SmokeId) {
        if ($setup[0].Name -notlike "${fixture}_*" -or $setup[0].VersionInfo.ProductName -cne $fixture) {
            throw 'The test installer must use a unique product name'
        }
        [IO.File]::Copy($setup[0].FullName, (Join-Path $testDir 'test-setup.exe'))
        return
    }
    # The CLI can restore the input after bundling. Check the marker on the installed EXE in windows-smoke.ps1.
    $archive = Join-Path $work.FullName "$base-portable.zip"
    Compress-Archive -LiteralPath $files -DestinationPath $archive
    Copy-Item -LiteralPath $setup[0].FullName -Destination "$out/$base-setup.exe" -Force
    Copy-Item -LiteralPath $archive -Destination $out -Force
    Get-FileHash -LiteralPath "$out/$base-setup.exe", "$out/$base-portable.zip" | Format-List
} finally {
    $env:CARGO_TARGET_DIR = $previous
    Remove-Item -LiteralPath $work.FullName -Force -Recurse
}
