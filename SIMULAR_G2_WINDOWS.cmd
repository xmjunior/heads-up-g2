@echo off
setlocal EnableExtensions
cd /d "%~dp0"
echo ==================================================
echo MEGALAB OMEGA - Telegram G2 Simulator (Windows)
echo ==================================================

where node >nul 2>&1 || (echo ERROR: Node.js is not installed. Install Node.js 22+ and retry. & pause & exit /b 1)
where npm >nul 2>&1 || (echo ERROR: npm is not available. & pause & exit /b 1)

if not exist "node_modules\@evenrealities\evenhub-simulator" (
  echo [1/3] Installing the exact locked project dependencies...
  call npm ci --include=dev --no-audit --no-fund
  if errorlevel 1 (echo ERROR: npm ci failed. No project files were changed beyond npm's local install attempt. & pause & exit /b 1)
) else (
  echo [1/3] Dependencies already installed; reusing them.
)

echo [2/3] Starting the existing G2 source in Vite...
start "Telegram G2 - Vite server" cmd /k "cd /d ""%~dp0"" && npm run dev -- --host 127.0.0.1"

set "READY="
for /L %%I in (1,1,30) do (
  curl.exe --silent --output NUL --fail http://127.0.0.1:5173/ >nul 2>&1
  if not errorlevel 1 (set "READY=1" & goto :ready)
  timeout /t 1 /nobreak >nul
)

:ready
if not defined READY (
  echo ERROR: Vite did not answer on http://127.0.0.1:5173 within 30 seconds.
  echo Check the separate Vite window and its error message.
  pause
  exit /b 1
)

echo [3/3] Launching the official EvenHub simulator with automation on port 9898...
call npm run sim -- --automation-port 9898
set "SIM_EXIT=%ERRORLEVEL%"
if not "%SIM_EXIT%"=="0" (
  echo Simulator exited with code %SIM_EXIT%.
  echo Keep the Vite server window open while testing.
  pause
)
exit /b %SIM_EXIT%
