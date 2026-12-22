@echo off
setlocal
rem Shall Control Center portable launcher (channel __CHANNEL__).
rem Generated for __APP_NAME__ by scripts/build-windows-portable.mjs.
rem Starts or reuses the bundled loopback runtime and opens the app window.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0packaging\windows\launch.ps1" -Channel __CHANNEL__ %*
exit /b %ERRORLEVEL%
