# Builds the redstone-sandbox WSL distro that Redstone chat's run_python tool runs code in (see README.md).
# Run as John (WSL distros are registered per user); no admin needed. It installs a fresh Ubuntu 24.04 (never a
# copy of an existing distro), provisions it, then restarts it so its wsl.conf (no drives, no interop) applies.
# -Name builds a second one for testing (the runner takes REDSTONE_SANDBOX_DISTRO).
param([string]$Location = 'D:\OLLAMA_HOST\redstone-data\sandbox-distro', [string]$Name = 'redstone-sandbox')
$ErrorActionPreference = 'Stop'
$name = $Name
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Get-Distros { ((wsl.exe -l -q) -join "`n") -replace "`0", '' -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ } }

if ((Get-Distros) -notcontains $name) {
    New-Item -ItemType Directory -Force -Path $Location | Out-Null
    wsl.exe --install Ubuntu-24.04 --name $name --location $Location --no-launch
    if ((Get-Distros) -notcontains $name) { throw "Installing $name failed." }
}

# Provisioning reads its files through /mnt/<drive>, which only exists until the new wsl.conf takes effect.
$wslHere = '/mnt/' + $here.Substring(0, 1).ToLower() + ($here.Substring(2) -replace '\\', '/')
wsl.exe -d $name -u root --exec /bin/sh "$wslHere/provision.sh"
if ($LASTEXITCODE -ne 0) { throw "Provisioning failed ($LASTEXITCODE)." }
wsl.exe --terminate $name | Out-Null
"$name is ready. Check it with: wsl -d $name -u root --exec ls /mnt   (should list nothing)"
