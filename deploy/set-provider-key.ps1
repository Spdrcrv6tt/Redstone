# Saves an online model service's API key for Redstone (config/models.json names each provider's keyFile). Asks for
# the key with hidden typing, so it never shows on screen, in a chat or in a log; writes it to the data folder where
# only John, SYSTEM (the Redstone service) and Administrators can read it. The server picks it up on the next request,
# with no restart. Run as John; no admin needed:
#   powershell -NoProfile -ExecutionPolicy Bypass -File deploy\set-provider-key.ps1            (Amazon Bedrock)
#   powershell -NoProfile -ExecutionPolicy Bypass -File deploy\set-provider-key.ps1 -Provider openrouter
# -Dialog asks in a small window that stays on top instead of the console. -Remove deletes the saved key instead (the
# provider's models then drop out of the list).
param([string]$Provider = 'bedrock', [switch]$Remove, [switch]$Dialog)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$dataDir = if ($env:REDSTONE_DATA_DIR) { $env:REDSTONE_DATA_DIR } else { 'D:\OLLAMA_HOST\redstone-data' }
$config = Get-Content -Raw -LiteralPath (Join-Path $repo 'config\models.json') | ConvertFrom-Json
$p = $config.providers | Where-Object { $_.id -eq $Provider } | Select-Object -First 1
if (-not $p) { throw "config\models.json has no provider '$Provider'." }
if (-not $p.keyFile) { throw "Provider '$Provider' has no keyFile in config\models.json." }
$file = [IO.Path]::GetFullPath((Join-Path $dataDir $p.keyFile))
if (-not $file.StartsWith([IO.Path]::GetFullPath($dataDir) + '\')) { throw "keyFile must stay inside $dataDir." }

if ($Remove) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force; "Removed the $($p.label) key." } else { "No $($p.label) key was saved." }
    return
}

if ($Dialog) {
    # A small window that stays on top, with a password box (dots, not the key).
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()
    $form = New-Object System.Windows.Forms.Form
    $form.Text = "Redstone: $($p.label) API key"
    $form.Size = New-Object System.Drawing.Size(460, 170)
    $form.StartPosition = 'CenterScreen'
    $form.TopMost = $true
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $label = New-Object System.Windows.Forms.Label
    $label.Text = "Paste the $($p.label) API key, then click Save."
    $label.Location = New-Object System.Drawing.Point(12, 14)
    $label.Size = New-Object System.Drawing.Size(420, 20)
    $box = New-Object System.Windows.Forms.TextBox
    $box.UseSystemPasswordChar = $true
    $box.Location = New-Object System.Drawing.Point(12, 40)
    $box.Size = New-Object System.Drawing.Size(420, 24)
    $save = New-Object System.Windows.Forms.Button
    $save.Text = 'Save'
    $save.DialogResult = 'OK'
    $save.Location = New-Object System.Drawing.Point(276, 82)
    $cancel = New-Object System.Windows.Forms.Button
    $cancel.Text = 'Cancel'
    $cancel.DialogResult = 'Cancel'
    $cancel.Location = New-Object System.Drawing.Point(357, 82)
    $form.Controls.AddRange(@($label, $box, $save, $cancel))
    $form.AcceptButton = $save
    $form.CancelButton = $cancel
    $form.Add_Shown({ $form.Activate(); $box.Focus() })
    if ($form.ShowDialog() -ne 'OK') { "Cancelled; nothing was saved."; return }
    $key = $box.Text.Trim()
    $box.Text = ''
    $form.Dispose()
} else {
    Write-Host "Paste the $($p.label) API key and press Enter (nothing shows as you paste)."
    $secure = Read-Host -AsSecureString "$($p.label) API key"
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
if ($key.Length -lt 20 -or $key -match '\s') { throw "That doesn't look like an API key (too short, or it has spaces). Nothing was saved." }

$dir = Split-Path -Parent $file
New-Item -ItemType Directory -Force -Path $dir | Out-Null
# The folder and the file: no inherited access (the data folder is readable by every signed-in user); John, SYSTEM
# and Administrators only.
$me = "$env:USERDOMAIN\$env:USERNAME"
& icacls $dir /inheritance:r /grant:r "${me}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Couldn't lock down $dir (icacls $LASTEXITCODE). Nothing was saved." }
[IO.File]::WriteAllText($file, $key, (New-Object System.Text.UTF8Encoding($false)))
& icacls $file /inheritance:r /grant:r "${me}:F" '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
$key = $null
"Saved the $($p.label) key to $file. You can close this window."
