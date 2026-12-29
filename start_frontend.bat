@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" "frontend\serve.py"
) else (
  python "frontend\serve.py"
)
if errorlevel 1 pause
