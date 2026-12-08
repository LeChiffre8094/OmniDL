export type EngineType = 'gallery-dl' | 'yt-dlp' | 'http' | 'aria2' | 'amule';

export type ProxyPolicy = 'global' | 'direct' | 'proxy';

export type TaskStatus =
  | 'queued'
  | 'parsing'
  | 'downloading'
  | 'compressing'
  | 'paused'
  | 'completed'
  | 'error';

export type ColorTag =
  | ''
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'cyan'
  | 'purple'
  | 'gray';

export type ArchiveFormat = 'none' | 'zip' | 'cbz';

export type AfterAllDoneAction = 'none' | 'notify' | 'quit';

export interface CompressionRule {
  id: string;
  target: string;
  format: ArchiveFormat;
  deleteAfter: boolean;
}

export interface CustomRouteRule {
  id: string;
  name: string;
  domainPattern: string;
  engine: EngineType;
  proxyPolicy?: ProxyPolicy;
  extraArgs: string;
  enabled: boolean;
}

export interface CachedSubfolderTarget {
  url: string;
  relPath: string;
  fileCount: number;
}

export interface AppConfig {
  general: {
    language: 'zh-CN' | 'en-US';
    saveDir: string;
    separateByEngine: boolean;
    folderNameTemplate: string;
    playlistSingleFolder: boolean;
    countPlaylistFiles: boolean;
  };
  network: {
    maxConcurrentTasks: number;
    maxThreadsPerTask: number;
    proxyMode: 'system' | 'direct' | 'custom';
    proxyEnabled: boolean;
    proxyProtocol: 'http' | 'socks5';
    proxyHost: string;
    proxyPort: number;
    proxyUser: string;
    proxyPass: string;
    speedLimitEnabled: boolean;
    speedLimitKBps: number;
    uploadSpeedLimitEnabled?: boolean;
    uploadSpeedLimitKBps?: number;
    p2pCacheMB?: number;
    cookiesFromFirefox?: boolean;
  };
  appearance: {
    themePreset: 'emerald' | 'ocean' | 'violet';
    customAccentEnabled: boolean;
    customAccentColor: string;
    darkMode: boolean;
    followSystemTheme: boolean;
    uiScale: number;
    opacity: number;
    alwaysOnTop: boolean;
    hideThumbnails: boolean;
    thumbnailSize: number;
    backgroundImage: string;
    fontFamily: string;
  };
  compression: {
    defaultFormat: ArchiveFormat;
    defaultDeleteAfter: boolean;
    rules: CompressionRule[];
  };
  engines: {
    galleryDlPath: string;
    ytDlpPath: string;
    ffmpegPath: string;
    aria2cPath?: string;
    amulePath?: string;
    customRoutes: CustomRouteRule[];
  };
  advanced: {
    minimizeToTray: boolean;
    closeToTray: boolean;
    showTrayMinimizeNotice: boolean;
    notifyTaskDone: boolean;
    notifyAllDone: boolean;
    monitorClipboard: boolean;
    deleteWithoutConfirm: boolean;
    deleteToTrash: boolean;
    soundOnClipboard: boolean;
    soundOnDone: boolean;
    autoStartUnfinished: boolean;
    autoSaveMinutes: number;
    bossKeyEnabled: boolean;
    bossKeyShortcut: string;
    launchAtStartup: boolean;
    preventSleep: boolean;
    rememberWindowBounds: boolean;
    excludeExtensions: string;
    httpApiEnabled: boolean;
    httpApiPort: number;
    showMemoryUsage: boolean;
    afterAllDone: AfterAllDoneAction;
  };
  sites: {
    youtube: {
      format: 'mp4' | 'mkv' | 'webm' | 'mp3' | 'm4a';
      resolution: 'best' | '2160' | '1440' | '1080' | '720' | '480';
      filenameTemplate: string;
      downloadSubtitles: boolean;
      subtitleLangs: string;
      downloadThumbnail: boolean;
      addChapters: boolean;
      setModifiedToUploadDate: boolean;
      codecPriority: 'av1' | 'vp9' | 'h264';
    };
    pixiv: {
      filenameTemplate: string;
      includeTags: string;
    };
    instagram: {
      filenameTemplate: string;
      includeStories: boolean;
    };
    twitter: {
      filenameTemplate: string;
      includeRetweets: boolean;
    };
  };
  windowBounds?: {
    x?: number;
    y?: number;
    width: number;
    height: number;
  };
}

export interface TaskItem {
  id: string;
  url: string;
  title: string;
  siteName: string;
  albumName: string;
  linkCode: string;
  currentFileName?: string;
  engine: EngineType;
  proxyOverride?: ProxyPolicy;
  status: TaskStatus;
  saveDir: string;
  outputDir: string;
  archivePath?: string;
  totalFiles: number;
  completedFiles: number;
  progress: number;
  progressIndeterminate?: boolean;
  speedBytesPerSec: number;
  downloadedBytes: number;
  totalBytes: number;
  fileNames: string[];
  thumbnailPath?: string;
  cachedSubfolders?: CachedSubfolderTarget[];
  completedSubfolderUrls?: string[];
  selectedFileIndices?: number[];
  torrentFileSelectionConfirmed?: boolean;
  customFolderRenamed?: boolean;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  elapsedMs: number;
  pinned: boolean;
  locked: boolean;
  colorTag: ColorTag;
  group: string;
  note: string;
  errorMessage?: string;
  commandPreview?: string;
  logs: string[];
}

export interface EngineStatus {
  name: 'gallery-dl' | 'yt-dlp' | 'ffmpeg' | 'aria2c' | 'amule';
  available: boolean;
  resolvedPath: string;
  source: 'portable' | 'bundled' | 'custom' | 'system' | 'missing';
  version: string;
}

export interface TorrentFileInfo {
  index: number;
  relPath: string;
  length: number;
}

export interface TorrentSelectionPrompt {
  taskId: string;
  kind?: 'bt' | 'ed2k';
  title: string;
  files: TorrentFileInfo[];
  ed2kUrls?: string[];
}

export interface PreviewMediaFile {
  name: string;
  path: string;
  kind: 'image' | 'video';
  streamUrl: string;
  size: number;
}

export interface SystemMetrics {
  rssMB: number;
  heapUsedMB: number;
  activeDownloads: number;
  totalSpeedBytesPerSec: number;
  globalRunning: boolean;
  clipboardMonitoring: boolean;
}
