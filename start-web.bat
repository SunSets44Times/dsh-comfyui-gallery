@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting ComfyUI Gallery v2 (Standalone Web App)...
start "" "http://127.0.0.1:8789"
node --no-warnings=ExperimentalWarning server\standalone.mjs
pause
