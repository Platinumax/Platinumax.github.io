param([Parameter(Mandatory = $true)][string]$StatePath)
$ErrorActionPreference = 'Stop'
$runtime = Join-Path (Resolve-Path -LiteralPath $StatePath).Path 'runtime'
$entry = Join-Path $runtime 'dispatch-vfm.cjs'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$mutex = [Threading.Mutex]::new($false, ('Global\VFM.Codex.Dispatcher.' + $identity.User.Value))
$locked = $false
try {
    try { $locked = $mutex.WaitOne([TimeSpan]::FromSeconds(20)) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw 'Dispatcher is busy; runtime was not changed.' }
    if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw 'Missing installed dispatcher' }
    $version = 'runtime-' + [guid]::NewGuid().ToString('N')
    $target = Join-Path $runtime $version
    $null = New-Item -ItemType Directory -Path $target
    foreach ($file in 'dispatch-vfm.cjs','dispatch-plan.cjs','dispatch-monitor.cjs','dispatch-release.cjs','check-coordination.cjs') {
        $dest = Join-Path $target $file
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $dest
        & node.exe --check $dest
        if ($LASTEXITCODE -ne 0) { throw 'Invalid dispatcher module' }
    }
    $pending = Join-Path $runtime ($version + '.tmp')
    $source = "require('./$version/dispatch-vfm.cjs').runMain();"
    [IO.File]::WriteAllText($pending, $source, [Text.UTF8Encoding]::new($false))
    [IO.File]::Replace($pending, $entry, (Join-Path $target 'previous-entry.txt'))
}
finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
