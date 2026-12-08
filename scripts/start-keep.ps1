param(
  [int]$DelaySeconds = 10,
  [string]$LogFile = "start-keep.log",
  [int]$Port = 3000,
  [string]$HealthPath = "/api/health",
  [int]$HealthTimeoutMs = 1000,
  [int]$IdleCheckSeconds = 5,
  [string]$BuildStateFile = ".dev/start-build-state.json",
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'

if (-not $PSBoundParameters.ContainsKey('Port')) {
  $envPort = $env:PORT
  if ($envPort -and ($envPort -as [int])) {
    $Port = [int]$envPort
  }
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$devDir = Join-Path $repoRoot '.dev'
$lockDir = Join-Path $devDir 'locks'
New-Item -ItemType Directory -Force -Path $lockDir | Out-Null
$guardPath = Join-Path $lockDir ("start-keep-{0}.lock" -f $Port)
$buildStatePath = if ([System.IO.Path]::IsPathRooted($BuildStateFile)) { $BuildStateFile } else { Join-Path $repoRoot $BuildStateFile }
$buildStateDir = Split-Path -Parent $buildStatePath
if ($buildStateDir -and -not (Test-Path $buildStateDir)) {
  New-Item -ItemType Directory -Force -Path $buildStateDir | Out-Null
}

try {
  $global:StartKeepGuardStream = [System.IO.File]::Open(
    $guardPath,
    [System.IO.FileMode]::OpenOrCreate,
    [System.IO.FileAccess]::ReadWrite,
    [System.IO.FileShare]::None
  )

  $global:StartKeepGuardStream.SetLength(0)
  $guardWriter = New-Object System.IO.StreamWriter($global:StartKeepGuardStream, [System.Text.Encoding]::UTF8, 1024, $true)
  $guardWriter.WriteLine(("pid={0}" -f $PID))
  $guardWriter.WriteLine(("port={0}" -f $Port))
  $guardWriter.WriteLine(("startedAt={0:o}" -f (Get-Date)))
  $guardWriter.Flush()
} catch {
  Write-Host ("[INFO] start-keep already running for port {0}. Exiting." -f $Port)
  exit 0
}

Write-Host "Starting production server with auto-restart..."
Write-Host "- DelaySeconds: $DelaySeconds"
Write-Host "- LogFile: $LogFile"
Write-Host "- Port: $Port"
Write-Host "- HealthPath: $HealthPath"
Write-Host "Press Ctrl+C to stop."

function Write-LogLine {
  param([string]$Line)

  $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  "[$ts] $Line" | Out-File -FilePath $LogFile -Append -Encoding utf8
}

function Test-AppHealth {
  $timeoutSec = [Math]::Max(1, [Math]::Ceiling($HealthTimeoutMs / 1000.0))
  $urls = @(
    "http://127.0.0.1:$Port$HealthPath",
    "http://localhost:$Port$HealthPath"
  )

  foreach ($url in $urls) {
    try {
      $res = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec $timeoutSec
      if ($res.StatusCode -ge 200 -and $res.StatusCode -lt 300) {
        return $true
      }
    } catch {
      # keep trying
    }
  }

  return $false
}

function Get-CurrentHead {
  $head = (git -C $repoRoot rev-parse HEAD 2>$null | Select-Object -First 1)
  if ($LASTEXITCODE -ne 0) {
    return $null
  }

  $headText = ([string]$head).Trim()
  if ([string]::IsNullOrWhiteSpace($headText)) {
    return $null
  }

  return $headText
}

function Get-Sha256Hex {
  param([string]$Value)

  $bytes = [System.Text.Encoding]::UTF8.GetBytes($Value)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    return ([System.BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Get-StatusPathFromLine {
  param([string]$Line)

  if ([string]::IsNullOrWhiteSpace($Line) -or $Line.Length -le 3) {
    return ''
  }

  $pathPart = $Line.Substring(3).Trim()
  if ($pathPart -match ' -> ') {
    $pathPart = ($pathPart -split ' -> ', 2)[1]
  }

  return $pathPart.Trim('"').Replace('\\', '/')
}

function Test-IgnoredStatusPath {
  param([string]$Path)

  if ([string]::IsNullOrWhiteSpace($Path)) {
    return $true
  }

  $ignoredPatterns = @(
    '^dev-keep\.pid$'
    '^dev-keep\.log$'
    '^start-keep\.pid$'
    '^start-keep\.log$'
    '^latest\.log$'
    '^e2e\.log$'
    '^tmp_daily_export\.csv$'
    '^\.dev/'
    '^node_modules/'
    '^\.next/'
    '^coverage/'
    '^test-results/'
    '^playwright-report/'
    '^apps/twa/android/app/build/'
    '\.log(\..+)?$'
    '\.bak$'
    '-err\.txt$'
    '-out\.txt$'
  )

  foreach ($pattern in $ignoredPatterns) {
    if ($Path -match $pattern) {
      return $true
    }
  }

  return $false
}

function Get-FileStateStamp {
  param([string]$RelativePath)

  $fullPath = Join-Path $repoRoot ($RelativePath -replace '/', [System.IO.Path]::DirectorySeparatorChar)
  if (-not (Test-Path -LiteralPath $fullPath)) {
    return ("{0}|missing" -f $RelativePath)
  }

  try {
    $item = Get-Item -LiteralPath $fullPath -ErrorAction Stop
    return ("{0}|{1}|{2}" -f $RelativePath, $item.Length, $item.LastWriteTimeUtc.Ticks)
  } catch {
    return ("{0}|error" -f $RelativePath)
  }
}

function Get-SourceFingerprint {
  $head = Get-CurrentHead
  $statusLines = @(git -C $repoRoot status --porcelain=v1 --untracked-files=normal 2>$null)
  if ($LASTEXITCODE -ne 0) {
    return $head
  }

  $entries = @()
  foreach ($line in $statusLines) {
    $path = Get-StatusPathFromLine $line
    if (Test-IgnoredStatusPath $path) {
      continue
    }

    $statusCode = if ($line.Length -ge 2) { $line.Substring(0, 2) } else { '??' }
    $entries += ("{0}|{1}" -f $statusCode, (Get-FileStateStamp $path))
  }

  if ($entries.Count -eq 0) {
    return ("{0}|clean" -f $head)
  }

  return ("{0}|dirty|{1}" -f $head, (Get-Sha256Hex ($entries -join "`n")))
}

function Read-BuildState {
  if (-not (Test-Path $buildStatePath)) {
    return $null
  }

  try {
    return Get-Content -LiteralPath $buildStatePath -Raw | ConvertFrom-Json
  } catch {
    return $null
  }
}

function Save-BuildState {
  $state = [pscustomobject]@{
    port = $Port
    head = Get-CurrentHead
    sourceFingerprint = Get-SourceFingerprint
    builtAt = (Get-Date).ToString('o')
  }

  $state | ConvertTo-Json | Set-Content -LiteralPath $buildStatePath -Encoding utf8
}

function Test-BuildRequired {
  if ($SkipBuild) {
    return $false
  }

  $buildIdPath = Join-Path $repoRoot '.next\BUILD_ID'
  if (-not (Test-Path $buildIdPath)) {
    return $true
  }

  $state = Read-BuildState
  if ($null -eq $state) {
    return $true
  }

  $currentHead = Get-CurrentHead
  if ($currentHead -and $state.head -ne $currentHead) {
    return $true
  }

  $currentFingerprint = Get-SourceFingerprint
  if ($currentFingerprint -and $state.sourceFingerprint -ne $currentFingerprint) {
    return $true
  }

  return $false
}

function Stop-RunningStartProcess {
  try {
    $listeners = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
    foreach ($listener in $listeners) {
      $procId = $listener.OwningProcess
      if (-not $procId) {
        continue
      }

      $cmdLine = ''
      try {
        $cmdLine = (Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f $procId)).CommandLine
      } catch {
        $cmdLine = ''
      }

      $looksLikeRepoStart = $cmdLine -and $cmdLine -like '*next*start*' -and $cmdLine -like ("*{0}*" -f $repoRoot)
      if ($looksLikeRepoStart) {
        Write-LogLine ("Stopping existing next start pid={0}" -f $procId)
        Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {
    # ignore
  }
}

# Runs npm.cmd and appends its output to the log. Native stderr (e.g. prisma's "Loaded Prisma config")
# must not become a terminating error under $ErrorActionPreference='Stop' (2>&1 turns it into ErrorRecord),
# so only the exit code decides success. Returns the exit code only (no pipeline output).
function Invoke-NpmLogged {
  param([string[]]$NpmArgs)

  $prevPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & npm.cmd @NpmArgs 2>&1 | ForEach-Object {
      $line = [string]$_
      $line | Out-File -FilePath $LogFile -Append -Encoding utf8
      Write-Host $line
    }
    $exitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevPreference
  }

  return [int]$exitCode
}

function Invoke-Build {
  Write-LogLine 'BUILD npm run build'
  $exitCode = Invoke-NpmLogged @('run', 'build')

  if ($exitCode -eq 0) {
    Save-BuildState
  }

  return $exitCode
}

function Invoke-StartCommand {
  return (Invoke-NpmLogged @('run', 'start', '--', '-H', '127.0.0.1', '-p', [string]$Port))
}

$lastHealthy = $null

while ($true) {
  $code = 1
  try {
    $healthy = Test-AppHealth
    if ($healthy) {
      if ($lastHealthy -ne $true) {
        Write-LogLine 'HEALTH ok'
      }
      $lastHealthy = $true

      if (Test-BuildRequired) {
        Write-LogLine 'BUILD state changed. Restarting production server to apply updates...'
        Stop-RunningStartProcess
        Start-Sleep -Seconds 2
      } else {
        Start-Sleep -Seconds $IdleCheckSeconds
        continue
      }
    } else {
      if ($lastHealthy -ne $false) {
        Write-LogLine 'HEALTH missing. Starting production server...'
      }
      $lastHealthy = $false
    }

    if (Test-BuildRequired) {
      $code = Invoke-Build
      if ($code -ne 0) {
        Write-LogLine ("BUILD failed code={0}" -f $code)
        throw "build failed"
      }
    }

    Stop-RunningStartProcess
    Write-LogLine ("START npm run start -- -H 127.0.0.1 -p {0}" -f $Port)
    $code = Invoke-StartCommand
    Write-LogLine ("EXIT code={0}" -f $code)
  } catch {
    Write-LogLine 'ERROR (start-keep)'
    Write-LogLine ($_.Exception.ToString())
  }

  Write-Host "Production server exited (code=$code). Restarting in $DelaySeconds sec..."
  Start-Sleep -Seconds $DelaySeconds
}