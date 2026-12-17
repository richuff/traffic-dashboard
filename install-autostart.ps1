$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs = Join-Path $dir 'start-hidden.vbs'
$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup 'TrafficDashboard.lnk'
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($lnk)
$sc.TargetPath = 'wscript.exe'
$sc.Arguments = "`"$vbs`""
$sc.WorkingDirectory = $dir
$sc.WindowStyle = 7
$sc.Description = 'Start Traffic Dashboard silently at logon'
$sc.Save()
Write-Host "Installed startup shortcut -> $lnk"
