@echo off
setlocal
title Claude Relay installer diagnostics
echo Keep this file in the same folder as the Claude Relay MSI.
echo This window stays open when the installer finishes.
echo.
set "relayMsi="
for %%F in ("%~dp0ClaudeRelay-*.msi") do if exist "%%~fF" set "relayMsi=%%~fF"
if not defined relayMsi goto missing
set "relayLog=%TEMP%\ClaudeRelay-install-%RANDOM%.log"
set "relayInfo=%TEMP%\ClaudeRelay-file-types.txt"
ver > "%relayInfo%"
assoc .exe >> "%relayInfo%" 2>&1
assoc .msi >> "%relayInfo%" 2>&1
ftype exefile >> "%relayInfo%" 2>&1
ftype Msi.Package >> "%relayInfo%" 2>&1
echo Starting Windows Installer. Approve its administrator prompt if asked.
echo Installer: %relayMsi%
echo Log: %relayLog%
"%SystemRoot%\System32\msiexec.exe" /i "%relayMsi%" /L*V "%relayLog%"
set "relayResult=%ERRORLEVEL%"
echo.
echo Windows Installer returned code %relayResult%.
if "%relayResult%"=="0" echo Installation succeeded.
if "%relayResult%"=="3010" echo Installation succeeded. Windows needs a restart.
if "%relayResult%"=="1602" echo Installation was cancelled.
echo Send these two reports to your friend if installation failed:
echo %relayLog%
echo %relayInfo%
echo Nothing is uploaded automatically.
pause
exit /b %relayResult%
:missing
echo No ClaudeRelay MSI was found beside this file.
echo Download the MSI and put both files in the same folder, then try again.
pause
exit /b 2
