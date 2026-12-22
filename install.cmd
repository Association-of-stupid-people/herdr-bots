@echo off
rem Double-click to install Herdr Bots, or pass install.ps1's switches (-Check, -Uninstall, ...).
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set rc=%errorlevel%
rem Keep the window open when it was double-clicked (no arguments).
if "%~1"=="" pause
exit /b %rc%
