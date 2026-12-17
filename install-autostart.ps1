$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs = Join-Path $dir 'start-hidden.vbs'
$taskName = 'TrafficDashboardAutoStart'
schtasks.exe /Create /TN $taskName /TR "wscript.exe `"$vbs`"" /SC ONLOGON /F | Out-Null
if ($LASTEXITCODE -ne 0) { throw "schtasks failed with exit code $LASTEXITCODE" }
Write-Host "Registered scheduled task '$taskName' -> $vbs"
