@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Please install: https://nodejs.org
  pause
  exit /b 1
)
echo ChasteStorage browser mode: http://127.0.0.1:17820
echo Close this window to stop the service.
start "" http://127.0.0.1:17820
node server.js
echo Service stopped.
pause
