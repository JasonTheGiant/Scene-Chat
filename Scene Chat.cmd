@echo off
rem Builds the web app and runs the Scene Chat server on this desktop.
rem Open it here at http://localhost:5180, or from any device on your network
rem (address + QR code: Settings -> Devices). Close this window to stop Scene Chat.
title Scene Chat - server
cd /d "%~dp0"
if not exist node_modules call npm install
call npx vite build --logLevel warn
start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:5180"
call npx tsx src/server/index.ts
pause
