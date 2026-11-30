@echo off
rem Open Focus Reader (starts the background server if needed).
cd /d "%~dp0"
rem Install (or update) dependencies when missing, e.g. citeproc for citations.
if not exist "%~dp0node_modules\citeproc" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\windows\install.ps1"
  exit /b
)
start "" wscript.exe "%~dp0tools\windows\open.vbs"
