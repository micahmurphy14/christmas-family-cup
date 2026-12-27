@echo off
setlocal EnableExtensions
cd /d "%~dp0"
if errorlevel 1 (
  echo Could not open the Christmas Family Cup folder.
  exit /b 1
)
echo Starting server in %CD%
node server\index.js >> "%~dp0christmas-family-cup.log" 2>&1
echo Server stopped with code %ERRORLEVEL%
exit /b %ERRORLEVEL%
