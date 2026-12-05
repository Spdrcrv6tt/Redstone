# Keeps the Redstone Code agent host running as the signed-in user. Started at logon (see install-startup.ps1).
# Restarts it if it exits; logs to ~/.redstone/code/agent.log.
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dataDir = Join-Path $env:USERPROFILE '.redstone\code'
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$log = Join-Path $dataDir 'agent.log'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }

# One supervisor at a time.
$mutex = New-Object System.Threading.Mutex($false, 'Local\RedstoneCodeAgent')
if (-not $mutex.WaitOne(0)) { exit 0 }

$delay = 2
while ($true) {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item -Force $log "$log.1" }
    $started = Get-Date
    "[$(Get-Date -Format s)] starting agent host" | Out-File -Append -Encoding utf8 $log
    & $node (Join-Path $here 'main.ts') 2>&1 | ForEach-Object { "$_" } | Out-File -Append -Encoding utf8 $log
    "[$(Get-Date -Format s)] agent host exited ($LASTEXITCODE)" | Out-File -Append -Encoding utf8 $log
    # Back off if it keeps dying right after start.
    if (((Get-Date) - $started).TotalSeconds -lt 60) { $delay = [Math]::Min(60, $delay * 2) } else { $delay = 2 }
    Start-Sleep -Seconds $delay
}
