@echo off
setlocal
cd /d "%~dp0"
if defined DH_RUST_ROOT call "%DH_RUST_ROOT%\env.cmd" || exit /b 1
if not exist node_modules\.bin\vite.cmd call npm ci || exit /b 1
call npm run build || exit /b 1
if not exist node_modules\node-win-x64\bin\node.exe call npm ci || exit /b 1
cargo build --release --locked --features custom-protocol --manifest-path src-tauri\Cargo.toml --bin dh || exit /b 1
if not exist DH-Windows mkdir DH-Windows
copy /y src-tauri\target\release\dh.exe DH-Windows\DH.exe >nul || exit /b 1
if exist src-tauri\target\release\WebView2Loader.dll copy /y src-tauri\target\release\WebView2Loader.dll DH-Windows\WebView2Loader.dll >nul || exit /b 1
powershell.exe -NoProfile -File scripts\windows.ps1 || exit /b 1
