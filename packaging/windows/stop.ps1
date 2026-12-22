<#
.SYNOPSIS
  Shall Control Center - Windows portable clean stop.

.DESCRIPTION
  Verifies the recorded runtime process (PID + command line) and asks the
  launcher host to shut the runtime down through its token-protected loopback
  control endpoint. The runtime then runs its own graceful shutdown
  (scheduler.stop, server.close, db.close).

  -Force force-terminates only after the same identity checks if the graceful
  request does not finish in time. Logs and user data are never deleted.

  This file is ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less
  UTF-8 files as ANSI. Start it through the Stop .cmd launcher in the package root.
#>
[CmdletBinding()]
param(
    [string]$Channel = 'stable',
    [string]$StateDir = '',
    [switch]$Force,
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'

function Stop-WithMessage {
    param([int]$Code, [string]$Message)
    if ($Message) { Write-Host $Message }
    if ($Code -ne 0 -and -not $NoPause -and $Host.Name -eq 'ConsoleHost') {
        try { [void](Read-Host 'Press Enter to close') } catch { }
    }
    exit $Code
}

try {
    $ScriptDir = $PSScriptRoot
    if (-not $ScriptDir) { $ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path }
    $InstallRoot = [System.IO.Path]::GetFullPath((Join-Path $ScriptDir '..\..'))
    $ChannelFile = Join-Path $InstallRoot 'windows-channel.json'
    if (-not (Test-Path -LiteralPath $ChannelFile -PathType Leaf)) {
        throw ('windows-channel.json is missing: ' + $ChannelFile)
    }
    $channelInfo = Get-Content -LiteralPath $ChannelFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($channelInfo.channel -ne $Channel) {
        throw ("this package is the '{0}' channel, not '{1}'" -f $channelInfo.channel, $Channel)
    }

    $localAppData = [Environment]::GetFolderPath('LocalApplicationData')
    if (-not $localAppData) { $localAppData = $env:LOCALAPPDATA }
    if (-not $localAppData) { throw 'LOCALAPPDATA is not available; cannot locate the per-user runtime profile.' }
    if ($StateDir) {
        $StateRoot = [System.IO.Path]::GetFullPath($StateDir)
    } else {
        $StateRoot = Join-Path (Join-Path $localAppData 'ShallControlCenter') ([string]$channelInfo.profileName)
    }
    $RunDir = Join-Path $StateRoot 'run'
    $MetadataPath = Join-Path $RunDir 'runtime.json'
    $LockPath = Join-Path $RunDir 'runtime.lock'

    if (-not (Test-Path -LiteralPath $MetadataPath -PathType Leaf)) {
        Stop-WithMessage 0 'Shall Control Center is not running (no runtime metadata).'
    }
    $meta = Get-Content -LiteralPath $MetadataPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $meta -or -not $meta.pid -or -not $meta.controlPort -or -not $meta.token) {
        throw ('runtime metadata is malformed: ' + $MetadataPath)
    }
    $targetPid = [int]$meta.pid
    $proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
    if (-not $proc) {
        Remove-Item -LiteralPath $MetadataPath -Force -ErrorAction SilentlyContinue
        try {
            $lock = Get-Content -LiteralPath $LockPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($lock -and [int]$lock.pid -eq $targetPid) { Remove-Item -LiteralPath $LockPath -Force -ErrorAction SilentlyContinue }
        } catch { }
        Stop-WithMessage 0 'Shall Control Center is not running (stale runtime metadata removed).'
    }

    $cim = $null
    try { $cim = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId = {0}' -f $targetPid) -ErrorAction Stop } catch { $cim = $null }
    $commandLine = ''
    if ($cim) { $commandLine = [string]$cim.CommandLine }
    $identityOk = $false
    if ($commandLine) {
        $hasHost = $commandLine.IndexOf('launcher-host.mjs', [System.StringComparison]::OrdinalIgnoreCase) -ge 0
        $hasConfig = $commandLine.IndexOf('runtime-config.json', [System.StringComparison]::OrdinalIgnoreCase) -ge 0
        $hasNode = $commandLine.IndexOf('node.exe', [System.StringComparison]::OrdinalIgnoreCase) -ge 0
        $identityOk = $hasHost -and $hasConfig -and $hasNode
    }
    if (-not $identityOk) {
        Remove-Item -LiteralPath $MetadataPath -Force -ErrorAction SilentlyContinue
        Stop-WithMessage 1 ("Refusing to stop PID {0}: its command line is not the Shall Control Center launcher host. Stale metadata was removed." -f $targetPid)
    }

    $requested = $false
    $requestError = ''
    try {
        $headers = @{ Authorization = ('Bearer ' + [string]$meta.token) }
        $response = Invoke-WebRequest -Uri ('http://127.0.0.1:{0}/shutdown' -f ([int]$meta.controlPort)) -Method Post -Headers $headers -TimeoutSec 5 -UseBasicParsing -ErrorAction Stop
        if ([int]$response.StatusCode -eq 202 -or [int]$response.StatusCode -eq 200) { $requested = $true }
    } catch {
        $requestError = $_.Exception.Message
    }
    if ($requested) {
        Write-Host ('Requested graceful shutdown of PID {0}...' -f $targetPid)
    } else {
        Write-Host ('Graceful shutdown request was not accepted ({0}); waiting for the process to exit.' -f $requestError)
    }

    $deadline = (Get-Date).AddSeconds(25)
    $exited = $false
    while ((Get-Date) -lt $deadline) {
        if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { $exited = $true; break }
        Start-Sleep -Milliseconds 300
    }
    if ($exited) {
        Remove-Item -LiteralPath $MetadataPath -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $LockPath -PathType Leaf) {
            try {
                $lock = Get-Content -LiteralPath $LockPath -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($lock -and [int]$lock.pid -eq $targetPid) { Remove-Item -LiteralPath $LockPath -Force -ErrorAction SilentlyContinue }
            } catch { }
        }
        Stop-WithMessage 0 ('Shall Control Center stopped (pid {0}). Logs and data were preserved: {1}' -f $targetPid, $StateRoot)
    }

    if (-not $Force) {
        Stop-WithMessage 1 ("PID {0} did not exit within 25s. Re-run with -Force to terminate it after the same identity checks, or inspect the log first." -f $targetPid)
    }

    $cim = $null
    try { $cim = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId = {0}' -f $targetPid) -ErrorAction Stop } catch { $cim = $null }
    $commandLine = ''
    if ($cim) { $commandLine = [string]$cim.CommandLine }
    if (-not $commandLine -or $commandLine.IndexOf('launcher-host.mjs', [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
        Stop-WithMessage 1 ("Refusing to force-stop PID {0}: its command line changed and it is no longer the Shall Control Center launcher host." -f $targetPid)
    }
    Stop-Process -Id $targetPid -Force -ErrorAction Stop
    Start-Sleep -Milliseconds 800
    Remove-Item -LiteralPath $MetadataPath -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $LockPath -Force -ErrorAction SilentlyContinue
    Stop-WithMessage 0 ("PID {0} did not stop gracefully and was force-terminated after re-checking its identity. The SQLite WAL is recovered on next start; logs and data were preserved." -f $targetPid)
} catch {
    Stop-WithMessage 1 ('Shall Control Center stop failed: ' + $_.Exception.Message)
}
