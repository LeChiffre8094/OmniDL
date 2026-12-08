import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import { AppConfig, CustomRouteRule, TaskItem } from './types';

export interface AppPaths {
  baseDir: string;
  dataDir: string;
  binDir: string;
  defaultDownloadsDir: string;
  configPath: string;
  tasksPath: string;
  cookiesPath: string;
  logsDir: string;
  isPortable: boolean;
}

export function resolveAppPaths(): AppPaths {
  const isPackaged = app.isPackaged;
  const rawExeDir = isPackaged
    ? path.dirname(process.env.PORTABLE_EXECUTABLE_FILE || app.getPath('exe'))
    : process.cwd();
  const exeDir =
    isPackaged && path.basename(rawExeDir).toLowerCase() === 'app'
      ? path.dirname(rawExeDir)
      : rawExeDir;

  // Prefer portable layout right next to OmniDL.exe when writable
  let baseDir = exeDir;
  let isPortable = true;

  try {
    const testDir = path.join(exeDir, 'data');
    fs.mkdirSync(testDir, { recursive: true });
    const probe = path.join(testDir, '.write_probe');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
  } catch {
    baseDir = app.getPath('userData');
    isPortable = false;
  }

  const dataDir = path.join(baseDir, 'data');
  const binDir = path.join(exeDir, 'bin');
  const defaultDownloadsDir = path.join(baseDir, 'downloads');
  const logsDir = path.join(dataDir, 'logs');

  for (const dir of [dataDir, defaultDownloadsDir, logsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  return {
    baseDir,
    dataDir,
    binDir,
    defaultDownloadsDir,
    configPath: path.join(dataDir, 'config.json'),
    tasksPath: path.join(dataDir, 'tasks.json'),
    cookiesPath: path.join(dataDir, 'cookies.txt'),
    logsDir,
    isPortable
  };
}

export function createDefaultConfig(defaultDownloadsDir: string): AppConfig {
  return {
    general: {
      language: 'zh-CN',
      saveDir: defaultDownloadsDir,
      separateByEngine: true,
      folderNameTemplate: '{title}',
      playlistSingleFolder: true,
      countPlaylistFiles: true
    },
    network: {
      maxConcurrentTasks: 4,
      maxThreadsPerTask: 4,
      proxyMode: 'system',
      proxyEnabled: false,
      proxyProtocol: 'http',
      proxyHost: '127.0.0.1',
      proxyPort: 7897,
      proxyUser: '',
      proxyPass: '',
      speedLimitEnabled: false,
      speedLimitKBps: 0,
      uploadSpeedLimitEnabled: false,
      uploadSpeedLimitKBps: 1024,
      p2pCacheMB: 512,
      cookiesFromFirefox: false
    },
    appearance: {
      themePreset: 'ocean',
      customAccentEnabled: false,
      customAccentColor: '#0284c7',
      darkMode: false,
      followSystemTheme: true,
      uiScale: 100,
      opacity: 100,
      alwaysOnTop: false,
      hideThumbnails: false,
      thumbnailSize: 2,
      backgroundImage: '',
      fontFamily: ''
    },
    compression: {
      defaultFormat: 'none',
      defaultDeleteAfter: false,
      rules: [
        { id: 'rule-gallerydl', target: 'gallery-dl', format: 'none', deleteAfter: false },
        { id: 'rule-gofile', target: 'gofile.io', format: 'none', deleteAfter: false },
        { id: 'rule-bunkr', target: 'bunkr', format: 'none', deleteAfter: false },
        { id: 'rule-ytdlp', target: 'yt-dlp', format: 'none', deleteAfter: false }
      ]
    },
    engines: {
      galleryDlPath: '',
      ytDlpPath: '',
      ffmpegPath: '',
      aria2cPath: '',
      amulePath: '',
      customRoutes: [
        {
          id: 'route-bunkr',
          name: 'Bunkr 网盘整文件夹',
          domainPattern: 'bunkr.,bunkrr.,bunkr-albums.,balbums.',
          engine: 'gallery-dl',
          proxyPolicy: 'global',
          extraArgs: '-o extractor.bunkr.tlds=true -o domain=bunkr.cr',
          enabled: true
        },
        {
          id: 'route-filester',
          name: 'Filester 网盘',
          domainPattern: 'filester.',
          engine: 'gallery-dl',
          proxyPolicy: 'global',
          extraArgs: '',
          enabled: true
        },
        {
          id: 'route-gofile',
          name: 'GoFile 网盘整文件夹',
          domainPattern: 'gofile.io',
          engine: 'gallery-dl',
          proxyPolicy: 'global',
          extraArgs: '-o extractor.gofile.recursive=true',
          enabled: true
        },
        {
          id: 'route-pixeldrain',
          name: 'Pixeldrain 网盘',
          domainPattern: 'pixeldrain.,pixeldra.in',
          engine: 'gallery-dl',
          proxyPolicy: 'global',
          extraArgs: '',
          enabled: true
        },
        {
          id: 'route-cyberdrop',
          name: 'Cyberdrop 网盘',
          domainPattern: 'cyberdrop.',
          engine: 'gallery-dl',
          proxyPolicy: 'global',
          extraArgs: '',
          enabled: true
        },
        {
          id: 'route-cyberfile',
          name: 'CyberFile 网盘',
          domainPattern: 'cyberfile.',
          engine: 'gallery-dl',
          proxyPolicy: 'global',
          extraArgs: '',
          enabled: true
        },
        {
          id: 'route-goonbox',
          name: 'GoonBox / JPG5 图床',
          domainPattern: 'goonbox.,jpg5.,jpg6.,jpg7.,host.church,jpeg.pet,cuckcapital.cr',
          engine: 'gallery-dl',
          proxyPolicy: 'global',
          extraArgs: '',
          enabled: true
        },
        {
          id: 'route-saint',
          name: 'TurboVid / Saint 视频',
          domainPattern: 'turbo.cr,turbovid.cr,saint2.,saint.',
          engine: 'gallery-dl',
          proxyPolicy: 'global',
          extraArgs: '',
          enabled: true
        },
        {
          id: 'route-buzzheavier',
          name: 'BuzzHeavier / FileDitch',
          domainPattern: 'buzzheavier.,bzzhr.,fuckingfast.,fileditch,theditch.st',
          engine: 'gallery-dl',
          proxyPolicy: 'global',
          extraArgs: '',
          enabled: true
        },
        {
          id: 'route-youtube',
          name: 'YouTube 视频',
          domainPattern: 'youtube.com,youtu.be',
          engine: 'yt-dlp',
          proxyPolicy: 'global',
          extraArgs: '',
          enabled: true
        }
      ]
    },
    advanced: {
      minimizeToTray: false,
      closeToTray: true,
      showTrayMinimizeNotice: true,
      notifyTaskDone: false,
      notifyAllDone: true,
      monitorClipboard: false,
      deleteWithoutConfirm: false,
      deleteToTrash: true,
      soundOnClipboard: false,
      soundOnDone: false,
      autoStartUnfinished: false,
      autoSaveMinutes: 5,
      bossKeyEnabled: false,
      bossKeyShortcut: 'CommandOrControl+Shift+H',
      launchAtStartup: false,
      preventSleep: true,
      rememberWindowBounds: true,
      excludeExtensions: '',
      httpApiEnabled: false,
      httpApiPort: 6975,
      showMemoryUsage: true,
      afterAllDone: 'notify'
    },
    sites: {
      youtube: {
        format: 'mp4',
        resolution: '2160',
        filenameTemplate: '[%(uploader)s] %(title)s (%(id)s).%(ext)s',
        downloadSubtitles: false,
        subtitleLangs: 'zh-Hans,en',
        downloadThumbnail: false,
        addChapters: false,
        setModifiedToUploadDate: true,
        codecPriority: 'h264'
      },
      pixiv: {
        filenameTemplate: '{id}_p{num}.{extension}',
        includeTags: ''
      },
      instagram: {
        filenameTemplate: '[{date:%Y-%m-%d}] {post_id}_{num}.{extension}',
        includeStories: false
      },
      twitter: {
        filenameTemplate: '[{date:%Y-%m-%d}] {tweet_id}_{num}.{extension}',
        includeRetweets: false
      }
    }
  };
}

function deepMerge<T extends Record<string, any>>(base: T, patch: Record<string, any>): T {
  const result: Record<string, any> = { ...base };
  for (const key of Object.keys(patch || {})) {
    const patchVal = patch[key];
    const baseVal = base[key];
    if (
      patchVal &&
      typeof patchVal === 'object' &&
      !Array.isArray(patchVal) &&
      baseVal &&
      typeof baseVal === 'object' &&
      !Array.isArray(baseVal)
    ) {
      result[key] = deepMerge(baseVal, patchVal);
    } else if (patchVal !== undefined) {
      result[key] = patchVal;
    }
  }
  return result as T;
}

export class StoreManager {
  public readonly paths: AppPaths;
  private config: AppConfig;
  private tasks: TaskItem[] = [];

  constructor() {
    this.paths = resolveAppPaths();
    this.config = this.loadConfig();
    this.tasks = this.loadTasks();
  }

  private loadConfig(): AppConfig {
    const defaults = createDefaultConfig(this.paths.defaultDownloadsDir);
    if (!fs.existsSync(this.paths.configPath)) {
      this.writeJsonAtomic(this.paths.configPath, defaults);
      return defaults;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.paths.configPath, 'utf-8'));
      const merged = deepMerge(defaults, raw);
      const existingRoutes = Array.isArray(merged.engines?.customRoutes)
        ? merged.engines.customRoutes
        : [];
      const normalized: CustomRouteRule[] = existingRoutes.map((r): CustomRouteRule => {
        // Upgrade unmodified legacy v0.07 bundled route so per-host proxy rules work cleanly
        if (
          r.id === 'route-cyberdrop' &&
          r.domainPattern === 'cyberdrop.,cyberfile.me,pixeldrain.com,erome.com,buzzheavier.com'
        ) {
          return {
            ...r,
            name: 'Cyberdrop 网盘',
            domainPattern: 'cyberdrop.',
            proxyPolicy: r.proxyPolicy || 'global'
          };
        }
        return { ...r, proxyPolicy: r.proxyPolicy || 'global' };
      });
      const existingIds = new Set(normalized.map((r) => r.id));
      for (const defRoute of defaults.engines.customRoutes) {
        if (!existingIds.has(defRoute.id)) {
          normalized.push(defRoute);
        }
      }
      merged.engines.customRoutes = normalized;
      return merged;
    } catch {
      return defaults;
    }
  }

  private loadTasks(): TaskItem[] {
    if (!fs.existsSync(this.paths.tasksPath)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(this.paths.tasksPath, 'utf-8'));
      if (!Array.isArray(raw)) return [];
      return raw.map((t: TaskItem) => ({
        ...t,
        // Reset transiently running tasks to paused on cold restart
        status:
          t.status === 'downloading' || t.status === 'parsing' || t.status === 'compressing'
            ? 'paused'
            : t.status,
        speedBytesPerSec: 0
      }));
    } catch {
      return [];
    }
  }

  private writeJsonAtomic(filePath: string, data: unknown): void {
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
      fs.renameSync(tmp, filePath);
    } catch {
      // Ignore write failures during shutdown if target directory was removed or unmounted
    }
  }

  public getConfig(): AppConfig {
    return this.config;
  }

  public updateConfig(partial: Partial<AppConfig>): AppConfig {
    this.config = deepMerge(this.config, partial as Record<string, any>);
    this.writeJsonAtomic(this.paths.configPath, this.config);
    return this.config;
  }

  public getTasks(): TaskItem[] {
    return this.tasks;
  }

  public setTasks(tasks: TaskItem[]): void {
    this.tasks = tasks;
  }

  public saveTasks(): void {
    // Keep last 400 log lines per task on disk to keep tasks.json fast and compact
    const compact = this.tasks.map((t) => ({
      ...t,
      logs: t.logs.slice(-400)
    }));
    this.writeJsonAtomic(this.paths.tasksPath, compact);
  }

  public getCookiesContent(): string {
    if (!fs.existsSync(this.paths.cookiesPath)) return '';
    try {
      return fs.readFileSync(this.paths.cookiesPath, 'utf-8');
    } catch {
      return '';
    }
  }

  public hasCookies(): boolean {
    return this.getCookiesContent().trim().length > 0;
  }

  public saveCookiesContent(content: string): void {
    fs.writeFileSync(this.paths.cookiesPath, content, 'utf-8');
  }

  public clearCookies(): void {
    if (fs.existsSync(this.paths.cookiesPath)) {
      fs.unlinkSync(this.paths.cookiesPath);
    }
  }
}
