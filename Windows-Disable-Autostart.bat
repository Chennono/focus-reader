@echo off
rem Stop Focus Reader and remove it from Windows startup.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\windows\uninstall.ps1"
