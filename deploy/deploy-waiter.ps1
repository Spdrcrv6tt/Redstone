# Waits until John is at the PC (keyboard or mouse input in the last 15 s on this session's unlocked screen, locally or
# over Remote Desktop), then asks for admin rights to run deploy-live.ps1. Run it unelevated, in John's session, after
# he has OK'd the deploy. Status lines go to D:\OLLAMA_HOST\redstone-data\deploy-waiter.status. Gives up after $Hours.
param([double]$Hours = 24)
$status = 'D:\OLLAMA_HOST\redstone-data\deploy-waiter.status'
function Write-Status($s) { "$(Get-Date -Format s) $s" | Add-Content -Path $status -Encoding utf8 }
Add-Type -Namespace Nord -Name InputIdle -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
[DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
[DllImport("kernel32.dll")] public static extern uint GetTickCount();
public static uint IdleMs() { var i = new LASTINPUTINFO(); i.cbSize = 8; GetLastInputInfo(ref i); return unchecked(GetTickCount() - i.dwTime); }
'@
Set-Content -Path $status -Value "$(Get-Date -Format s) waiting" -Encoding utf8
$session = (Get-Process -Id $PID).SessionId
$deadline = (Get-Date).AddHours($Hours)
while ($true) {
    if ((Get-Date) -gt $deadline) { Write-Status 'expired'; exit 2 }
    # Only this session's LogonUI counts: over Remote Desktop the physical console is another session at its lock screen.
    $locked = [bool](Get-Process LogonUI -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session)
    if (-not $locked -and [Nord.InputIdle]::IdleMs() -lt 15000) { break }
    Start-Sleep -Seconds 5
}
Write-Status 'prompt-up'
try {
    $p = Start-Process powershell.exe -Verb RunAs -PassThru -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$(Join-Path $PSScriptRoot 'deploy-live.ps1')`"")
    Write-Status 'approved'
    $p.WaitForExit()
    Write-Status 'finished'
} catch {
    Write-Status "declined: $($_.Exception.Message)"
    exit 1
}
