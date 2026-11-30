@echo off
rem Focus Reader installer for Windows: double-click this file.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\windows\install.ps1"
