@echo off
cd /d "%~dp0"
if "%PORT%"=="" set PORT=3005
node server.js
pause
