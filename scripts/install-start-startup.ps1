param(
  [string]$ShortcutName = "MasterHub Production Server (start-keep-agent).lnk"
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$cmdPath = Join-Path $repoRoot 'run-start-keep-agent.cmd'
$launcherPath = Join-Path $PSScriptRoot 'hidden-launch.vbs'

if (-not (Test-Path $cmdPath)) {
  throw "run-start-keep-agent.cmd not found: $cmdPath"
}
if (-not (Test-Path $launcherPath)) {
  throw "hidden-launch.vbs not found: $launcherPath"
}

$startupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
if (-not (Test-Path $startupDir)) {
  throw "Startup folder not found: $startupDir"
}

$shortcutPath = Join-Path $startupDir $ShortcutName
$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($shortcutPath)

$shortcut.TargetPath = "$env:WINDIR\System32\wscript.exe"
$shortcut.Arguments = "//B //Nologo `"$launcherPath`" `"$cmdPath`""
$shortcut.WorkingDirectory = $repoRoot
$shortcut.WindowStyle = 7
$shortcut.Description = 'Auto-start Master Hub production server supervisor on logon'
$shortcut.Save()

Write-Host "Installed startup shortcut: $shortcutPath"
Write-Host 'It will run at next logon.'