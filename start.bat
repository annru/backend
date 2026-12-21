@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

REM 如果已有实例在运行，先杀掉以免端口冲突或占用 homeserver.exe 导致无法覆盖编译
taskkill /F /IM homeserver.exe >nul 2>&1
timeout /t 1 /nobreak >nul

REM 检测到 Go 环境时：若 homeserver.exe 不存在，或源码/前端资源比 exe 更新，则自动重新编译
where go >nul 2>&1
if errorlevel 1 goto :check_exe

if not exist "homeserver.exe" goto :do_build

powershell -NoProfile -Command "$exe=(Get-Item 'homeserver.exe').LastWriteTimeUtc; $newer=Get-ChildItem -File -Include '*.go','go.mod','go.sum' -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\storage\\' -and $_.LastWriteTimeUtc -gt $exe } | Select-Object -First 1; if (-not $newer -and (Test-Path 'web')) { $newer=Get-ChildItem -Path 'web' -File -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTimeUtc -gt $exe } | Select-Object -First 1 }; if ($newer) { exit 1 } else { exit 0 }"
if errorlevel 1 goto :do_build
goto :check_exe

:do_build
echo [start.bat] 检测到源码更新（或尚未编译），正在自动编译 homeserver.exe ...
go build -o homeserver.exe .
if errorlevel 1 (
    echo [start.bat] 编译失败，请检查上方错误信息。
    pause
    exit /b 1
)
echo [start.bat] 编译完成。

:check_exe
if not exist "homeserver.exe" (
    echo [start.bat] 未找到 homeserver.exe，且当前环境未安装 Go，无法编译。
    pause
    exit /b 1
)

REM 前台方式启动（不创建新窗口，稳定不被杀）
homeserver.exe

pause
