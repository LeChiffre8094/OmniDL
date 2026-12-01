$ErrorActionPreference = "Stop"
$BinDir = Join-Path (Split-Path $PSScriptRoot -Parent) "bin"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

$Headers = @{ "User-Agent" = "OmniDL-Builder/0.01" }

Write-Host "==> 正在下载最新官方 Windows 引擎到 $BinDir ..." -ForegroundColor Green

# 1. gallery-dl.exe (official builds moved to gdl-org/builds & Codeberg)
$galleryDlPath = Join-Path $BinDir "gallery-dl.exe"
Write-Host "[1/3] 下载 gallery-dl.exe ..."
$gdlDownloaded = $false

$gdlUrls = @(
    "https://github.com/gdl-org/builds/releases/latest/download/gallery-dl_windows.exe"
)

# Also query Codeberg latest release API as automatic fallback
try {
    $cbRelease = Invoke-RestMethod -Uri "https://codeberg.org/api/v1/repos/mikf/gallery-dl/releases/latest" -Headers $Headers -UseBasicParsing
    $cbAsset = $cbRelease.assets | Where-Object { $_.name -match "gallery-dl.*\.exe$" } | Select-Object -First 1
    if ($cbAsset -and $cbAsset.browser_download_url) {
        $gdlUrls += $cbAsset.browser_download_url
    }
} catch {
    Write-Host "  (Codeberg API 查询跳过: $($_.Exception.Message))" -ForegroundColor DarkGray
}

foreach ($url in $gdlUrls) {
    try {
        Write-Host "  尝试: $url"
        Invoke-WebRequest -Uri $url -OutFile $galleryDlPath -Headers $Headers -UseBasicParsing
        if ((Test-Path $galleryDlPath) -and ((Get-Item $galleryDlPath).Length -gt 1000000)) {
            $gdlDownloaded = $true
            break
        }
    } catch {
        Write-Host "  下载失败，尝试备用源: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

if (-not $gdlDownloaded) {
    throw "无法下载 gallery-dl.exe，请检查网络或下载地址。"
}

# 2. yt-dlp.exe (official latest release)
$ytDlpPath = Join-Path $BinDir "yt-dlp.exe"
Write-Host "[2/3] 下载 yt-dlp.exe ..."
Invoke-WebRequest -Uri "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile $ytDlpPath -Headers $Headers -UseBasicParsing

# 3. ffmpeg.exe (gyan.dev essentials zip -> extract ffmpeg.exe)
$ffmpegPath = Join-Path $BinDir "ffmpeg.exe"
if (-not (Test-Path $ffmpegPath)) {
    Write-Host "[3/3] 下载并解压 ffmpeg.exe ..."
    $tmpZip = Join-Path $env:TEMP "omnidl-ffmpeg.zip"
    $tmpExtract = Join-Path $env:TEMP "omnidl-ffmpeg-extract"
    Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile $tmpZip -Headers $Headers -UseBasicParsing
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
