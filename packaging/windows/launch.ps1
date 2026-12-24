<#
.SYNOPSIS
  Vanthor - Windows portable launcher.

.DESCRIPTION
  Starts (or reuses) the one loopback runtime for this channel and opens the
  workspace in an Edge/Chrome app window (or the default browser as a fallback).
  Runtime config, data and logs live under %LOCALAPPDATA%\ShallControlCenter.

  This file is ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less
  UTF-8 files as ANSI. Start it through the .cmd launcher in the package root.
#>
[CmdletBinding()]
param(
    [string]$Channel = 'stable',
    [int]$Port = 0,
    [string]$StateDir = '',
    [ValidateSet('auto', 'edge', 'chrome', 'default')]
    [string]$Browser = 'auto',
    [switch]$NoBrowser,
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$script:LauncherLog = ''

function Write-LauncherLog {
    param([string]$Message)
    if (-not $script:LauncherLog) { return }
    try {
        $line = '[{0}] {1}' -f ((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')), $Message
        Add-Content -LiteralPath $script:LauncherLog -Value $line -Encoding UTF8
    } catch { }
}

function Stop-WithError {
    param([string]$Message)
    Write-Host ('Vanthor: ' + $Message) -ForegroundColor Red
    Write-LauncherLog ('ERROR: ' + $Message)
    if (-not $NoPause -and $Host.Name -eq 'ConsoleHost') {
        try { [void](Read-Host 'Press Enter to close') } catch { }
    }
    exit 1
}

function Get-RuntimeHealth {
    param([int]$HealthPort)
    try {
        $uri = 'http://127.0.0.1:{0}/api/v1/health' -f $HealthPort
        $health = Invoke-RestMethod -Uri $uri -Method Get -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
        # VANTHOR channel names are canonical; the previous product prefix is
        # accepted only so a runtime started before the rename is still reused.
        if ($health -and $health.status -eq 'ok' -and ($health.app -like 'Vanthor*' -or $health.app -like 'Shall Control Center*')) { return $health }
    } catch { }
    return $null
}

function Test-LoopbackPortFree {
    param([int]$ProbePort)
    $listener = $null
    try {
        $listener = New-Object -TypeName System.Net.Sockets.TcpListener -ArgumentList @([System.Net.IPAddress]::Loopback, $ProbePort)
        $listener.Start()
        return $true
    } catch {
        return $false
    } finally {
        if ($listener) { try { $listener.Stop() } catch { } }
    }
}

function Get-BrowserPath {
    param([string]$Kind)
    if ($Kind -eq 'edge') {
        $baseDirs = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)
        $relative = 'Microsoft\Edge\Application\msedge.exe'
    } else {
        $baseDirs = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)
        $relative = 'Google\Chrome\Application\chrome.exe'
    }
    foreach ($baseDir in $baseDirs) {
        if (-not $baseDir) { continue }
        $candidate = Join-Path $baseDir $relative
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    return $null
}

try {
    $ScriptDir = $PSScriptRoot
    if (-not $ScriptDir) { $ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path }
    $InstallRoot = [System.IO.Path]::GetFullPath((Join-Path $ScriptDir '..\..'))
    $ChannelFile = Join-Path $InstallRoot 'windows-channel.json'
    if (-not (Test-Path -LiteralPath $ChannelFile -PathType Leaf)) {
        Stop-WithError ('windows-channel.json is missing: ' + $ChannelFile)
    }
    $channelInfo = Get-Content -LiteralPath $ChannelFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($channelInfo.channel -ne $Channel) {
        Stop-WithError ("this package is the '{0}' channel, not '{1}'" -f $channelInfo.channel, $Channel)
    }
    $AppName = [string]$channelInfo.appName

    $localAppData = [Environment]::GetFolderPath('LocalApplicationData')
    if (-not $localAppData) { $localAppData = $env:LOCALAPPDATA }
    if (-not $localAppData) { Stop-WithError 'LOCALAPPDATA is not available; cannot locate the per-user runtime profile.' }
    if ($StateDir) {
        $StateRoot = [System.IO.Path]::GetFullPath($StateDir)
    } else {
        $StateRoot = Join-Path (Join-Path $localAppData 'ShallControlCenter') ([string]$channelInfo.profileName)
    }

    $LogDir = Join-Path $StateRoot 'logs'
    $RunDir = Join-Path $StateRoot 'run'
    $DataDir = Join-Path $StateRoot 'data'
    $BrowserProfileDir = Join-Path $StateRoot 'browser-profile'
    $LogFile = Join-Path $LogDir 'runtime.log'
    $ConfigPath = Join-Path $StateRoot 'runtime-config.json'
    $MetadataPath = Join-Path $RunDir 'runtime.json'
    $RuntimeRoot = Join-Path $InstallRoot 'app'
    $NodeExe = Join-Path $InstallRoot 'runtime\node\node.exe'
    $HostScript = Join-Path $ScriptDir 'launcher-host.mjs'
    $ServerEntry = Join-Path $RuntimeRoot 'apps\local-runtime\src\server.js'

    foreach ($dir in @($StateRoot, $LogDir, $RunDir, $DataDir, $BrowserProfileDir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $script:LauncherLog = Join-Path $LogDir 'launcher.log'
    Write-LauncherLog ("launcher start: channel={0} state={1}" -f $Channel, $StateRoot)

    foreach ($required in @($NodeExe, $HostScript, $ServerEntry, (Join-Path $RuntimeRoot 'package.json'))) {
        if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
            Stop-WithError ('package file is missing: ' + $required)
        }
    }

    $effectivePort = if ($Port -gt 0) { $Port } else { [int]$channelInfo.defaultPort }
    if ($effectivePort -lt 1 -or $effectivePort -gt 65535) {
        Stop-WithError ('invalid port: ' + $effectivePort)
    }

    # Runtime config is per-user data under %LOCALAPPDATA% (never the install dir).
    $configObject = [ordered]@{
        schema            = 1
        channel           = [string]$channelInfo.channel
        appName           = $AppName
        profileName       = [string]$channelInfo.profileName
        version           = [string]$channelInfo.version
        port              = $effectivePort
        installRoot       = $InstallRoot
        runtimeRoot       = $RuntimeRoot
        stateDir          = $StateRoot
        dataDir           = $DataDir
        logDir            = $LogDir
        runDir            = $RunDir
        browserProfileDir = $BrowserProfileDir
        configPath        = $ConfigPath
        logFile           = $LogFile
        nodeExe           = $NodeExe
        serverEntry       = $ServerEntry
        hostScript        = $HostScript
    }
    try {
        $configJson = $configObject | ConvertTo-Json -Depth 4
        $configTemp = $ConfigPath + '.tmp.' + $PID
        $utf8NoBom = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false
        [System.IO.File]::WriteAllText($configTemp, $configJson, $utf8NoBom)
        Move-Item -LiteralPath $configTemp -Destination $ConfigPath -Force
    } catch {
        Stop-WithError ('cannot write runtime config: ' + $_.Exception.Message)
    }

    $mutex = New-Object -TypeName System.Threading.Mutex -ArgumentList @($false, ('Local\ShallControlCenter-' + $channelInfo.channel))
    $mutexHeld = $false
    $startedNow = $false
    $runtimePid = 0
    try {
        try { $mutexHeld = $mutex.WaitOne(30000) }
        catch [System.Threading.AbandonedMutexException] { $mutexHeld = $true }
        if (-not $mutexHeld) { throw 'another Vanthor launcher is still starting (mutex timeout)' }

        $reused = $false
        if (Test-Path -LiteralPath $MetadataPath -PathType Leaf) {
            $existing = $null
            try { $existing = Get-Content -LiteralPath $MetadataPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $existing = $null }
            if ($existing -and $existing.pid -and $existing.port) {
                $existingPid = [int]$existing.pid
                $existingProcess = Get-Process -Id $existingPid -ErrorAction SilentlyContinue
                if ($existingProcess) {
                    $existingHealth = Get-RuntimeHealth -HealthPort ([int]$existing.port)
                    if ($existingHealth) {
                        $reused = $true
                        $effectivePort = [int]$existing.port
                        $runtimePid = $existingPid
                        if ($configObject.port -ne $effectivePort) {
                            # The live instance was started with -Port; record the port actually in use.
                            try {
                                $configObject.port = $effectivePort
                                $configTemp = $ConfigPath + '.tmp.' + $PID
                                $reuseJson = $configObject | ConvertTo-Json -Depth 4
                                [System.IO.File]::WriteAllText($configTemp, $reuseJson, $utf8NoBom)
                                Move-Item -LiteralPath $configTemp -Destination $ConfigPath -Force
                            } catch { }
                        }
                    } else {
                        throw ("runtime PID {0} is alive but its health check failed; run the Stop launcher first. Log: {1}" -f $existingPid, $LogFile)
                    }
                }
            }
        }

        if (-not $reused) {
            if (-not (Test-LoopbackPortFree -ProbePort $effectivePort)) {
                throw ("127.0.0.1:{0} is already in use by another service; pass -Port <n> for a free port or stop that service" -f $effectivePort)
            }
            $hostArguments = '"{0}" --config "{1}" --port {2}' -f $HostScript, $ConfigPath, $effectivePort
            $hostProcess = Start-Process -FilePath $NodeExe -ArgumentList $hostArguments -WorkingDirectory $RuntimeRoot -WindowStyle Hidden -PassThru
            $runtimePid = [int]$hostProcess.Id
            $deadline = (Get-Date).AddSeconds(45)
            $healthy = $null
            while ((Get-Date) -lt $deadline) {
                Start-Sleep -Milliseconds 350
                $healthy = Get-RuntimeHealth -HealthPort $effectivePort
                if ($healthy) { break }
                if ($hostProcess.HasExited) { break }
            }
            if (-not $healthy) {
                $tail = ''
                try {
                    if (Test-Path -LiteralPath $LogFile) {
                        $tail = (Get-Content -LiteralPath $LogFile -Tail 12 -ErrorAction SilentlyContinue) -join [Environment]::NewLine
                    }
                } catch { }
                if (-not $hostProcess.HasExited) {
                    try { Stop-Process -Id $hostProcess.Id -Force -ErrorAction SilentlyContinue } catch { }
                }
                throw ("runtime did not become healthy at http://127.0.0.1:{0} within 45s.{1}{2}" -f $effectivePort, [Environment]::NewLine, $tail)
            }
            $startedNow = $true
            $runtimePid = [int]$hostProcess.Id
            Write-LauncherLog ("runtime started: pid={0} port={1} url=http://127.0.0.1:{1}/" -f $runtimePid, $effectivePort)
        } else {
            Write-LauncherLog ("runtime reused: pid={0} port={1}" -f $runtimePid, $effectivePort)
        }
    } finally {
        if ($mutexHeld) { try { $mutex.ReleaseMutex() } catch { } }
        try { $mutex.Dispose() } catch { }
    }

    $url = 'http://127.0.0.1:{0}/' -f $effectivePort
    $openedMode = 'not-opened'
    if (-not $NoBrowser) {
        $browserExe = $null
        $browserKind = 'none'
        if ($Browser -eq 'edge' -or $Browser -eq 'auto') {
            $browserExe = Get-BrowserPath -Kind 'edge'
            if ($browserExe) { $browserKind = 'edge' }
        }
        if (-not $browserExe -and ($Browser -eq 'chrome' -or $Browser -eq 'auto')) {
            $browserExe = Get-BrowserPath -Kind 'chrome'
            if ($browserExe) { $browserKind = 'chrome' }
        }
        if ($browserExe) {
            $browserArguments = '--app={0} --user-data-dir="{1}" --no-first-run --no-default-browser-check --window-size=1440,960' -f $url, $BrowserProfileDir
            Start-Process -FilePath $browserExe -ArgumentList $browserArguments | Out-Null
            $openedMode = $browserKind + '-app-window'
        } else {
            if ($Browser -eq 'edge' -or $Browser -eq 'chrome') {
                Write-Host ("{0} was not found; opening the default browser tab instead." -f $Browser)
            }
            Start-Process $url | Out-Null
            $openedMode = 'default-browser-tab'
        }
        Write-LauncherLog ("opened workspace: mode={0} url={1}" -f $openedMode, $url)
    }

    if ($startedNow) {
        Write-Host ("{0} started (pid {1})." -f $AppName, $runtimePid)
    } else {
        Write-Host ("{0} is already running (pid {1}); reusing the healthy instance." -f $AppName, $runtimePid)
    }
    Write-Host ("Workspace: {0}" -f $url)
    Write-Host ("Logs:      {0}" -f $LogDir)
    Write-Host ("Data:      {0}" -f $DataDir)
    Write-LauncherLog 'launcher complete'
    exit 0
} catch {
    Stop-WithError $_.Exception.Message
}
