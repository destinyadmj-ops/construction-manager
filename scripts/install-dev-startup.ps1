param(
  [string]$ShortcutName = "MasterHub Dev Server (dev-keep-bg).lnk"
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$cmdPath = Join-Path $repoRoot 'run-dev-keep-agent.cmd'
$launcherPath = Join-Path $PSScriptRoot 'hidden-launch.vbs'

if (-not (Test-Path $cmdPath)) {
  throw "run-dev-keep-agent.cmd not found: $cmdPath"
}
if (-not (Test-Path $launcherPath)) {
  throw "hidden-launch.vbs not found: $launcherPath"
}

$startupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
if (-not (Test-Path $startupDir)) {
  throw "Startup folder not found: $startupDir"
}

$oldNames = @(
  'MasterHub Dev Server (dev-keep).lnk'
)
foreach ($n in $oldNames) {
  $oldPath = Join-Path $startupDir $n
  if (Test-Path $oldPath) {
    Remove-Item -Force $oldPath
  }
}

$shortcutPath = Join-Path $startupDir $ShortcutName

$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($shortcutPath)

# wscript + hidden-launch.vbs runs the .cmd with no window; keep the working directory in repo root.
$shortcut.TargetPath = "$env:WINDIR\System32\wscript.exe"
$shortcut.Arguments = "//B //Nologo `"$launcherPath`" `"$cmdPath`""
$shortcut.WorkingDirectory = $repoRoot
$shortcut.WindowStyle = 7
$shortcut.Description = 'Auto-start Master Hub dev server supervisor agent on logon'
$shortcut.Save()

Write-Host "Installed startup shortcut: $shortcutPath"
Write-Host "It will run at next logon."