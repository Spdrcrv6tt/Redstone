$ErrorActionPreference = "Stop"
$AppDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Nssm = "C:\Tools\nssm\nssm.exe"
$Npm = "C:\Program Files\nodejs\npm.cmd"
$Logs = Join-Path $AppDir "logs"
$EnvFile = Join-Path $AppDir ".env.production"

if (-not (Test-Path $EnvFile)) { throw "Missing $EnvFile" }

$envVars = @{}
Get-Content $EnvFile | ForEach-Object {
    if ($_ -match '^\s*([^#=]+)=(.*)$') {
        $envVars[$matches[1].Trim()] = $matches[2].Trim()
    }
}

$ollamaHost = $envVars["OLLAMA_HOST"]
$ollamaKey = $envVars["OLLAMA_API_KEY"]
$braveKey = $envVars["BRAVE_SEARCH_API_KEY"]
$port = if ($envVars["PORT"]) { $envVars["PORT"] } else { "3000" }

if (-not $ollamaHost) { throw "OLLAMA_HOST missing in .env.production" }

New-Item -ItemType Directory -Force -Path $Logs | Out-Null

$existing = Get-Service Redstone -ErrorAction SilentlyContinue
if ($existing) {
    & $Nssm stop Redstone confirm
    & $Nssm remove Redstone confirm
    Start-Sleep 2
}

& $Nssm install Redstone $Npm "run" "start"
& $Nssm set Redstone AppDirectory $AppDir
& $Nssm set Redstone AppStdout (Join-Path $Logs "stdout.log")
& $Nssm set Redstone AppStderr (Join-Path $Logs "stderr.log")
& $Nssm set Redstone AppRotateFiles 1
& $Nssm set Redstone AppRotateBytes 10485760
& $Nssm set Redstone AppEnvironmentExtra "OLLAMA_HOST=$ollamaHost" "OLLAMA_API_KEY=$ollamaKey" "BRAVE_SEARCH_API_KEY=$braveKey" "PORT=$port" "NODE_ENV=production"
& $Nssm set Redstone Start SERVICE_AUTO_START
& $Nssm set Redstone DisplayName "Redstone"
& $Nssm set Redstone Description "Redstone Next.js frontend for Ollama"
& $Nssm start Redstone

Start-Sleep 4
Get-Service Redstone | Format-List Status, StartType
