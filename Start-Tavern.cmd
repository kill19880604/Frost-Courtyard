@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Services.ps1"
set "tavernExit=%errorlevel%"
if not "%tavernExit%"=="0" pause
exit /b %tavernExit%
