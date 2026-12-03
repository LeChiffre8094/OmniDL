# OmniDL v0.13

高性能、绿色便携的 Windows 多引擎桌面下载器（基于 Electron + React/Vite），原生直调 `gallery-dl`、`yt-dlp` 与内置 HTTP 下载器，解决传统打包客户端冷启动慢、插件 Cookie 丢失、网盘整目录下载卡 `0.0 KB/s` 等痛点。

## 核心特性

- **原生多引擎智能路由**：采用不限后缀的域名族正则匹配，自动识别 Bunkr 全系、Filester、GoFile、Cyberdrop、CyberFile、Pixeldrain、BuzzHeavier、EroMe、Pixiv、Twitter/X、Instagram 等链接走 `gallery-dl`（含 Bunkr 秒级单页探测与 Filester 原生回退下载器），YouTube / Bilibili / M3U8 等音视频走 `yt-dlp`，直链走内置 HTTP。
- **干净绿色便携目录**：根目录仅保留 `app/`、`bin/`、`data/`、`downloads/` 和 `OmniDL.exe` 轻量启动器，跨目录全局单实例锁定，配置、任务与外部引擎随目录整体拷贝即用。
- **高效交互体验**：顶部常驻搜索栏、地址栏原生右键与一键剪贴板粘贴、全局开始/暂停开关、任务卡片网盘/合集名/识别码标签与单文件实时进度条、右键 7 色彩色标签/锁定/固定/分组、任务信息与实时日志弹窗、剪贴板监听、下载后自动 ZIP/CBZ 压缩打包、深色模式、老板键、托盘常驻与本地 HTTP API。

## 快速打包 Windows 便携版（自带全部引擎）

### 方式一：GitHub Actions 云端手动构建（推荐）

1. 将本项目推送到你的 GitHub 仓库。
2. 打开仓库的 **Actions** 页面，选中 **Build OmniDL Windows Portable**，手动点击 **Run workflow**。
3. 构建完成后下载产物 `OmniDL-v0.13-win-x64-portable.zip`，解压后直接双击根目录 `OmniDL.exe` 即可使用。

### 方式二：Windows 本地一键构建

确保本机已安装 Node.js 18+，然后双击运行 `scripts\build-portable.bat`。
