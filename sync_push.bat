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

vpssync.exe push %*
pause
