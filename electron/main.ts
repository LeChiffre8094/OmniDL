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
  shell,
  Tray
} from 'electron';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import { DownloadManager } from './downloader';
import { EngineManager } from './engines';
import { StoreManager } from './store';
import { AppConfig, SystemMetrics } from './types';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let store: StoreManager;
let engines: EngineManager;
let downloader: DownloadManager;
let clipboardTimer: NodeJS.Timeout | null = null;
let metricsTimer: NodeJS.Timeout | null = null;
let lastClipboardText = '';
let sleepBlockerId: number | null = null;
let apiServer: http.Server | null = null;
let isQuitting = false;

function createTrayIcon() {
  const svgPath = path.join(__dirname, '..', 'assets', 'icon.png');
  if (fs.existsSync(svgPath)) {
    const img = nativeImage.createFromPath(svgPath);
    if (!img.isEmpty()) return img.resize({ width: 16, height: 16 });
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
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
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
          const added = downloader.addUrls(url, parsed.group || '');
          if (added.length > 0) {
            mainWindow?.webContents.send('ui:toast', `+ ${added[0].url}`);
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
      const added = downloader.addUrls(text);
      if (added.length > 0) {
        mainWindow?.webContents.send('ui:toast', `+ ${added[0].url}`);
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

  mainWindow.on('minimize', (e: Electron.Event) => {
    if (store.getConfig().advanced.minimizeToTray) {
      e.preventDefault();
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
  ipcMain.handle('app:get-initial-state', async () => {
    const config = store.getConfig();
    const engineStatuses = await engines.getAllStatuses(config);
    return {
      config,
      tasks: downloader.getTasks(),
      engines: engineStatuses,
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

  ipcMain.handle('tasks:add', (_, { rawInput, group, engine }) => {
    const added = downloader.addUrls(rawInput, group, engine);
    if (added.length > 0) {
      mainWindow?.webContents.send('ui:toast', `+ ${added[0].url}`);
    }
    return added;
  });

  ipcMain.handle('tasks:pause', (_, id: string) => downloader.pauseTask(id));
  ipcMain.handle('tasks:resume', (_, id: string) => downloader.resumeTask(id));
  ipcMain.handle('tasks:restart', (_, id: string) => downloader.restartTask(id));
  ipcMain.handle('tasks:restart-unfinished', () => downloader.restartAllUnfinished());
  ipcMain.handle('tasks:remove', (_, { ids, deleteFiles }) =>
    downloader.removeTasks(ids, deleteFiles, (p) => shell.trashItem(p))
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
    return downloader.addUrls(content).length;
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
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
}

app.whenReady().then(() => {
  store = new StoreManager();
  engines = new EngineManager(store.paths);
  downloader = new DownloadManager(store, engines);

  downloader.on('tasks-updated', (tasks) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('tasks:updated', tasks);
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
  globalShortcut.unregisterAll();
  downloader?.shutdown();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
