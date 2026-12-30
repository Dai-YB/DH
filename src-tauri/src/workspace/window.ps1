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
# Only export fixed failure codes. UI Automation exceptions can include other
# applications' titles or private text and must not be sent back to the model.
function Deny-Action([string]$reason) {
    [Console]::WriteLine((@{reason=$reason} | ConvertTo-Json -Compress))
    exit 0
}
function Check-Target {
    $p = Get-Process -Id $q.target.pid -ErrorAction SilentlyContinue
    if (!$p -or $p.Id -eq $q.owner -or $p.MainWindowHandle -eq 0 -or
        $p.MainWindowHandle.ToInt64() -ne $q.target.window -or
        ![string]::Equals($p.StartTime.Ticks.ToString(),$q.target.born,[StringComparison]::Ordinal) -or
        ![string]::Equals($p.MainWindowTitle,$q.target.title,[StringComparison]::Ordinal)) {
        Deny-Action 'window'
    }
}
Check-Target
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$q.target.window))
if (!$root -or $root.Current.ProcessId -ne $q.target.pid -or
    $root.Current.NativeWindowHandle -ne $q.target.window) { Deny-Action 'window' }

$element = [System.Windows.Automation.AutomationElement]
$types = [System.Windows.Automation.ControlType]
$property = [System.Windows.Automation.PropertyCondition]
$button = $q.action -in @('buttons','press')
$listing = $q.action -in @('buttons','fields')
$scroll = $q.action -eq 'scroll'
$condition = if ($button) {
    [System.Windows.Automation.OrCondition]::new(
        $property::new($element::ControlTypeProperty,$types::Button),
        $property::new($element::ControlTypeProperty,$types::SplitButton))
} elseif ($scroll) {
    $property::new($element::IsScrollPatternAvailableProperty,$true)
} else {
    $property::new($element::ControlTypeProperty,$types::Edit)
}
# A named operation should not fetch labels for unrelated descendants.
if (!$listing) {
    $condition = [System.Windows.Automation.AndCondition]::new(
        $condition, $property::new($element::NameProperty,[string]$q.button))
}
function Get-ControlName($el) {
    $v = $el.Current
    if ($v.ProcessId -ne $q.target.pid -or $v.IsPassword -or $v.IsOffscreen -or !$v.IsEnabled) { return }
    if ($button -and $v.ControlType -notin @($types::Button,$types::SplitButton)) { return }
    if (!$button -and !$scroll -and $v.ControlType -ne $types::Edit) { return }
    $name = $v.Name
    if ([string]::IsNullOrWhiteSpace($name) -or $name.Length -gt 100 -or $name -match '[\p{Cc}\p{Cf}]') { return }
    if (!$button -and $name -match 'pass(word|code)|one.time.code|credit.card|secret|token|verification|pin code|api[ _-]?key|\botp\b|密码|验证码|银行卡|密钥|口令') { return }
    if ($listing -or [string]::Equals($name,$q.button,[StringComparison]::Ordinal)) { return $name }
}

$names = [Collections.Generic.List[string]]::new()
$match = $null
foreach ($el in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)) {
    $name = Get-ControlName $el
    if (!$name) { continue }
    if (!$listing) {
        if ($match) { Deny-Action 'ambiguous' }
        $match = $el
        continue
    }
    # List only names, never a field's Value. Ignore non-operable peers.
    $pattern = $null
    if ($button) {
        if (!$el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) { continue }
    } elseif (!$el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern) -or $pattern.Current.IsReadOnly) {
        continue
    }
    $names.Add($name)
    if ($names.Count -eq 60) { break }
}
if ($listing) {
    Check-Target
    ConvertTo-Json -InputObject $names.ToArray() -Compress
    exit 0
}
if (!$match) { Deny-Action 'missing' }
$pattern = $null
switch ($q.action) {
    'press' { $type = [System.Windows.Automation.InvokePattern]::Pattern }
    'fill' { $type = [System.Windows.Automation.ValuePattern]::Pattern }
    'scroll' { $type = [System.Windows.Automation.ScrollPattern]::Pattern }
    default { Deny-Action 'unsupported' }
}
if (!$match.TryGetCurrentPattern($type,[ref]$pattern)) { Deny-Action 'unsupported' }
if ($q.action -eq 'fill' -and $pattern.Current.IsReadOnly) { Deny-Action 'readonly' }
if ($scroll -and !$pattern.Current.VerticallyScrollable) { Deny-Action 'unsupported' }

# No retries: even a failed Invoke can have changed the application.
Check-Target
if (!(Get-ControlName $match)) { Deny-Action 'changed' }
switch ($q.action) {
    'press' { $pattern.Invoke() }
    'fill' { $pattern.SetValue([string]$q.text) }
    'scroll' {
        $direction = if ($q.text -eq 'up') { 'LargeDecrement' } else { 'LargeIncrement' }
        $pattern.Scroll('NoAmount',$direction)
    }
}
'true'
