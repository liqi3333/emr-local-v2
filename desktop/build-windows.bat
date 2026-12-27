@echo off
chcp 65001 >nul
cd /d "%~dp0.."
echo ============================================
echo   电子病历工作台 - Windows 安装程序构建脚本
echo ============================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 22 LTS x64
  pause
  exit /b 1
)

echo [1/3] 安装依赖（含 Electron 与打包工具）...
call npm install --no-audit --no-fund
if %errorlevel% neq 0 (
  echo [错误] npm install 失败
  pause
  exit /b 1
)

echo [2/3] 下载 better-sqlite3 的 Electron 预编译二进制（免本地编译）...
for /f "usebackq delims=" %%v in (`node -p "require('./node_modules/electron/package.json').version"`) do set "ELECTRON_VERSION=%%v"
if not defined ELECTRON_VERSION (
  echo [错误] 无法读取 Electron 版本，请先确认 npm install 已完整执行
  pause
  exit /b 1
)
cd /d node_modules\better-sqlite3
call npx prebuild-install --runtime=electron --target=%ELECTRON_VERSION% --arch=x64
if errorlevel 1 (
  echo [警告] 预编译包下载失败，尝试源码编译（需要 VS Build Tools C++ 桌面开发工作负载）...
  cd /d ..\..
  call npx @electron/rebuild -f -w better-sqlite3 --arch=x64
  if errorlevel 1 (
    echo [错误] 预编译包下载与源码编译均失败
    pause
    exit /b 1
  )
) else (
  cd /d ..\..
)

echo [3/3] 打包 Windows NSIS 安装程序 (.exe)...
call npx electron-builder --config desktop/electron-builder.yml --win nsis --x64 --publish never
if %errorlevel% neq 0 (
  echo [错误] 打包失败
  pause
  exit /b 1
)

echo.
echo [完成] 安装程序已生成在 dist\ 目录中！
pause
