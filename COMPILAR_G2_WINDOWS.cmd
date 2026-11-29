@echo off
chcp 65001 > nul
cd /d "%~dp0"
echo MEGALAB OMEGA - Heads Up G2 - official HTTPS package build
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0PREPARAR_WINDOWS.ps1" -BackendUrl "https://telegram-g2-backend.onrender.com"
if errorlevel 1 (
  echo.
  echo ERROR: see the reason above. Do not send the old package.
  echo.
  pause
  exit /b 1
)
echo.
echo SUCCESS - Check BUILD_RECEIPT_G2.txt, then send the new .ehpk to Ana.
echo.
pause
