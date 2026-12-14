$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'relay-service.ps1')
$file = [IO.Path]::GetTempFileName()
try {
  Set-Content -LiteralPath $file -Value 'previous' -NoNewline
  if (Set-VerifiedRelayEndpoint 'next' { $false } { throw 'Unhealthy URL was published' } $file) { throw 'Health gate ignored' }
  if ((Get-Content -LiteralPath $file -Raw) -ne 'previous') { throw 'Lost previous address' }
  if (Set-VerifiedRelayEndpoint 'next' { $true } { $false } $file) { throw 'Publish failure ignored' }
  if ((Get-Content -LiteralPath $file -Raw) -ne 'previous') { throw 'Recorded unpublished address' }
  if (-not (Set-VerifiedRelayEndpoint 'next' { $true } { $true } $file)) { throw 'Valid update rejected' }
  if ((Get-Content -LiteralPath $file -Raw) -ne 'next') { throw 'Accepted address missing' }
  Write-Output 'Relay health, publication and state checks passed.'
} finally { Remove-Item -LiteralPath $file }
