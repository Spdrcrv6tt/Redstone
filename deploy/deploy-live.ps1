# Deploys the D:\OLLAMA_HOST\Redstone-v2 checkout to the Redstone service. Needs John's OK and an elevated shell:
#   Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','"D:\OLLAMA_HOST\Redstone-v2\deploy\deploy-live.ps1"'
# (deploy-waiter.ps1 does the same once he's at the PC.) Stops the service, builds, starts it, then waits for :3000 and
# the voice worker. The previous build is kept as .next-prev until the new one answers: if the build fails or the new
# build doesn't come up, the previous build goes back in place and the service starts on it, so a bad build costs only
# the downtime. Transcript: D:\OLLAMA_HOST\redstone-data\deploy-live.log.
$log = 'D:\OLLAMA_HOST\redstone-data\deploy-live.log'
Start-Transcript -Path $log -Force | Out-Null
$nssm = 'C:\Tools\nssm\nssm.exe'
Set-Location 'D:\OLLAMA_HOST\Redstone-v2'
$started = Get-Date
Write-Host "Live build before: $(Get-Content '.next\BUILD_ID' -ErrorAction SilentlyContinue)"

function Wait-Login {
    for ($i = 0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 1
        try { if ((Invoke-WebRequest -Uri 'http://127.0.0.1:3000/login' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) { return $true } } catch {}
    }
    return $false
}

function Restore-Previous {
    if (Test-Path '.next-prev\BUILD_ID') {
        if (Test-Path '.next') { Remove-Item '.next' -Recurse -Force }
        Rename-Item '.next-prev' '.next'
        Write-Host 'Put the previous build back.'
    }
}

try {
    Write-Host 'Stopping Redstone...'
    & $nssm stop Redstone | Out-Null
    if (Test-Path '.next-prev') { Remove-Item '.next-prev' -Recurse -Force }
    if (Test-Path '.next') { Rename-Item '.next' '.next-prev' }
    Write-Host 'Building...'
    & npm.cmd run build 2>&1 | Select-Object -Last 5 | ForEach-Object { Write-Host $_ }
    $built = ($LASTEXITCODE -eq 0) -and (Test-Path '.next\BUILD_ID')
    if (-not $built) { Write-Host "FAILED: the build did not finish (exit $LASTEXITCODE)."; Restore-Previous }
    Write-Host 'Starting Redstone...'
    & $nssm start Redstone | Out-Null
    $ok = Wait-Login
    if ($built -and -not $ok -and (Test-Path '.next-prev\BUILD_ID')) {
        Write-Host 'FAILED: the new build did not answer on :3000; rolling back.'
        & $nssm stop Redstone | Out-Null
        Restore-Previous
        & $nssm start Redstone | Out-Null
        $built = $false
        $ok = Wait-Login
    }
    if ($ok) { Write-Host 'Redstone is up on :3000.' } else { Write-Host 'FAILED: Redstone did not answer on :3000.' }
    $wlog = 'D:\OLLAMA_HOST\redstone-data\voice-worker.log'
    $ready = $false
    for ($i = 0; $i -lt 90 -and -not $ready; $i++) {
        Start-Sleep -Seconds 1
        if ((Test-Path $wlog) -and (Get-Item $wlog).LastWriteTime -gt $started) {
            $ready = [bool](Get-Content $wlog -Tail 20 | Select-String 'voice worker on')
        }
    }
    if ($ready) { Write-Host 'Voice worker is up.' } else { Write-Host 'FAILED: voice worker did not report ready.'; if (Test-Path $wlog) { Get-Content $wlog -Tail 15 | ForEach-Object { Write-Host $_ } } }
    if ($built -and $ok -and (Test-Path '.next-prev')) { Remove-Item '.next-prev' -Recurse -Force }
    if ($built -and $ok) { Write-Host 'DEPLOYED.' } else { Write-Host 'NOT DEPLOYED: still on the previous build.' }
} catch {
    Write-Host "FAILED: $($_.Exception.Message)"
    if (-not (Test-Path '.next\BUILD_ID')) { Restore-Previous }
    & $nssm start Redstone | Out-Null
}
Write-Host "Live build after: $(Get-Content '.next\BUILD_ID' -ErrorAction SilentlyContinue)"
Stop-Transcript | Out-Null
