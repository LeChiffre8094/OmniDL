$ErrorActionPreference = "Stop"
$BinDir = Join-Path (Split-Path $PSScriptRoot -Parent) "bin"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

Write-Host "==> 正在下载最新官方 Windows 引擎到 $BinDir ..." -ForegroundColor Green

# 1. gallery-dl.exe (official latest release)
$galleryDlPath = Join-Path $BinDir "gallery-dl.exe"
Write-Host "[1/3] 下载 gallery-dl.exe ..."
Invoke-WebRequest -Uri "https://github.com/mikf/gallery-dl/releases/latest/download/gallery-dl.exe" -OutFile $galleryDlPath -UseBasicParsing

# 2. yt-dlp.exe (official latest release)
$ytDlpPath = Join-Path $BinDir "yt-dlp.exe"
Write-Host "[2/3] 下载 yt-dlp.exe ..."
Invoke-WebRequest -Uri "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile $ytDlpPath -UseBasicParsing

# 3. ffmpeg.exe (gyan.dev essentials zip -> extract ffmpeg.exe)
$ffmpegPath = Join-Path $BinDir "ffmpeg.exe"
if (-not (Test-Path $ffmpegPath)) {
    Write-Host "[3/3] 下载并解压 ffmpeg.exe ..."
    $tmpZip = Join-Path $env:TEMP "omnidl-ffmpeg.zip"
    $tmpExtract = Join-Path $env:TEMP "omnidl-ffmpeg-extract"
    Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile $tmpZip -UseBasicParsing
    if (Test-Path $tmpExtract) { Remove-Item -Recurse -Force $tmpExtract }
    Expand-Archive -Path $tmpZip -DestinationPath $tmpExtract -Force
    $found = Get-ChildItem -Path $tmpExtract -Filter "ffmpeg.exe" -Recurse | Select-Object -First 1
    if ($found) {
        Copy-Item $found.FullName -Destination $ffmpegPath -Force
    }
    Remove-Item -Force $tmpZip -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $tmpExtract -ErrorAction SilentlyContinue
} else {
    Write-Host "[3/3] ffmpeg.exe 已存在，跳过下载。"
}

Write-Host "==> 全部外部引擎已就绪：" -ForegroundColor Cyan
Get-ChildItem $BinDir | Format-Table Name, Length, LastWriteTime
