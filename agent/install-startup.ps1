# Starts the Redstone Code agent at logon, hidden, as the current user (no admin needed): a small launcher in
# the user's Startup folder runs start.ps1. Run once; run again to update. -Remove takes it out.
param([switch]$Remove)
$startup = [Environment]::GetFolderPath('Startup')
$launcher = Join-Path $startup 'Redstone Code agent.vbs'
if ($Remove) { Remove-Item -Force -ErrorAction SilentlyContinue $launcher; "Removed $launcher"; exit 0 }
$script = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'start.ps1'
$vbs = @"
' Redstone Code agent host (see $script)
CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""$script""", 0, False
"@
Set-Content -Path $launcher -Value $vbs -Encoding ASCII
"Installed $launcher"
