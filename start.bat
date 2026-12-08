@echo off
cd /d "%~dp0"

REM 如果已有实例在运行，先杀掉以免端口冲突
taskkill /F /IM homeserver.exe 2>nul
timeout /t 1 /nobreak >nul

REM 前台方式启动（不创建新窗口，稳定不被杀）
homeserver.exe

pause
