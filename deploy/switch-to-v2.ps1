# Points the "Redstone" Windows service (nssm) at Redstone 2 and restarts it. Run as Administrator.
#   powershell -ExecutionPolicy Bypass -File D:\OLLAMA_HOST\Redstone-v2\deploy\switch-to-v2.ps1
# Roll back:  ... -File switch-to-v2.ps1 -Rollback   (points the service at the old folder again)
param([switch]$Rollback)

$ErrorActionPreference = 'Stop'
$nssm = 'C:\Tools\nssm\nssm.exe'
$new = 'D:\OLLAMA_HOST\Redstone-v2'
$old = 'D:\OLLAMA_HOST\Redstone'
$target = if ($Rollback) { $old } else { $new }

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this from an Administrator PowerShell.'
}
if (-not (Test-Path "$target\.next\BUILD_ID")) { throw "$target has no production build (.next). Run npm run build there first." }

# Keep the existing secrets; add Redstone 2's settings once. Values are never printed.
$envLines = @(& $nssm get Redstone AppEnvironmentExtra 2>$null | ForEach-Object { "$_".Trim([char]0) } | Where-Object { $_ -match '=' })
$add = [ordered]@{
    'REDSTONE_DATA_DIR' = 'D:\OLLAMA_HOST\redstone-data'
    'REDSTONE_OLLAMA_URL' = 'http://127.0.0.1:11434'
    'NODE_OPTIONS' = '--disable-warning=ExperimentalWarning'
}
foreach ($k in $add.Keys) {
    if (-not ($envLines | Where-Object { $_ -like "$k=*" })) { $envLines += "$k=$($add[$k])" }
}

Write-Host "Stopping Redstone..."
& $nssm stop Redstone | Out-Null
& $nssm set Redstone AppDirectory $target | Out-Null
& $nssm set Redstone AppEnvironmentExtra $envLines | Out-Null
Write-Host "Starting Redstone from $target..."
& $nssm start Redstone | Out-Null

$ok = $false
for ($i = 0; $i -lt 30 -and -not $ok; $i++) {
    Start-Sleep -Seconds 1
    try { $ok = (Invoke-WebRequest -Uri 'http://127.0.0.1:3000/login' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch {}
}
if ($ok) { Write-Host "Redstone is up on :3000 from $target." -ForegroundColor Green }
else { Write-Host "Redstone did not answer on :3000. Check $target\logs or roll back with -Rollback." -ForegroundColor Red }
