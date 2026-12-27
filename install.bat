@echo off
setlocal
title Install Claude Relay

rem --- Ask for Administrator, then re-run this file elevated -----------------
>nul 2>&1 net session
if %errorlevel% neq 0 (
  echo.
  echo   Claude Relay needs Administrator to set things up for you.
  echo   Click "Yes" on the pop-up that appears...
  powershell -NoProfile -Command "Start-Process cmd -ArgumentList '/c','\"%~f0\"' -Verb RunAs"
  exit /b
)

rem --- Run the installer -----------------------------------------------------
echo.
echo   Installing Claude Relay. This can take a couple of minutes.
echo   You can leave this window alone while it works.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; irm 'https://raw.githubusercontent.com/emburwastaken/claude-relay/main/install.ps1' | iex"

echo.
echo   ------------------------------------------------------------------
echo   All done!
echo.
echo   1. Fully quit Claude: right-click its icon near the clock, Quit.
echo   2. Open Claude again.
echo   3. In a Code chat, type:  /friend
echo   ------------------------------------------------------------------
echo.
pause
