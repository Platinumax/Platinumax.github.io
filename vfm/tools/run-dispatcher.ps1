param([Parameter(Mandatory = $true)][string]$Config)

$ErrorActionPreference = 'Stop'
$Config = [IO.Path]::GetFullPath($Config)
$settings = Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$mutex = [Threading.Mutex]::new($false, ('Global\VFM.Codex.Dispatcher.' + $identity.User.Value))
$locked = $false
try {
    try { $locked = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { exit 0 }
    $env:VFM_DISPATCH_MUTEX = 'held'
    & $settings.node (Join-Path $PSScriptRoot 'dispatch-vfm.cjs') $Config
    $code = $LASTEXITCODE
    exit $code
}
finally {
    Remove-Item -LiteralPath Env:\VFM_DISPATCH_MUTEX -ErrorAction SilentlyContinue
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
