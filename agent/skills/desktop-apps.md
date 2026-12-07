---
name: desktop-apps
description: Use Windows programs that have no command line by looking at the screen and clicking and typing (settings, installers, GUI-only apps), and automate Office or other apps through COM or PowerShell when possible
---
# Desktop apps

Prefer, in order: a command-line tool; the app's scripting (PowerShell, COM for Office, a CLI flag); the
desktop (screenshot + computer) only when there's no other way.

## Screen loop
1. `screenshot`. Find the target in the picture; note its pixel position.
2. One action with `computer` (click, type, key). Then `screenshot` again and check it did what you meant.
3. Never chain blind clicks. If a dialog you didn't expect appears, read it before clicking anything.
4. If the PC is locked or the screenshot is black, say so and stop; don't guess.
- Keys: `ctrl+s`, `alt+tab`, `win`, `enter`, `tab`, `escape`. Typing goes to the focused field: click it first.
- Don't touch windows of other programs or sessions you didn't open. Don't click "Install", "Buy", "Send",
  "Delete" or approve admin (UAC) prompts without John's yes.

## Office through COM (PowerShell): no clicking needed
```powershell
$xl = New-Object -ComObject Excel.Application; $xl.Visible = $false; $xl.DisplayAlerts = $false
$wb = $xl.Workbooks.Open("C:\full\path\book.xlsx"); $ws = $wb.Worksheets.Item(1)
$ws.Range("A1").Value2; $ws.Range("B2").Formula = "=SUM(B3:B9)"; $wb.Save(); $wb.Close(); $xl.Quit()
```
Word: `Word.Application`, `Documents.Open(path)`; PowerPoint: `PowerPoint.Application`, `Presentations.Open(path)`.
Always `Quit()` in a `finally`, or Office stays running hidden.

## Windows settings and info
Use PowerShell first: `Get-CimInstance`, `Get-ItemProperty HKCU:\...`, `Get-Service`, `Get-Process`,
`Get-NetAdapter`. Changing system settings, services or anything needing admin: ask John first.
