@echo off
chcp 65001 >nul
cd /d "%~dp0"
python "启动公网隧道.py"
if errorlevel 2 (
  echo 正在自动重连...
  call "%~f0"
)
pause
