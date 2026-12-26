@echo off
title Claude Relay check
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check\check.ps1"
pause
