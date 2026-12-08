import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerSaveBlocker,
  session,
  shell,
  Tray
} from 'electron';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import { DownloadManager } from './downloader';
import { EngineManager } from './engines';
import { WarmWorkerPool } from './workerPool';
import { StoreManager } from './store';
import crypto from 'crypto';
import { AppConfig, PreviewMediaFile, SystemMetrics } from './types';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let store: StoreManager;
let engines: EngineManager;
let workerPool: WarmWorkerPool;
let downloader: DownloadManager;
let clipboardTimer: NodeJS.Timeout | null = null;
let metricsTimer: NodeJS.Timeout | null = null;
let lastClipboardText = '';
let sleepBlockerId: number | null = null;
let apiServer: http.Server | null = null;
let mediaServer: http.Server | null = null;
let mediaServerPort = 0;
const mediaToken = crypto.randomBytes(16).toString('hex');
const activeMediaStreams = new Set<{ file: string; stream: fs.ReadStream }>();
let isQuitting = false;
let isSafeQuitting = false;

async function requestSafeQuit(): Promise<void> {
  if (isSafeQuitting) return;
  if (downloader && downloader.hasActiveDownloads()) {
    const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const dialogOpts = {
      type: 'warning' as const,
      title: '退出 OmniDL',
      message: '下载进行中，是否退出？',
      detail: '确认后将先安全暂停所有正在进行的下载任务并等待进程完全停止，再退出软件。',
      buttons: ['取消', '暂停并退出'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    };
    const res = parentWin
      ? await dialog.showMessageBox(parentWin, dialogOpts)
      : await dialog.showMessageBox(dialogOpts);
    if (res.response !== 1) return;
  }

  isSafeQuitting = true;
  try {
    releaseMediaStreamsForDirs();
    if (downloader) {
      await downloader.pauseAllAndWait(5000);
    }
  } finally {
    isQuitting = true;
    app.quit();
  }
}

function releaseMediaStreamsForDirs(dirs?: string[]): void {
  const normalizedDirs = (dirs || []).map((d) => path.resolve(d));
  for (const entry of Array.from(activeMediaStreams)) {
    const match =
      normalizedDirs.length === 0 ||
      normalizedDirs.some(
        (base) => entry.file === base || entry.file.startsWith(base + path.sep)
      );
    if (match) {
      try {
        entry.stream.destroy();
      } catch {
        // ignore
      }
      activeMediaStreams.delete(entry);
    }
  }
}

const PREVIEW_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif']);
const PREVIEW_VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.ts', '.flv']);

function getMediaMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.avif': 'image/avif',
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.ts': 'video/mp2t',
    '.flv': 'video/x-flv'
  };
  return map[ext] || 'application/octet-stream';
}

function startLocalMediaServer(): void {
  if (mediaServer) return;
  mediaServer = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname !== '/media' || reqUrl.searchParams.get('token') !== mediaToken) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const filePath = reqUrl.searchParams.get('file') || '';
      const resolvedFile = path.resolve(filePath);
      const tasks = downloader ? downloader.getTasks() : [];
      const allowed = tasks.some((t) => {
        if (!t.outputDir) return false;
        const base = path.resolve(t.outputDir);
        return resolvedFile === base || resolvedFile.startsWith(base + path.sep);
      });
      if (!allowed || !fs.existsSync(resolvedFile) || !fs.statSync(resolvedFile).isFile()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const stat = fs.statSync(resolvedFile);
      const total = stat.size;
      const mime = getMediaMime(resolvedFile);
      const range = req.headers.range;

      if (range) {
        const m = range.match(/bytes=(\d*)-(\d*)/);
        const start = m && m[1] ? parseInt(m[1], 10) : 0;
        const end = m && m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        if (start >= total || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Type': mime,
          Connection: 'close'
        });
        const stream = fs.createReadStream(resolvedFile, { start, end });
        const tracked = { file: resolvedFile, stream };
        activeMediaStreams.add(tracked);
        const cleanup = () => {
          activeMediaStreams.delete(tracked);
          if (!stream.destroyed) stream.destroy();
        };
        req.on('close', cleanup);
        req.on('aborted', cleanup);
        res.on('close', cleanup);
        stream.on('close', () => activeMediaStreams.delete(tracked));
        stream.on('error', cleanup);
        stream.pipe(res);
      } else {
        res.writeHead(200, {
          'Accept-Ranges': 'bytes',
          'Content-Length': total,
          'Content-Type': mime,
          Connection: 'close'
        });
        const stream = fs.createReadStream(resolvedFile);
        const tracked = { file: resolvedFile, stream };
        activeMediaStreams.add(tracked);
        const cleanup = () => {
          activeMediaStreams.delete(tracked);
          if (!stream.destroyed) stream.destroy();
        };
        req.on('close', cleanup);
        req.on('aborted', cleanup);
        res.on('close', cleanup);
        stream.on('close', () => activeMediaStreams.delete(tracked));
        stream.on('error', cleanup);
        stream.pipe(res);
      }
    } catch {
      res.writeHead(500);
      res.end('Internal error');
    }
  });
  mediaServer.listen(0, '127.0.0.1', () => {
    const addr = mediaServer?.address();
    if (addr && typeof addr === 'object') {
      mediaServerPort = addr.port;
    }
  });
}

function collectPreviewMedia(dir: string): PreviewMediaFile[] {
  if (!dir || !fs.existsSync(dir)) return [];
  const results: PreviewMediaFile[] = [];
  const walk = (cur: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        if (
          entry.name.endsWith('.part') ||
          entry.name.endsWith('.ytdl') ||
          entry.name.startsWith('.omnidl-archive')
        ) {
          continue;
        }
        const ext = path.extname(entry.name).toLowerCase();
        const kind = PREVIEW_VIDEO_EXTS.has(ext)
          ? 'video'
          : PREVIEW_IMAGE_EXTS.has(ext)
          ? 'image'
          : null;
        if (!kind) continue;
        try {
          const st = fs.statSync(full);
          if (st.size <= 0) continue;
          const streamUrl = `http://127.0.0.1:${mediaServerPort}/media?token=${mediaToken}&file=${encodeURIComponent(
            full
          )}`;
          results.push({
            name: path.relative(dir, full),
            path: full,
            kind,
            streamUrl,
            size: st.size
          });
        } catch {
          // ignore
        }
      }
    }
  };
  walk(dir);
  results.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return results;
}

function createTrayIcon() {
  const candidates = [
    path.join(app.getAppPath(), 'assets', 'icon.ico'),
    path.join(app.getAppPath(), 'assets', 'icon.png'),
    path.join(__dirname, '..', 'assets', 'icon.ico'),
    path.join(__dirname, '..', 'assets', 'icon.png')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) return img.resize({ width: 16, height: 16 });
    }
  }
  return nativeImage.createEmpty();
}

function setupTray(): void {
  if (tray) return;
  tray = new Tray(createTrayIcon());
  tray.setToolTip('OmniDL');
  const menu = Menu.buildFromTemplate([
    {
      label: '显示主窗口',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      }
    },
    {
      label: '全部开始',
      click: () => downloader.setGlobalRunning(true)
    },
    {
      label: '全部暂停',
      click: () => downloader.setGlobalRunning(false)
    },
    { type: 'separator' },
    {
      label: '退出 OmniDL',
      click: () => {
        requestSafeQuit();
      }
    }
  ]);
  tray.setContextMenu(menu);
  const restoreWin = () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  };
  tray.on('click', restoreWin);
  tray.on('double-click', restoreWin);
}

function applyWindowConfig(config: AppConfig): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setAlwaysOnTop(!!config.appearance.alwaysOnTop);
  const opacity = Math.min(1, Math.max(0.5, (config.appearance.opacity || 100) / 100));
  mainWindow.setOpacity(opacity);

  // Boss key global shortcut
  globalShortcut.unregisterAll();
  if (config.advanced.bossKeyEnabled && config.advanced.bossKeyShortcut) {
    try {
      globalShortcut.register(config.advanced.bossKeyShortcut, () => {
        if (!mainWindow) return;
        if (mainWindow.isVisible()) mainWindow.hide();
        else {
          mainWindow.show();
          mainWindow.focus();
        }
      });
    } catch {
      // ignore invalid shortcut
    }
  }

  // Launch at startup
  if (app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: !!config.advanced.launchAtStartup });
  }

  // Local HTTP API server for browser extension / script push
  syncHttpApiServer(config);
}

function syncHttpApiServer(config: AppConfig): void {
  if (apiServer) {
    apiServer.close();
    apiServer = null;
  }
  if (!config.advanced.httpApiEnabled) return;

  const port = config.advanced.httpApiPort || 6975;
  apiServer = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'POST' && req.url === '/api/add') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          const url = String(parsed.url || '');
          const { added } = downloader.addUrls(url, parsed.group || '');
          if (added.length > 0) {
            mainWindow?.webContents.send('ui:toast', `+ ${added[0].title}`);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, count: added.length }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid JSON' }));
        }
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ name: 'OmniDL', version: app.getVersion(), active: downloader.getActiveCount() }));
  });

  apiServer.on('error', () => {
    apiServer = null;
  });
  apiServer.listen(port, '127.0.0.1');
}

function startClipboardMonitor(): void {
  lastClipboardText = clipboard.readText().trim();
  clipboardTimer = setInterval(() => {
    const config = store.getConfig();
    if (!config.advanced.monitorClipboard) return;
    const text = clipboard.readText().trim();
    if (!text || text === lastClipboardText) return;
    lastClipboardText = text;

    if (/^https?:\/\/\S+/i.test(text)) {
      const { added, duplicates } = downloader.addUrls(text);
      if (added.length > 0) {
        mainWindow?.webContents.send('ui:toast', `+ ${added[0].title}`);
      } else if (duplicates.length > 0) {
        mainWindow?.webContents.send('ui:toast', `已存在重复任务: ${duplicates[0].title}`);
      }
    }
  }, 900);
}

function startMetricsLoop(): void {
  metricsTimer = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const mem = process.memoryUsage();
    const activeCount = downloader.getActiveCount();

    // Prevent sleep while downloading
    const prevent = store.getConfig().advanced.preventSleep;
    if (prevent && activeCount > 0 && sleepBlockerId === null) {
      sleepBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    } else if ((!prevent || activeCount === 0) && sleepBlockerId !== null) {
      powerSaveBlocker.stop(sleepBlockerId);
      sleepBlockerId = null;
    }

    const metrics: SystemMetrics = {
      rssMB: Math.round(mem.rss / 1024 / 1024),
      heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
      activeDownloads: activeCount,
      totalSpeedBytesPerSec: downloader.getTotalSpeed(),
      globalRunning: downloader.isGlobalRunning(),
      clipboardMonitoring: store.getConfig().advanced.monitorClipboard
    };
    mainWindow.webContents.send('system:metrics', metrics);
  }, 1000);
}

function createWindow(): void {
  const config = store.getConfig();
  const bounds = config.windowBounds || { width: 960, height: 740 };

  mainWindow = new BrowserWindow({
    width: bounds.width || 960,
    height: bounds.height || 740,
    x: bounds.x,
    y: bounds.y,
    minWidth: 740,
    minHeight: 540,
    frame: false,
    title: 'OmniDL',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    backgroundColor: config.appearance.darkMode ? '#14171a' : '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  applyWindowConfig(config);

  // Native right-click menu (Cut/Copy/Paste/Select All) for URL input and text fields
  mainWindow.webContents.on('context-menu', (_, params) => {
    if (params.isEditable) {
      const editMenu = Menu.buildFromTemplate([
        { role: 'cut', label: '剪切', enabled: params.editFlags.canCut },
        { role: 'copy', label: '复制', enabled: params.editFlags.canCopy },
        { role: 'paste', label: '粘贴', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', label: '全选', enabled: params.editFlags.canSelectAll }
      ]);
      editMenu.popup();
    }
  });

  mainWindow.on('minimize', () => {
    if (store.getConfig().advanced.minimizeToTray) {
      mainWindow?.hide();
    }
  });

  mainWindow.on('close', (e) => {
    const cfg = store.getConfig();
    if (cfg.advanced.rememberWindowBounds && mainWindow) {
      store.updateConfig({ windowBounds: mainWindow.getBounds() });
    }
    if (!isQuitting && cfg.advanced.closeToTray) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });
}

function registerIpc(): void {
  ipcMain.handle('app:get-initial-state', () => {
    const config = store.getConfig();
    return {
      config,
      tasks: downloader.getTasks(),
      engines: [],
      globalRunning: downloader.isGlobalRunning(),
      paths: {
        baseDir: store.paths.baseDir,
        defaultDownloadsDir: store.paths.defaultDownloadsDir,
        binDir: store.paths.binDir,
        isPortable: store.paths.isPortable
      }
    };
  });

  ipcMain.handle('config:update', (_, partial: Partial<AppConfig>) => {
    const updated = store.updateConfig(partial);
    applyWindowConfig(updated);
    downloader.pumpQueue();
    return updated;
  });

  ipcMain.handle('dialog:select-folder', async (_, defaultPath?: string) => {
    const res = await dialog.showOpenDialog({
      defaultPath,
      properties: ['openDirectory', 'createDirectory']
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('dialog:select-file', async (_, filters) => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: filters || [{ name: 'All Files', extensions: ['*'] }]
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('tasks:add', (_, { rawInput, group, engine, startImmediately, customFolderName }) => {
    const { added, duplicates } = downloader.addUrls(rawInput, group, engine, {
      startImmediately,
      customFolderName
    });
    if (added.length > 0) {
      mainWindow?.webContents.send('ui:toast', `+ ${added[0].title}`);
    } else if (duplicates.length > 0) {
      mainWindow?.webContents.send('ui:toast', `已存在重复任务: ${duplicates[0].title}`);
    }
    return added;
  });

  ipcMain.handle('tasks:pause', (_, id: string) => downloader.pauseTask(id));
  ipcMain.handle('tasks:resume', (_, id: string) => downloader.resumeTask(id));
  ipcMain.handle('tasks:restart', (_, id: string) => downloader.restartTask(id));
  ipcMain.handle('tasks:retry-with-proxy', (_, { id, proxyOverride }) =>
    downloader.retryTaskWithProxy(id, proxyOverride)
  );
  ipcMain.handle(
    'tasks:confirm-torrent-selection',
    (_, { id, indices, startImmediately, customFolderName }) =>
      downloader.confirmTorrentSelection(id, indices, startImmediately, customFolderName)
  );
  ipcMain.handle('tasks:restart-unfinished', () => downloader.restartAllUnfinished());
  ipcMain.handle('tasks:remove', (_, { ids, deleteFiles }) =>
    downloader.removeTasks(
      ids,
      deleteFiles,
      (p) => shell.trashItem(p),
      async (dirs) => {
        releaseMediaStreamsForDirs(dirs);
        await new Promise((r) => setTimeout(r, 180));
      }
    )
  );
  ipcMain.handle('tasks:clear-completed', () => downloader.clearCompleted());
  ipcMain.handle('tasks:update-meta', (_, { id, patch }) => downloader.updateTaskMeta(id, patch));
  ipcMain.handle('tasks:save-now', () => store.saveTasks());

  ipcMain.handle('tasks:export', async (_, ids: string[]) => {
    const tasks = downloader.getTasks();
    const selected = ids.length > 0 ? tasks.filter((t) => ids.includes(t.id)) : tasks;
    const res = await dialog.showSaveDialog({
      defaultPath: 'omnidl-tasks.txt',
      filters: [{ name: 'Text URLs', extensions: ['txt'] }]
    });
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, selected.map((t) => t.url).join('\n'), 'utf8');
    return true;
  });

  ipcMain.handle('tasks:import', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Text URLs', extensions: ['txt'] }]
    });
    if (res.canceled || !res.filePaths[0]) return 0;
    const content = fs.readFileSync(res.filePaths[0], 'utf8');
    return downloader.addUrls(content).added.length;
  });

  ipcMain.handle('queue:set-global-running', (_, running: boolean) =>
    downloader.setGlobalRunning(running)
  );

  ipcMain.handle('shell:open-folder', async (_, dirPath: string) => {
    if (fs.existsSync(dirPath)) {
      await shell.openPath(dirPath);
    } else {
      await shell.openPath(store.getConfig().general.saveDir || store.paths.defaultDownloadsDir);
    }
  });

  ipcMain.handle('shell:open-external', (_, url: string) => shell.openExternal(url));
  ipcMain.handle('shell:open-file-external', async (_, filePath: string) => {
    if (filePath && fs.existsSync(filePath)) {
      await shell.openPath(filePath);
      return true;
    }
    return false;
  });

  ipcMain.handle('preview:get-files', (_, taskId: string) => {
    const task = downloader.getTasks().find((t) => t.id === taskId);
    if (!task) return { title: '', dir: '', files: [] as PreviewMediaFile[] };
    return {
      title: task.albumName || task.title,
      dir: task.outputDir,
      files: collectPreviewMedia(task.outputDir)
    };
  });
  ipcMain.handle('preview:release', () => {
    releaseMediaStreamsForDirs();
  });

  ipcMain.handle('shell:preview-task', async (_, taskId: string) => {
    const task = downloader.getTasks().find((t) => t.id === taskId);
    if (!task) return false;
    if (task.archivePath && fs.existsSync(task.archivePath)) {
      await shell.openPath(task.archivePath);
      return true;
    }
    if (task.thumbnailPath && fs.existsSync(task.thumbnailPath)) {
      await shell.openPath(task.thumbnailPath);
      return true;
    }
    if (task.fileNames.length > 0) {
      const first = path.join(task.outputDir, task.fileNames[0]);
      if (fs.existsSync(first)) {
        await shell.openPath(first);
        return true;
      }
    }
    if (fs.existsSync(task.outputDir)) {
      await shell.openPath(task.outputDir);
      return true;
    }
    return false;
  });

  ipcMain.handle('clipboard:write', (_, text: string) => clipboard.writeText(text));
  ipcMain.handle('clipboard:read', () => clipboard.readText());

  ipcMain.handle('engines:refresh', () => engines.getAllStatuses(store.getConfig()));

  ipcMain.handle('network:check-ip', () => {
    return new Promise<string>((resolve) => {
      const req = https.get('https://api.ipify.org?format=json', { timeout: 6000 }, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data).ip || '未知');
          } catch {
            resolve('检测失败');
          }
        });
      });
      req.on('error', () => resolve('检测失败'));
      req.on('timeout', () => {
        req.destroy();
        resolve('请求超时');
      });
    });
  });

  ipcMain.handle('cookies:get', () => store.getCookiesContent());
  ipcMain.handle('cookies:save', (_, content: string) => store.saveCookiesContent(content));
  ipcMain.handle('cookies:clear', () => store.clearCookies());
  ipcMain.handle('cookies:import-file', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Cookies (Netscape)', extensions: ['txt'] }]
    });
    if (res.canceled || !res.filePaths[0]) return false;
    store.saveCookiesContent(fs.readFileSync(res.filePaths[0], 'utf8'));
    return true;
  });
  ipcMain.handle('cookies:open-login', async (_, targetUrl: string) => {
    const safeUrl = /^https?:\/\//i.test(targetUrl || '')
      ? targetUrl.trim()
      : 'https://x.com/i/flow/login';

    return await new Promise<{ ok: boolean; count: number; message: string }>((resolve) => {
      const chromeFull = process.versions.chrome || '130.0.0.0';
      const chromeMajor = chromeFull.split('.')[0] || '130';
      const standardUa = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeFull} Safari/537.36`;

      const loginWin = new BrowserWindow({
        width: 1020,
        height: 760,
        title: 'OmniDL 内置登录 — 登录完成后关闭此窗口即可自动提取 Cookies',
        autoHideMenuBar: true,
        webPreferences: {
          partition: 'persist:omnidl-login',
          contextIsolation: true,
          nodeIntegration: false
        }
      });

      const loginSes = session.fromPartition('persist:omnidl-login');
      loginSes.webRequest.onBeforeSendHeaders((details, callback) => {
        const headers = { ...details.requestHeaders };
        headers['User-Agent'] = standardUa;
        headers['sec-ch-ua'] = `"Google Chrome";v="${chromeMajor}", "Chromium";v="${chromeMajor}", "Not_A Brand";v="24"`;
        headers['sec-ch-ua-mobile'] = '?0';
        headers['sec-ch-ua-platform'] = '"Windows"';
        callback({ requestHeaders: headers });
      });
      loginWin.webContents.setUserAgent(standardUa);
      loginWin.loadURL(safeUrl).catch(() => {});

      loginWin.on('closed', async () => {
        try {
          const ses = session.fromPartition('persist:omnidl-login');
          const allCookies = await ses.cookies.get({});
          if (!allCookies || allCookies.length === 0) {
            resolve({ ok: false, count: 0, message: '未读取到任何登录 Cookies' });
            return;
          }

          // Merge with existing cookies.txt preserving prior domains
          const existing = store.getCookiesContent();
          const lineMap = new Map<string, string>();
          for (const rawLine of existing.split(/\r?\n/)) {
            const trimmed = rawLine.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const parts = trimmed.split('\t');
            if (parts.length >= 7) {
              lineMap.set(`${parts[0]}|${parts[2]}|${parts[5]}`, trimmed);
            }
          }

          for (const c of allCookies) {
            const domain = c.domain || '';
            if (!domain) continue;
            const includeSub = domain.startsWith('.') ? 'TRUE' : 'FALSE';
            const cookiePath = c.path || '/';
            const secure = c.secure ? 'TRUE' : 'FALSE';
            const exp = c.expirationDate ? Math.floor(c.expirationDate) : 1893456000;
            const line = [domain, includeSub, cookiePath, secure, String(exp), c.name, c.value].join('\t');
            lineMap.set(`${domain}|${cookiePath}|${c.name}`, line);
          }

          const output = ['# Netscape HTTP Cookie File', '# Exported by OmniDL Built-in Login', ...lineMap.values()].join('\n') + '\n';
          store.saveCookiesContent(output);
          resolve({
            ok: true,
            count: allCookies.length,
            message: `已自动提取并保存 ${allCookies.length} 条 Cookies`
          });
        } catch (err: any) {
          resolve({ ok: false, count: 0, message: `提取失败: ${err?.message || err}` });
        }
      });
    });
  });

  ipcMain.handle('cookies:save-x-token', (_, { authToken, ct0 }: { authToken: string; ct0?: string }) => {
    const cleanAuth = String(authToken || '').trim();
    const cleanCt0 = String(ct0 || '').trim();
    if (!cleanAuth) {
      return { ok: false, message: '请先填写 auth_token' };
    }
    const existing = store.getCookiesContent();
    const lineMap = new Map<string, string>();
    for (const rawLine of existing.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const parts = trimmed.split('\t');
      if (parts.length >= 7) {
        lineMap.set(`${parts[0]}|${parts[2]}|${parts[5]}`, trimmed);
      }
    }
    for (const domain of ['.x.com', '.twitter.com']) {
      lineMap.set(
        `${domain}|/|auth_token`,
        [domain, 'TRUE', '/', 'TRUE', '1893456000', 'auth_token', cleanAuth].join('\t')
      );
      if (cleanCt0) {
        lineMap.set(
          `${domain}|/|ct0`,
          [domain, 'TRUE', '/', 'TRUE', '1893456000', 'ct0', cleanCt0].join('\t')
        );
      }
    }
    const output =
      ['# Netscape HTTP Cookie File', '# Saved by OmniDL Quick X Token', ...lineMap.values()].join('\n') +
      '\n';
    store.saveCookiesContent(output);
    return { ok: true, message: '已成功写入 X / Twitter 登录态 Cookies' };
  });

  ipcMain.handle('cookies:export-file', async () => {
    const res = await dialog.showSaveDialog({
      defaultPath: 'cookies.txt',
      filters: [{ name: 'Cookies (Netscape)', extensions: ['txt'] }]
    });
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, store.getCookiesContent(), 'utf8');
    return true;
  });

  ipcMain.handle('window:minimize-tray', () => mainWindow?.hide());
  ipcMain.handle('window:close', () => mainWindow?.close());
  ipcMain.handle('app:quit-safe', () => requestSafeQuit());
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
}

// Enforce global single instance regardless of which directory OmniDL is launched from
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  store = new StoreManager();
  engines = new EngineManager(store.paths);
  workerPool = new WarmWorkerPool(store.paths);
  setTimeout(() => workerPool.warmup(), 800);
  downloader = new DownloadManager(store, engines, workerPool);

  downloader.on('tasks-updated', (tasks) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('tasks:updated', tasks);
    }
  });

  downloader.on('torrent-selection-required', (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.webContents.send('torrent:select-files', payload);
    }
  });

  downloader.on('task-completed', (task) => {
    if (store.getConfig().advanced.notifyTaskDone && Notification.isSupported()) {
      new Notification({ title: 'OmniDL 下载完成', body: task.title }).show();
    }
  });

  downloader.on('all-tasks-completed', () => {
    const cfg = store.getConfig();
    if (cfg.advanced.notifyAllDone && Notification.isSupported()) {
      new Notification({ title: 'OmniDL',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'), body: '所有下载任务已完成' }).show();
    }
    if (cfg.advanced.afterAllDone === 'quit') {
      isQuitting = true;
      app.quit();
    }
  });

  startLocalMediaServer();
  registerIpc();
  setupTray();
  createWindow();
  startClipboardMonitor();
  startMetricsLoop();

  if (store.getConfig().advanced.autoStartUnfinished) {
    downloader.restartAllUnfinished();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  if (clipboardTimer) clearInterval(clipboardTimer);
  if (metricsTimer) clearInterval(metricsTimer);
  if (apiServer) apiServer.close();
  releaseMediaStreamsForDirs();
  if (mediaServer) mediaServer.close();
  globalShortcut.unregisterAll();
  downloader?.shutdown();
  workerPool?.shutdownAll();
  tray?.destroy();
  tray = null;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
