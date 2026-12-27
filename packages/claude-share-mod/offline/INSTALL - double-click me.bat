@echo off
setlocal enabledelayedexpansion
title Install Claude Relay

echo.
echo   ========================================================
echo     Installing Claude Relay
echo     (everything's in this folder - no internet needed
echo      for the add-on itself)
echo   ========================================================
echo.

rem --- The folder this file is in, without the trailing slash ---
set "HERE=%~dp0"
set "HERE=%HERE:~0,-1%"

rem --- Find the Claude engine, even if it's not on PATH ---
set "CLAUDE="
for /f "delims=" %%I in ('where claude 2^>nul') do if not defined CLAUDE set "CLAUDE=%%I"
if not defined CLAUDE (
  for /f "delims=" %%I in ('dir /b /s /o-d "%LOCALAPPDATA%\Claude-Data\claude.exe" 2^>nul') do if not defined CLAUDE set "CLAUDE=%%I"
)

if not defined CLAUDE (
  echo   I could not find the Claude app on this PC.
  echo.
  echo     1^) Install it from   claude.ai/code
  echo     2^) OPEN it once so it finishes setting itself up
  echo     3^) Then double-click this file again.
  echo.
  echo   Press any key to close.
  pause >nul
  exit /b
)

echo   Found Claude. Installing the add-on...
echo.
"%CLAUDE%" plugin install relay-share --marketplace "%HERE%" -y

echo.
echo   ========================================================
echo     Done!  Three quick things to finish:
echo.
echo     1^) Get Tailscale (free):  tailscale.com/download
echo        Install it and sign in. (It's the private link
echo        between your PC and your friend's.)
echo.
echo     2^) FULLY quit Claude: right-click its icon near the
echo        clock (bottom-right) and click Quit. Then open
echo        Claude again.
echo.
echo     3^) Open a Code chat and type:   /friend
echo        Then follow the steps it shows you.
echo.
echo     Keep this folder - don't delete it.
echo   ========================================================
echo.
echo   Press any key to close.
pause >nul
