$ErrorActionPreference = "Stop"
$RootDir = Split-Path $PSScriptRoot -Parent
$BinDir = Join-Path $RootDir "bin"
$PyDir = Join-Path $BinDir "python"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

$Headers = @{ "User-Agent" = "OmniDL-Builder/0.17" }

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

# 2. Install unpacked gallery-dl, yt-dlp & libtorrent (qBittorrent-grade BT engine) into embedded Python
Write-Host "[3/6] 安装最新版解压态 gallery-dl、yt-dlp 与 libtorrent ..."
& $PyExe -m pip install --no-cache-dir --no-warn-script-location -U gallery-dl yt-dlp
try {
    & $PyExe -m pip install --no-cache-dir --no-warn-script-location -U libtorrent
} catch {
    Write-Warning "libtorrent 安装失败，BT 将自动回退使用 aria2c: $_"
}

# Create dedicated omnidl-bt.exe copy of python.exe so Clash TUN can route BT DIRECT without affecting gallery-dl/yt-dlp!
Copy-Item $PyExe -Destination (Join-Path $PyDir "omnidl-bt.exe") -Force

# Copy resident warm worker & BT engine scripts into bin/
Copy-Item (Join-Path $PSScriptRoot "omnidl_worker.py") -Destination (Join-Path $BinDir "omnidl_worker.py") -Force
Copy-Item (Join-Path $PSScriptRoot "omnidl_bt.py") -Destination (Join-Path $BinDir "omnidl_bt.py") -Force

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

# 5. Portable aMule 3.2.0 (headless amuled.exe + amulecmd.exe for zero-censorship ED2K/Kad)
$amuleDir = Join-Path $BinDir "amule"
$amuledPath = Join-Path $amuleDir "amuled.exe"
if (-not (Test-Path $amuledPath)) {
    Write-Host "[6/6] 下载并解压便携版 aMule (ED2K/Kad 引擎) ..."
    try {
        $amuleUrl = "https://github.com/amule-project/amule/releases/download/3.2.0/aMule-3.2.0-Windows-x64.zip"
        try {
            $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/amule-project/amule/releases/latest" -Headers $Headers -TimeoutSec 15
            $asset = $rel.assets | Where-Object { $_.name -match "Windows-x64\.zip$" } | Select-Object -First 1
            if ($asset -and $asset.browser_download_url) { $amuleUrl = $asset.browser_download_url }
        } catch {}

        $amuleZip = Join-Path $env:TEMP "omnidl-amule.zip"
        $amuleExtract = Join-Path $env:TEMP "omnidl-amule-extract"
        Invoke-WebRequest -Uri $amuleUrl -OutFile $amuleZip -Headers $Headers -UseBasicParsing
        if (Test-Path $amuleExtract) { Remove-Item -Recurse -Force $amuleExtract }
        Expand-Archive -Path $amuleZip -DestinationPath $amuleExtract -Force
        $foundDaemon = Get-ChildItem -Path $amuleExtract -Filter "amuled.exe" -Recurse | Select-Object -First 1
        if ($foundDaemon) {
            New-Item -ItemType Directory -Force -Path $amuleDir | Out-Null
            Copy-Item (Join-Path $foundDaemon.DirectoryName "*") -Destination $amuleDir -Recurse -Force
        }
        Remove-Item -Force $amuleZip -ErrorAction SilentlyContinue
        Remove-Item -Recurse -Force $amuleExtract -ErrorAction SilentlyContinue
    } catch {
        Write-Warning "aMule 自动下载失败（可稍后手动放入 bin/amule/）: $_"
    }
} else {
    Write-Host "[6/6] aMule 引擎已存在，跳过下载。"
}

Write-Host "==> 便携免解压引擎已全部就绪：" -ForegroundColor Cyan
& $PyExe -c "import gallery_dl, yt_dlp; print('gallery-dl:', gallery_dl.__version__, '| yt-dlp:', yt_dlp.version.__version__)"
