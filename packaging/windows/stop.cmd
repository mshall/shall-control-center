@echo off
setlocal
rem Shall Control Center portable stop launcher (channel __CHANNEL__).
rem Generated for __APP_NAME__ by scripts/build-windows-portable.mjs.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0packaging\windows\stop.ps1" -Channel __CHANNEL__ %*
exit /b %ERRORLEVEL%
