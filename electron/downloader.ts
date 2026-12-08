import { ChildProcess, execFile, spawn } from 'child_process';
import crypto from 'crypto';
import { net, session } from 'electron';
import EventEmitter from 'events';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import { AmuleManager } from './amule';
import { buildShortIndexOutArgs, parseTorrentFileList } from './bencode';
import { EngineManager } from './engines';
import { discoverFilesterSubfolders, FilesterDiscoveryResult, probeBunkrAlbumHtml, probeGenericAlbumHtml, probePixeldrainFile, probePixeldrainList, resolveBunkrFileToAlbum, runNativeFilesterFallback } from './filester';
import { WarmWorkerPool } from './workerPool';
import {
  formatTaskDisplayTitle,
  parseUrlIdentity,
  routeUrl,
  sanitizeFolderName
} from './router';
import { StoreManager } from './store';
import { AppConfig, ArchiveFormat, EngineType, ProxyPolicy, TaskItem } from './types';
import { createZipArchive } from './zipper';

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);

const BUILTIN_BT_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.bittor.pw:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://tracker.tiny-vps.com:6969/announce',
  'udp://tracker.dler.org:6969/announce',
  'udp://opentracker.io:6969/announce',
  'http://tracker.opentrackr.org:1337/announce',
  'http://tracker.bt4g.com:2095/announce',
  'https://tracker.tamersunion.org:443/announce',
  'https://tracker.gbitt.info:443/announce',
  'udp://explodie.org:6969/announce',
  'udp://retracker01-msk-virt.corbina.net:80/announce'
];

let cachedTrackersStr = BUILTIN_BT_TRACKERS.join(',');
let trackersFetchedAt = 0;

async function getBtTrackersList(): Promise<string[]> {
  if (Date.now() - trackersFetchedAt < 6 * 3600 * 1000 && trackersFetchedAt > 0) {
    return cachedTrackersStr.split(',').filter(Boolean);
  }
  const urls = [
    'https://cf.trackerslist.com/best.txt',
    'https://raw.githubusercontent.com/XIU2/TrackersListCollection/master/best.txt',
    'https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_all_ip.txt',
    'https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt'
  ];
  const collected: string[] = [];
  for (const u of urls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await net.fetch(u, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        const text = await res.text();
        for (const l of text.split(/\r?\n/)) {
          const t = l.trim();
          if (/^(udp|https?):\/\//i.test(t)) collected.push(t);
        }
      }
    } catch {
      // ignore
    }
  }
  const merged = Array.from(new Set([...collected.slice(0, 180), ...BUILTIN_BT_TRACKERS]));
  cachedTrackersStr = merged.join(',');
  if (collected.length > 0) trackersFetchedAt = Date.now();
  return merged;
}

async function getBtTrackersString(): Promise<string> {
  const list = await getBtTrackersList();
  return list.join(',');
}

function parseAria2ProgressLine(
  line: string
): { downloaded?: number; total?: number; pct?: number; speed?: number; peers?: number } | null {
  // Example: [#2089b0 1234567B/9876543B(12%) CN:15 SD:4 DL:2345678B ETA:3s]
  const m = line.match(/(\d+)B\/(\d+)B\((\d+)%\).*?DL:(\d+)B/i);
  if (!m) return null;
  const cnMatch = line.match(/CN:(\d+)/i);
  return {
    downloaded: parseInt(m[1], 10) || 0,
    total: parseInt(m[2], 10) || 0,
    pct: Math.min(99, parseInt(m[3], 10) || 0),
    peers: cnMatch ? parseInt(cnMatch[1], 10) : undefined,
    speed: parseInt(m[4], 10) || 0
  };
}

interface ActiveProcess {
  proc?: ChildProcess;
  procs?: ChildProcess[];
  abortController?: AbortController;
  pollTimer?: NodeJS.Timeout;
  lastBytes: number;
  lastTick: number;
  lastSpeedUpdateAt?: number;
  pausedByUser?: boolean;
}

interface GalleryProbeMeta {
  siteName?: string;
  albumName?: string;
  linkCode?: string;
  totalFiles?: number;
  fileSizes?: Record<string, number>;
}

function splitCliArgs(argString: string): string[] {
  const args: string[] = [];
  const regex = /[^\s"']+|"([^"]*)"|'([^']*)'/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(argString)) !== null) {
    args.push(match[1] ?? match[2] ?? match[0]);
  }
  return args;
}

interface ResolvedProxyPlan {
  mode: 'direct' | 'proxy';
  proxyUrl: string | null;
  label: string;
}

function buildCustomProxyUrl(config: AppConfig): string | null {
  if (!config.network.proxyHost.trim()) return null;
  const proto = config.network.proxyProtocol || 'http';
  const auth = config.network.proxyUser.trim()
    ? `${encodeURIComponent(config.network.proxyUser.trim())}:${encodeURIComponent(
        config.network.proxyPass || ''
      )}@`
    : '';
  return `${proto}://${auth}${config.network.proxyHost.trim()}:${config.network.proxyPort || 7897}`;
}

function parseElectronProxyString(proxyStr: string): string | null {
  if (!proxyStr) return null;
  for (const part of proxyStr.split(';')) {
    const trimmed = part.trim();
    if (!trimmed || /^DIRECT$/i.test(trimmed)) continue;
    const m = trimmed.match(/^(PROXY|HTTP|HTTPS|SOCKS5|SOCKS4|SOCKS)\s+(.+)$/i);
    if (!m) continue;
    const kind = m[1].toUpperCase();
    const hostPort = m[2].trim();
    if (!hostPort) continue;
    if (kind === 'SOCKS5' || kind === 'SOCKS') return `socks5://${hostPort}`;
    if (kind === 'SOCKS4') return `socks4://${hostPort}`;
    if (kind === 'HTTPS') return `https://${hostPort}`;
    return `http://${hostPort}`;
  }
  return null;
}

async function resolveSystemProxyForUrl(targetUrl: string): Promise<string | null> {
  try {
    const raw = await session.defaultSession.resolveProxy(targetUrl);
    return parseElectronProxyString(raw);
  } catch {
    return null;
  }
}

async function resolveEffectiveProxy(
  task: TaskItem,
  config: AppConfig,
  rulePolicy: ProxyPolicy = 'global'
): Promise<ResolvedProxyPlan> {
  const globalMode =
    config.network.proxyMode || (config.network.proxyEnabled ? 'custom' : 'system');
  const customUrl = buildCustomProxyUrl(config);

  // Priority: task.proxyOverride > route rule proxyPolicy > global proxyMode
  const override: ProxyPolicy | undefined =
    task.proxyOverride && task.proxyOverride !== 'global'
      ? task.proxyOverride
      : rulePolicy !== 'global'
      ? rulePolicy
      : undefined;

  if (override === 'direct') {
    const src = task.proxyOverride === 'direct' ? '单任务覆盖' : '网盘路由规则';
    return { mode: 'direct', proxyUrl: '', label: `强制直连 (${src})` };
  }

  if (override === 'proxy') {
    const src = task.proxyOverride === 'proxy' ? '单任务覆盖' : '网盘路由规则';
    if (globalMode === 'custom' && customUrl) {
      return { mode: 'proxy', proxyUrl: customUrl, label: `代理 ${customUrl} (${src})` };
    }
    const sysProxy = await resolveSystemProxyForUrl(task.url);
    if (sysProxy) {
      return { mode: 'proxy', proxyUrl: sysProxy, label: `系统代理 ${sysProxy} (${src})` };
    }
    if (customUrl) {
      return { mode: 'proxy', proxyUrl: customUrl, label: `备用代理 ${customUrl} (${src})` };
    }
    return { mode: 'direct', proxyUrl: null, label: `未检测到可用系统/自定义代理 (${src})` };
  }

  if (globalMode === 'direct') {
    return { mode: 'direct', proxyUrl: '', label: '全局强制直连' };
  }

  if (globalMode === 'custom') {
    if (customUrl) {
      return { mode: 'proxy', proxyUrl: customUrl, label: `自定义代理 ${customUrl}` };
    }
    return { mode: 'direct', proxyUrl: null, label: '自定义代理未填写主机，回退直连' };
  }

  // globalMode === 'system'
  const sysProxy = await resolveSystemProxyForUrl(task.url);
  if (sysProxy) {
    return { mode: 'proxy', proxyUrl: sysProxy, label: `跟随系统代理 (${sysProxy})` };
  }
  return { mode: 'direct', proxyUrl: null, label: '跟随系统代理 (当前为直连)' };
}

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });
const gb18030Decoder = new TextDecoder('gb18030');

function decodeChunk(chunk: Buffer): string {
  try {
    return utf8FatalDecoder.decode(chunk);
  } catch {
    try {
      return gb18030Decoder.decode(chunk);
    } catch {
      return chunk.toString('utf8');
    }
  }
}

function buildWorkerEnvPatch(isDirect: boolean): Record<string, string | null> {
  if (isDirect) {
    return {
      HTTP_PROXY: null,
      HTTPS_PROXY: null,
      ALL_PROXY: null,
      http_proxy: null,
      https_proxy: null,
      all_proxy: null,
      NO_PROXY: '*'
    };
  }
  return { NO_PROXY: null };
}

function buildChildEnv(isDirect: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1'
  };
  if (isDirect) {
    delete env.HTTP_PROXY;
    delete env.HTTPS_PROXY;
    delete env.ALL_PROXY;
    delete env.http_proxy;
    delete env.https_proxy;
    delete env.all_proxy;
    env.NO_PROXY = '*';
  }
  return env;
}


function parseSizeToBytes(numStr: string, unitStr: string): number {
  const val = parseFloat(numStr);
  if (Number.isNaN(val)) return 0;
  const u = unitStr.toUpperCase();
  if (u.startsWith('G')) return val * 1024 * 1024 * 1024;
  if (u.startsWith('M')) return val * 1024 * 1024;
  if (u.startsWith('K')) return val * 1024;
  return val;
}

function parseGalleryProgressLine(
  line: string
): { pct?: number; speedBytes?: number; curBytes?: number; totBytes?: number } | null {
  const m = line.match(
    /(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|KiB|MiB|GiB)\s*\/\s*(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|KiB|MiB|GiB)(?:[^\d]*(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|KiB|MiB|GiB)\/s)?/i
  );
  if (!m) return null;
  const cur = Math.round(parseSizeToBytes(m[1], m[2]));
  const tot = Math.round(parseSizeToBytes(m[3], m[4]));
  const out: { pct?: number; speedBytes?: number; curBytes?: number; totBytes?: number } = {
    curBytes: cur,
    totBytes: tot
  };
  if (tot > 0) out.pct = Math.min(99, Math.max(1, Math.round((cur / tot) * 100)));
  if (m[5] && m[6]) out.speedBytes = Math.round(parseSizeToBytes(m[5], m[6]));
  return out;
}

function scanDirectoryStats(dir: string): {
  totalBytes: number;
  files: string[];
  firstImage?: string;
  activePartName?: string;
  activePartBytes?: number;
} {
  let totalBytes = 0;
  const files: string[] = [];
  let firstImage: string | undefined;
  let activePartName: string | undefined;
  let activePartBytes = 0;

  if (!fs.existsSync(dir)) return { totalBytes, files };

  const walk = (current: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        try {
          if (entry.name.startsWith('.omnidl-archive') || entry.name.endsWith('.ytdl')) {
            continue;
          }
          const st = fs.statSync(full);
          if (entry.name.endsWith('.omnidl.part')) {
            // Multi-thread pre-allocated sparse/full file: never count pre-allocated size as downloadedBytes
            activePartName = entry.name.replace(/\.omnidl\.part$/, '');
            activePartBytes = 0;
            continue;
          }
          totalBytes += st.size;
          if (entry.name.endsWith('.part')) {
            activePartName = entry.name.replace(/\.part$/, '');
            activePartBytes = st.size;
          } else {
            const rel = path.relative(dir, full);
            files.push(rel);
            if (!firstImage && IMAGE_EXTS.has(path.extname(entry.name).toLowerCase())) {
              firstImage = full;
            }
          }
        } catch {
          // ignore transient file lock
        }
      }
    }
  };

  walk(dir);
  return { totalBytes, files, firstImage, activePartName, activePartBytes };
}

function extractMetaFromGalleryJson(rawJson: string, fromRangeOne = false): GalleryProbeMeta {
  const result: GalleryProbeMeta = { fileSizes: {} };
  let enumeratedFiles = 0;
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return result;

    // gallery-dl -j returns an array of [typeCode, ...payload] tuples.
    // Code 2 = directory metadata dict, Code 3 = file [url, metadata dict]
    for (const entry of parsed) {
      if (Array.isArray(entry) && entry[0] === 3) {
        enumeratedFiles++;
        const fmeta = entry[2];
        if (fmeta && typeof fmeta === 'object') {
          const fname = fmeta.filename && fmeta.extension ? `${fmeta.filename}.${fmeta.extension}` : fmeta.name || fmeta.filename;
          const fsize = Number(fmeta.size || fmeta.filesize || fmeta.file_size || 0);
          if (fname && fsize > 0 && result.fileSizes) {
            result.fileSizes[String(fname)] = fsize;
          }
        }
      }
      if (!Array.isArray(entry)) continue;
      const metaObj =
        entry[0] === 2 && typeof entry[1] === 'object'
          ? entry[1]
          : entry[0] === 3 && typeof entry[2] === 'object'
          ? entry[2]
          : null;
      if (!metaObj) continue;

      if (!result.siteName && typeof metaObj.category === 'string' && metaObj.category) {
        result.siteName = metaObj.category;
      }

      const albumCandidate =
        metaObj.album_name ||
        metaObj.folder_name ||
        metaObj.album ||
        metaObj.gallery_title ||
        metaObj.title ||
        metaObj.folder ||
        metaObj.name ||
        metaObj.username ||
        metaObj.author;
      if (!result.albumName && typeof albumCandidate === 'string' && albumCandidate.trim()) {
        result.albumName = albumCandidate.trim();
      }

      const idCandidate =
        metaObj.album_id ||
        metaObj.folder_id ||
        metaObj.content_id ||
        metaObj.gallery_id ||
        metaObj.code ||
        metaObj.id;
      if (!result.linkCode && (typeof idCandidate === 'string' || typeof idCandidate === 'number')) {
        result.linkCode = String(idCandidate).trim();
      }

      const countCandidate =
        metaObj.file_count ?? metaObj.count ?? metaObj.album_size ?? metaObj.total ?? metaObj.num_files;
      if (!result.totalFiles && typeof countCandidate === 'number' && countCandidate > 0) {
        result.totalFiles = countCandidate;
      }
    }
    if (enumeratedFiles > 0 && (!fromRangeOne || enumeratedFiles > 1)) {
      result.totalFiles = Math.max(result.totalFiles || 0, enumeratedFiles);
    }
  } catch {
    // ignore malformed JSON
  }
  return result;
}

export class DownloadManager extends EventEmitter {
  private store: StoreManager;
  private engines: EngineManager;
  private workerPool: WarmWorkerPool;
  private amule: AmuleManager;
  private active = new Map<string, ActiveProcess>();
  private globalRunning = true;
  private dirtySaveTimer?: NodeJS.Timeout;

  constructor(store: StoreManager, engines: EngineManager, workerPool: WarmWorkerPool) {
    super();
    this.store = store;
    this.engines = engines;
    this.workerPool = workerPool;
    this.amule = new AmuleManager(store.paths);
  }

  private spawnEngineProcess(
    engine: 'gallery-dl' | 'yt-dlp',
    resolved: { path: string; viaPython?: boolean },
    args: string[],
    config: AppConfig,
    isDirect: boolean
  ): ChildProcess {
    if (resolved.viaPython) {
      const warmProc = this.workerPool.dispatch(engine, args, buildWorkerEnvPatch(isDirect), config.network.maxThreadsPerTask || 4);
      if (warmProc) return warmProc;
      const mod = engine === 'gallery-dl' ? 'gallery_dl' : 'yt_dlp';
      return spawn(resolved.path, ['-u', '-m', mod, ...args], {
        env: buildChildEnv(isDirect),
        windowsHide: true
      });
    }
    return spawn(resolved.path, args, { env: buildChildEnv(isDirect), windowsHide: true });
  }

  public isGlobalRunning(): boolean {
    return this.globalRunning;
  }

  public setGlobalRunning(running: boolean): void {
    this.globalRunning = running;
    if (running) {
      this.pumpQueue();
    } else {
      for (const taskId of Array.from(this.active.keys())) {
        this.pauseTask(taskId);
      }
    }
    this.emit('state-changed');
  }

  public getTasks(): TaskItem[] {
    return this.store.getTasks();
  }

  public getActiveCount(): number {
    return this.active.size;
  }

  public getTotalSpeed(): number {
    let total = 0;
    for (const t of this.store.getTasks()) {
      if (t.status === 'downloading') total += t.speedBytesPerSec || 0;
    }
    return total;
  }

  public addUrls(
    rawInput: string,
    group = '',
    forcedEngine?: EngineType,
    options?: { startImmediately?: boolean; customFolderName?: string }
  ): {
    added: TaskItem[];
    duplicates: TaskItem[];
  } {
    const startImmediately = options?.startImmediately !== false;
    const customFolder = (options?.customFolderName || '').trim();
    const lines = rawInput
      .split(/[\r\n]+/)
      .map((l) => l.trim().replace(/^["']|["']$/g, ''))
      .filter(
        (l) =>
          /^https?:\/\//i.test(l) ||
          /^magnet:\?/i.test(l) ||
          /^ed2k:\/\//i.test(l) ||
          (/\.torrent$/i.test(l) && (fs.existsSync(l) || /^file:\/\//i.test(l)))
      );

    const config = this.store.getConfig();
    const added: TaskItem[] = [];
    const duplicates: TaskItem[] = [];
    const tasks = this.store.getTasks();

    for (const url of lines) {
      const identity = parseUrlIdentity(url);

      // Duplicate check by exact URL or canonical (siteName + linkCode)
      const existing = tasks.find((t) => {
        if (t.url.trim().toLowerCase() === url.toLowerCase()) return true;
        if (identity.linkCode && t.siteName === identity.siteName && t.linkCode === identity.linkCode) {
          return true;
        }
        return false;
      });
      if (existing) {
        duplicates.push(existing);
        continue;
      }

      const decision = routeUrl(url, config);
      const engine = forcedEngine || decision.engine;
      const id = crypto.randomBytes(6).toString('hex');
      let initialAlbum = '';
      let initialTotalBytes = 0;
      if (/^ed2k:\/\//i.test(url)) {
        const parts = url.split('|');
        if (parts[2]) {
          try {
            initialAlbum = decodeURIComponent(parts[2]).trim();
          } catch {
            initialAlbum = parts[2].trim();
          }
        }
        if (parts[3]) {
          const sz = parseInt(parts[3], 10);
          if (!Number.isNaN(sz) && sz > 0) initialTotalBytes = sz;
        }
      } else if (/^magnet:\?/i.test(url)) {
        try {
          const dn = new URL(url).searchParams.get('dn');
          if (dn && dn.trim()) initialAlbum = dn.trim();
        } catch {
          // ignore
        }
      } else if (/\.torrent$/i.test(url)) {
        const cleanPath = url.replace(/^file:\/\/\/*/i, '');
        initialAlbum = path.basename(cleanPath, path.extname(cleanPath));
      }
      if (customFolder && lines.length === 1) {
        initialAlbum = customFolder;
      }
      const title = formatTaskDisplayTitle(identity.siteName, initialAlbum, identity.linkCode);

      const baseDir = config.general.saveDir || this.store.paths.defaultDownloadsDir;
      const engineSub = config.general.separateByEngine ? (engine === 'aria2' ? 'bt' : engine) : '';
      const displayEngine = engine === 'aria2' ? 'libtorrent' : engine;
      const folderName = customFolder
        ? sanitizeFolderName(customFolder)
        : engine === 'aria2'
        ? sanitizeFolderName(`[bt] ${identity.linkCode || id}`)
        : engine === 'amule'
        ? sanitizeFolderName(`[ed2k] ${identity.linkCode || id}`)
        : sanitizeFolderName(title);
      const outputDir = path.join(baseDir, engineSub, folderName);

      const initialLogs = [
        `[${new Date().toLocaleTimeString()}] 任务已创建 -> 网盘: ${identity.siteName} | 识别码: ${
          identity.linkCode || '-'
        } | 路由引擎: ${displayEngine}`
      ];
      if (!startImmediately) {
        initialLogs.push(`[${new Date().toLocaleTimeString()}] 已加入任务列表（稍后手动开始）`);
      }

      const task: TaskItem = {
        id,
        url,
        title,
        siteName: identity.siteName,
        albumName: initialAlbum,
        linkCode: identity.linkCode,
        engine,
        status: startImmediately && this.globalRunning ? 'queued' : 'paused',
        saveDir: baseDir,
        outputDir,
        customFolderRenamed: Boolean(customFolder),
        totalFiles: 0,
        completedFiles: 0,
        progress: 0,
        speedBytesPerSec: 0,
        downloadedBytes: 0,
        totalBytes: initialTotalBytes,
        fileNames: [],
        createdAt: Date.now(),
        elapsedMs: 0,
        pinned: false,
        locked: false,
        colorTag: '',
        group,
        note: '',
        logs: initialLogs
      };

      tasks.unshift(task);
      added.push(task);
    }

    if (added.length > 0) {
      this.store.setTasks(tasks);
      this.scheduleSave();
      this.emit('tasks-updated', tasks);
      if (startImmediately) {
        this.pumpQueue();
      }
    }

    return { added, duplicates };
  }

  public updateTaskMeta(taskId: string, patch: Partial<TaskItem>): TaskItem | null {
    const tasks = this.store.getTasks();
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return null;
    Object.assign(task, patch);
    this.scheduleSave();
    this.emit('tasks-updated', tasks);
    return task;
  }

  public pauseTask(taskId: string): void {
    const tasks = this.store.getTasks();
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;

    const handle = this.active.get(taskId);
    if (handle) {
      handle.pausedByUser = true;
      if (handle.pollTimer) clearInterval(handle.pollTimer);
      if (handle.abortController) handle.abortController.abort();
      if (handle.proc && !handle.proc.killed) {
        this.killProcessTree(handle.proc);
      }
      if (handle.procs) {
        for (const p of handle.procs) {
          if (p && !p.killed) this.killProcessTree(p);
        }
      }
      this.active.delete(taskId);
    }

    if (task.engine === 'amule' && /^ed2k:\/\//i.test(task.url)) {
      const hash = (task.url.split('|')[4] || '').trim();
      if (hash) this.amule.pauseByHash(hash).catch(() => {});
    }

    if (task.status !== 'completed') {
      task.status = 'paused';
      task.speedBytesPerSec = 0;
      task.progressIndeterminate = false;
      this.appendLog(task, '任务已暂停');
    }
    this.scheduleSave();
    this.emit('tasks-updated', tasks);
  }

  public resumeTask(taskId: string): void {
    const tasks = this.store.getTasks();
    const task = tasks.find((t) => t.id === taskId);
    if (!task || task.status === 'downloading' || task.status === 'parsing') return;

    task.status = 'queued';
    task.errorMessage = undefined;
    this.appendLog(task, '任务重新加入下载队列');
    this.scheduleSave();
    this.emit('tasks-updated', tasks);
    setTimeout(() => this.pumpQueue(), 300);
  }

  private cleanupStalePartFiles(dir: string): number {
    if (!dir || !fs.existsSync(dir)) return 0;
    let removed = 0;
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
        } else if (entry.isFile() && entry.name.endsWith('.omnidl.part')) {
          try {
            fs.unlinkSync(full);
            removed++;
          } catch {
            // ignore
          }
        }
      }
    };
    walk(dir);
    return removed;
  }

  public restartTask(taskId: string): void {
    this.pauseTask(taskId);
    const tasks = this.store.getTasks();
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;

    const cleanedParts = this.cleanupStalePartFiles(task.outputDir);
    const existing = scanDirectoryStats(task.outputDir);
    task.completedFiles = existing.files.length;
    task.downloadedBytes = existing.totalBytes;
    task.fileNames = existing.files;
    task.status = 'queued';
    task.errorMessage = undefined;
    task.speedBytesPerSec = 0;
    task.progress =
      task.totalFiles > 0 ? Math.min(99, Math.round((existing.files.length / task.totalFiles) * 100)) : 0;
    this.appendLog(
      task,
      `手动重新开始（已校验保留本地 ${existing.files.length} 个完整文件，清理 ${cleanedParts} 个残缺临时分片）`
    );
    this.scheduleSave();
    this.emit('tasks-updated', tasks);
    setTimeout(() => this.pumpQueue(), 300);
  }

  public confirmTorrentSelection(
    taskId: string,
    indices: number[],
    startImmediately = true,
    customFolderName = ''
  ): void {
    const tasks = this.store.getTasks();
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const config = this.store.getConfig();
    const clean = Array.from(new Set(indices.filter((n) => Number.isInteger(n) && n > 0))).sort(
      (a, b) => a - b
    );
    task.selectedFileIndices = clean;
    task.torrentFileSelectionConfirmed = true;
    task.totalFiles = clean.length;
    task.errorMessage = undefined;

    const cleanFolder = (customFolderName || '').trim();
    if (cleanFolder) {
      const safeFolder = sanitizeFolderName(cleanFolder);
      const baseDir = config.general.saveDir || this.store.paths.defaultDownloadsDir;
      const engineSub = config.general.separateByEngine
        ? task.engine === 'aria2'
          ? 'bt'
          : task.engine
        : '';
      const newOutputDir = path.join(baseDir, engineSub, safeFolder);
      if (newOutputDir !== task.outputDir) {
        const oldDir = task.outputDir;
        try {
          fs.mkdirSync(newOutputDir, { recursive: true });
          if (fs.existsSync(oldDir)) {
            for (const entry of fs.readdirSync(oldDir)) {
              const src = path.join(oldDir, entry);
              const dst = path.join(newOutputDir, entry);
              try {
                if (!fs.existsSync(dst)) fs.renameSync(src, dst);
              } catch {
                // ignore
              }
            }
            if (fs.readdirSync(oldDir).length === 0) {
              fs.rmdirSync(oldDir);
            }
          }
          task.outputDir = newOutputDir;
        } catch {
          // keep original outputDir if move fails
        }
      }
      task.albumName = cleanFolder;
      task.title = formatTaskDisplayTitle(task.siteName, cleanFolder, task.linkCode);
      task.customFolderRenamed = true;
    }

    if (startImmediately) {
      task.currentFileName = undefined;
      task.status = 'queued';
      this.appendLog(
        task,
        `已确认下载种子内 ${clean.length} 个文件（序号: ${clean.join(',')}），保存目录: ${task.outputDir}`
      );
      this.scheduleSave();
      this.emit('tasks-updated', tasks);
      this.pumpQueue();
    } else {
      task.status = 'paused';
      task.currentFileName = '已加入任务列表（稍后手动开始）';
      this.appendLog(
        task,
        `已确认下载种子内 ${clean.length} 个文件，已加入任务列表（稍后手动开始），保存目录: ${task.outputDir}`
      );
      this.scheduleSave();
      this.emit('tasks-updated', tasks);
    }
  }

  public retryTaskWithProxy(taskId: string, proxyOverride: ProxyPolicy): void {
    const tasks = this.store.getTasks();
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    task.proxyOverride = proxyOverride === 'global' ? undefined : proxyOverride;
    const modeLabel =
      proxyOverride === 'proxy'
        ? '强制走代理'
        : proxyOverride === 'direct'
        ? '强制直连'
        : '跟随全局';
    this.appendLog(task, `单任务网络模式切换为: ${modeLabel}`);
    this.restartTask(taskId);
  }

  public restartAllUnfinished(): void {
    const tasks = this.store.getTasks();
    for (const t of tasks) {
      if (t.status !== 'completed' && t.status !== 'downloading' && t.status !== 'parsing') {
        t.status = 'queued';
        t.errorMessage = undefined;
      }
    }
    this.scheduleSave();
    this.emit('tasks-updated', tasks);
    this.pumpQueue();
  }

  public async removeTasks(
    taskIds: string[],
    deleteFiles: boolean,
    moveToTrashFn?: (p: string) => Promise<void>,
    beforeDeleteDirsFn?: (dirs: string[]) => Promise<void>
  ): Promise<void> {
    const idSet = new Set(taskIds);
    const tasks = this.store.getTasks();
    const remaining: TaskItem[] = [];
    const dirsToDelete: string[] = [];

    for (const t of tasks) {
      if (idSet.has(t.id)) {
        if (t.locked) {
          remaining.push(t);
          continue;
        }
        this.pauseTask(t.id);
        if (t.engine === 'amule' && /^ed2k:\/\//i.test(t.url)) {
          const hash = (t.url.split('|')[4] || '').trim().toUpperCase();
          if (hash) {
            this.amule.cancelByHash(hash).catch(() => {});
          }
        }
        if (deleteFiles && t.outputDir && fs.existsSync(t.outputDir)) {
          dirsToDelete.push(t.outputDir);
        }
      } else {
        remaining.push(t);
      }
    }

    this.store.setTasks(remaining);
    this.scheduleSave();
    this.emit('tasks-updated', remaining);

    if (dirsToDelete.length > 0) {
      if (beforeDeleteDirsFn) {
        try {
          await beforeDeleteDirsFn(dirsToDelete);
        } catch {
          // ignore
        }
      }
      const useTrash = !!(moveToTrashFn && this.store.getConfig().advanced.deleteToTrash);
      for (const dir of dirsToDelete) {
        if (!fs.existsSync(dir)) continue;
        let deleted = false;
        if (useTrash && moveToTrashFn) {
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              await moveToTrashFn(dir);
              deleted = true;
              break;
            } catch {
              await new Promise((r) => setTimeout(r, 220));
            }
          }
        }
        if (!deleted && fs.existsSync(dir)) {
          try {
            fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
          } catch {
            // ignore
          }
        }
      }
    }
  }

  public clearCompleted(): void {
    const tasks = this.store.getTasks();
    const remaining = tasks.filter((t) => t.status !== 'completed' || t.locked);
    this.store.setTasks(remaining);
    this.scheduleSave();
    this.emit('tasks-updated', remaining);
  }

  public pumpQueue(): void {
    if (!this.globalRunning) return;
    const config = this.store.getConfig();
    const maxConcurrent = Math.max(1, config.network.maxConcurrentTasks || 4);
    const tasks = this.store.getTasks();

    while (this.active.size < maxConcurrent) {
      const next = tasks.find((t) => t.status === 'queued');
      if (!next) break;
      this.startTask(next);
    }
  }

  private startTask(task: TaskItem): void {
    const stale = this.active.get(task.id);
    if (stale) {
      stale.pausedByUser = true;
      if (stale.pollTimer) clearInterval(stale.pollTimer);
      if (stale.abortController) stale.abortController.abort();
      if (stale.proc && !stale.proc.killed) this.killProcessTree(stale.proc);
      if (stale.procs) {
        for (const p of stale.procs) {
          if (p && !p.killed) this.killProcessTree(p);
        }
      }
      this.active.delete(task.id);
    }
    const config = this.store.getConfig();
    task.status = 'parsing';
    task.startedAt = Date.now();
    task.errorMessage = undefined;
    task.speedBytesPerSec = 0;

    if (task.engine === 'gallery-dl') {
      this.runGalleryDl(task, config);
    } else if (task.engine === 'yt-dlp') {
      fs.mkdirSync(task.outputDir, { recursive: true });
      this.runYtDlp(task, config);
    } else if (task.engine === 'aria2') {
      fs.mkdirSync(task.outputDir, { recursive: true });
      this.runAria2(task, config);
    } else if (task.engine === 'amule') {
      fs.mkdirSync(task.outputDir, { recursive: true });
      this.runAmule(task, config);
    } else {
      fs.mkdirSync(task.outputDir, { recursive: true });
      this.runDirectHttp(task, config);
    }

    this.emit('tasks-updated', this.store.getTasks());
  }

  private probeGalleryMetadata(
    resolved: { path: string; viaPython?: boolean },
    baseArgs: string[],
    url: string,
    isDirect: boolean
  ): Promise<GalleryProbeMeta> {
    return new Promise((resolve) => {
      const probeArgs = resolved.viaPython
        ? ['-m', 'gallery_dl', '-j', '--range', '1', ...baseArgs, url]
        : ['-j', '--range', '1', ...baseArgs, url];
      execFile(
        resolved.path,
        probeArgs,
        {
          timeout: 12000,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
          env: buildChildEnv(isDirect)
        },
        (err, stdout) => {
          if (err || !stdout) {
            resolve({});
            return;
          }
          resolve(extractMetaFromGalleryJson(stdout, true));
        }
      );
    });
  }

  private async runGalleryDl(task: TaskItem, config: AppConfig): Promise<void> {
    const resolved = this.engines.resolveBinary('gallery-dl', config);
    if (!resolved.path) {
      this.failTask(
        task,
        '未找到 gallery-dl 可执行文件。请在「首选项 -> 引擎与插件」指定路径，或运行 scripts/fetch-engines.ps1 下载。'
      );
      return;
    }

    // Reserve slot immediately so pumpQueue doesn't double-start during async probe
    const handle: ActiveProcess = {
      lastBytes: 0,
      lastTick: Date.now()
    };
    this.active.set(task.id, handle);

    const decision = routeUrl(task.url, config);
    const extraCliArgs = decision.extraArgs.trim() ? splitCliArgs(decision.extraArgs) : [];

    const proxyPlan = await resolveEffectiveProxy(task, config, decision.proxyPolicy);
    if (handle.pausedByUser) return;
    const isDirect = proxyPlan.mode === 'direct';
    this.appendLog(task, `连接方式: ${proxyPlan.label}`);

    const commonArgs: string[] = [];
    if (proxyPlan.proxyUrl) commonArgs.push('--proxy', proxyPlan.proxyUrl);
    if (this.store.hasCookies()) {
      commonArgs.push('--cookies', this.store.paths.cookiesPath);
    }
    if (config.network.cookiesFromFirefox) {
      commonArgs.push('--cookies-from-browser', 'firefox');
    }

    // 1. Fast metadata probe (skipped on resume if already cached!)
    const hasCachedSubs = Array.isArray(task.cachedSubfolders) && task.cachedSubfolders.length > 0;
    let probed: GalleryProbeMeta = {};
    let filesterInfo: FilesterDiscoveryResult = {
      directFileCount: 0,
      totalFiles: task.totalFiles || 0,
      subfolders: hasCachedSubs
        ? task.cachedSubfolders!.map((c) => ({
            url: c.url,
            slug: c.url.split('/').pop() || '',
            name: c.relPath,
            relPath: c.relPath,
            fileCount: c.fileCount
          }))
        : []
    };

    if (hasCachedSubs) {
      this.appendLog(task, `复用已缓存的 ${filesterInfo.subfolders.length} 个子目录，跳过重复解析...`);
    } else if (
      task.albumName &&
      !/cloud storage made simple|image hosting/i.test(task.albumName) &&
      task.totalFiles > 0
    ) {
      this.appendLog(task, '复用已缓存合集元数据，直接继续下载...');
    } else {
      this.appendLog(task, '正在并行高速探测网盘合集名称与文件数量...');
      const fastNativeSite =
        task.siteName === 'bunkr' ||
        task.siteName === 'pixeldrain' ||
        task.siteName === 'filester' ||
        task.siteName === 'goonbox';

      if (task.siteName === 'pixeldrain') {
        const pd = /\/l\//i.test(task.url)
          ? await probePixeldrainList(task.url)
          : await probePixeldrainFile(task.url);
        if (pd.albumName) probed.albumName = pd.albumName;
        if (pd.totalFiles) probed.totalFiles = pd.totalFiles;
        if (pd.fileSizes) probed.fileSizes = pd.fileSizes;
      } else if (task.siteName === 'bunkr') {
        if (/\/f\//i.test(task.url)) {
          const parentAlbum = await resolveBunkrFileToAlbum(task.url);
          if (parentAlbum) {
            task.url = parentAlbum.albumUrl;
            task.linkCode = parentAlbum.albumId;
            this.appendLog(task, `检测到所属完整合集 (${parentAlbum.albumUrl})，已自动升级为整本合集下载`);
          }
        }
        const bk = await probeBunkrAlbumHtml(task.url);
        if (bk.albumName) probed.albumName = bk.albumName;
        if (bk.totalFiles) probed.totalFiles = bk.totalFiles;
      } else if (task.siteName === 'filester') {
        filesterInfo = await discoverFilesterSubfolders(task.url);
        if (filesterInfo.albumName) probed.albumName = filesterInfo.albumName;
        if (filesterInfo.totalFiles > 0) probed.totalFiles = filesterInfo.totalFiles;
      } else if (task.siteName === 'goonbox') {
        const gb = await probeGenericAlbumHtml(task.url, task.siteName, task.linkCode);
        if (gb.albumName) probed.albumName = gb.albumName;
        if (gb.totalFiles) probed.totalFiles = gb.totalFiles;
      }

      // Only invoke gallery-dl -j if not a fast-native site OR native probe missed title/count
      if (!fastNativeSite || !probed.albumName || !probed.totalFiles) {
        const skipGenericHtml = fastNativeSite || task.siteName === 'gofile';
        const [gdlProbed, genericHtml] = await Promise.all([
          this.probeGalleryMetadata(resolved, [...commonArgs, ...extraCliArgs], task.url, isDirect),
          !skipGenericHtml
            ? probeGenericAlbumHtml(task.url, task.siteName, task.linkCode)
            : Promise.resolve<{ albumName?: string; totalFiles?: number }>({})
        ]);
        if (gdlProbed.siteName && !probed.siteName) probed.siteName = gdlProbed.siteName;
        if (gdlProbed.albumName && !probed.albumName) probed.albumName = gdlProbed.albumName;
        if (gdlProbed.linkCode && !probed.linkCode) probed.linkCode = gdlProbed.linkCode;
        if (gdlProbed.totalFiles && gdlProbed.totalFiles > (probed.totalFiles || 0)) {
          probed.totalFiles = gdlProbed.totalFiles;
        }
        if (gdlProbed.fileSizes) {
          probed.fileSizes = { ...(probed.fileSizes || {}), ...gdlProbed.fileSizes };
        }
        if (
          genericHtml.albumName &&
          (!probed.albumName || probed.albumName.toLowerCase() === task.linkCode.toLowerCase())
        ) {
          probed.albumName = genericHtml.albumName;
        }
        if (genericHtml.totalFiles && genericHtml.totalFiles > (probed.totalFiles || 0)) {
          probed.totalFiles = genericHtml.totalFiles;
        }
      }

      if (filesterInfo.subfolders.length > 0) {
        task.cachedSubfolders = filesterInfo.subfolders.map((s) => ({
          url: s.url,
          relPath: s.relPath,
          fileCount: s.fileCount
        }));
      }
    }

    if (handle.pausedByUser) return;

    if (probed.siteName && !task.siteName) task.siteName = probed.siteName;
    if (probed.albumName) task.albumName = probed.albumName;
    if (probed.linkCode && !task.linkCode) task.linkCode = probed.linkCode;
    if (probed.totalFiles && probed.totalFiles > 0) task.totalFiles = probed.totalFiles;
    if (probed.fileSizes) {
      const knownSum = Object.values(probed.fileSizes).reduce((acc, s) => acc + (s || 0), 0);
      if (knownSum > task.totalBytes) task.totalBytes = knownSum;
    }

    // Update display title & folder name to: [site] albumName (linkCode)
    const nextTitle = formatTaskDisplayTitle(task.siteName, task.albumName, task.linkCode);
    task.title = nextTitle;
    const baseDir = config.general.saveDir || this.store.paths.defaultDownloadsDir;
    const engineSub = config.general.separateByEngine ? task.engine : '';
    const desiredDir = path.join(baseDir, engineSub, sanitizeFolderName(nextTitle));
    if (desiredDir !== task.outputDir) {
      if (fs.existsSync(task.outputDir) && !fs.existsSync(desiredDir)) {
        try {
          fs.renameSync(task.outputDir, desiredDir);
        } catch {
          // keep desiredDir
        }
      }
      task.outputDir = desiredDir;
    }

    fs.mkdirSync(task.outputDir, { recursive: true });
    // Initialize baseline bytes from existing files on disk so resume never reports a fake speed spike!
    const baselineStats = scanDirectoryStats(task.outputDir);
    handle.lastBytes = baselineStats.totalBytes;
    handle.lastTick = Date.now();
    task.downloadedBytes = baselineStats.totalBytes;
    task.completedFiles = baselineStats.files.length;
    this.appendLog(
      task,
      `元数据已解析 -> 网盘: ${task.siteName} | 合集: ${task.albumName || '(默认)'} | 识别码: ${
        task.linkCode || '-'
      } | 预计文件数: ${task.totalFiles || '未知'}`
    );
    this.emit('tasks-updated', this.store.getTasks());

    // 1.5. Fast-path: Pixeldrain /l/ album -> official /api/list/<id>/zip (20+ MB/s, bypasses per-file hotlinking!)
    const pdListMatch =
      task.siteName === 'pixeldrain'
        ? task.url.match(/(?:pixeldrain\.[a-z]+|pixeldra\.in)\/l\/([a-zA-Z0-9_-]+)/i)
        : null;
    if (pdListMatch && resolved.viaPython) {
      const listId = pdListMatch[1];
      const zipUrl = `https://pixeldrain.com/api/list/${listId}/zip`;
      const refererUrl = `https://pixeldrain.com/l/${listId}`;
      const expectedTotalBytes = task.totalBytes || 0;
      const pdArgs = [
        zipUrl,
        refererUrl,
        task.outputDir,
        String(expectedTotalBytes),
        proxyPlan.proxyUrl || ''
      ];

      this.appendLog(task, `Pixeldrain 合集启用官方整包 ZIP 高速通道 -> ${zipUrl}`);
      task.commandPreview = `pixeldrain-zip ${zipUrl}`;
      task.status = 'downloading';
      this.emit('tasks-updated', this.store.getTasks());

      const zipExit = await new Promise<number>((resolveZip) => {
        const pdProc = this.workerPool.dispatch(
          'pixeldrain-zip',
          pdArgs,
          buildWorkerEnvPatch(isDirect),
          1
        );
        if (!pdProc) {
          resolveZip(42);
          return;
        }
        handle.proc = pdProc;

        const onPdData = (chunk: Buffer, isErr: boolean) => {
          if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
          for (const line of decodeChunk(chunk).split(/[\r\n]+/).filter(Boolean)) {
            if (line.startsWith('OMNIDL_WORKER_READY|')) continue;
            if (line.startsWith('OMNIDL_PDZIP|')) {
              const parts = line.split('|');
              const dl = parseInt(parts[1] || '0', 10) || 0;
              const tot = parseInt(parts[2] || '0', 10) || expectedTotalBytes;
              const spd = parseInt(parts[3] || '0', 10) || 0;
              task.status = 'downloading';
              task.downloadedBytes = dl;
              if (tot > 0) {
                task.totalBytes = tot;
                task.progress = Math.min(98, Math.max(1, Math.round((dl / tot) * 100)));
                task.progressIndeterminate = false;
              } else {
                task.progressIndeterminate = true;
              }
              task.speedBytesPerSec = spd;
              task.currentFileName = '整包 ZIP 高速拉取中...';
              if (task.startedAt) task.elapsedMs = Date.now() - task.startedAt;
              this.emit('tasks-updated', this.store.getTasks());
              continue;
            }
            if (line === 'OMNIDL_PDZIP_EXTRACTING') {
              task.progress = 99;
              task.speedBytesPerSec = 0;
              task.currentFileName = '正在自动解压合集文件...';
              this.appendLog(task, '整包下载完成，正在自动解压到任务目录...');
              this.emit('tasks-updated', this.store.getTasks());
              continue;
            }
            if (line.startsWith('OMNIDL_PDZIP_DONE|')) {
              const cnt = parseInt(line.split('|')[1] || '0', 10) || 0;
              this.appendLog(task, `自动解压完成，共释放 ${cnt} 个文件`);
              continue;
            }
            this.appendLog(task, isErr ? `[stderr] ${line}` : line);
            this.emit('tasks-updated', this.store.getTasks());
          }
        };

        pdProc.stdout?.on('data', (c) => onPdData(c, false));
        pdProc.stderr?.on('data', (c) => onPdData(c, true));
        pdProc.on('error', () => resolveZip(42));
        pdProc.on('close', (code) => resolveZip(code ?? 42));
      });

      if (handle.pausedByUser || this.active.get(task.id) !== handle) {
        this.cleanupActive(task.id, handle);
        return;
      }

      if (zipExit === 0) {
        this.cleanupActive(task.id, handle);
        const afterZip = scanDirectoryStats(task.outputDir);
        task.downloadedBytes = afterZip.totalBytes;
        task.fileNames = afterZip.files;
        task.completedFiles = afterZip.files.length;
        task.totalFiles = Math.max(task.totalFiles, afterZip.files.length);
        if (afterZip.firstImage) task.thumbnailPath = afterZip.firstImage;
        if (afterZip.files.length > 0) {
          await this.completeTaskWithPostProcess(task, config);
          return;
        }
      } else {
        this.appendLog(task, '整包 ZIP 通道不可用，自动回退至 gallery-dl 逐个拉取...');
        this.emit('tasks-updated', this.store.getTasks());
      }
    }

    // 2. Build full download command
    const archiveDb = path.join(task.outputDir, '.omnidl-archive.sqlite3');
    const args: string[] = [
      '-D',
      task.outputDir,
      '--download-archive',
      archiveDb,
      '-o',
      'output.progress=true',
      '-o',
      'downloader.progress=0.5',
      '-o',
      'downloader.http.timeout=12',
      '--retries',
      '5',
      ...commonArgs
    ];

    if (config.network.speedLimitEnabled && config.network.speedLimitKBps > 0) {
      args.push('--limit-rate', `${config.network.speedLimitKBps}K`);
    }

    const lowerUrl = task.url.toLowerCase();
    if (lowerUrl.includes('pixiv.net') && config.sites.pixiv.filenameTemplate) {
      args.push('-o', `extractor.pixiv.filename=${config.sites.pixiv.filenameTemplate}`);
    }
    if (lowerUrl.includes('instagram.com')) {
      if (config.sites.instagram.filenameTemplate) {
        args.push('-o', `extractor.instagram.filename=${config.sites.instagram.filenameTemplate}`);
      }
      args.push(
        '-o',
        `extractor.instagram.stories=${config.sites.instagram.includeStories ? 'true' : 'false'}`
      );
    }
    if (lowerUrl.includes('twitter.com') || lowerUrl.includes('x.com')) {
      if (config.sites.twitter.filenameTemplate) {
        args.push('-o', `extractor.twitter.filename=${config.sites.twitter.filenameTemplate}`);
      }
      args.push(
        '-o',
        `extractor.twitter.retweets=${config.sites.twitter.includeRetweets ? 'true' : 'false'}`
      );
    }

    if (config.advanced.excludeExtensions.trim()) {
      const exts = config.advanced.excludeExtensions
        .split(/[,;\s]+/)
        .map((e) => e.replace(/^\./, '').trim().toLowerCase())
        .filter(Boolean);
      if (exts.length > 0) {
        const expr = exts.map((e) => `extension != '${e}'`).join(' and ');
        args.push('--filter', expr);
      }
    }

    if (extraCliArgs.length > 0) args.push(...extraCliArgs);

    // If Filester root contains nested subfolders, run gallery-dl for each discovered subfolder preserving hierarchy
    if (task.siteName === 'filester' && filesterInfo.subfolders.length > 0) {
      this.appendLog(
        task,
        `检测到 Filester 含 ${filesterInfo.subfolders.length} 个子文件夹（预计共 ${filesterInfo.totalFiles} 个文件），开始逐目录拉取...`
      );
      task.status = 'downloading';
      this.emit('tasks-updated', this.store.getTasks());

      const targets: Array<{ url: string; dir: string; label: string }> = [];
      if (filesterInfo.directFileCount > 0) {
        targets.push({ url: task.url, dir: task.outputDir, label: '(根目录)' });
      }
      for (const sub of filesterInfo.subfolders) {
        targets.push({
          url: sub.url,
          dir: path.join(task.outputDir, sub.relPath),
          label: sub.relPath
        });
      }

      let liveFilePct: number | null = null;
      handle.pollTimer = setInterval(() => {
        if (handle.pausedByUser || this.active.get(task.id) !== handle) {
          if (handle.pollTimer) clearInterval(handle.pollTimer);
          return;
        }
        const now = Date.now();
        const stats = scanDirectoryStats(task.outputDir);
        const dtSec = Math.max(0.2, (now - handle.lastTick) / 1000);
        const deltaBytes = Math.max(0, stats.totalBytes - handle.lastBytes);

        task.downloadedBytes = stats.totalBytes;
        if (deltaBytes > 0) {
          task.speedBytesPerSec = Math.round(deltaBytes / dtSec);
          handle.lastSpeedUpdateAt = now;
        } else if (!handle.lastSpeedUpdateAt || now - handle.lastSpeedUpdateAt > 2200) {
          task.speedBytesPerSec = 0;
        }
        task.completedFiles = stats.files.length;
        if (task.totalFiles > 0 && stats.files.length > task.totalFiles) {
          task.totalFiles = stats.files.length;
        }
        task.fileNames = stats.files;
        if (stats.firstImage && !task.thumbnailPath) task.thumbnailPath = stats.firstImage;
        if (task.startedAt) task.elapsedMs = now - task.startedAt;
        if (liveFilePct !== null) {
          task.progress = liveFilePct;
          task.progressIndeterminate = false;
        } else if (stats.activePartName) {
          task.currentFileName = stats.activePartName;
          task.progressIndeterminate = true;
        } else if (task.totalFiles > 0) {
          task.progress = Math.min(99, Math.round((task.completedFiles / task.totalFiles) * 100));
          task.progressIndeterminate = false;
        }

        handle.lastBytes = stats.totalBytes;
        handle.lastTick = now;
        this.emit('tasks-updated', this.store.getTasks());
      }, 800);

      const doneSubs = new Set(task.completedSubfolderUrls || []);
      const pendingTargets = targets
        .map((tgt, idx) => ({ tgt, idx }))
        .filter(({ tgt, idx }) => {
          if (doneSubs.has(tgt.url)) {
            this.appendLog(task, `[子目录 ${idx + 1}/${targets.length}] 已完成，跳过: ${tgt.label}`);
            return false;
          }
          return true;
        });

      const subConcurrency = Math.min(
        4,
        Math.max(1, config.network.maxThreadsPerTask || 2),
        Math.max(1, pendingTargets.length)
      );
      handle.procs = [];
      let cursor = 0;

      const runOneSubWorker = async () => {
        while (cursor < pendingTargets.length && !handle.pausedByUser) {
          const item = pendingTargets[cursor++];
          const { tgt, idx } = item;
          fs.mkdirSync(tgt.dir, { recursive: true });
          const subArgs = [...args];
          const dIdx = subArgs.indexOf('-D');
          if (dIdx >= 0 && dIdx + 1 < subArgs.length) subArgs[dIdx + 1] = tgt.dir;
          subArgs.push(tgt.url);

          task.commandPreview = `"${resolved.path}" ${subArgs.join(' ')}`;
          this.appendLog(task, `[子目录 ${idx + 1}/${targets.length}] ${tgt.label} -> ${tgt.url}`);
          this.emit('tasks-updated', this.store.getTasks());

          const subExitCode = await new Promise<number>((resolveSub) => {
            const subProc = this.spawnEngineProcess('gallery-dl', resolved, subArgs, config, isDirect);
            handle.procs!.push(subProc);
            const onSubOut = (chunk: Buffer, isErr: boolean) => {
              if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
              for (const line of decodeChunk(chunk).split(/[\r\n]+/).filter(Boolean)) {
                if (line.startsWith('OMNIDL_WORKER_READY|')) continue;
                const prog = parseGalleryProgressLine(line);
                if (prog) {
                  if (prog.pct !== undefined) {
                    liveFilePct = prog.pct;
                    task.progress = prog.pct;
                    task.progressIndeterminate = false;
                  }
                  if (prog.speedBytes !== undefined) {
                    task.speedBytesPerSec = prog.speedBytes;
                    handle.lastSpeedUpdateAt = Date.now();
                  }
                  this.emit('tasks-updated', this.store.getTasks());
                  continue;
                }
                this.appendLog(task, isErr ? `[stderr] ${line}` : line);
                const trimmed = line.replace(/^#\s*/, '').trim();
                if (trimmed && !isErr && (trimmed.includes(path.sep) || trimmed.includes('/'))) {
                  task.currentFileName = path.basename(trimmed);
                  liveFilePct = null;
                }
              }
            };
            subProc.stdout?.on('data', (c) => onSubOut(c, false));
            subProc.stderr?.on('data', (c) => onSubOut(c, true));
            subProc.on('error', (err) => {
              this.appendLog(task, `[子目录错误] ${err.message}`);
              resolveSub(1);
            });
            subProc.on('close', (code) => {
              handle.procs = (handle.procs || []).filter((p) => p !== subProc);
              resolveSub(code ?? 1);
            });
          });

          if (!handle.pausedByUser && subExitCode === 0) {
            doneSubs.add(tgt.url);
            task.completedSubfolderUrls = Array.from(doneSubs);
            this.scheduleSave();
          }
        }
      };

      await Promise.all(Array.from({ length: subConcurrency }, () => runOneSubWorker()));

      const wasPaused = handle.pausedByUser || this.active.get(task.id) !== handle;
      this.cleanupActive(task.id, handle);
      if (wasPaused) return;

      const finalStats = scanDirectoryStats(task.outputDir);
      task.downloadedBytes = finalStats.totalBytes;
      task.fileNames = finalStats.files;
      task.completedFiles = finalStats.files.length;
      task.totalFiles = Math.max(task.totalFiles, finalStats.files.length);
      if (finalStats.firstImage) task.thumbnailPath = finalStats.firstImage;

      if (finalStats.files.length > 0) {
        await this.completeTaskWithPostProcess(task, config);
      } else {
        this.failTask(task, 'Filester 子目录均未下载到文件（请点「信息」查看日志）');
      }
      return;
    }

    args.push(task.url);

    task.commandPreview = `"${resolved.path}" ${args.join(' ')}`;
    this.appendLog(task, `启动命令: ${task.commandPreview}`);

    const proc = this.spawnEngineProcess('gallery-dl', resolved, args, config, isDirect);
    handle.proc = proc;

    let singleLivePct: number | null = null;
    let singleLiveCurBytes = 0;
    let sawHotlinkWarning = false;
    handle.pollTimer = setInterval(() => {
      if (handle.pausedByUser || this.active.get(task.id) !== handle) {
        if (handle.pollTimer) clearInterval(handle.pollTimer);
        if (handle.proc && !handle.proc.killed) this.killProcessTree(handle.proc);
        return;
      }
      const now = Date.now();
      const stats = scanDirectoryStats(task.outputDir);
      const dtSec = Math.max(0.2, (now - handle.lastTick) / 1000);
      const deltaBytes = Math.max(0, stats.totalBytes - handle.lastBytes);

      if (task.status === 'parsing' && (stats.totalBytes > 0 || stats.activePartName || stats.files.length > 0)) {
        task.status = 'downloading';
      }
      task.downloadedBytes = stats.totalBytes + (singleLiveCurBytes > 0 ? singleLiveCurBytes : 0);
      if (deltaBytes > 0) {
        task.speedBytesPerSec = Math.round(deltaBytes / dtSec);
        handle.lastSpeedUpdateAt = now;
      } else if (!handle.lastSpeedUpdateAt || now - handle.lastSpeedUpdateAt > 2200) {
        task.speedBytesPerSec = 0;
      }
      task.completedFiles = stats.files.length;
      if (task.totalFiles > 0 && stats.files.length > task.totalFiles) {
        task.totalFiles = stats.files.length;
      }
      task.fileNames = stats.files;
      if (stats.firstImage && !task.thumbnailPath) {
        task.thumbnailPath = stats.firstImage;
      }
      if (task.startedAt) {
        task.elapsedMs = now - task.startedAt;
      }
      if (singleLivePct !== null) {
        task.progress = singleLivePct;
        task.progressIndeterminate = false;
      } else if (stats.activePartName) {
        task.currentFileName = stats.activePartName;
        const expected = probed.fileSizes?.[stats.activePartName] || 0;
        if (expected > 0 && stats.activePartBytes !== undefined) {
          task.progress = Math.min(99, Math.round((stats.activePartBytes / expected) * 100));
          task.progressIndeterminate = false;
        } else {
          task.progressIndeterminate = true;
        }
      } else if (task.totalFiles > 0) {
        task.progress = Math.min(99, Math.round((task.completedFiles / task.totalFiles) * 100));
        task.progressIndeterminate = false;
      }

      handle.lastBytes = stats.totalBytes;
      handle.lastTick = now;
      this.emit('tasks-updated', this.store.getTasks());
    }, 800);

    const onOutput = (chunk: Buffer, isErr: boolean) => {
      if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
      const lines = decodeChunk(chunk).split(/[\r\n]+/).filter(Boolean);
      for (const line of lines) {
        if (line.startsWith('OMNIDL_WORKER_READY|')) continue;
        const prog = parseGalleryProgressLine(line);
        if (prog) {
          if (task.status === 'parsing') task.status = 'downloading';
          if (prog.pct !== undefined) {
            singleLivePct = prog.pct;
            task.progress = prog.pct;
            task.progressIndeterminate = false;
          }
          if (prog.curBytes !== undefined) {
            singleLiveCurBytes = prog.curBytes;
            const diskStats = scanDirectoryStats(task.outputDir);
            task.downloadedBytes = diskStats.totalBytes + prog.curBytes;
          }
          if (prog.totBytes && prog.totBytes > 0 && task.totalFiles <= 1 && task.completedFiles <= 1) {
            task.totalBytes = Math.max(task.totalBytes, prog.totBytes);
          } else if (task.totalFiles > 1 || task.completedFiles > 1) {
            task.totalBytes = 0;
          }
          if (prog.speedBytes !== undefined) {
            task.speedBytesPerSec = prog.speedBytes;
            handle.lastSpeedUpdateAt = Date.now();
          }
          continue;
        }
        if (task.status === 'parsing') task.status = 'downloading';
        if (isErr && /hotlinking/i.test(line)) sawHotlinkWarning = true;
        this.appendLog(task, isErr ? `[stderr] ${line}` : line);

        const trimmed = line.replace(/^#\s*/, '').trim();
        if (trimmed && !isErr && (trimmed.includes(path.sep) || trimmed.includes('/'))) {
          task.currentFileName = path.basename(trimmed);
          singleLivePct = null;
          singleLiveCurBytes = 0;
        }
      }
      this.emit('tasks-updated', this.store.getTasks());
    };

    proc.stdout?.on('data', (d) => onOutput(d, false));
    proc.stderr?.on('data', (d) => onOutput(d, true));

    proc.on('error', (err) => {
      const isCurrent = this.active.get(task.id) === handle;
      this.cleanupActive(task.id, handle);
      if (!isCurrent || handle.pausedByUser) return;
      this.failTask(task, `启动 gallery-dl 失败: ${err.message}`);
    });

    proc.on('close', async (code) => {
      const wasPaused = handle.pausedByUser || this.active.get(task.id) !== handle;
      this.cleanupActive(task.id, handle);
      if (wasPaused) return;

      const stats = scanDirectoryStats(task.outputDir);
      task.downloadedBytes = stats.totalBytes;
      task.fileNames = stats.files;
      task.completedFiles = stats.files.length;
      task.totalFiles = Math.max(task.totalFiles, stats.files.length);
      if (stats.firstImage) task.thumbnailPath = stats.firstImage;

      if (code === 0 && stats.files.length > 0) {
        await this.completeTaskWithPostProcess(task, config);
      } else if (code === 0 && stats.files.length === 0) {
        if (task.siteName === 'filester') {
          this.appendLog(task, 'gallery-dl 未返回文件，自动切换至内置 Filester 原生下载器...');
          const abortCtrl = new AbortController();
          const fbHandle: ActiveProcess = { abortController: abortCtrl, lastBytes: 0, lastTick: Date.now() };
          this.active.set(task.id, fbHandle);
          try {
            const count = await runNativeFilesterFallback(
              task.url,
              task.outputDir,
              {
                log: (msg) => {
                  this.appendLog(task, msg);
                  this.emit('tasks-updated', this.store.getTasks());
                },
                onTotals: (tot, alb) => {
                  task.totalFiles = tot;
                  if (alb && !task.albumName) {
                    task.albumName = alb;
                    task.title = formatTaskDisplayTitle(task.siteName, alb, task.linkCode);
                  }
                  this.emit('tasks-updated', this.store.getTasks());
                },
                onFileProgress: (fname, dl, tot, comp) => {
                  task.status = 'downloading';
                  task.currentFileName = fname;
                  task.completedFiles = comp;
                  if (tot > 0) task.progress = Math.min(99, Math.round((dl / tot) * 100));
                  this.emit('tasks-updated', this.store.getTasks());
                }
              },
              abortCtrl.signal
            );
            this.cleanupActive(task.id, fbHandle);
            const after = scanDirectoryStats(task.outputDir);
            task.downloadedBytes = after.totalBytes;
            task.fileNames = after.files;
            task.completedFiles = after.files.length;
            if (after.firstImage) task.thumbnailPath = after.firstImage;
            if (count > 0 && after.files.length > 0) {
              await this.completeTaskWithPostProcess(task, config);
              return;
            }
          } catch (fbErr: any) {
            this.cleanupActive(task.id, fbHandle);
            this.appendLog(task, `[Filester 原生回退异常] ${fbErr?.message || fbErr}`);
          }
        }
        this.failTask(
          task,
          '未解析到可下载文件（可能链接已失效、需要密码/Cookies，或站点暂未适配，请点「信息」查看日志）'
        );
      } else {
        if (sawHotlinkWarning) {
          this.failTask(
            task,
            `部分文件被网盘触发防盗链限制（已下 ${stats.files.length} 个文件，请点「信息」查看日志）`
          );
        } else {
          this.failTask(task, `gallery-dl 退出码 ${code}（请点「信息」查看详细日志）`);
        }
      }
    });
  }

  private async runYtDlp(task: TaskItem, config: AppConfig): Promise<void> {
    const resolved = this.engines.resolveBinary('yt-dlp', config);
    if (!resolved.path) {
      this.failTask(
        task,
        '未找到 yt-dlp 可执行文件。请在「首选项 -> 引擎与插件」指定路径，或运行 scripts/fetch-engines.ps1 下载。'
      );
      return;
    }

    const handle: ActiveProcess = {
      lastBytes: 0,
      lastTick: Date.now()
    };
    this.active.set(task.id, handle);

    const decision = routeUrl(task.url, config);
    const proxyPlan = await resolveEffectiveProxy(task, config, decision.proxyPolicy);
    if (handle.pausedByUser) return;
    const isDirect = proxyPlan.mode === 'direct';
    this.appendLog(task, `连接方式: ${proxyPlan.label}`);

    const ffmpeg = this.engines.resolveBinary('ffmpeg', config);
    const yt = config.sites.youtube;
    const args: string[] = [
      '--encoding',
      'utf-8',
      '--continue',
      '--retries',
      '5',
      '--fragment-retries',
      '5',
      '--newline',
      '--no-colors',
      '--progress-template',
      'download:OMNIDL_PROG|%(progress._percent_str)s|%(progress.speed)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(info.playlist_index)s|%(info.playlist_count)s|%(info.title)#j',
      '-P',
      task.outputDir,
      '-o',
      yt.filenameTemplate || '%(title)s (%(id)s).%(ext)s',
      '--concurrent-fragments',
      String(Math.min(16, Math.max(1, config.network.maxThreadsPerTask || 4)))
    ];

    if (ffmpeg.path) {
      args.push('--ffmpeg-location', path.dirname(ffmpeg.path));
    }

    if (isDirect) {
      args.push('--proxy', '');
    } else if (proxyPlan.proxyUrl) {
      args.push('--proxy', proxyPlan.proxyUrl);
    }

    if (this.store.hasCookies()) {
      args.push('--cookies', this.store.paths.cookiesPath);
    }
    if (config.network.cookiesFromFirefox) {
      args.push('--cookies-from-browser', 'firefox');
    }

    if (config.network.speedLimitEnabled && config.network.speedLimitKBps > 0) {
      args.push('--limit-rate', `${config.network.speedLimitKBps}K`);
    }

    if (yt.format === 'mp3' || yt.format === 'm4a') {
      args.push('-x', '--audio-format', yt.format);
    } else {
      const heightFilter = yt.resolution !== 'best' ? `[height<=${yt.resolution}]` : '';
      args.push(
        '-f',
        `bestvideo${heightFilter}+bestaudio/best${heightFilter}/best`,
        '--merge-output-format',
        yt.format
      );
    }

    if (yt.downloadSubtitles) {
      args.push('--write-subs', '--sub-langs', yt.subtitleLangs || 'zh-Hans,en');
    }
    if (yt.downloadThumbnail) args.push('--write-thumbnail');
    if (yt.addChapters) args.push('--embed-chapters');
    if (!yt.setModifiedToUploadDate) args.push('--no-mtime');

    if (decision.extraArgs.trim()) {
      args.push(...splitCliArgs(decision.extraArgs));
    }

    args.push(task.url);

    task.commandPreview = `"${resolved.path}" ${args.join(' ')}`;
    this.appendLog(task, `启动命令: ${task.commandPreview}`);

    const proc = this.spawnEngineProcess('yt-dlp', resolved, args, config, isDirect);
    handle.proc = proc;

    const handleLine = (line: string, isErr: boolean) => {
      if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
      if (line.startsWith('OMNIDL_WORKER_READY|')) return;
      if (line.startsWith('OMNIDL_PROG|')) {
        const parts = line.split('|');
        const pctStr = (parts[1] || '').replace('%', '').trim();
        const speedNum = parseFloat(parts[2] || '0');
        const dlBytes = parseInt(parts[3] || '0', 10);
        const totBytes = parseInt(parts[4] || '0', 10);
        const plIdx = parseInt(parts[5] || '0', 10);
        const plCnt = parseInt(parts[6] || '0', 10);
        let title = parts.slice(7).join('|').trim();
        if (title.startsWith('"') && title.endsWith('"')) {
          try {
            title = String(JSON.parse(title));
          } catch {
            // keep raw
          }
        }

        task.status = 'downloading';
        if (!Number.isNaN(parseFloat(pctStr))) task.progress = Math.min(100, parseFloat(pctStr));
        if (!Number.isNaN(speedNum)) task.speedBytesPerSec = Math.round(speedNum);
        if (!Number.isNaN(dlBytes)) task.downloadedBytes = dlBytes;
        if (!Number.isNaN(totBytes)) task.totalBytes = totBytes;
        if (!Number.isNaN(plCnt) && plCnt > 0) {
          task.totalFiles = plCnt;
          task.completedFiles = Math.max(0, (Number.isNaN(plIdx) ? 1 : plIdx) - 1);
        } else {
          task.totalFiles = 1;
        }
        if (title && title !== 'NA') {
          task.albumName = title;
          task.title = formatTaskDisplayTitle(task.siteName, title, task.linkCode);
        }
        if (task.startedAt) task.elapsedMs = Date.now() - task.startedAt;
        this.emit('tasks-updated', this.store.getTasks());
        return;
      }
      this.appendLog(task, isErr ? `[stderr] ${line}` : line);
      this.emit('tasks-updated', this.store.getTasks());
    };

    proc.stdout?.on('data', (chunk: Buffer) => {
      for (const l of decodeChunk(chunk).split(/\r?\n/).filter(Boolean)) handleLine(l, false);
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      for (const l of decodeChunk(chunk).split(/\r?\n/).filter(Boolean)) handleLine(l, true);
    });

    proc.on('error', (err) => {
      const isCurrent = this.active.get(task.id) === handle;
      this.cleanupActive(task.id, handle);
      if (!isCurrent || handle.pausedByUser) return;
      this.failTask(task, `启动 yt-dlp 失败: ${err.message}`);
    });

    proc.on('close', async (code) => {
      const wasPaused = handle.pausedByUser || this.active.get(task.id) !== handle;
      this.cleanupActive(task.id, handle);
      if (wasPaused) return;

      const stats = scanDirectoryStats(task.outputDir);
      task.downloadedBytes = Math.max(task.downloadedBytes, stats.totalBytes);
      task.fileNames = stats.files;
      task.completedFiles = stats.files.length;
      task.totalFiles = Math.max(1, stats.files.length);
      if (stats.firstImage) task.thumbnailPath = stats.firstImage;

      if (code === 0 && stats.files.length > 0) {
        await this.completeTaskWithPostProcess(task, config);
      } else if (code === 0) {
        this.failTask(task, 'yt-dlp 未下载到任何文件（请点「信息」查看日志）');
      } else {
        this.failTask(task, `yt-dlp 退出码 ${code}（请点「信息」查看详细日志）`);
      }
    });
  }

  private async runAria2(task: TaskItem, config: AppConfig): Promise<void> {
    const btPy = this.engines.resolveBtPython();
    const resolved = this.engines.resolveBinary('aria2c', config);
    if (!btPy && !resolved.path) {
      this.failTask(
        task,
        '未找到 BT 下载引擎（libtorrent / aria2c）。请在「首选项 -> 引擎与插件」检查引擎状态。'
      );
      return;
    }

    const handle: ActiveProcess = {
      lastBytes: 0,
      lastTick: Date.now()
    };
    this.active.set(task.id, handle);

    const decision = routeUrl(task.url, config);
    const proxyPlan = await resolveEffectiveProxy(task, config, decision.proxyPolicy);
    if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
    const isDirect = proxyPlan.mode === 'direct';
    this.appendLog(task, `连接方式: ${proxyPlan.label}（P2P 默认直连防机场风控）`);

    const trackersList = await getBtTrackersList();
    const trackers = trackersList.join(',');
    if (handle.pausedByUser || this.active.get(task.id) !== handle) return;

    // Auto-shorten legacy long outer folder paths from earlier versions unless user customized the folder name
    if (!task.customFolderRenamed && task.outputDir.length > 95) {
      const baseDir = config.general.saveDir || this.store.paths.defaultDownloadsDir;
      const engineSub = config.general.separateByEngine ? (task.engine === 'aria2' ? 'bt' : task.engine) : '';
      const shortDir = path.join(baseDir, engineSub, sanitizeFolderName(`[bt] ${task.linkCode || task.id}`));
      if (shortDir !== task.outputDir) {
        task.outputDir = shortDir;
        fs.mkdirSync(task.outputDir, { recursive: true });
      }
    }

    const dhtFile = path.join(this.store.paths.dataDir, 'aria2-dht.dat');
    let targetInput = task.url.startsWith('file://')
      ? decodeURIComponent(task.url.replace(/^file:\/\/\/*/i, ''))
      : task.url;
    let savedTempTorrentPath: string | null = null;

    // Stage 1: For magnet links, fetch .torrent metadata first so we can auto-shorten >230-char internal paths
    if (/^magnet:\?/i.test(targetInput)) {
      const existingTorrent = fs
        .readdirSync(task.outputDir)
        .find((f) => f.toLowerCase().endsWith('.torrent'));
      if (existingTorrent) {
        savedTempTorrentPath = path.join(task.outputDir, existingTorrent);
        targetInput = savedTempTorrentPath;
        this.appendLog(task, `复用已缓存的种子元数据: ${existingTorrent}`);
      } else {
        this.appendLog(task, `正在拉取磁力种子元数据（已注入 ${trackersList.length} 个公共 Tracker）...`);
        this.emit('tasks-updated', this.store.getTasks());

        let ltMetaOk = false;
        const ltDhtPath = path.join(this.store.paths.dataDir, 'lt-dht.state');
        if (btPy && isDirect) {
          const ltMetaCfg = JSON.stringify({
            magnet: targetInput,
            outputDir: task.outputDir,
            dhtStatePath: ltDhtPath,
            trackers: trackersList,
            timeoutSec: 75
          });
          const ltCode = await new Promise<number>((resolveLt) => {
            const mp = spawn(btPy.exe, ['-u', btPy.script, 'metadata', ltMetaCfg], {
              env: buildChildEnv(true),
              windowsHide: true
            });
            handle.proc = mp;
            const onLtOut = (chunk: Buffer) => {
              if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
              for (const raw of decodeChunk(chunk).split(/[\r\n]+/).filter(Boolean)) {
                if (raw.startsWith('OMNIDL_BT_META_PEERS|')) {
                  const pCnt = raw.split('|')[1] || '0';
                  task.currentFileName = `libtorrent 检索元数据 (节点: ${pCnt})`;
                  this.emit('tasks-updated', this.store.getTasks());
                } else if (raw.startsWith('OMNIDL_BT_META_OK|')) {
                  ltMetaOk = true;
                }
              }
            };
            mp.stdout?.on('data', onLtOut);
            mp.on('close', (c) => resolveLt(c ?? 1));
            mp.on('error', () => resolveLt(88));
          });
          if (ltCode === 0 && ltMetaOk) {
            this.appendLog(task, 'libtorrent 已高速获取种子元数据');
          }
        }

        if (!ltMetaOk && !handle.pausedByUser && this.active.get(task.id) === handle && resolved.path) {
          const metaArgs: string[] = [
            '--dir',
            task.outputDir,
            '--bt-metadata-only=true',
            '--bt-save-metadata=true',
            '--enable-dht=true',
            '--enable-dht6=true',
            `--dht-file-path=${dhtFile}`,
            '--enable-peer-exchange=true',
            '--bt-enable-lpd=true',
            '--bt-max-peers=120',
            '--peer-agent=qBittorrent/4.6.5',
            '--peer-id-prefix=-qB4650-',
            '--summary-interval=1',
            '--console-log-level=notice',
            '--human-readable=false',
            `--bt-tracker=${trackers}`
          ];
          if (!isDirect && proxyPlan.proxyUrl) {
            metaArgs.push(`--all-proxy=${proxyPlan.proxyUrl}`);
          }
          metaArgs.push(targetInput);

          await new Promise<void>((resolveMeta) => {
            const metaProc = spawn(resolved.path, metaArgs, {
              env: buildChildEnv(isDirect),
              windowsHide: true
            });
            handle.proc = metaProc;
            const onMetaData = (chunk: Buffer) => {
              if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
              for (const raw of decodeChunk(chunk).split(/[\r\n]+/)) {
                const clean = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
                const pm = clean.match(/CN:(\d+)/i);
                if (pm) {
                  task.currentFileName = `检索元数据 (节点: ${pm[1]})`;
                  this.emit('tasks-updated', this.store.getTasks());
                }
              }
            };
            metaProc.stdout?.on('data', onMetaData);
            metaProc.stderr?.on('data', onMetaData);
            metaProc.on('close', () => resolveMeta());
            metaProc.on('error', () => resolveMeta());
          });
        }

        if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
        const foundTorrent = fs
          .readdirSync(task.outputDir)
          .find((f) => f.toLowerCase().endsWith('.torrent'));
        if (foundTorrent) {
          savedTempTorrentPath = path.join(task.outputDir, foundTorrent);
          targetInput = savedTempTorrentPath;
          this.appendLog(task, `已获取种子元数据: ${foundTorrent}`);
        }
      }
    }

    // Stage 2: Parse .torrent file list; pause for user file-selection if not yet confirmed
    let indexOutArgs: string[] = [];
    if (targetInput.toLowerCase().endsWith('.torrent') && fs.existsSync(targetInput)) {
      const parsedList = parseTorrentFileList(targetInput);
      if (parsedList?.name && (!task.albumName || task.albumName === task.linkCode)) {
        task.albumName = parsedList.name;
        task.title = formatTaskDisplayTitle(task.siteName, parsedList.name, task.linkCode);
      }

      if (parsedList && parsedList.files.length >= 1 && !task.torrentFileSelectionConfirmed) {
        this.cleanupActive(task.id, handle);
        task.status = 'paused';
        task.speedBytesPerSec = 0;
        task.currentFileName = '等待选择下载文件...';
        this.appendLog(task, `已解析种子文件清单（共 ${parsedList.files.length} 个文件），等待确认勾选...`);
        this.scheduleSave();
        this.emit('tasks-updated', this.store.getTasks());
        this.emit('torrent-selection-required', {
          taskId: task.id,
          title: task.albumName || task.title,
          files: parsedList.files
        });
        return;
      }

      const shortened = buildShortIndexOutArgs(targetInput, task.outputDir, 230);
      indexOutArgs = shortened.indexOutArgs;
      if (shortened.renamedCount > 0) {
        this.appendLog(
          task,
          `检测到 ${shortened.renamedCount} 个超长文件路径（超 Windows 260 字符限制），已自动精简输出文件名`
        );
      }

      // Fast-path: use qBittorrent-grade libtorrent (omnidl-bt.exe) with uTP + UPnP + 100+ trackers
      if (btPy && isDirect) {
        const ltDhtPath = path.join(this.store.paths.dataDir, 'lt-dht.state');
        const ltCfg = JSON.stringify({
          torrentPath: targetInput,
          outputDir: task.outputDir,
          dhtStatePath: ltDhtPath,
          trackers: trackersList,
          selectedIndices: task.selectedFileIndices || [],
          renameMap: shortened.renameMap || {},
          flattenRoot: !!task.customFolderRenamed,
          cacheMB: config.network.p2pCacheMB || 512,
          speedLimitKBps:
            config.network.speedLimitEnabled && config.network.speedLimitKBps > 0
              ? config.network.speedLimitKBps
              : 0,
          uploadLimitKBps: config.network.uploadSpeedLimitEnabled
            ? Math.max(0, Number(config.network.uploadSpeedLimitKBps || 0))
            : -1
        });
        task.commandPreview = `"${btPy.exe}" omnidl_bt.py download (${trackersList.length} trackers, uTP+UPnP)`;
        this.appendLog(
          task,
          `启动 libtorrent 高速 BT 内核（uTP 穿透 + UPnP + ${trackersList.length} Trackers）-> ${task.outputDir}`
        );
        this.emit('tasks-updated', this.store.getTasks());

        const ltExit = await new Promise<number>((resolveLt) => {
          const ltProc = spawn(btPy.exe, ['-u', btPy.script, 'download', ltCfg], {
            env: buildChildEnv(true),
            windowsHide: true
          });
          handle.proc = ltProc;
          const onLtOut = (chunk: Buffer, isErr: boolean) => {
            if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
            for (const line of decodeChunk(chunk).split(/[\r\n]+/).filter(Boolean)) {
              if (line.startsWith('OMNIDL_BT_PROG|')) {
                const p = line.split('|');
                const dl = parseInt(p[1] || '0', 10) || 0;
                const tot = parseInt(p[2] || '0', 10) || 0;
                const pct = parseInt(p[3] || '0', 10) || 0;
                const spd = parseInt(p[4] || '0', 10) || 0;
                const peers = parseInt(p[5] || '0', 10) || 0;
                const seeds = parseInt(p[6] || '0', 10) || 0;
                task.status = 'downloading';
                task.downloadedBytes = dl;
                if (tot > 0) task.totalBytes = tot;
                task.progress = Math.min(99, pct);
                task.progressIndeterminate = false;
                task.speedBytesPerSec = spd;
                task.currentFileName = `节点: ${peers} (做种: ${seeds})`;
                if (task.startedAt) task.elapsedMs = Date.now() - task.startedAt;
                this.emit('tasks-updated', this.store.getTasks());
                continue;
              }
              if (line === 'OMNIDL_BT_DONE' || line.startsWith('OMNIDL_BT_STARTED|')) continue;
              this.appendLog(task, isErr ? `[stderr] ${line}` : line);
              this.emit('tasks-updated', this.store.getTasks());
            }
          };
          ltProc.stdout?.on('data', (c) => onLtOut(c, false));
          ltProc.stderr?.on('data', (c) => onLtOut(c, true));
          ltProc.on('error', () => resolveLt(88));
          ltProc.on('close', (c) => resolveLt(c ?? 1));
        });

        const wasPaused = handle.pausedByUser || this.active.get(task.id) !== handle;
        if (wasPaused) {
          this.cleanupActive(task.id, handle);
          return;
        }
        if (ltExit === 0) {
          this.cleanupActive(task.id, handle);
          if (savedTempTorrentPath && fs.existsSync(savedTempTorrentPath)) {
            try {
              fs.unlinkSync(savedTempTorrentPath);
            } catch {
              // ignore
            }
          }
          const stats = scanDirectoryStats(task.outputDir);
          const mediaFiles = stats.files.filter((f) => !f.endsWith('.aria2') && !f.endsWith('.torrent'));
          task.downloadedBytes = Math.max(task.downloadedBytes, stats.totalBytes);
          task.fileNames = mediaFiles;
          task.completedFiles = mediaFiles.length;
          task.totalFiles = Math.max(1, mediaFiles.length);
          if (stats.firstImage) task.thumbnailPath = stats.firstImage;
          await this.completeTaskWithPostProcess(task, config);
          return;
        }
        if (ltExit !== 88) {
          this.cleanupActive(task.id, handle);
          this.failTask(task, `libtorrent 退出码 ${ltExit}（请点「信息」查看日志）`);
          return;
        }
        this.appendLog(task, 'libtorrent 不可用，自动回退至 aria2c 引擎...');
      }
    }

    if (!resolved.path) {
      this.cleanupActive(task.id, handle);
      this.failTask(task, '未找到 aria2c.exe 备用引擎。');
      return;
    }

    const args: string[] = [
      '--dir',
      task.outputDir,
      '--seed-time=0',
      '--enable-dht=true',
      '--enable-dht6=true',
      `--dht-file-path=${dhtFile}`,
      '--enable-peer-exchange=true',
      '--bt-enable-lpd=true',
      '--bt-max-peers=120',
      '--bt-request-peer-speed-limit=0',
      '--peer-agent=qBittorrent/4.6.5',
      '--peer-id-prefix=-qB4650-',
      '--bt-save-metadata=false',
      '--follow-torrent=true',
      '--continue=true',
      '--allow-overwrite=true',
      '--auto-file-renaming=false',
      '--file-allocation=trunc',
      '--summary-interval=1',
      '--console-log-level=notice',
      '--human-readable=false',
      '--show-console-readout=true',
      '--max-connection-per-server=8',
      '--split=8',
      `--bt-tracker=${trackers}`,
      ...indexOutArgs
    ];

    if (task.selectedFileIndices && task.selectedFileIndices.length > 0) {
      args.push(`--select-file=${task.selectedFileIndices.join(',')}`);
    }

    if (!isDirect && proxyPlan.proxyUrl) {
      args.push(`--all-proxy=${proxyPlan.proxyUrl}`);
    }
    if (config.network.speedLimitEnabled && config.network.speedLimitKBps > 0) {
      args.push(`--max-overall-download-limit=${config.network.speedLimitKBps}K`);
    }
    if (config.network.uploadSpeedLimitEnabled) {
      const ulK = Math.max(0, Number(config.network.uploadSpeedLimitKBps || 0));
      args.push(`--max-overall-upload-limit=${ulK}K`);
    } else {
      args.push('--max-overall-upload-limit=1024K');
    }
    if (decision.extraArgs.trim()) {
      args.push(...splitCliArgs(decision.extraArgs));
    }

    args.push(targetInput);

    task.commandPreview = `"${resolved.path}" ${args.filter((a) => !a.startsWith('--bt-tracker=')).join(' ')} --bt-tracker=(builtin)`;
    this.appendLog(task, `启动 aria2c BT/磁力下载 -> ${task.outputDir}`);
    this.emit('tasks-updated', this.store.getTasks());

    const proc = spawn(resolved.path, args, {
      env: buildChildEnv(isDirect),
      windowsHide: true
    });
    handle.proc = proc;

    let sawMetadataOnly = /^magnet:\?/i.test(task.url);
    const handleAriaLine = (rawLine: string, isErr: boolean) => {
      if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
      const line = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (!line) return;

      if (line.includes('[MEMORY][METADATA]')) {
        if (line.includes('Download complete:')) {
          sawMetadataOnly = false;
          this.appendLog(task, '已获取磁力种子元数据，开始下载正片文件...');
          this.emit('tasks-updated', this.store.getTasks());
        }
        return;
      }

      const prog = parseAria2ProgressLine(line);
      if (prog) {
        if (sawMetadataOnly && (prog.total || 0) < 100 * 1024) {
          if (prog.peers !== undefined) {
            task.currentFileName = `检索元数据 (节点: ${prog.peers})`;
            this.emit('tasks-updated', this.store.getTasks());
          }
          return;
        }
        sawMetadataOnly = false;
        task.status = 'downloading';
        if (prog.downloaded !== undefined) task.downloadedBytes = prog.downloaded;
        if (prog.total !== undefined && prog.total > 0) task.totalBytes = prog.total;
        if (prog.pct !== undefined) {
          task.progress = prog.pct;
          task.progressIndeterminate = false;
        }
        if (prog.speed !== undefined) task.speedBytesPerSec = prog.speed;
        if (prog.peers !== undefined) {
          task.currentFileName = `连接节点: ${prog.peers}`;
        }
        if (task.startedAt) task.elapsedMs = Date.now() - task.startedAt;
        this.emit('tasks-updated', this.store.getTasks());
        return;
      }

      if (
        line.startsWith('***') ||
        line.startsWith('FILE:') ||
        /^={5,}$/.test(line) ||
        /^-{5,}$/.test(line) ||
        /^\[#\w+\s+\d+B\/\d+B/.test(line)
      ) {
        return;
      }

      if (line.includes('Download complete:')) {
        const completedPath = line.split('Download complete:').pop()?.trim() || '';
        if (completedPath && !completedPath.endsWith('.torrent')) {
          const base = path.basename(completedPath);
          if (!task.albumName || task.albumName === task.linkCode) {
            task.albumName = base;
            task.title = formatTaskDisplayTitle(task.siteName, base, task.linkCode);
          }
        }
      }
      this.appendLog(task, isErr ? `[stderr] ${line}` : line);
      this.emit('tasks-updated', this.store.getTasks());
    };

    proc.stdout?.on('data', (chunk: Buffer) => {
      for (const l of decodeChunk(chunk).split(/[\r\n]+/).filter(Boolean)) {
        handleAriaLine(l, false);
      }
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      for (const l of decodeChunk(chunk).split(/[\r\n]+/).filter(Boolean)) {
        handleAriaLine(l, true);
      }
    });

    proc.on('error', (err) => {
      const isCurrent = this.active.get(task.id) === handle;
      this.cleanupActive(task.id, handle);
      if (!isCurrent || handle.pausedByUser) return;
      this.failTask(task, `启动 aria2c 失败: ${err.message}`);
    });

    proc.on('close', async (code) => {
      const wasPaused = handle.pausedByUser || this.active.get(task.id) !== handle;
      this.cleanupActive(task.id, handle);
      if (wasPaused) return;

      const stats = scanDirectoryStats(task.outputDir);
      const mediaFiles = stats.files.filter((f) => !f.endsWith('.aria2') && !f.endsWith('.torrent'));
      task.downloadedBytes = Math.max(task.downloadedBytes, stats.totalBytes);
      task.fileNames = mediaFiles;
      task.completedFiles = mediaFiles.length;
      task.totalFiles = Math.max(1, mediaFiles.length);
      if (stats.firstImage) task.thumbnailPath = stats.firstImage;

      if (code === 0 && mediaFiles.length > 0) {
        if (savedTempTorrentPath && fs.existsSync(savedTempTorrentPath)) {
          try {
            fs.unlinkSync(savedTempTorrentPath);
          } catch {
            // ignore
          }
        }
        await this.completeTaskWithPostProcess(task, config);
      } else if (code === 0) {
        this.failTask(task, 'BT 任务已结束但未检测到有效文件（可能磁力元数据超时或无做种节点）');
      } else {
        this.failTask(task, `aria2c 退出码 ${code}（请点「信息」查看日志）`);
      }
    });
  }

  private async runAmule(task: TaskItem, config: AppConfig): Promise<void> {
    const handle: ActiveProcess = {
      lastBytes: 0,
      lastTick: Date.now()
    };
    this.active.set(task.id, handle);

    this.appendLog(task, '连接方式: 强制直连（aMule ED2K/Kad 默认直连防机场风控）');
    this.appendLog(task, '正在启动便携版 aMule 后台内核并连接 ED2K / Kad 网络...');
    this.emit('tasks-updated', this.store.getTasks());

    const ok = await this.amule.addEd2kLink(
      task.url,
      (msg) => {
        this.appendLog(task, msg);
        this.emit('tasks-updated', this.store.getTasks());
      },
      config.network.p2pCacheMB || 512,
      config.network.uploadSpeedLimitEnabled
        ? Math.max(0, Number(config.network.uploadSpeedLimitKBps || 0))
        : -1
    );
    if (handle.pausedByUser || this.active.get(task.id) !== handle) return;

    if (!ok) {
      this.cleanupActive(task.id, handle);
      this.failTask(
        task,
        '未找到便携版 aMule (bin/amule/amuled.exe) 或提交 ED2K 链接失败，请确认构建产物完整。'
      );
      return;
    }

    const parts = task.url.split('|');
    const targetHash = (parts[4] || '').trim().toUpperCase();
    let expectedName = '';
    if (parts[2]) {
      try {
        expectedName = decodeURIComponent(parts[2]).trim();
      } catch {
        expectedName = parts[2].trim();
      }
    }
    if (targetHash) {
      await this.amule.resumeByHash(targetHash);
    }

    task.status = 'downloading';
    task.currentFileName = '正在搜索 ED2K / Kad 节点源...';
    this.emit('tasks-updated', this.store.getTasks());

    let pollCount = 0;
    let lastNetSummary = '';
    handle.pollTimer = setInterval(async () => {
      pollCount++;
      if (handle.pausedByUser || this.active.get(task.id) !== handle) {
        if (handle.pollTimer) clearInterval(handle.pollTimer);
        return;
      }

      const incomingPath = expectedName
        ? path.join(this.amule.getIncomingDir(), expectedName)
        : '';
      let isCompletedFile = false;
      if (incomingPath && fs.existsSync(incomingPath)) {
        try {
          const st = fs.statSync(incomingPath);
          isCompletedFile = st.isFile() && st.size > 0;
        } catch {
          isCompletedFile = false;
        }
      }
      if (isCompletedFile) {
        const destPath = path.join(task.outputDir, path.basename(incomingPath));
        try {
          fs.mkdirSync(task.outputDir, { recursive: true });
          if (incomingPath !== destPath) {
            fs.renameSync(incomingPath, destPath);
          }
        } catch {
          // keep in incoming if cross-device
        }
        this.cleanupActive(task.id, handle);
        const finalStats = scanDirectoryStats(task.outputDir);
        task.downloadedBytes = Math.max(task.totalBytes, finalStats.totalBytes);
        task.fileNames = finalStats.files.length > 0 ? finalStats.files : [path.basename(incomingPath)];
        task.completedFiles = task.fileNames.length;
        task.totalFiles = task.fileNames.length;
        if (finalStats.firstImage) task.thumbnailPath = finalStats.firstImage;
        await this.completeTaskWithPostProcess(task, config);
        return;
      }

      if ((pollCount === 1 || pollCount === 5 || pollCount === 15 || pollCount === 30) && task.downloadedBytes === 0) {
        const netSummary = await this.amule.getNetworkStatusSummary();
        if (netSummary && netSummary !== lastNetSummary) {
          lastNetSummary = netSummary;
          this.appendLog(task, `[aMule 网络状态] ${netSummary}`);
        }
      }

      const list = await this.amule.getDownloads();
      if (handle.pausedByUser || this.active.get(task.id) !== handle) return;
      const entry = list.find(
        (e) =>
          (targetHash && e.hash === targetHash) ||
          (expectedName && e.name.toLowerCase() === expectedName.toLowerCase())
      );
      if (entry) {
        if (entry.downloadedBytes > 0) task.downloadedBytes = entry.downloadedBytes;
        if (entry.totalBytes > 0) task.totalBytes = entry.totalBytes;
        task.progress = entry.progressPct;
        task.progressIndeterminate = false;
        task.speedBytesPerSec = entry.speedBytesPerSec;
        task.currentFileName = `ED2K 源: ${entry.sources}`;
        if (task.startedAt) task.elapsedMs = Date.now() - task.startedAt;
        this.emit('tasks-updated', this.store.getTasks());
      } else if (pollCount % 5 === 0) {
        if (task.startedAt) task.elapsedMs = Date.now() - task.startedAt;
        this.emit('tasks-updated', this.store.getTasks());
      }
    }, 2000);
  }

  private runDirectHttp(task: TaskItem, config: AppConfig): void {
    const abortController = new AbortController();
    const handle: ActiveProcess = {
      abortController,
      lastBytes: 0,
      lastTick: Date.now()
    };
    this.active.set(task.id, handle);

    const parsed = new URL(task.url);
    const filename = sanitizeFolderName(
      decodeURIComponent(path.basename(parsed.pathname) || 'download.bin')
    );
    const destPath = path.join(task.outputDir, filename);
    task.albumName = filename;
    task.title = formatTaskDisplayTitle(task.siteName, filename, '');
    task.totalFiles = 1;
    task.status = 'downloading';
    this.appendLog(task, `开始直连 HTTP 下载 -> ${destPath}`);

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(task.url, { signal: abortController.signal }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        this.cleanupActive(task.id, handle);
        task.url = new URL(res.headers.location, task.url).toString();
        this.runDirectHttp(task, config);
        return;
      }
      if (res.statusCode && res.statusCode >= 400) {
        this.cleanupActive(task.id, handle);
        this.failTask(task, `HTTP 状态码 ${res.statusCode}`);
        return;
      }

      const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
      task.totalBytes = total;
      const out = fs.createWriteStream(destPath);
      let downloaded = 0;

      res.on('data', (chunk: Buffer) => {
        if (handle.pausedByUser) return;
        downloaded += chunk.length;
        const now = Date.now();
        const dt = (now - handle.lastTick) / 1000;
        if (dt >= 0.4) {
          task.downloadedBytes = downloaded;
          task.speedBytesPerSec = Math.round((downloaded - handle.lastBytes) / dt);
          task.progress = total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 50;
          if (task.startedAt) task.elapsedMs = now - task.startedAt;
          handle.lastBytes = downloaded;
          handle.lastTick = now;
          this.emit('tasks-updated', this.store.getTasks());
        }
      });

      res.pipe(out);

      out.on('finish', async () => {
        const wasPaused = handle.pausedByUser || this.active.get(task.id) !== handle;
        this.cleanupActive(task.id, handle);
        if (wasPaused) return;
        task.downloadedBytes = downloaded;
        task.completedFiles = 1;
        task.fileNames = [filename];
        await this.completeTaskWithPostProcess(task, config);
      });

      out.on('error', (err) => {
        const isCurrent = this.active.get(task.id) === handle;
        this.cleanupActive(task.id, handle);
        if (!isCurrent || handle.pausedByUser) return;
        this.failTask(task, `写入文件失败: ${err.message}`);
      });
    });

    req.on('error', (err) => {
      const isCurrent = this.active.get(task.id) === handle;
      this.cleanupActive(task.id, handle);
      if (!isCurrent || handle.pausedByUser) return;
      this.failTask(task, `HTTP 下载失败: ${err.message}`);
    });
  }

  private resolveCompressionRule(task: TaskItem, config: AppConfig): {
    format: ArchiveFormat;
    deleteAfter: boolean;
  } {
    const lowerUrl = task.url.toLowerCase();
    for (const rule of config.compression.rules || []) {
      const target = rule.target.trim().toLowerCase();
      if (!target) continue;
      if (target === task.engine || lowerUrl.includes(target)) {
        return { format: rule.format, deleteAfter: rule.deleteAfter };
      }
    }
    return {
      format: config.compression.defaultFormat,
      deleteAfter: config.compression.defaultDeleteAfter
    };
  }

  private async completeTaskWithPostProcess(task: TaskItem, config: AppConfig): Promise<void> {
    const comp = this.resolveCompressionRule(task, config);
    if (comp.format !== 'none' && fs.existsSync(task.outputDir) && task.fileNames.length > 0) {
      task.status = 'compressing';
      task.speedBytesPerSec = 0;
      this.appendLog(task, `正在打包压缩为 .${comp.format}...`);
      this.emit('tasks-updated', this.store.getTasks());

      try {
        const destArchive = `${task.outputDir}.${comp.format}`;
        const count = await createZipArchive(task.outputDir, destArchive);
        task.archivePath = destArchive;
        this.appendLog(task, `压缩完成 (${count} 个文件) -> ${destArchive}`);
        if (comp.deleteAfter) {
          fs.rmSync(task.outputDir, { recursive: true, force: true });
          this.appendLog(task, '已按规则删除压缩前原文件夹');
        }
      } catch (err: any) {
        this.appendLog(task, `压缩失败: ${err?.message || err}`);
      }
    }

    task.status = 'completed';
    task.progress = 100;
    task.progressIndeterminate = false;
    task.speedBytesPerSec = 0;
    task.currentFileName = undefined;
    task.finishedAt = Date.now();
    if (task.startedAt) task.elapsedMs = task.finishedAt - task.startedAt;
    this.appendLog(task, `任务完成！共 ${task.completedFiles} 个文件`);
    this.scheduleSave();
    this.emit('task-completed', task);
    this.emit('tasks-updated', this.store.getTasks());

    this.pumpQueue();

    const remainingActive =
      this.active.size > 0 || this.store.getTasks().some((t) => t.status === 'queued');
    if (!remainingActive) {
      this.emit('all-tasks-completed');
    }
  }

  private failTask(task: TaskItem, reason: string): void {
    task.status = 'error';
    task.speedBytesPerSec = 0;
    task.progressIndeterminate = false;
    task.currentFileName = undefined;
    task.errorMessage = reason;
    this.appendLog(task, `[错误] ${reason}`);
    this.scheduleSave();
    this.emit('tasks-updated', this.store.getTasks());
    this.pumpQueue();
  }

  private cleanupActive(taskId: string, expectedHandle?: ActiveProcess): void {
    const current = this.active.get(taskId);
    if (expectedHandle && current !== expectedHandle) {
      if (expectedHandle.pollTimer) clearInterval(expectedHandle.pollTimer);
      return;
    }
    if (current?.pollTimer) clearInterval(current.pollTimer);
    this.active.delete(taskId);
  }

  private killProcessTree(proc: ChildProcess): void {
    if (!proc.pid) return;
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
    if (process.platform === 'win32') {
      const taskkillExe = path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        'taskkill.exe'
      );
      const tk = spawn(taskkillExe, ['/pid', String(proc.pid), '/f', '/t'], { windowsHide: true });
      tk.on('error', () => {});
    }
  }

  private appendLog(task: TaskItem, line: string): void {
    task.logs.push(line);
    if (task.logs.length > 800) {
      task.logs.splice(0, task.logs.length - 800);
    }
  }

  private scheduleSave(): void {
    if (this.dirtySaveTimer) clearTimeout(this.dirtySaveTimer);
    this.dirtySaveTimer = setTimeout(() => {
      this.store.saveTasks();
    }, 1000);
  }

  public hasActiveDownloads(): boolean {
    if (this.active.size > 0) return true;
    return this.store
      .getTasks()
      .some(
        (t) =>
          t.status === 'downloading' ||
          t.status === 'parsing' ||
          t.status === 'compressing'
      );
  }

  public async pauseAllAndWait(timeoutMs = 5000): Promise<void> {
    this.globalRunning = false;

    // Snapshot all currently running child processes before pausing so we can await real OS exit
    const runningProcs: ChildProcess[] = [];
    for (const handle of this.active.values()) {
      if (handle.proc) runningProcs.push(handle.proc);
      if (handle.procs) {
        for (const p of handle.procs) {
          if (p) runningProcs.push(p);
        }
      }
    }

    for (const taskId of Array.from(this.active.keys())) {
      this.pauseTask(taskId);
    }

    // Also pause any queued or transiently active tasks so nothing restarts during shutdown
    const tasks = this.store.getTasks();
    for (const t of tasks) {
      if (
        t.status === 'queued' ||
        t.status === 'downloading' ||
        t.status === 'parsing' ||
        t.status === 'compressing'
      ) {
        t.status = 'paused';
        t.speedBytesPerSec = 0;
        t.progressIndeterminate = false;
      }
    }
    this.emit('tasks-updated', tasks);

    // Wait until every tracked child process has exited (with safety timeout)
    const pendingExits = runningProcs
      .filter((p) => p.exitCode === null && p.signalCode === null)
      .map(
        (p) =>
          new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (!done) {
                done = true;
                resolve();
              }
            };
            p.once('exit', finish);
            p.once('close', finish);
            p.once('error', finish);
          })
      );

    if (pendingExits.length > 0) {
      await Promise.race([
        Promise.all(pendingExits),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))
      ]);
    }

    // Brief flush window so OS closes SQLite archive & partial file buffers cleanly
    await new Promise<void>((resolve) => setTimeout(resolve, 200));
    this.store.saveTasks();
  }

  public shutdown(): void {
    for (const taskId of Array.from(this.active.keys())) {
      this.pauseTask(taskId);
    }
    this.amule.shutdown();
    this.store.saveTasks();
  }
}
