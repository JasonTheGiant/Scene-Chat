@echo off
rem Live mode for development: UI edits hot-reload in every open browser (desktop and phone),
rem server edits restart the backend. UI at http://localhost:5173 (port 5173 from other devices).
rem Close this window to stop.
rem Started with --boot (the boot task of scripts\boot-task.ps1, or a Startup shortcut) it opens no
rem browser, writes what it prints to live-console.log here instead of a window, and does not wait
rem for a key at the end.
title Scene Chat - live
cd /d "%~dp0"
set BOOT=
if /i "%~1"=="--boot" set BOOT=1
rem already running (the boot task starts it before anyone signs in): only open the browser
netstat -ano | findstr /r /c:":5180 .*LISTENING" >nul
if not errorlevel 1 (
  if not defined BOOT start "" http://localhost:5173
  exit /b 0
)
if not exist node_modules call npm install
if defined BOOT goto boot
start "" cmd /c "timeout /t 4 /nobreak >nul & start http://localhost:5173"
call npm run dev
pause
exit /b

:boot
rem the log of the start before is kept as the old one, so the file never grows without end
if exist live-console.log move /y live-console.log live-console.old.log >nul
echo Scene Chat started by the boot task, %date% %time% > live-console.log
call npm run dev >> live-console.log 2>&1
