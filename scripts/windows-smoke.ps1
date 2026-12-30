param([switch]$Install, [switch]$PreviousPreview, [switch]$IsolatedInstall, [string]$SevenZip)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if (Get-Process -Name dh -ErrorAction SilentlyContinue) { throw 'DH already running. Leave it untouched.' }
$v = (Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
$base = "DH-Windows/release/DH-$v-windows-x64"
$setup = (Resolve-Path "$base-setup.exe").Path
$archive = (Resolve-Path "$base-portable.zip").Path
if ($PreviousPreview) {
    if (!$Install -or $env:GITHUB_ACTIONS -or $env:DH_UPDATE_REPO -or $v -ne '0.1.0') { throw 'Preview migration is a local-only installation check' }
    $preview = 'DH-0.1.4-windows-x64-setup.exe'
    $previousSetup = if (Test-Path -LiteralPath "DH-Windows/archive/previews/$preview") {
        (Resolve-Path -LiteralPath "DH-Windows/archive/previews/$preview").Path
    } else {
        (Resolve-Path -LiteralPath "DH-Windows/release/$preview").Path
    }
}
$env:DH_SMOKE_ID = [guid]::NewGuid().ToString()
$name = 'DH'
if ($IsolatedInstall) {
    if ($Install -or $PreviousPreview -or $env:GITHUB_ACTIONS) { throw 'IsolatedInstall is a separate local test mode' }
    if (!$SevenZip -or ![IO.Path]::IsPathRooted($SevenZip) -or !(Test-Path -LiteralPath $SevenZip -PathType Leaf)) { throw 'Supply the full path to a local 7-Zip executable' }
    $name = 'DHSmoke' + $env:DH_SMOKE_ID.Replace('-', '')
    $Install = $true
}
$uninstallKey = "Software\Microsoft\Windows\CurrentVersion\Uninstall\$name"
$product = "HKCU:\Software\$name\$name"
$existingPublisher = Test-Path "HKCU:\Software\$name"
if ($Install -and ((Test-Path "HKCU:\$uninstallKey") -or (Test-Path "HKLM:\$uninstallKey") -or (Test-Path $product))) { throw 'Refusing to change an existing DH installation' }
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--lang=zh-CN'
$root = (New-Item -ItemType Directory (Join-Path ([IO.Path]::GetTempPath()) ('DH smoke ' + $env:DH_SMOKE_ID))).FullName
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $root 'WebView2'
$target = Join-Path $root '安装目录'
function Find-Control($window, $name, [switch]$EditField) {
    $cond = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name)
    if ($EditField) {
        $type = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit)
        $cond = [System.Windows.Automation.AndCondition]::new($cond,$type)
    }
    $limit = (Get-Date).AddSeconds(35)
    do {
        foreach ($control in $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond)) {
            if (!$control.Current.IsOffscreen) { return $control }
        }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $limit)
    $buttons = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)
    $visible = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,$buttons) | Where-Object { !$_.Current.IsOffscreen } | ForEach-Object { $_.Current.Name }
    Write-Host ("Visible buttons in smoke window: " + ($visible -join ', '))
    throw "Missing control: $name"
}
function Stop-TestApp($p) {
    if (!$p.HasExited -and (!$p.CloseMainWindow() -or !$p.WaitForExit(15000))) { throw 'DH did not close cleanly' }
    if ($p.ExitCode -ne 0) { throw "Unexpected DH exit: $($p.ExitCode)" }
}
function Invoke-Control($window, $name) {
    # WebView2 can expose a button before its first layout or focus scroll finishes.
    $element = Find-Control $window $name
    $until = (Get-Date).AddSeconds(5)
    do {
        $rect = $element.Current.BoundingRectangle
        Start-Sleep -Milliseconds 120
        $element = Find-Control $window $name
        if ($element.Current.IsEnabled -and $rect.Equals($element.Current.BoundingRectangle)) { break }
        if ((Get-Date) -gt $until) { throw "Control did not settle: $name" }
    } while ($true)
    $value = $null
    foreach ($pattern in @(
        [System.Windows.Automation.InvokePattern]::Pattern,
        [System.Windows.Automation.SelectionItemPattern]::Pattern,
        [System.Windows.Automation.TogglePattern]::Pattern,
        [System.Windows.Automation.ExpandCollapsePattern]::Pattern
    )) {
        if ($element.TryGetCurrentPattern($pattern, [ref]$value)) {
            switch ($pattern.ProgrammaticName) {
                'InvokePatternIdentifiers.Pattern' { $value.Invoke(); return }
                'SelectionItemPatternIdentifiers.Pattern' { $value.Select(); return }
                'TogglePatternIdentifiers.Pattern' { $value.Toggle(); return }
                'ExpandCollapsePatternIdentifiers.Pattern' { $value.Expand(); return }
            }
        }
    }
    throw "Control is not actionable: $name"
}
function Test-DH($exe, $channel, $p = $null, [switch]$ReplacePortable, [switch]$CheckWorkspace, [switch]$Reinstalled) {
    if (!$p) { $p = Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe) -PassThru }
    $next = $null
    try {
        # Get-Process returns a lazy handle for the app launched by NSIS. Keep it open to read ExitCode.
        $null = $p.Handle
        $limit = (Get-Date).AddSeconds(45)
        do {
            Start-Sleep -Milliseconds 200
            $p.Refresh()
            if ($p.HasExited) { throw "DH exited early: $($p.ExitCode)" }
        } until (($p.MainWindowHandle -ne 0 -and $p.MainWindowTitle -ceq 'DH') -or (Get-Date) -gt $limit)
        if (!$p.Responding -or $p.MainWindowTitle -cne 'DH') { throw 'No responsive DH window' }
        $win = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
        foreach ($name in @('文件', '视图', '消息', '最小化')) { $null = Find-Control $win $name }
        # A replacement WebView can be exposed before the old focused window
        # finishes closing. Target the new window's menu button explicitly.
        (Find-Control $win '帮助').SetFocus()
        Invoke-Control $win '帮助'
        Invoke-Control $win '关于 DH'
        $null = Find-Control $win "$channel · $v"
        if (!$env:DH_UPDATE_REPO) { $null = Find-Control $win '此版本尚未配置 GitHub 更新源，不会自动联网。' }
        else { $null = Find-Control $win '检查更新' }
        Write-Host "PASS: DH $channel $v, desktop controls and update status"
        if ($CheckWorkspace) {
            Invoke-Control $win '关闭弹窗'
            Invoke-Control $win '新建项目聊天'
            Invoke-Control $win '项目文件'
            $null = Find-Control $win 'sample.txt'
            Invoke-Control $win '关闭工作区面板'
            Invoke-Control $win '工作流'
            $null = Find-Control $win '添加步骤'
            Invoke-Control $win '关闭弹窗'
            Write-Host 'PASS: installed WebView opens fixture project, files and workflow'
            Invoke-Control $win '设置'
            Invoke-Control $win '工具权限'
            $null = Find-Control $win '新聊天默认权限'
            foreach ($pref in @(
                @{Name='Windows 系统沙箱'; Default='Off'; Saved='On'},
                @{Name='显示任务清单'; Default='On'; Saved='Off'; Page='子智能体'}
            )) {
                if ($pref.Page) { Invoke-Control $win $pref.Page }
                $setting = $pref.Name
                # The caption and the switch have the same accessible name in WebView2.
                $null = Find-Control $win $setting
                $match = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, $setting)
                $controls = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $match)
                $toggle = $null
                foreach ($control in $controls) {
                    if (!$control.Current.IsOffscreen -and $control.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) { break }
                }
                if (!$toggle) {
                    $types = $controls | ForEach-Object { $_.Current.ControlType.ProgrammaticName + ':' + (($_.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName }) -join ',') }
                    throw "Missing toggle for $setting ($types)"
                }
                $expected = if ($Reinstalled) { $pref.Saved } else { $pref.Default }
                if ($toggle.Current.ToggleState.ToString() -ne $expected) { throw "Unexpected setting: $setting (expected $expected)" }
                if (!$Reinstalled) {
                    $toggle.Toggle()
                    $until = (Get-Date).AddSeconds(5)
                    while ($toggle.Current.ToggleState.ToString() -eq $expected) {
                        if ((Get-Date) -gt $until) { throw "Setting did not change: $setting" }
                        Start-Sleep -Milliseconds 100
                    }
                }
            }
            Write-Host 'PASS: packaged sandbox and task list switches match the expected profile state'
            Invoke-Control $win '外观'
            Invoke-Control $win '深色'
            Invoke-Control $win '个性化'
            $editor = Find-Control $win '自定义指令' -EditField
            $null = Find-Control $win '复制指令文件路径'
            $profile = Join-Path $root 'data\AGENTS.md'
            $pattern = $editor.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            if (Test-Path -LiteralPath $profile) {
                if ($pattern.Current.Value -ne 'DH fixture instructions') { throw 'Saved personal instructions were not restored' }
            } else {
                $pattern.SetValue('DH fixture instructions')
                $null = Find-Control $win '有未保存的修改'
                Invoke-Control $win '保存'
                $limit = (Get-Date).AddSeconds(10)
                while (!(Test-Path -LiteralPath $profile) -and (Get-Date) -lt $limit) { Start-Sleep -Milliseconds 120 }
                if ((Get-Content -Raw -LiteralPath $profile) -ne 'DH fixture instructions') { throw 'Saved personal instructions differ' }
            }
            Write-Host 'PASS: global instructions in isolated DH profile'
            Invoke-Control $win '使用统计'
            $null = Find-Control $win '刷新使用统计'
            Invoke-Control $win '每周'
            Invoke-Control $win '累计'
            Invoke-Control $win '近 30 天'
            Write-Host 'PASS: usage dashboard, heatmap controls and 30-day range'
            Invoke-Control $win '模型设置'
            $null = Find-Control $win '添加供应商'
            $byName = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, '高级')
            $advanced = $win.FindFirst([Windows.Automation.TreeScope]::Descendants, $byName)
            if ($advanced) { $advanced.SetFocus() }
            Invoke-Control $win '高级'
            $null = Find-Control $win '默认请求模板'
            $null = Find-Control $win '复制 DH 模板'
            $null = Find-Control $win '复制 Codex CLI 模板'
            Invoke-Control $win '关闭高级设置'
            Invoke-Control $win '连接'
            Invoke-Control $win 'SSH'
            $null = Find-Control $win 'SSH 主机' -EditField
            $null = Find-Control $win '远程项目目录' -EditField
            Write-Host 'PASS: request profiles and SSH workspace controls'
            Invoke-Control $win '模型设置'
            $null = Find-Control $win '添加供应商'
            Invoke-Control $win '接入 Magpie'
            $baseUrl = Find-Control $win 'Magpie 网关地址' -EditField
            if ($baseUrl.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -ne 'http://127.0.0.1:3425/v1') { throw 'Wrong Magpie URL' }
            $null = Find-Control $win '获取模型列表'
            Write-Host 'PASS: Magpie connector opens with a loopback gateway; no discovery without consent'
            Invoke-Control $win '返回应用'
            Invoke-Control $win '添加'
            Invoke-Control $win '引用会话或任务'
            $lookup = Find-Control $win '会话或任务 ID' -EditField
            $lookup.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('later')
            Invoke-Control $win '读取'
            Invoke-Control $win '在新聊天中引用'
            $prompt = Find-Control $win '消息' -EditField
            $draft = $prompt.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $limit = (Get-Date).AddSeconds(8)
            while ($draft.Current.Value -notmatch 'Later message' -and (Get-Date) -lt $limit) { Start-Sleep -Milliseconds 150 }
            if ($draft.Current.Value -notmatch 'Later message' -or $draft.Current.Value -match 'Fixture answer') { throw 'Task reference includes unexpected messages' }
            $draft.SetValue('')
            Write-Host 'PASS: real task ID lookup, log preview and scoped new-chat draft'
            Invoke-Control $win 'DH Smoke Chat'
            $null = Find-Control $win 'Later message'
            $null = Find-Control $win '第 1 轮 · Local smoke test'
            # The original message contains only the TeX command, not this Unicode symbol.
            $null = Find-Control $win '∞'
            Write-Host 'PASS: installed WebView2 loads the math formatter and exposes rendered MathML'
            Invoke-Control $win '分享对话'
            Invoke-Control $win '编辑副本'
            $share = Find-Control $win '分享副本' -EditField
            $copy = $share.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
            if ($copy -notmatch 'Fixture answer' -or $copy -notmatch 'Later message' -or $copy -match 'DH fixture instructions') { throw 'Share preview is incorrect' }
            Invoke-Control $win '关闭弹窗'
            Write-Host 'PASS: actual turn index and local share preview without personalized instructions'
            foreach ($name in @('更多回复操作','分支到新聊天')) {
                $control = Find-Control $win $name
                $control.SetFocus()
                Invoke-Control $win $name
            }
            try {
                $null = Find-Control $win '分支 · DH Smoke Chat'
            } catch {
                $buttons = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)
                $labels = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants,$buttons) | ForEach-Object { $_.Current.Name }
                Write-Host ('Fixture buttons: ' + ($labels -join ', '))
                node --no-warnings -e "const db=new (require('node:sqlite').DatabaseSync)(process.argv[1],{readOnly:true}); console.log(db.prepare('SELECT title FROM sessions').all()); db.close()" "$root\data\dh.sqlite"
                throw
            }
            Write-Host 'PASS: installed WebView opens settings, changes theme, and branches at an existing response'
        }
        if ($ReplacePortable) {
            # Exercise Windows image locks and single-instance handoff with the real ZIP, offline.
            $folder = Split-Path $exe
            $backup = New-Item -ItemType Directory (Join-Path $folder ('.dh-update-' + [guid]::NewGuid().ToString('N')))
            $sentinel = Join-Path $folder 'keep.txt'
            Set-Content -LiteralPath $sentinel -Value 'unchanged'
            Expand-Archive -LiteralPath $archive -DestinationPath $backup.FullName
            foreach ($entry in @(Get-ChildItem -LiteralPath $backup.FullName -File)) {
                $targetFile = Join-Path $folder $entry.Name
                [IO.File]::Move($targetFile, ($entry.FullName + '.old'))
                [IO.File]::Move($entry.FullName, $targetFile)
            }
            $start = [Diagnostics.ProcessStartInfo]::new($exe)
            $start.UseShellExecute = $false
            $start.WorkingDirectory = $folder
            $start.EnvironmentVariables['DH_PREVIOUS_BUILD'] = $backup.Name
            $next = [Diagnostics.Process]::Start($start)
            Stop-TestApp $p
            Test-DH $exe $channel $next
            if ((Test-Path -LiteralPath $backup.FullName) -or (Get-Content -LiteralPath $sentinel) -ne 'unchanged') { throw 'Portable handoff did not preserve data or clean up backups' }
            Write-Host 'PASS: portable in-use image replacement and restart'
        }
    } finally {
        if (!$p.HasExited) { Stop-TestApp $p }
        if ($next -and !$next.HasExited) { Stop-TestApp $next }
    }
}
function Invoke-Installer($file, $arguments) {
    $p = Start-Process -FilePath $file -ArgumentList $arguments -PassThru
    if (!$p.WaitForExit(120000) -or $p.ExitCode -ne 0) { throw "Installer failed: $($p.ExitCode)" }
}
try {
    $portable = New-Item -ItemType Directory (Join-Path $root 'portable')
    Expand-Archive -LiteralPath $archive -DestinationPath $portable.FullName
    $exe = Join-Path $portable.FullName 'DH.exe'
    foreach ($entry in Get-ChildItem -LiteralPath $portable.FullName -Force) {
        if ($entry.Name -cnotin @('DH.exe', 'WebView2Loader.dll') -or $entry.PSIsContainer) { throw 'Unexpected portable entry' }
        if ((Get-FileHash $entry.FullName).Hash -ne (Get-FileHash "DH-Windows/$($entry.Name)").Hash) { throw "Wrong portable file: $($entry.Name)" }
    }
    Test-DH $exe '便携版' -ReplacePortable
    if (!(Test-Path "$root\data\dh.sqlite") -or !(Test-Path $env:WEBVIEW2_USER_DATA_FOLDER)) { throw 'Smoke profile isolation failed' }
    if ($Install) {
        if ($IsolatedInstall) {
            # Do not run the real installer on a machine where DH is already installed.
            $payload = (New-Item -ItemType Directory (Join-Path $root 'payload')).FullName
            $files = @(Get-ChildItem -LiteralPath $portable.FullName -File | Where-Object { $_.Name -in @('DH.exe','WebView2Loader.dll') } | ForEach-Object { $_.Name })
            & $SevenZip e "-o$payload" $setup @files | Out-Null
            if ($LASTEXITCODE -ne 0 -or !(Test-Path "$payload\dh.exe")) { throw 'Cannot extract the actual installer payload' }
            $setup = Join-Path $root 'test-setup.exe'
            & "$PSScriptRoot/windows.ps1" -SmokeId $env:DH_SMOKE_ID
            if ((Get-Item -LiteralPath $setup).VersionInfo.ProductName -cne $name) { throw 'Refusing to install without a unique name' }
        }
        $project = (New-Item -ItemType Directory (Join-Path $root '临时项目')).FullName
        Set-Content -LiteralPath "$project\sample.txt" -Value 'hello'
        # The first launch initializes the isolated database. Seed only a disposable test path.
        @'
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const db = new DatabaseSync(process.argv[2]);
db.prepare('INSERT INTO projects(id,name,host,path) VALUES (?,?,?,?)').run('smoke','DH Fixture','',path.toNamespacedPath(process.argv[3]));
const sid = require('node:crypto').randomUUID();
db.prepare('INSERT INTO sessions(id,title,model,updated) VALUES (?,?,?,?)').run(sid,'DH Smoke Chat','',Date.now());
const add = db.prepare('INSERT INTO messages(sid,kind,body,label,job,activity) VALUES (?,?,?,?,?,?)');
add.run(sid,'user','Local smoke test','','fixture',null);
add.run(sid,'assistant','Fixture answer\n\n$$\\infty$$','Fixture','fixture',JSON.stringify({wait:750}));
add.run(sid,'user','Later message','','later',null);
// The dashboard hides its chart controls until a model reports usage.
db.prepare("INSERT INTO model_usage(day,sid,provider,model,tokens,reported,requests,started,ended,cache_hits,cache_input,cache_reports) VALUES(date('now','localtime'),?,'Fixture','smoke',42,1,1,?,?,0,0,0)").run(sid,Date.now(),Date.now());
db.close();
'@ | node --no-warnings - "$root\data\dh.sqlite" $project
        if ($LASTEXITCODE -ne 0) { throw 'Test workspace setup failed' }
        if ($PreviousPreview) {
            Invoke-Installer $previousSetup "/S /NS /D=$target"
            $v = '0.1.4'
            Test-DH "$target\dh.exe" '安装版'
            $v = '0.1.0'
            Set-Content -LiteralPath "$target\keep.txt" -Value 'unchanged'
            Invoke-Installer $setup "/S /NS /UPDATE /D=$target"
            if ((Get-Content -LiteralPath "$target\keep.txt") -ne 'unchanged') { throw 'Preview migration lost an unrelated file' }
        } else {
            Invoke-Installer $setup "/S /NS /D=$target"
        }
        if ($IsolatedInstall) {
            if (!(Test-Path "HKCU:\$uninstallKey")) { throw 'Test installer registration missing' }
            foreach ($file in $files) {
                if ((Get-FileHash "$payload\$file").Hash -ne (Get-FileHash "$target\$file").Hash) { throw "Different installer payload: $file" }
            }
            Write-Host 'PASS: unique test registration, installed application files match the actual release installer byte-for-byte'
        }
        Test-DH "$target\dh.exe" '安装版' -CheckWorkspace
        if ($PreviousPreview) { Write-Host 'PASS: 0.1.4 preview to local 0.1.0 in-place' }
        Set-Content -LiteralPath "$target\keep.txt" -Value 'unchanged'
        # NSIS RunAsUser can restart outside our isolated environment. Test /R on clean CI machines only.
        if ($env:GITHUB_ACTIONS -eq 'true' -and !(Test-Path "$env:LOCALAPPDATA\dev.dh.workbench")) {
            Invoke-Installer $setup "/P /NS /UPDATE /R /D=$target"
            $limit = (Get-Date).AddSeconds(30)
            do {
                $restarted = Get-Process -Name dh -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq "$target\dh.exe" }
                if ($restarted) { break }
                Start-Sleep -Milliseconds 200
            } while ((Get-Date) -lt $limit)
            if (!$restarted) { throw 'Installer did not restart DH from the original directory' }
            Test-DH "$target\dh.exe" '安装版' $restarted
            Write-Host 'PASS: automatic restart by installer'
        } else {
            Invoke-Installer $setup "/P /NS /UPDATE /D=$target"
            Test-DH "$target\dh.exe" '安装版' -CheckWorkspace -Reinstalled
        }
        if ((Get-Content -LiteralPath "$target\keep.txt") -ne 'unchanged') { throw 'Unrelated file changed' }
        @'
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2],{readOnly:true});
const config = JSON.parse(db.prepare('SELECT data FROM config WHERE id=1').get().data);
assert.equal(config.theme, 'dark');
assert.equal(config.prefs.retries, 10);
assert.equal(config.prefs.sandbox, true);
assert.equal(config.prefs.show_todos, false);
console.log('PASS: sandbox opt-in and hidden task list survive reinstall');
assert.equal(config.prefs.ui_size, 14);
assert.equal(config.prefs.appearance.content_size, 14);
assert.equal(config.prefs.code_size, 13);
assert.equal(config.prefs.appearance.terminal_palette, undefined);
console.log('PASS: installed interface and chat at 14 px, code at 13 px');
const rows = db.prepare('SELECT id,title FROM sessions ORDER BY updated').all();
assert(rows.length >= 2);
for (const row of rows) {
  const actual = db.prepare('SELECT body FROM messages WHERE sid=? ORDER BY id').all(row.id).map(m=>m.body);
  const expected = ['Local smoke test','Fixture answer\n\n$$\\infty$$'];
  if (row.title==='DH Smoke Chat') expected.push('Later message');
  assert.deepEqual(actual, expected);
}
db.close();
'@ | node --no-warnings - "$root\data\dh.sqlite"
        if ($LASTEXITCODE -ne 0) { throw 'Stored preferences or response branch incorrect' }
        Write-Host 'PASS: actual saved theme, default retry count and response boundary survive reinstall'
        Write-Host 'PASS: in-place reinstall, data preservation and launch from the same path'
    }
} finally {
    if ($Install -and (Test-Path "$target\uninstall.exe")) {
        Invoke-Installer "$target\uninstall.exe" "/S _?=$target"
        if (Test-Path "HKCU:\$uninstallKey") { throw 'Uninstall registration remains' }
        if ((Test-Path $product) -and (Get-Item $product).GetValue('') -eq $target) {
            Remove-Item -LiteralPath $product
            $publisher = Split-Path $product
            if (!$existingPublisher -and (Test-Path $publisher) -and (Get-Item $publisher).SubKeyCount -eq 0 -and (Get-Item $publisher).ValueCount -eq 0) { Remove-Item -LiteralPath $publisher }
        }
        Write-Host 'PASS: removed the temporary test installation'
    }
    # WebView2 releases the profile after the app process exits.
    $limit = (Get-Date).AddSeconds(15)
    while (Test-Path -LiteralPath $root) {
        try {
            Remove-Item -LiteralPath $root -Recurse -Force
        } catch {
            if ((Get-Date) -ge $limit) { Write-Warning "Could not clean smoke profile: $root"; break }
            Start-Sleep -Milliseconds 300
        }
    }
}
