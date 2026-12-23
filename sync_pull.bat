@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where go >nul 2>&1
if not errorlevel 1 go build -o vpssync.exe ./cmd/vpssync
if not exist vpssync.exe (
    echo vpssync.exe not found
    pause
    exit /b 1
)
if not exist sync.json vpssync.exe setup
if not exist sync.json (
    pause
    exit /b 1
)

set RESTART=
tasklist /FI "IMAGENAME eq homeserver.exe" /NH | find /I "homeserver.exe" >nul
if not errorlevel 1 (
    set RESTART=1
    echo [sync_pull] stopping homeserver.exe ...
    taskkill /F /IM homeserver.exe >nul 2>&1
    timeout /t 2 /nobreak >nul
)

vpssync.exe pull %*

if defined RESTART (
    echo [sync_pull] restarting homeserver ...
    start "HomeServer" cmd /c start.bat
)
pause
