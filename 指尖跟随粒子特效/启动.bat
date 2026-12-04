@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Magic Fireworks - local server

echo ==============================================
echo  Magic Fireworks - one click launcher
echo ==============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found.
  echo Please install Node.js LTS first: https://nodejs.org/
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\vite\bin\vite.js" (
  echo [1/2] Installing dependencies, please wait...
  call npm install
  if errorlevel 1 (
    echo.
    echo [ERROR] npm install failed. Check your network and try again.
    pause
    exit /b 1
  )
)

if not exist "public\models\gesture_recognizer.task" (
  echo [2/2] Downloading hand gesture model ^(about 8MB^)...
  call npm run setup
)

echo.
node scripts\launch.mjs

echo.
echo Server stopped. Press any key to close this window.
pause >nul
