@echo off
title CM Tools AI Pro - Launcher
echo Starting CM Tools AI Pro Backend (Port 8000)...
start "CM Tools AI Pro - Backend" cmd /k "cd /d "%~dp0backend" && .venv\Scripts\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000"

echo Starting CM Tools AI Pro Mobile (Expo Web + QR for Phone)...
set PATH=C:\Program Files\nodejs;%PATH%
start "CM Tools AI Pro - Mobile" cmd /k "cd /d "%~dp0mobile" && npx expo start --web --port 8081"

timeout /t 8 /nobreak >nul
start http://localhost:8081
