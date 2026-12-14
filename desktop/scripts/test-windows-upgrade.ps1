# Exercise two verified release installers in a disposable Windows environment.
param(
    [Parameter(Mandatory)][string]$FromInstaller,
    [Parameter(Mandatory)][version]$FromVersion,
    [Parameter(Mandatory)][string]$ToInstaller,
    [Parameter(Mandatory)][version]$ToVersion,
    [Parameter(Mandatory)][string]$ResultFile
)
$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount' -and $env:GITHUB_ACTIONS -ne 'true') {
    throw 'Use Windows Sandbox or a disposable GitHub Windows runner.'
}
if ($FromVersion -ge $ToVersion) { throw 'The target must be newer.' }
$root = Join-Path $env:TEMP ('hsb-upgrade-' + [guid]::NewGuid().ToString('N'))
$install = Join-Path $root 'app'
$data = Join-Path $root 'data'
$appPath = Join-Path $install 'hitsoundbox-desktop.exe'
$result = [ordered]@{ success = $false; from = "$FromVersion"; to = "$ToVersion"; completed = @() }
$process = $null
function Invoke-ReleaseInstaller([string]$File) {
    $process = Start-Process -FilePath $File -ArgumentList @('/S', "/D=$install") -WindowStyle Hidden -PassThru
    if (-not $process.WaitForExit(120000)) { $process.Kill(); throw 'Installer timed out.' }
    if ($process.ExitCode -ne 0) { throw "Installer failed with code $($process.ExitCode)." }
}
function Assert-InstalledVersion([version]$Expected) {
    $v = (Get-Item -LiteralPath $appPath).VersionInfo
    if ("$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart)" -ne "$Expected") {
        throw "Installed file version $($v.FileVersion) does not match $Expected."
    }
}
try {
    New-Item -Path $data -ItemType Directory -Force | Out-Null
    Invoke-ReleaseInstaller $FromInstaller
    Assert-InstalledVersion $FromVersion
    $result.completed += 'previous-version-installed'
    $marker = Join-Path $data 'upgrade-test.txt'
    $token = [guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText($marker, $token)
    Invoke-ReleaseInstaller $ToInstaller
    Assert-InstalledVersion $ToVersion
    if ([IO.File]::ReadAllText($marker) -ne $token) { throw 'Test data did not survive upgrade.' }
    $result.completed += 'in-place-upgrade-and-data-check'
    $process = Start-Process -FilePath $appPath -ArgumentList @('--data-dir', ('"' + $data + '"'), '--api-base', 'http://127.0.0.1:9', '--page', 'editor') -WindowStyle Hidden -PassThru
    $ready = $false
    for ($i = 0; $i -lt 45; $i++) {
        $process.Refresh()
        if ($process.HasExited) { throw "App exited with $($process.ExitCode)." }
        try {
            $page = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:18473/editor' -TimeoutSec 2
            if ($process.MainWindowHandle -ne 0 -and $page.StatusCode -eq 200 -and $page.Headers['Content-Security-Policy']) { $ready = $true; break }
        } catch { Write-Verbose $_.Exception.Message }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'Upgraded desktop did not open the editor.' }
    $result.completed += 'upgraded-editor-ready'
    $result.success = $true
} catch {
    $result.error = $_.Exception.Message
    throw
} finally {
    $result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ResultFile -Encoding UTF8
    if ($process -and -not $process.HasExited) { $null = $process.CloseMainWindow() }
}
