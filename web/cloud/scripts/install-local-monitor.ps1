# Register only for this user's interactive desktop, without storing a password.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$name = 'HitsoundBox Local Monitor'
$script = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'ops-local.mjs')).Path
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$existing = Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if ($existing) { throw "A task named $name already exists. Nothing was replaced." }
$command = "& '" + $node.Replace("'","''") + "' '" + $script.Replace("'","''") + "'; exit " + '$LASTEXITCODE'
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -WorkingDirectory $PSScriptRoot -Argument "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command `"$command`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$login = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 4)
Register-ScheduledTask -TaskName $name -Description 'HitsoundBox website checks and Windows alerts. No archive or paid runner.' -Action $action -Trigger @($trigger,$login) -Principal $principal -Settings $settings | Out-Null
Get-ScheduledTaskInfo -TaskName $name | Select-Object TaskName,NextRunTime
