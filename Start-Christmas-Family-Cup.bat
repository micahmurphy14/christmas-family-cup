@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
if errorlevel 1 (
  echo Could not open the Christmas Family Cup folder.
  echo Folder: %~dp0
  pause
  exit /b 1
)

echo Christmas Family Cup
echo Folder: %CD%
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required to run Christmas Family Cup.
  echo Install the LTS version from https://nodejs.org and then double-click this file again.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo npm was not found. Reinstall Node.js LTS from https://nodejs.org and try again.
  pause
  exit /b 1
)

node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1)"
if errorlevel 1 (
  echo Node.js 18 or newer is required. Install the LTS version from https://nodejs.org.
  pause
  exit /b 1
)

if not exist "scripts\wait-ready.js" (
  echo The startup checker is missing. Please download the full Christmas Family Cup package again.
  pause
  exit /b 1
)

if not exist "run-server.cmd" (
  echo The server launcher is missing. Please download the full Christmas Family Cup package again.
  pause
  exit /b 1
)

if not exist "node_modules\express\package.json" goto :install
if not exist "node_modules\cloudflared\package.json" goto :install
goto :installed

:install
echo Installing Christmas Family Cup. This happens only the first time.
call npm install --omit=dev
if errorlevel 1 (
  echo Install failed. Check the internet connection and try again.
  pause
  exit /b 1
)

:installed
if not exist "node_modules\express\package.json" (
  echo Install did not finish, so the game cannot start.
  pause
  exit /b 1
)

if not exist "node_modules\cloudflared\package.json" (
  echo The phone link helper did not install. Check the internet connection and try again.
  pause
  exit /b 1
)

if not exist "node_modules\ws\package.json" (
  echo Install did not finish, so the game cannot start.
  pause
  exit /b 1
)

if not exist "dist\index.html" (
  echo The game files are missing. Please download the full Christmas Family Cup package again.
  pause
  exit /b 1
)

if not exist "server\index.js" (
  echo The game server file is missing. Please download the full Christmas Family Cup package again.
  pause
  exit /b 1
)

set "PORT_FOUND="
for /f "usebackq delims=" %%p in (`node "%~dp0scripts\wait-ready.js" --once`) do set "PORT_FOUND=%%p"

if not defined PORT_FOUND (
  echo Starting Christmas Family Cup...
  if exist "christmas-family-cup.log" del /q "christmas-family-cup.log"
  start "Christmas Family Cup Server" /D "%~dp0" /min cmd /c ""%~dp0run-server.cmd""
  echo Waiting for the game server to answer...
  for /f "usebackq delims=" %%p in (`node "%~dp0scripts\wait-ready.js"`) do set "PORT_FOUND=%%p"
)

if not defined PORT_FOUND (
  echo The game server did not start.
  echo Close any old Christmas Family Cup windows and try again.
  if exist "christmas-family-cup.log" (
    echo.
    echo Server log:
    type "christmas-family-cup.log"
  )
  pause
  exit /b 1
)

echo Server is ready.
echo Opening http://127.0.0.1:!PORT_FOUND!
start "" "http://127.0.0.1:!PORT_FOUND!"
echo.
echo Leave this window open while the family plays.
echo If Windows Firewall asks, click Allow access for Private networks.
echo Close this window when the party is finished.
pause
endlocal
