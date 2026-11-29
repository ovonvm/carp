@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

set "APP_HOME=%~dp0"
set "NODE_EXE=%APP_HOME%runtime\win\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=%APP_HOME%..\tools\node\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"

rem 发布包入口 app\server\index.js；开发仓库 packages\server\dist\index.js
set "ENTRY=%APP_HOME%app\server\index.js"
if exist "%ENTRY%" (
  set "CARP2_HOME=%APP_HOME%"
) else (
  set "ENTRY=%APP_HOME%packages\server\dist\index.js"
)
if not exist "%ENTRY%" (
  echo [carp2] 未找到已构建的服务端。
  echo [carp2] 发布包请确认 app\server\index.js 存在；开发环境请先运行：pnpm build
  pause
  exit /b 1
)

if not defined CARP2_NO_OPEN set "CARP2_OPEN=1"
echo [carp2] 正在启动，数据目录：%CARP2_HOME%
"%NODE_EXE%" "%ENTRY%"

echo.
echo [carp2] 已退出。
pause
