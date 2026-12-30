@echo off
rem Starts the Ops Simulator dev server and opens it in your browser.
rem Usage: double-click, or run "run-ops-simulator.bat reinstall" after pulling new dependencies.
setlocal
cd /d "%~dp0"

where npm >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and try again.
  pause
  exit /b 1
)

if /i "%~1"=="reinstall" goto install
if not exist "node_modules\.package-lock.json" goto install
goto run

:install
echo Installing dependencies (npm ci)...
call npm ci
if errorlevel 1 (
  echo npm ci failed. See the messages above.
  pause
  exit /b 1
)

:run
echo Starting Ops Simulator. Your browser opens when it is ready.
echo To stop it, press Ctrl+C in this window, or close the window.
rem Always the same address: the browser forgets your last save folder and dark mode at a new one.
call npm run dev -- --open --port 5173 --strictPort
echo.
echo If it says the port is in use, the app is already running: open http://localhost:5173
echo or close the other Ops Simulator window and try again.
pause
