@echo off
rem carp2 开发环境（cmd）：把便携 Node 与项目内工具链接入当前会话。
rem 用法：在仓库根目录执行  call scripts\env.cmd

set "CARP2_ROOT=%~dp0.."
for %%I in ("%CARP2_ROOT%") do set "CARP2_ROOT=%%~fI"
for %%I in ("%CARP2_ROOT%\..") do set "CARP2_TOOLS=%%~fI\tools"

set "PATH=%CARP2_TOOLS%\node;%PATH%"
set "PNPM_HOME=%CARP2_TOOLS%\pnpm"
set "npm_config_store_dir=%CARP2_TOOLS%\pnpm-store"

node --version >nul 2>&1
if errorlevel 1 (
  echo 找不到便携 Node: %CARP2_TOOLS%\node\node.exe 1>&2
  exit /b 1
)

for /f "delims=" %%v in ('node --version') do echo carp2: node %%v
