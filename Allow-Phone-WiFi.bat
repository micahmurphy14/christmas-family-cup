@echo off
setlocal EnableExtensions
cd /d "%~dp0"
if errorlevel 1 (
  echo Could not open the Christmas Family Cup folder.
  pause
  exit /b 1
)

net session >nul 2>&1
if not errorlevel 1 goto :admin

echo This helper needs Administrator permission to allow phones on home Wi-Fi.
echo Windows will ask you to approve that permission.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -LiteralPath '%~f0' -Verb RunAs"
if errorlevel 1 (
  echo Administrator permission was not granted.
  pause
  exit /b 1
)
exit /b 0

:admin
echo Adding the Christmas Family Cup firewall rule for TCP ports 3000 to 3010...
netsh advfirewall firewall delete rule name="Christmas Family Cup" >nul 2>&1
netsh advfirewall firewall add rule name="Christmas Family Cup" dir=in action=allow protocol=TCP localport=3000-3010 profile=any enable=yes
if errorlevel 1 (
  echo Windows could not add the firewall rule.
  pause
  exit /b 1
)

echo Done. Phones on the same home Wi-Fi can connect even if Windows marked this network as Public.
echo You can close this window and start the game with Start-Christmas-Family-Cup.bat.
pause
exit /b 0
