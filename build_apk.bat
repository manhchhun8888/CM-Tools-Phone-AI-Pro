@echo off
title CM Tools AI Pro - Build Android APK
set PATH=C:\Program Files\nodejs;%PATH%
cd /d "%~dp0mobile"

echo ==========================================
echo   CM Tools AI Pro - Android APK Builder
echo ==========================================
echo.

call npx eas-cli whoami >nul 2>&1
if errorlevel 1 (
  echo [1/2] Please log in to your free Expo account (expo.dev)...
  call npx eas-cli login
  if errorlevel 1 (
    echo Login failed or cancelled.
    pause
    exit /b 1
  )
)

echo.
echo [2/2] Building Android APK on Expo EAS Cloud...
call npx eas-cli build --platform android --profile preview

echo.
pause
