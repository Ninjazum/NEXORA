@echo off
title NEXORA Command Center
cd /d "%~dp0"
if not exist node_modules (
  echo Installing dependencies...
  call npm run setup
  if errorlevel 1 exit /b 1
)
if not exist .env copy .env.example .env >nul
start "" http://localhost:7777
node --disable-warning=ExperimentalWarning server/index.js
pause
