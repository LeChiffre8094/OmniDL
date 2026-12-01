@echo off
chcp 65001 >nul
cd /d "%~dp0\.."

echo [1/3] 安装 Node 依赖...
call npm install
if errorlevel 1 exit /b 1

echo [2/3] 下载内置外部引擎 (gallery-dl / yt-dlp / ffmpeg)...
powershell -ExecutionPolicy Bypass -File scripts\fetch-engines.ps1
if errorlevel 1 exit /b 1

echo [3/3] 编译并打包 Windows 便携版...
call npm run pack:win
if errorlevel 1 exit /b 1

echo.
echo 打包完成！输出目录：release\win-unpacked\
pause
