#Requires -Version 5.1
<#
.SYNOPSIS
  Starts, checks and stops the existing localhost synthetic acceptance harness for Creating Tomorrow (review only, #505).

.DESCRIPTION
  Uses the existing harness (backend\tests\harness\local_signed_in.py) on 127.0.0.1 only, with a fresh SQLite database in a
  scratch folder, two synthetic members and mocked AI. It never contacts Amazon Cognito, a hosted service, or a real member.
  It refuses to run on a hosting platform or when CT_ENV is production.

  The approved Cognito SDK copy (-SdkPath) is checked against the pinned SHA-384 in login.html. The harness then serves that one
  file to the local browser from 127.0.0.1 only, so the sign-in page can load it without reaching the CDN. Nothing is copied into
  the repository, and the production page and the file on disk are not changed.

  Actions:
    check   Verifies prerequisites and, when -SdkPath is given, the SDK copy's SHA-384 against the pinned value in login.html.
            Starts nothing.
    start   Requires -SdkPath. Checks the SDK copy first and starts nothing if it is missing or different. Otherwise starts the
            harness in the background, waits until it answers, and records its process ID in the scratch folder.
    status  Reports whether the recorded process is alive and whether the port has a loopback listener.
    stop    Stops only the process recorded by 'start', and only if its command line is the harness.

.PARAMETER Action
  check, start, status or stop.

.PARAMETER Port
  Loopback port for the harness. Default 8765.

.PARAMETER WorkDir
  Scratch folder outside the repository (database, logs, process ID). Default: %LOCALAPPDATA%\CreatingTomorrow\acceptance-run.
  -Action start needs a folder that does not exist yet or is empty; otherwise it stops before writing anything. The launcher never
  deletes or overwrites a file, so use a new -WorkDir for each start.

.PARAMETER SdkPath
  Path to the approved local copy of amazon-cognito-identity-js 6.3.20 (dist\amazon-cognito-identity.min.js).
  Required for start; optional for check. It is hashed and must match the pinned SHA-384 in login.html. Start then serves that
  one file to the local browser on 127.0.0.1 only. It is not copied into the repository.

.EXAMPLE
  .\Invoke-LocalAcceptance.ps1 -Action check -SdkPath "C:\approved\amazon-cognito-identity.min.js"
.EXAMPLE
  .\Invoke-LocalAcceptance.ps1 -Action start -SdkPath "C:\approved\amazon-cognito-identity.min.js"
.EXAMPLE
  .\Invoke-LocalAcceptance.ps1 -Action stop
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('check', 'start', 'status', 'stop')]
    [string]$Action,

    [ValidateRange(1024, 65535)]
    [int]$Port = 8765,

    [string]$WorkDir = (Join-Path $env:LOCALAPPDATA 'CreatingTomorrow\acceptance-run'),

    [string]$SdkPath = ''
)

# Native commands (python) write progress to stderr; their exit codes are checked explicitly below.
$ErrorActionPreference = 'Continue'

$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Backend = Join-Path $Repo 'backend'
$Harness = Join-Path $Backend 'tests\harness\local_signed_in.py'
$LoginPage = Join-Path $Repo 'frontend\career\login.html'
$PidFile = Join-Path $WorkDir 'harness.pid'
$Base = "http://127.0.0.1:$Port"

function Fail([string]$Message) {
    Write-Host "STOP: $Message" -ForegroundColor Red
    exit 1
}

function Test-Guards {
    if ($env:RENDER -or $env:RENDER_SERVICE_ID -or $env:RENDER_EXTERNAL_URL) {
        Fail 'A hosting-platform variable is set. The harness never runs on a hosted platform.'
    }
    if ($env:CT_ENV -and $env:CT_ENV.ToLower() -eq 'production') {
        Fail 'CT_ENV is production. Refusing to run.'
    }
    if (-not (Test-Path $Harness)) {
        Fail "The harness file is missing from this checkout: $Harness"
    }
}

function Test-Prerequisites {
    $ver = & python --version 2>&1
    if ($LASTEXITCODE -ne 0) {
        Fail 'python is not on PATH. Use the Python 3.12 the backend uses.'
    }
    Write-Host "Python: $ver"
    if ("$ver" -notmatch '3\.12\.') {
        Write-Host 'WARN: CI runs Python 3.12 and 3.14. Record the version you used in your evidence.' -ForegroundColor Yellow
    }
    Push-Location $Backend
    try {
        & python -c "import fastapi, sqlalchemy, alembic, jwt, cryptography" 2>$null
        $importOk = ($LASTEXITCODE -eq 0)
    } finally {
        Pop-Location
    }
    if (-not $importOk) {
        Fail 'Backend dependencies are not importable. Use your existing pinned environment; do not reinstall for this step.'
    }
    Write-Host 'Dependencies: importable'
}

function Get-PinnedSdkFingerprint {
    $html = Get-Content -Raw -Encoding UTF8 -Path $LoginPage
    $m = [regex]::Match($html, 'cognito-identity-js@6\.3\.20/dist/amazon-cognito-identity\.min\.js"\s+integrity="(sha384-[A-Za-z0-9+/=]+)"')
    if (-not $m.Success) {
        Fail 'The pinned SDK fingerprint was not found in login.html.'
    }
    return $m.Groups[1].Value
}

function Test-Sdk {
    if (-not (Test-Path -LiteralPath $SdkPath -PathType Leaf)) {
        Fail 'The SDK file was not found at -SdkPath. Nothing was started.'
    }
    $sha = [System.Security.Cryptography.SHA384]::Create()
    try {
        $actual = 'sha384-' + [Convert]::ToBase64String($sha.ComputeHash([System.IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $SdkPath).Path)))
    } finally {
        $sha.Dispose()
    }
    if ($actual -ne (Get-PinnedSdkFingerprint)) {
        Fail 'The SDK file does not match the pinned fingerprint in login.html. Do not use it. Nothing was started.'
    }
    Write-Host 'SDK copy: matches the pinned fingerprint. The harness will serve this one file to the local browser on 127.0.0.1 only; it is not copied into the repository.'
}

function Get-Listener {
    return Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
}

function Start-Harness {
    Test-Guards
    if (-not $SdkPath) {
        Fail 'start needs -SdkPath, the approved amazon-cognito-identity.min.js. Nothing was started.'
    }
    Test-Sdk
    $SdkFull = (Resolve-Path -LiteralPath $SdkPath).Path
    # Before anything is written: the work folder must be new or empty. The launcher redirects the harness logs into it, so an
    # existing file there would be overwritten. This launcher never deletes or overwrites a file; choose a new -WorkDir instead (#600).
    if (Test-Path -LiteralPath $WorkDir) {
        $existing = @(Get-ChildItem -LiteralPath $WorkDir -Force -ErrorAction Stop)
        if (-not (Test-Path -LiteralPath $WorkDir -PathType Container) -or $existing.Count -gt 0) {
            Fail "The work folder $WorkDir already exists and is not empty. Nothing was started or changed. Choose a new -WorkDir; this launcher never deletes or overwrites files."
        }
    } else {
        New-Item -ItemType Directory -Path $WorkDir | Out-Null
    }
    if (Test-Path $PidFile) {
        Fail "A run is already recorded in $PidFile. Run -Action stop first."
    }
    if (Get-Listener) {
        Fail "Port $Port already has a listener. Run -Action status, or choose another -Port."
    }
    Test-Prerequisites

    $env:CT_LOCAL_HARNESS = '1'
    try {
        # --launcher-owned: this launcher created the folder and the three files below before the harness starts; the harness accepts
        # exactly those, and refuses any other entry, SQLite sidecar, link or subfolder (#602).
        $harnessArgs = '"{0}" --port {1} --workdir "{2}" --host 127.0.0.1 --sdk-path "{3}" --launcher-owned' -f $Harness, $Port, $WorkDir, $SdkFull
        $proc = Start-Process -FilePath 'python' -ArgumentList $harnessArgs -WorkingDirectory $Backend -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $WorkDir 'harness.log') -RedirectStandardError (Join-Path $WorkDir 'harness.err.log')
    } finally {
        Remove-Item Env:CT_LOCAL_HARNESS -ErrorAction SilentlyContinue
    }
    Set-Content -Path $PidFile -Value $proc.Id

    $ready = $false
    $deadline = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 1
        if ($proc.HasExited) {
            Remove-Item $PidFile -Force
            Fail "The harness stopped during startup. See $(Join-Path $WorkDir 'harness.err.log')"
        }
        try {
            $r = Invoke-WebRequest -UseBasicParsing -Uri "$Base/career/login.html" -TimeoutSec 3
            if ($r.StatusCode -eq 200) { $ready = $true; break }
        } catch {
            # not answering yet; keep waiting until the deadline
        }
    }
    if (-not $ready) {
        Stop-Harness
        Fail 'The harness did not answer within 90 seconds.'
    }

    Write-Host "Ready on 127.0.0.1:$Port only (process $($proc.Id))."
    Write-Host "Synthetic member A sign-in helper: $Base/__harness/signin?member=a"
    Write-Host "Synthetic member B sign-in helper: $Base/__harness/signin?member=b"
    Write-Host 'Open a helper in a browser tab, then continue in that tab. Stop with -Action stop.'
}

function Show-Status {
    $alive = $false
    if (Test-Path $PidFile) {
        $procId = [int](Get-Content $PidFile)
        $alive = [bool](Get-Process -Id $procId -ErrorAction SilentlyContinue)
        Write-Host "Recorded process $procId : $(if ($alive) { 'running' } else { 'not running' })"
    } else {
        Write-Host 'No run is recorded.'
    }
    $listeners = Get-Listener
    if ($listeners) {
        $addresses = ($listeners | Select-Object -ExpandProperty LocalAddress -Unique) -join ', '
        Write-Host "Port $Port is listening on: $addresses"
    } else {
        Write-Host "Port $Port has no listener."
    }
}

function Stop-Harness {
    if (-not (Test-Path $PidFile)) {
        Write-Host 'No run is recorded. Nothing was stopped.'
        return
    }
    $procId = [int](Get-Content $PidFile)
    $info = Get-CimInstance Win32_Process -Filter "ProcessId = $procId" -ErrorAction SilentlyContinue
    if ($info -and $info.CommandLine -like '*local_signed_in.py*') {
        Stop-Process -Id $procId -Force
        Write-Host "Stopped process $procId."
    } else {
        Write-Host "Process $procId is not the harness. It was not stopped."
    }
    Remove-Item $PidFile -Force
    Start-Sleep -Milliseconds 500
    if (Get-Listener) {
        Write-Host "WARN: port $Port still has a listener. Check it before you continue."
    } else {
        Write-Host "Port $Port is closed."
    }
}

switch ($Action) {
    'check' {
        Test-Guards
        Test-Prerequisites
        if ($SdkPath) { Test-Sdk }
        Write-Host 'Check complete. Nothing was started.'
    }
    'start' { Start-Harness }
    'status' { Show-Status }
    'stop' { Stop-Harness }
}
