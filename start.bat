@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
set NODE_OPTIONS=
if not exist "node_modules\electron\dist\electron.exe" (
  echo Installing desktop components, please wait...
  where npm >nul 2>nul
  if errorlevel 1 (
    echo Node.js / npm not found. Please install: https://nodejs.org
    pause
    exit /b 1
  )
  set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
  call npm install --loglevel=error
  if errorlevel 1 ( pause & exit /b 1 )
  call node node_modules\electron\install.js
)
start "" "node_modules\electron\dist\electron.exe" .
