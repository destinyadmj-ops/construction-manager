# Register a Scheduled Task to run startup-services.ps1 at system startup
# Run this script as Administrator.

$ErrorActionPreference = 'Stop'

$scriptPath = "$(Resolve-Path "$PSScriptRoot\startup-services.ps1")"
$launcherPath = "$(Resolve-Path "$PSScriptRoot\hidden-launch.vbs")"
$taskName = "MasterHub Startup Services"

Write-Output "Registering scheduled task '$taskName' to run: $scriptPath"

# Build action: wscript + hidden-launch.vbs runs PowerShell with no console window (no focus steal)
# and passes the exit code through.
$wscriptExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$taskArgs = '//B //Nologo "{0}" "{1}" -NoProfile -ExecutionPolicy Bypass -File "{2}"' -f $launcherPath, $psExe, $scriptPath
$action = New-ScheduledTaskAction -Execute $wscriptExe -Argument $taskArgs
# Trigger: At startup
$trigger = New-ScheduledTaskTrigger -AtStartup
# Settings
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden -StartWhenAvailable
# Register
try {
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -RunLevel Highest -Force
    Write-Output "Scheduled task registered."
} catch {
    Write-Error "Failed to register scheduled task: $_"
    exit 1
}

Write-Output "If registration succeeded, the startup script will run at next system startup."
