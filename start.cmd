@echo off
chcp 65001 >nul
title 流量转发台
cd /d "%~dp0"

echo.
echo   流量转发台 · Traffic Ledger
echo   ─────────────────────────────
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo   [x] 没有找到 node，请先安装 Node.js 22 或更高版本
  echo.
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%a in ('node -v') do set NODEMAJOR=%%a
set NODEMAJOR=%NODEMAJOR:v=%
if %NODEMAJOR% LSS 22 (
  echo   [x] Node 版本过低：需要 22+（当前 %NODEMAJOR%），因为用到了内置的 node:sqlite
  echo.
  pause
  exit /b 1
)

echo   服务地址: http://127.0.0.1:7900
echo   数据文件: %~dp0traffic.db
echo   关闭本窗口即停止记录。
echo.

start "" http://127.0.0.1:7900
node server.js

echo.
echo   服务已退出。
pause
