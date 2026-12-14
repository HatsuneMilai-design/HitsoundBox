$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or -not $env:RUNNER_TEMP) {
    throw 'Run this install/uninstall check on a disposable GitHub Actions Windows runner.'
}

$bundle = Join-Path $PSScriptRoot '../src-tauri/target/release/bundle/nsis'
$installers = @(Get-ChildItem -LiteralPath $bundle -Filter '*_x64-setup.exe' -File)
if ($installers.Count -ne 1) { throw 'Expected exactly one x64 NSIS installer.' }
$installer = $installers[0].FullName
$root = Join-Path $env:RUNNER_TEMP ('hsb-smoke-' + [guid]::NewGuid().ToString('N'))
$installDir = Join-Path $root 'app'
$dataDir = Join-Path $root 'data'
New-Item -Path $dataDir -ItemType Directory -Force | Out-Null

function Invoke-Setup([string]$Path, [string[]]$Arguments) {
    $process = Start-Process -FilePath $Path -ArgumentList $Arguments -WindowStyle Hidden -PassThru
    if (-not $process.WaitForExit(120000)) {
        $process.Kill()
        throw "Installer timed out: $Path"
    }
    if ($process.ExitCode -ne 0) { throw "Installer exit code $($process.ExitCode): $Path" }
}

$appPath = Join-Path $installDir 'hitsoundbox-desktop.exe'
$installArgs = @('/S', "/D=$installDir")
$app = $null
try {
    Invoke-Setup $installer $installArgs
    if (-not (Test-Path -LiteralPath $appPath -PathType Leaf)) { throw 'Main EXE missing after install.' }
    $app = Start-Process -FilePath $appPath -ArgumentList @('--data-dir', ('"' + $dataDir + '"'), '--api-base', 'http://127.0.0.1:9', '--page', 'editor') -WindowStyle Hidden -PassThru
    $ready = $false
    for ($attempt = 0; $attempt -lt 45; $attempt++) {
        if ($app.HasExited) { throw "App exited during startup: $($app.ExitCode)" }
        try {
            $page = Invoke-WebRequest 'http://127.0.0.1:18473/editor' -TimeoutSec 2
            $app.Refresh()
            if ($app.MainWindowHandle -ne 0 -and $page.StatusCode -eq 200 -and $page.Headers['Content-Security-Policy']) {
                $ready = $true
                break
            }
        } catch {
            Write-Verbose $_.Exception.Message
        }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'App did not open its editor window.' }
    if (-not $app.CloseMainWindow() -or -not $app.WaitForExit(15000)) { throw 'App did not close normally.' }
    Invoke-Setup $installer $installArgs
    if (-not (Test-Path -LiteralPath $appPath -PathType Leaf)) { throw 'Main EXE missing after reinstall.' }
    Invoke-Setup (Join-Path $installDir 'uninstall.exe') @('/S')
    for ($attempt = 0; $attempt -lt 15 -and (Test-Path -LiteralPath $appPath); $attempt++) {
        Start-Sleep -Seconds 1
    }
    if (Test-Path -LiteralPath $appPath) { throw 'Main EXE remains after uninstall.' }
    if (-not (Test-Path -LiteralPath $dataDir -PathType Container)) { throw 'Explicit app data location was removed.' }
} finally {
    if ($app -and -not $app.HasExited) { $app.Kill() }
}
