# Login relay watchdog. Dot-source for isolated checks of the publication decision.
function Set-VerifiedRelayEndpoint {
  param([string]$Url, [scriptblock]$CheckHealth, [scriptblock]$Publish, [string]$StateFile)
  if (-not (& $CheckHealth $Url)) { return $false }
  if (-not (& $Publish $Url)) { return $false }
  Set-Content -LiteralPath $StateFile -Value $Url -NoNewline -ErrorAction Stop
  return $true
}

if ($MyInvocation.InvocationName -eq '.') { return }

$ErrorActionPreference = 'Stop'
$relayDir = $PSScriptRoot
$cloudDir = Split-Path -Parent $relayDir
$envFile = & node (Join-Path $relayDir 'config-path.cjs')
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $envFile)) { throw 'Missing external relay config' }
Get-Content -LiteralPath $envFile | Where-Object { $_ -match '^\s*(OSU_CLIENT_ID|OSU_CLIENT_SECRET|OSU_REDIRECT_URI|RELAY_KEY|PORT)=' } | ForEach-Object {
  $k, $v = $_ -split '=', 2
  Set-Item -Path "Env:$($k.Trim())" -Value $v.Trim()
}
$port = if ($env:PORT) { [int]$env:PORT } else { 8788 }
if ($port -lt 1 -or $port -gt 65535) { throw 'Invalid relay port' }
$localEndpoint = "http://127.0.0.1:$port"
$urlFile = Join-Path $relayDir 'current-url.txt'
function Test-RelayHealth([string]$Endpoint) {
  try { return [bool](Invoke-RestMethod -Uri "$Endpoint/health" -TimeoutSec 5 -ErrorAction Stop).ok }
  catch { return $false }
}
function Publish-RelayUrl([string]$Url) {
  $oldHttps = $env:HTTPS_PROXY
  $oldHttp = $env:HTTP_PROXY
  try {
    if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = 'http://127.0.0.1:7892' }
    if (-not $env:HTTP_PROXY) { $env:HTTP_PROXY = $env:HTTPS_PROXY }
    $Url | & node (Join-Path $cloudDir 'wrangler-run.cjs') secret put OSU_EXCHANGE_RELAY --config (Join-Path $cloudDir 'wrangler.toml') 2>&1 | Out-Null
    return $LASTEXITCODE -eq 0
  } finally { $env:HTTPS_PROXY = $oldHttps; $env:HTTP_PROXY = $oldHttp }
}

$mutex = [Threading.Mutex]::new($false, "Local\HitsoundBoxRelay-$port")
try { $ownsMutex = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
if (-not $ownsMutex) { $mutex.Dispose(); return }
$relayProcess = $null
try {
  Start-Transcript -Path (Join-Path $relayDir 'relay-service.log') -Append | Out-Null
  while ($true) {
    if (-not (Test-RelayHealth $localEndpoint)) {
      if ($null -eq $relayProcess -or $relayProcess.HasExited) {
        $relayProcess = Start-Process -FilePath 'node' -ArgumentList 'osu-exchange-relay.mjs' -WorkingDirectory $relayDir -WindowStyle Hidden -PassThru
      }
      Start-Sleep -Seconds 3
      if (-not (Test-RelayHealth $localEndpoint)) { continue }
    }
    $logFile = Join-Path $relayDir 'cloudflared.log'
    if (Test-Path -LiteralPath $logFile) { Clear-Content -LiteralPath $logFile }
    $cf = Start-Process -FilePath (Join-Path $relayDir 'cloudflared.exe') -ArgumentList 'tunnel','--url',$localEndpoint,'--no-autoupdate','--logfile',('"' + $logFile + '"') -WorkingDirectory $relayDir -WindowStyle Hidden -PassThru
    try {
      $url = $null
      for ($i = 0; $i -lt 18 -and -not $cf.HasExited; $i++) {
        Start-Sleep -Seconds 5
        if (Test-Path -LiteralPath $logFile) {
          $match = Select-String -LiteralPath $logFile -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1
          if ($match) { $url = $match.Matches[0].Value; break }
        }
      }
      $ready = {
        param($endpoint)
        for ($i = 0; $i -lt 12 -and -not $cf.HasExited; $i++) {
          if (Test-RelayHealth $endpoint) { return $true }
          Start-Sleep -Seconds 5
        }
        return $false
      }
      if ($url -and (Set-VerifiedRelayEndpoint $url $ready ${function:Publish-RelayUrl} $urlFile)) {
        Write-Host '[service] relay is healthy and Worker configuration was accepted'
        while (-not $cf.HasExited -and (Test-RelayHealth $localEndpoint)) { Start-Sleep -Seconds 30 }
      } else { Write-Warning 'No healthy, published endpoint. Retaining last recorded address.' }
    } catch {
      Write-Warning "Relay update failed: $($_.Exception.Message)"
    } finally {
      if (-not $cf.HasExited) { $cf.Kill(); $cf.WaitForExit() }
      $cf.Dispose()
    }
    Start-Sleep -Seconds 10
  }
} finally {
  if ($relayProcess -and -not $relayProcess.HasExited) { $relayProcess.Kill(); $relayProcess.WaitForExit() }
  if ($relayProcess) { $relayProcess.Dispose() }
  $mutex.ReleaseMutex()
  $mutex.Dispose()
  Stop-Transcript -ErrorAction SilentlyContinue | Out-Null
}
