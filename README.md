# OmniDL v0.01

高性能、绿色便携的 Windows 多引擎桌面下载器（基于 Electron + React/Vite），原生直调 `gallery-dl`、`yt-dlp` 与内置 HTTP 下载器，解决传统打包客户端冷启动慢、插件 Cookie 丢失、网盘整目录下载卡 `0.0 KB/s` 等痛点。

## 核心特性

- **原生多引擎智能路由**：自动识别 Gofile、Bunkr、Cyberdrop、Pixeldrain、Pixiv、Twitter/X、Instagram 等链接走 `gallery-dl`（整文件夹拉取，完整保留会话 `accountToken` 与 Cookie），YouTube / Bilibili / M3U8 等音视频走 `yt-dlp`，直链走内置 HTTP；也支持在输入栏手动切换引擎或自定义域名路由规则。
- **绿色便携 & 内置引擎目录**：所有配置（`data/config.json`）、任务记录（`data/tasks.json`）、Cookies（`data/cookies.txt`）、下载目录（`downloads/`）与外部引擎（`bin/`）均可随程序目录整体拷贝，换电脑直接运行。
- **高效交互体验**：全局开始/暂停开关、任务卡片悬停快捷栏、右键 7 色彩色标签/锁定/固定/分组、任务信息与实时日志弹窗、剪贴板监听、下载后自动 ZIP/CBZ 压缩打包、深色模式/自定义主题色、老板键、托盘常驻与本地 HTTP API。

## 快速打包 Windows 便携版（自带全部引擎）

### 方式一：GitHub Actions 云端自动构建（推荐，无需本地配环境）

1. 将本项目推送到你的 GitHub 仓库。
2. 打开仓库的 **Actions** 页面，运行 **Build OmniDL Windows Portable** 工作流。
3. 构建完成后直接下载产物 `OmniDL-v0.01-win-x64-portable.zip`，里面已经自动打包好了 `OmniDL.exe` 以及最新的 `bin/gallery-dl.exe`、`bin/yt-dlp.exe`、`bin/ffmpeg.exe`，解压即用。

### 方式二：Windows 本地一键构建

确保本机已安装 Node.js 18+，然后双击运行：

```bat
scripts\build-portable.bat
```

脚本会自动执行：安装依赖 -> 下载最新官方 `gallery-dl.exe` / `yt-dlp.exe` / `ffmpeg.exe` 到 `bin/` -> 编译并打包输出到 `release\win-unpacked\`。

## 常用快捷键

- `F5`：打开/关闭首选项
- `Ctrl + S`：立即保存任务列表
- `Ctrl + F`：搜索过滤任务
- `Ctrl + H`：最小化到系统托盘
- `Ctrl + T`：切换窗口置顶
- `Alt + T`：切换隐藏缩略图
- `Ctrl + R`：随机选择一个任务
- `Ctrl + Shift + H`：老板键（需在「首选项 -> 高级」开启）
