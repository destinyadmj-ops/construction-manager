param(
    [int]$PullIntervalMinutes = 5,
    [int]$DebounceSeconds = 90,
    [int]$PollSeconds = 5
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

function Start-HiddenGitProcess {
    param(
        [string]$ScriptName,
        [string[]]$Arguments = @()
    )

    $scriptPath = Join-Path $PSScriptRoot $ScriptName
    if (-not (Test-Path $scriptPath)) {
        throw "Script not found: $scriptPath"
    }

    $argumentList = @(
        '-NoProfile'
        '-ExecutionPolicy', 'Bypass'
        '-File', $scriptPath
    ) + $Arguments

    # Quote each argument by hand (ProcessStartInfo.Arguments is a single string).
    $argLine = ($argumentList | ForEach-Object {
        if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
    }) -join ' '

    # CreateNoWindow + UseShellExecute=false: no console is created at all (Start-Process -WindowStyle Hidden still flashes one).
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'powershell.exe'
    $psi.Arguments = $argLine
    $psi.WorkingDirectory = $repoRoot
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    [System.Diagnostics.Process]::Start($psi) | Out-Null
}

Start-HiddenGitProcess -ScriptName 'git-auto-sync.ps1' -Arguments @('-IntervalMinutes', "$PullIntervalMinutes")
Start-HiddenGitProcess -ScriptName 'git-save-sync.ps1' -Arguments @('-DebounceSeconds', "$DebounceSeconds", '-PollSeconds', "$PollSeconds")

Write-Host 'Git sync background processes launch requested.'