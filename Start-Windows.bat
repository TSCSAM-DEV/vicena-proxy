@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20+ is required. Download it from https://nodejs.org
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%a in ('node -p "process.versions.node"') do set NODE_MAJOR=%%a
if %NODE_MAJOR% LSS 20 (
  echo Node.js 20+ is required. Found %NODE_MAJOR%.
  pause
  exit /b 1
)

if "%VICENA_PORT%"=="" set VICENA_PORT=8788
if "%VICENA_HOST%"=="" set VICENA_HOST=127.0.0.1

echo Starting Vicena Bridge...
start "" "http://%VICENA_HOST%:%VICENA_PORT%"
node src\server.js

pause
