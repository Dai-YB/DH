$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
if (Get-Process -Name dh -ErrorAction SilentlyContinue) { throw 'DH already running. Leave it untouched.' }
$root = Join-Path ([IO.Path]::GetTempPath()) ('DH smoke ' + [guid]::Parse($env:DH_SMOKE_ID))
if ($env:WEBVIEW2_USER_DATA_FOLDER -ne "$root\WebView2") { throw 'Missing isolated WebView directory' }
function Control($name, [switch]$IncludeOffscreen, [switch]$Button, [switch]$Region) {
    $cond = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$name)
    if ($Button) {
        $type = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button)
        $cond = [Windows.Automation.AndCondition]::new($cond,$type)
    }
    if ($Region) {
        # Ignore matching toolbar text; the Agent region changes its name only after painting.
        $type = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Group)
        $cond = [Windows.Automation.AndCondition]::new($cond,$type)
    }
    $end = (Get-Date).AddSeconds(9)
    do {
        $item = $win.FindFirst([Windows.Automation.TreeScope]::Descendants,$cond)
        if ($item) {
            if ($item.Current.IsEnabled -and ($IncludeOffscreen -or !$item.Current.IsOffscreen)) {return $item}
            foreach ($other in $win.FindAll([Windows.Automation.TreeScope]::Descendants,$cond)) {
                if ($other.Current.IsEnabled -and ($IncludeOffscreen -or !$other.Current.IsOffscreen)) {return $other}
            }
        }
        Start-Sleep -Milliseconds 45
    } until ((Get-Date) -gt $end)
    $matchesByName = $win.FindAll([Windows.Automation.TreeScope]::Descendants,$cond)
    Write-Host "Missing visible control '$name'; matched $($matchesByName.Count) including offscreen elements"
    foreach ($item in $matchesByName) {
        Write-Host "  offscreen=$($item.Current.IsOffscreen), enabled=$($item.Current.IsEnabled), bounds=$($item.Current.BoundingRectangle)"
    }
    $buttons = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button)
    foreach ($item in $win.FindAll([Windows.Automation.TreeScope]::Descendants,$buttons)) {
        if ($item.Current.Name -in @('回到底部','展开全文','复制代码','复制消息','停止生成','收起')) {
            Write-Host "  $($item.Current.Name) offscreen=$($item.Current.IsOffscreen), bounds=$($item.Current.BoundingRectangle)"
        }
    }
    throw "Missing $name"
}
function Activate-Control($item) {
    $pattern = $null
    if ($item.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
        $pattern.Invoke()
    } elseif ($item.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
        $pattern.Toggle()
    } elseif ($item.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
        if ($pattern.Current.ExpandCollapseState -eq [Windows.Automation.ExpandCollapseState]::Expanded) { $pattern.Collapse() }
        else { $pattern.Expand() }
    } else {
        throw "No activation pattern for '$($item.Current.Name)'"
    }
}
function Click($name, [switch]$Button) {
    Activate-Control (Control $name -Button:$Button)
    Start-Sleep -Milliseconds 125
}
function Save-TestWindow($label) {
    if (!$env:DH_LOAD_SNAPSHOTS) {return}
    if (-not ('DhTestSurface' -as [type])) {
        Add-Type -AssemblyName System.Drawing
        Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class DhTestSurface{ [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr handle, IntPtr dc, uint flags); }'
    }
    $bounds=$win.Current.BoundingRectangle
    $image=[Drawing.Bitmap]::new([int]$bounds.Width,[int]$bounds.Height)
    $canvas=[Drawing.Graphics]::FromImage($image)
    try {
        $dc=$canvas.GetHdc()
        try { if (![DhTestSurface]::PrintWindow([IntPtr]$win.Current.NativeWindowHandle,$dc,2)) { throw 'Cannot capture isolated application window' } }
        finally { $canvas.ReleaseHdc($dc) }
        $image.Save((Join-Path $env:DH_LOAD_SNAPSHOTS "$label.png"),[Drawing.Imaging.ImageFormat]::Png)
    } finally { $canvas.Dispose();$image.Dispose() }
}
function Memory($label) {
    # Only aggregate descendants of this disposable DH instance, never unrelated WebViews.
    $all = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -Property ProcessId,ParentProcessId)
    $ids = @($app.Id)
    do {
        $previous = $ids.Count
        foreach ($item in $all) {
            if ($ids -contains $item.ParentProcessId -and $ids -notcontains $item.ProcessId) { $ids += $item.ProcessId }
        }
    } until ($previous -eq $ids.Count)
    if ($ids.Count -lt 2) {throw 'WebView child processes not found'}
    $processes = Get-Process -Id $ids -ErrorAction SilentlyContinue
    $total = ($processes | Measure-Object -Property PrivateMemorySize64 -Sum).Sum
    $filter = ($ids | ForEach-Object { "IDProcess=$_" }) -join ' OR '
    $counters = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Filter $filter -Property IDProcess,WorkingSetPrivate)
    if ($counters.Count -eq $ids.Count) {
        $working = ($counters | Measure-Object -Property WorkingSetPrivate -Sum).Sum
        Write-Host ('{0}: {1} MiB private working set' -f $label,[math]::Round($working/1MB,2))
    }
    foreach ($proc in $processes) {
        Write-Host ('  pid {0}, commit {1}, resident incl shared {2} MiB' -f $proc.Id,[math]::Round($proc.PrivateMemorySize64/1MB,1),[math]::Round($proc.WorkingSet64/1MB,1))
    }
    $app.Refresh()
    if (!$app.Responding) { throw 'Main window not responding' }
    Write-Host ('{0}: DH + {1} WebView processes {2} MiB private, DH alone {3} MiB' -f $label,($ids.Count-1),[math]::Round($total/1MB,2),[math]::Round($app.PrivateMemorySize64/1MB,2))
}
$app = Start-Process -PassThru -FilePath "$root\DH.exe" -WorkingDirectory $root
$failed = $false
try {
    $end = (Get-Date).AddSeconds(30)
    # During startup WebView2 may briefly own a 22x22 helper. Bind only to the
    # workbench for this fixture, not the first handle returned by Process.
    $ownWindow = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,$app.Id)
    $desktop = [Windows.Automation.AutomationElement]::RootElement
    do {
        Start-Sleep -Milliseconds 150
        $app.Refresh()
        if ($app.HasExited) { throw "DH exited before showing its window: $($app.ExitCode)" }
        $win = $desktop.FindAll([Windows.Automation.TreeScope]::Children,$ownWindow) | Where-Object {
            $_.Current.Name -ceq 'DH' -and $_.Current.BoundingRectangle.Width -ge 320 -and $_.Current.BoundingRectangle.Height -ge 240
        } | Select-Object -First 1
    } until ($win -or (Get-Date) -gt $end)
    if (!$win) { throw 'No usable DH workbench window found for this fixture' }
    $null = Control '消息'
    Start-Sleep -Milliseconds 900
    Memory 'Idle'
    if ($env:DH_LOAD_SNAPSHOTS) {
        Click '新聊天' -Button
        $null = Control '消息'
        Save-TestWindow 'chat-start'
    }
    if ($env:DH_LOAD_MAGPIE -eq '1') {
        Click '设置'
        Click '模型设置'
        Click '获取模型列表'
        $null = Control '路由组' -IncludeOffscreen
        $null = Control 'test/member' -IncludeOffscreen
        foreach ($action in @('收起模型列表','测试 group/daily')) {
            $button = Control $action -IncludeOffscreen
            $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            Start-Sleep -Milliseconds 200
        }
        $text = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Text)
        $deadline = (Get-Date).AddSeconds(8)
        do {
            $status = $win.FindAll([Windows.Automation.TreeScope]::Descendants,$text) | ForEach-Object { $_.Current.Name } | Where-Object { $_ -like '*对话连接成功*group/daily*test/member*流式*' }
            if ($status) { break }
            Start-Sleep -Milliseconds 100
        } while ((Get-Date) -lt $deadline)
        if (!$status) { throw 'Missing streaming Magpie probe result in the packaged WebView' }
        Write-Host 'PASS: packaged model list and streaming probe, explicit member returned'
        Click '返回应用'
    }
    if ($env:DH_LOAD_LOCAL_MAGPIE -eq '1') {
        Click '设置'
        Click '模型设置'
        Click '检测本机 Magpie'
        $null = Control '已发现本机 Magpie，选择模型或路由组后保存' -IncludeOffscreen
        $null = Control '路由组' -IncludeOffscreen
        Click '返回应用'
        Write-Host 'PASS: detected running local Magpie and loaded its catalog in the packaged WebView without saving or making a model request'
    }
    for ($i=1;$i -le 8;$i++) {
        if ($env:DH_LOAD_LONG -eq '1') {
            Click "bench-$i" -Button
        } elseif ($i -gt 1) {Click '新聊天'}
        $box = Control '消息'
        $value = $box.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
        $value.SetValue("bench-$i")
        $deadline = (Get-Date).AddSeconds(3)
        while ($value.Current.Value -ne "bench-$i" -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 25 }
        if ($value.Current.Value -ne "bench-$i") { throw "Unexpected UIA input before submit: [$($value.Current.Value)] vs [bench-$i]" }
        Click '发送'
        $null = Control '停止生成'
    }
    Memory 'Eight streaming'
    foreach ($i in @(2,6,1,7)) {
        # The accessible name includes the running indicator until completion.
        Click "bench-$i 进行中" -Button
        if ($env:DH_LOAD_LONG -eq '1') {
            # The previous conversation has a stop button too. Wait for this turn.
            $null = Control "第 10001 轮 · bench-$i" -IncludeOffscreen
        }
        $null = Control '停止生成' -Button
    }
    Memory 'After switching chats'
    $null = Control '停止生成'
    Write-Host 'PASS: the agent remains available during the eight active requests'
    $null = New-Item -ItemType File -Path (Join-Path $root 'switched')
    $stop = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'停止生成')
    $deadline = (Get-Date).AddSeconds(20)
    do {
        Start-Sleep -Milliseconds 150
        if ((Get-Date) -gt $deadline) { throw 'Selected chat did not finish streaming' }
    } while ($win.FindFirst([Windows.Automation.TreeScope]::Descendants,$stop))
    Memory 'After completion'
    Save-TestWindow 'chat-done'
    if ($env:DH_LOAD_LONG -eq '1') {
        $null = Control '完整回复'
        $pager = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'消息分段')
        if ($win.FindFirst([Windows.Automation.TreeScope]::Descendants,$pager)) {throw 'Unexpected pagination controls in chat'}
        $null = Control '复制消息' -Button
        Save-TestWindow 'continuous'
        Write-Host 'PASS: continuous response with copy action and no manual pager'
        $marker = Control '第 10000 轮 · bench-7 question 10000'
        $marker.SetFocus()
        $null = Control '轮次预览'
        (Control '为本轮添加书签' -Button).SetFocus()
        try { Click '为本轮添加书签' -Button }
        catch [Windows.Automation.ElementNotAvailableException] { Write-Host 'The add control changed during UIA activation; checking saved state' }
        $null = Control '第 10000 轮 · bench-7 question 10000 · 已加书签' -Button
        Write-Host 'PASS: historical turn is marked as bookmarked'
        (Control '对话书签' -Button).SetFocus()
        Click '对话书签' -Button
        $null = Control '已保存的轮次'
        $null = Control 'bench-7 question 10000' -Button
        (Control 'bench-7 question 8000' -Button).SetFocus()
        Click 'bench-7 question 8000' -Button
        $null = Control '回到底部' -Button
        $null = Control '第 8000 轮 · bench-7 question 8000 · 已加书签' -Button
        Write-Host 'PASS: saved turn 10000 and reopened turn 8000 from outside the current history window in WebView2'
        Click '回到底部' -Button
    } elseif ($env:DH_LOAD_CLOSE -eq 'titlebar') {
        $null = Control '复制代码' -Button
        Write-Host 'PASS: background Markdown renderer produced code controls in WebView2'
    }
    Start-Sleep -Milliseconds 6000
    Memory 'Settled'
    if ($env:DH_LOAD_SOAK -eq '1') {
        # Measure UIA menu activation separately on the current view, which doesn't load a chat.
        $sameView = Control '视图' -Button
        $baseline = foreach ($i in 1..3) {
            $timer = [Diagnostics.Stopwatch]::StartNew()
            Activate-Control $sameView
            $elapsed = $timer.ElapsedMilliseconds
            Activate-Control $sameView
            $elapsed
        }
        Write-Host "UI Automation view menu activation (ms, no chat switch): $($baseline -join ', ')"
        # Cycle the same eight completed chats. Separate resident memory while
        # actively switching from memory after WebView has had time to settle.
        $samples = @()
        for ($round = 1; $round -le 5; $round++) {
            for ($i = 1; $i -le 8; $i++) {
                $watch = [Diagnostics.Stopwatch]::StartNew()
                $button = Control "bench-$i"
                $invoke = $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
                $find = $watch.ElapsedMilliseconds
                $invoke.Invoke()
                $click = $watch.ElapsedMilliseconds
                # Wait for the new turn first; the previous reply has the same accessible label.
                $null = Control "第 10001 轮 · bench-$i" -IncludeOffscreen
                $turn = $watch.ElapsedMilliseconds
                $null = Control '完整回复'
                $ready = $watch.ElapsedMilliseconds
                $samples += [pscustomobject]@{Find=$find; Invoke=$click-$find; Turn=$turn-$click; Reply=$ready-$turn; Total=$ready}
            }
            Memory ("Reopen {0}" -f ($round * 8))
        }
        foreach ($phase in @('Find','Invoke','Turn','Reply','Total')) {
            $values = @($samples | ForEach-Object { $_.$phase } | Sort-Object)
            Write-Host "UI Automation $phase (ms incl. tree queries): median $($values[19]), p95 $($values[37]), max $($values[39])"
        }
        Start-Sleep -Milliseconds 6000
        Memory 'Settled after 40 switches'
        Write-Host 'PASS: reopened long replies across eight chats 40 times'
    }
} catch {
    # The fixture provider waits for the UI switch. A failed check before that
    # point leaves active jobs, so the normal quit guard would mask this error.
    $failed = $true
    Write-Host "Fixture failed: $($_.Exception.Message) $($_.ScriptStackTrace)"
    try { Save-TestWindow 'failure' } catch { Write-Warning $_.Exception.Message }
    throw
} finally {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    try {
        if (!$failed) {
            if ($app.HasExited) { throw 'Test process exited before shutdown check' }
            if ($env:DH_LOAD_CLOSE -eq 'titlebar') {
                $windowPattern = $win.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern)
                $handle = [IntPtr]$win.Current.NativeWindowHandle
                Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;
                public static class DhWindowRestore {
                    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr handle,int command);
                    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr handle);
                    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
                    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent,IntPtr after,string name,string caption);
                    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle,out uint process);
                    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr handle,uint message,IntPtr w,IntPtr l);
                    // Send the tray-icon crate its left-button release, scoped to this fixture.
                    public static bool OpenTray(uint process) {
                        IntPtr h=IntPtr.Zero;
                        while ((h=FindWindowEx(IntPtr.Zero,h,"tray_icon_app",null))!=IntPtr.Zero) {
                            uint owner;
                            GetWindowThreadProcessId(h,out owner);
                            if(owner==process) return PostMessage(h,6002,IntPtr.Zero,(IntPtr)0x202);
                        }
                        return false;
                    }
                }'
                Click '最小化' -Button
                $deadline = (Get-Date).AddSeconds(4)
                while (![DhWindowRestore]::IsIconic($handle)) {
                    if ($app.HasExited -or (Get-Date) -gt $deadline) {throw 'Minus did not minimize'}
                    Start-Sleep -Milliseconds 50
                }
                if (![DhWindowRestore]::IsWindowVisible($handle)) { throw 'Minus hid the window' }
                $null = [DhWindowRestore]::ShowWindowAsync($handle,9)
                Start-Sleep -Milliseconds 480
                $win = [Windows.Automation.AutomationElement]::FromHandle($handle)
                Click '最小化到系统托盘' -Button
                $deadline = (Get-Date).AddSeconds(4)
                while ([DhWindowRestore]::IsWindowVisible($handle)) {
                    if ($app.HasExited -or (Get-Date) -gt $deadline) {throw 'X did not hide the window'}
                    Start-Sleep -Milliseconds 50
                }
                if ($app.HasExited -or [DhWindowRestore]::IsIconic($handle)) {throw 'Unexpected minimize or exit'}
                Start-Sleep -Milliseconds 200
                if (![DhWindowRestore]::OpenTray($app.Id)) { throw 'Missing DH tray icon' }
                Start-Sleep -Milliseconds 600
                if (![DhWindowRestore]::IsWindowVisible($handle) -or [DhWindowRestore]::IsIconic($handle)) { throw 'Tray did not restore the window' }
                $win = [Windows.Automation.AutomationElement]::FromHandle($handle)
                Write-Host 'PASS: minus minimizes, X hides and the tray reopens the same window'
                $menu = Control '文件' -Button
                $menu.SetFocus()
                Activate-Control $menu
                # The process can exit before WebView2 returns from UIA Invoke.
                $exitButton = Control '退出 DH' -Button
                try { Activate-Control $exitButton }
                catch [Windows.Automation.ElementNotAvailableException] {
                    if (!$app.WaitForExit(2000)) { throw }
                }
            } elseif (!$app.CloseMainWindow()) { throw 'Could not request window close' }
            if (!$app.WaitForExit(12000)) { throw 'Test window did not close' }
            if ($app.ExitCode -ne 0) { throw "Unexpected test exit code: $($app.ExitCode)" }
            Write-Host "PASS: normal exit in $($timer.ElapsedMilliseconds) ms, code 0"
        }
    } finally {
        # The failure above still fails the test. Reap only our own disposable child.
        if (!$app.HasExited -and $app.Path -eq "$root\DH.exe") {
            $app.Kill()
            $null = $app.WaitForExit(5000)
        }
    }
}
