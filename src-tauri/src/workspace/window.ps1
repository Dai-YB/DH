# Only fixed UI Automation operations. Window identifiers and labels arrive as data, never as script.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$q = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($q.action -eq 'pick') {
    $options = @(Get-Process | Where-Object { $_.Id -ne $q.owner -and $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
        try {
            [pscustomobject]@{ pid=$_.Id; born=$_.StartTime.Ticks.ToString(); window=$_.MainWindowHandle.ToInt64(); title=$_.MainWindowTitle }
        } catch { }
    } | Select-Object -First 80)
    ConvertTo-Json -InputObject $options -Compress
    exit 0
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
function Check-Target {
    $p = Get-Process -Id $q.target.pid
    if ($p.Id -eq $q.owner -or $p.MainWindowHandle -eq 0 -or $p.MainWindowHandle.ToInt64() -ne $q.target.window -or $p.StartTime.Ticks.ToString() -cne $q.target.born -or $p.MainWindowTitle -cne $q.target.title) { throw 'Window changed' }
}
Check-Target
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$q.target.window))
if ($q.action -in @('fields','fill','scroll')) {
    $condition = if ($q.action -eq 'scroll') {
        [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::IsScrollPatternAvailableProperty, $true)
    } else {
        [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    }
    $targets = @(foreach ($el in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)) {
        $v = $el.Current
        if ($v.ProcessId -ne $q.target.pid -or $v.IsPassword -or $v.IsOffscreen -or !$v.IsEnabled -or !$v.Name -or $v.Name.Length -gt 100 -or $v.Name -match '[\x00-\x1F]') { continue }
        if ($v.Name -match 'pass(word|code)|one.time.code|credit.card|secret|token|verification|pin code|密码|验证码|银行卡') { continue }
        if ($q.action -eq 'fields' -or [string]::Equals($v.Name,$q.button,[StringComparison]::Ordinal)) { $el }
    })
    if ($q.action -eq 'fields') {
        Check-Target
        ConvertTo-Json -InputObject @($targets | Select-Object -First 60 | ForEach-Object { $_.Current.Name }) -Compress
        exit 0
    }
    if ($targets.Count -ne 1) { throw 'No unique visible control' }
    $el = $targets[0]
    Check-Target
    $v = $el.Current
    if ($v.ProcessId -ne $q.target.pid -or $v.IsPassword -or $v.IsOffscreen -or !$v.IsEnabled -or ![string]::Equals($v.Name,$q.button,[StringComparison]::Ordinal)) { throw 'Control changed' }
    if ($q.action -eq 'fill') {
        $pattern = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        if ($pattern.Current.IsReadOnly) { throw 'Read-only field' }
        $pattern.SetValue([string]$q.text)
    } else {
        $pattern = $el.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)
        $direction = if ($q.text -eq 'up') { 'LargeDecrement' } else { 'LargeIncrement' }
        if (!$pattern.Current.VerticallyScrollable) { throw 'Not vertically scrollable' }
        $pattern.Scroll('NoAmount',$direction)
    }
    'true'
    exit 0
}
$condition = [System.Windows.Automation.OrCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button),
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::SplitButton)
)
$matchesFound = @()
$names = @(foreach ($el in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)) {
    $v = $el.Current
    if ($v.ProcessId -ne $q.target.pid -or $v.IsPassword -or $v.IsOffscreen -or !$v.IsEnabled -or !$v.Name -or $v.Name.Length -gt 100 -or $v.Name -match '[\x00-\x1F]') { continue }
    $v.Name
    if ([string]::Equals($v.Name,$q.button,[StringComparison]::Ordinal)) { $matchesFound += $el }
})
if ($q.action -eq 'buttons') {
    Check-Target
    ConvertTo-Json -InputObject @($names | Select-Object -First 60) -Compress
} elseif ($q.action -eq 'press' -and $matchesFound.Count -eq 1) {
    $button = $matchesFound[0]
    $pattern = $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    Check-Target
    if (![string]::Equals($button.Current.Name,$q.button,[StringComparison]::Ordinal) -or $button.Current.IsOffscreen -or $button.Current.IsPassword -or !$button.Current.IsEnabled) { throw 'Control changed' }
    $pattern.Invoke()
    'true'
} else { throw 'No unique visible button' }
