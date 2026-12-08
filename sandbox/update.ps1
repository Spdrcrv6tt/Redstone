# Updates the running redstone-sandbox distro in place: new packages, run script, launcher and drawing kit
# (see README.md). Run as John; no admin needed. The distro can't see D: (its wsl.conf turns drives off), so this
# folder goes in as a tar over stdin and provision.sh runs from a temporary copy as root. Run it BEFORE restarting
# the runner: the old runner still works with the new run script, but a new runner can't work with the old one.
# -Name updates a test distro instead.
param([string]$Name = 'redstone-sandbox')
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Get-Distros { ((wsl.exe -l -q) -join "`n") -replace "`0", '' -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ } }
if ((Get-Distros) -notcontains $Name) { throw "There's no distro named $Name. Build it with setup.ps1 first." }

$files = 'provision.sh', 'seccomp.py', 'redstone-run', 'launch.py', 'rsdraw.py', 'wsl.conf'
foreach ($f in $files) { if (-not (Test-Path (Join-Path $here $f))) { throw "Missing $f next to this script." } }
$tar = Join-Path ([IO.Path]::GetTempPath()) "redstone-sandbox-update-$PID.tar"
& "$env:SystemRoot\System32\tar.exe" -cf $tar -C $here @files
if ($LASTEXITCODE -ne 0) { throw "Packing the files failed ($LASTEXITCODE)." }

try {
    # Bytes, not PowerShell strings, go to wsl.exe's stdin; its output goes straight to this console.
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'wsl.exe'
    $psi.Arguments = "-d $Name -u root --exec /bin/sh -c ""d=`$(mktemp -d) && tar -xf - -C `$d && sh `$d/provision.sh; rc=`$?; rm -rf `$d; exit `$rc"""
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $p = [System.Diagnostics.Process]::Start($psi)
    $bytes = [IO.File]::ReadAllBytes($tar)
    $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $p.StandardInput.Close()
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) { throw "Provisioning failed ($($p.ExitCode))." }
} finally {
    Remove-Item -LiteralPath $tar -Force -ErrorAction SilentlyContinue
}
"$Name is updated. Restart the runner, then check it with: node sandbox/acceptance.ts"
