param(
    [Parameter(Mandatory = $true)][string]$StatePath,
    [ValidatePattern('^VFM-[A-Za-z0-9][A-Za-z0-9._-]{1,75}$')][string]$HandoffId = 'VFM-20261212-005',
    [string]$Dependencies
)

$ErrorActionPreference = 'Stop'
$name = 'VFM Codex Dispatcher'
$root = [IO.Path]::GetFullPath($StatePath).TrimEnd('\')
$config = Join-Path $root 'config.json'
$toolsDir = Join-Path $root 'runtime'
$existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($existing -and -not ($existing.Actions.Arguments -match [regex]::Escape($config))) {
    throw 'A different scheduled task already uses this name.'
}
if ($existing -and $existing.State -eq 'Running') {
    throw 'Wait for the current dispatcher tick before reinstalling.'
}
if ($Dependencies) { $Dependencies = (Resolve-Path -LiteralPath $Dependencies).Path }
function Get-Executable([string]$Name) {
    (Get-Command $Name -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
}
$settings = [ordered]@{
    root = $root
    handoff = $HandoffId
    codex = (Get-Executable 'codex.exe')
    node = (Get-Executable 'node.exe')
    git = (Get-Executable 'git.exe')
    tar = (Get-Executable 'tar.exe')
    powershell = (Get-Executable 'powershell.exe')
    dependencies = $Dependencies
}
$null = New-Item -ItemType Directory -Path $toolsDir -Force
foreach ($file in 'run-dispatcher.ps1','dispatch-vfm.cjs','dispatch-plan.cjs','dispatch-monitor.cjs','dispatch-release.cjs','check-coordination.cjs') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination (Join-Path $toolsDir $file)
}
$utf8 = [Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText($config, ($settings | ConvertTo-Json), $utf8)

$owner = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $owner -LogonType Interactive -RunLevel Limited
$argument = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + (Join-Path $toolsDir 'run-dispatcher.ps1') + '" -Config "' + $config + '"'
$action = New-ScheduledTaskAction -Execute $settings.powershell -Argument $argument -WorkingDirectory $root
$everyFive = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(5)) -RepetitionInterval (New-TimeSpan -Minutes 5)
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User $owner
$taskSettings = @{
    MultipleInstances = 'IgnoreNew'
    StartWhenAvailable = $true
    AllowStartIfOnBatteries = $true
    DontStopIfGoingOnBatteries = $true
    ExecutionTimeLimit = (New-TimeSpan -Seconds 0)
}
$definition = @{
    TaskName = $name
    Action = $action
    Trigger = @($everyFive,$atLogon)
    Principal = $principal
    Settings = (New-ScheduledTaskSettingsSet @taskSettings)
    Description = 'Poll GitHub every five minutes while the Windows user is logged on. Start Codex only for a new VFM task.'
    Force = $true
}
Register-ScheduledTask @definition | Out-Null
Get-ScheduledTask -TaskName $name | Select-Object TaskName,State,@{n='RunLevel';e={$_.Principal.RunLevel}},@{n='LogonType';e={$_.Principal.LogonType}}
