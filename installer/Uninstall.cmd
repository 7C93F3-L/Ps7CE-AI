@echo off
setlocal
if not exist "%~dp0scripts\uninstall-local.ps1" goto missing
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0scripts\uninstall-local.ps1"
set "result=%errorlevel%"
if not "%result%"=="0" echo Uninstall incomplete. Check the message above.
pause
exit /b %result%
:missing
echo Please extract the entire ZIP before running this uninstaller.
pause
exit /b 1
