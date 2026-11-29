@echo off
setlocal EnableExtensions
cd /d "%~dp0"
echo ==================================================
echo MEGALAB OMEGA - Telegram G2 Simulator (Windows)
echo ==================================================

where node >nul 2>&1 || (echo ERROR: Node.js 22+ is required. & pause & exit /b 1)
where npm >nul 2>&1 || (echo ERROR: npm is not available. & pause & exit /b 1)

if not exist "node_modules\vite\bin\vite.js" (
  echo [1/3] Installing the exact locked project dependencies...
  call npm ci --include=dev --no-audit --no-fund
  if errorlevel 1 (
    echo ERROR: npm ci failed. Read the npm error above; do not install unpinned packages.
    pause
    exit /b 1
  )
) else (
  echo [1/3] Locked dependencies already installed; reusing them.
)

if not exist "node_modules\.bin\evenhub-simulator.cmd" (
  echo ERROR: the locked EvenHub simulator executable is missing after npm ci.
  echo Do not install a global or newer simulator. Re-run npm ci and inspect its output.
  pause
  exit /b 1
)

echo [2/3] Starting Vite and checking the exact G2 page...
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0SIMULAR_G2_WINDOWS.ps1"
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" (
  echo.
  echo G2 launcher stopped with code %RESULT%. Keep the Vite window open and read its first error.
  pause
)
exit /b %RESULT%
