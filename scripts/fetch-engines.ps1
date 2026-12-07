$ErrorActionPreference = "Stop"
$RootDir = Split-Path $PSScriptRoot -Parent
$BinDir = Join-Path $RootDir "bin"
$PyDir = Join-Path $BinDir "python"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

$Headers = @{ "User-Agent" = "OmniDL-Builder/0.16" }

Write-Host "==> 正在构建 OmniDL 免解压便携 Python 引擎环境到 $BinDir ..." -ForegroundColor Green

# 1. Embedded Python 3.12 (unpacked -> zero PyInstaller temp extraction!)
$PyExe = Join-Path $PyDir "python.exe"
if (-not (Test-Path $PyExe)) {
    Write-Host "[1/4] 下载 Windows 嵌入式 Python 3.12.7 ..."
    $pyZip = Join-Path $env:TEMP "omnidl-python-embed.zip"
    Invoke-WebRequest -Uri "https://www.python.org/ftp/python/3.12.7/python-3.12.7-embed-amd64.zip" -OutFile $pyZip -Headers $Headers -UseBasicParsing
    New-Item -ItemType Directory -Force -Path $PyDir | Out-Null
    Expand-Archive -Path $pyZip -DestinationPath $PyDir -Force
    Remove-Item -Force $pyZip -ErrorAction SilentlyContinue

    # Enable site-packages in python312._pth
    $pthFile = Get-ChildItem -Path $PyDir -Filter "python*._pth" | Select-Object -First 1
    if ($pthFile) {
        $pthContent = Get-Content $pthFile.FullName -Raw
        $pthContent = $pthContent -replace "#import site", "import site"
        Set-Content -Path $pthFile.FullName -Value $pthContent -Encoding ASCII
    }

    Write-Host "[2/4] 初始化 pip ..."
    $getPip = Join-Path $env:TEMP "omnidl-get-pip.py"
    Invoke-WebRequest -Uri "https://bootstrap.pypa.io/get-pip.py" -OutFile $getPip -Headers $Headers -UseBasicParsing
    & $PyExe $getPip --no-warn-script-location
    Remove-Item -Force $getPip -ErrorAction SilentlyContinue
} else {
    Write-Host "[1/4] 嵌入式 Python 已存在，跳过下载。"
}

# 2. Install unpacked gallery-dl & yt-dlp directly into embedded Python
Write-Host "[3/4] 安装最新版解压态 gallery-dl 与 yt-dlp ..."
& $PyExe -m pip install --no-cache-dir --no-warn-script-location -U gallery-dl yt-dlp

# Copy resident warm worker script into bin/
Copy-Item (Join-Path $PSScriptRoot "omnidl_worker.py") -Destination (Join-Path $BinDir "omnidl_worker.py") -Force

# 3. ffmpeg.exe (gyan.dev essentials zip -> extract ffmpeg.exe)
$ffmpegPath = Join-Path $BinDir "ffmpeg.exe"
if (-not (Test-Path $ffmpegPath)) {
    Write-Host "[4/4] 下载并解压 ffmpeg.exe ..."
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
    Write-Host "[4/4] ffmpeg.exe 已存在，跳过下载。"
}

# 4. aria2c.exe (official Windows 64-bit portable release for zero-censorship BT / magnet)
$aria2Path = Join-Path $BinDir "aria2c.exe"
if (-not (Test-Path $aria2Path)) {
    Write-Host "[5/5] 下载并解压 aria2c.exe (BT/磁力引擎) ..."
    $ariaZip = Join-Path $env:TEMP "omnidl-aria2.zip"
    $ariaExtract = Join-Path $env:TEMP "omnidl-aria2-extract"
    Invoke-WebRequest -Uri "https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0-win-64bit-build1.zip" -OutFile $ariaZip -Headers $Headers -UseBasicParsing
    if (Test-Path $ariaExtract) { Remove-Item -Recurse -Force $ariaExtract }
    Expand-Archive -Path $ariaZip -DestinationPath $ariaExtract -Force
    $foundAria = Get-ChildItem -Path $ariaExtract -Filter "aria2c.exe" -Recurse | Select-Object -First 1
    if ($foundAria) {
        Copy-Item $foundAria.FullName -Destination $aria2Path -Force
    }
    Remove-Item -Force $ariaZip -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $ariaExtract -ErrorAction SilentlyContinue
} else {
    Write-Host "[5/5] aria2c.exe 已存在，跳过下载。"
}

Write-Host "==> 便携免解压引擎已全部就绪：" -ForegroundColor Cyan
& $PyExe -c "import gallery_dl, yt_dlp; print('gallery-dl:', gallery_dl.__version__, '| yt-dlp:', yt_dlp.version.__version__)"
