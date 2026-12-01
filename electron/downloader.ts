import { ChildProcess, spawn } from 'child_process';
import crypto from 'crypto';
import EventEmitter from 'events';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import { EngineManager } from './engines';
import { extractInitialTitle, routeUrl, sanitizeFolderName } from './router';
import { StoreManager } from './store';
import { AppConfig, ArchiveFormat, EngineType, TaskItem } from './types';
import { createZipArchive } from './zipper';

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);

interface ActiveProcess {
  proc?: ChildProcess;
  abortController?: AbortController;
  pollTimer?: NodeJS.Timeout;
  lastBytes: number;
  lastTick: number;
  pausedByUser?: boolean;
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

function buildProxyUrl(config: AppConfig): string | null {
  if (!config.network.proxyEnabled || !config.network.proxyHost.trim()) return null;
  const proto = config.network.proxyProtocol || 'http';
  const auth =
    config.network.proxyUser.trim()
      ? `${encodeURIComponent(config.network.proxyUser.trim())}:${encodeURIComponent(
          config.network.proxyPass || ''
        )}@`
      : '';
  return `${proto}://${auth}${config.network.proxyHost.trim()}:${config.network.proxyPort || 7897}`;
}

function scanDirectoryStats(dir: string): {
  totalBytes: number;
  files: string[];
  firstImage?: string;
} {
  let totalBytes = 0;
  const files: string[] = [];
  let firstImage: string | undefined;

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
          const st = fs.statSync(full);
          totalBytes += st.size;
          if (!entry.name.endsWith('.part') && !entry.name.endsWith('.ytdl')) {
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
  return { totalBytes, files, firstImage };
}

export class DownloadManager extends EventEmitter {
  private store: StoreManager;
  private engines: EngineManager;
  private active = new Map<string, ActiveProcess>();
  private globalRunning = true;
  private dirtySaveTimer?: NodeJS.Timeout;

  constructor(store: StoreManager, engines: EngineManager) {
    super();
    this.store = store;
    this.engines = engines;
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

  public addUrls(rawInput: string, group = '', forcedEngine?: EngineType): TaskItem[] {
    const lines = rawInput
      .split(/[\r\n]+/)
      .map((l) => l.trim())
      .filter((l) => /^https?:\/\//i.test(l));

    const config = this.store.getConfig();
    const added: TaskItem[] = [];
    const tasks = this.store.getTasks();

    for (const url of lines) {
      const decision = routeUrl(url, config);
      const engine = forcedEngine || decision.engine;
      const id = crypto.randomBytes(6).toString('hex');
      const title = extractInitialTitle(url);

      const baseDir = config.general.saveDir || this.store.paths.defaultDownloadsDir;
      const engineSub = config.general.separateByEngine ? engine : '';
      const folderName = sanitizeFolderName(`${title}_${id.slice(0, 4)}`);
      const outputDir = path.join(baseDir, engineSub, folderName);

      const task: TaskItem = {
        id,
        url,
        title,
        engine,
        status: this.globalRunning ? 'queued' : 'paused',
        saveDir: baseDir,
        outputDir,
        totalFiles: 0,
        completedFiles: 0,
        progress: 0,
        speedBytesPerSec: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        fileNames: [],
        createdAt: Date.now(),
        elapsedMs: 0,
        pinned: false,
        locked: false,
        colorTag: '',
        group,
        note: '',
        logs: [`[${new Date().toLocaleTimeString()}] 任务已创建 -> 路由引擎: ${engine}`]
      };

      tasks.unshift(task);
      added.push(task);
    }

    if (added.length > 0) {
      this.store.setTasks(tasks);
      this.scheduleSave();
      this.emit('tasks-updated', tasks);
      this.pumpQueue();
    }

    return added;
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
      this.active.delete(taskId);
    }

    if (task.status !== 'completed') {
      task.status = 'paused';
      task.speedBytesPerSec = 0;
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
    this.pumpQueue();
  }

  public restartTask(taskId: string): void {
    this.pauseTask(taskId);
    const tasks = this.store.getTasks();
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;

    task.status = 'queued';
    task.errorMessage = undefined;
    task.speedBytesPerSec = 0;
    task.progress = 0;
    this.appendLog(task, '手动重新开始任务');
    this.scheduleSave();
    this.emit('tasks-updated', tasks);
    this.pumpQueue();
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

  public removeTasks(taskIds: string[], deleteFiles: boolean, moveToTrashFn?: (p: string) => Promise<void>): void {
    const idSet = new Set(taskIds);
    const tasks = this.store.getTasks();
    const remaining: TaskItem[] = [];

    for (const t of tasks) {
      if (idSet.has(t.id)) {
        if (t.locked) {
          remaining.push(t);
          continue;
        }
        this.pauseTask(t.id);
        if (deleteFiles && t.outputDir && fs.existsSync(t.outputDir)) {
          if (moveToTrashFn && this.store.getConfig().advanced.deleteToTrash) {
            moveToTrashFn(t.outputDir).catch(() => {});
          } else {
            try {
              fs.rmSync(t.outputDir, { recursive: true, force: true });
            } catch {
              // ignore
            }
          }
        }
      } else {
        remaining.push(t);
      }
    }

    this.store.setTasks(remaining);
    this.scheduleSave();
    this.emit('tasks-updated', remaining);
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
    const config = this.store.getConfig();
    fs.mkdirSync(task.outputDir, { recursive: true });

    task.status = 'parsing';
    task.startedAt = Date.now();
    task.errorMessage = undefined;
    task.speedBytesPerSec = 0;

    if (task.engine === 'gallery-dl') {
      this.runGalleryDl(task, config);
    } else if (task.engine === 'yt-dlp') {
      this.runYtDlp(task, config);
    } else {
      this.runDirectHttp(task, config);
    }

    this.emit('tasks-updated', this.store.getTasks());
  }

  private runGalleryDl(task: TaskItem, config: AppConfig): void {
    const resolved = this.engines.resolveBinary('gallery-dl', config);
    if (!resolved.path) {
      this.failTask(
        task,
        '未找到 gallery-dl 可执行文件。请在「首选项 -> 引擎与插件」指定路径，或运行 scripts/fetch-engines.ps1 下载。'
      );
      return;
    }

    const args: string[] = ['-D', task.outputDir, '--retries', '5'];

    const proxy = buildProxyUrl(config);
    if (proxy) args.push('--proxy', proxy);

    if (this.store.hasCookies()) {
      args.push('--cookies', this.store.paths.cookiesPath);
    }

    if (config.network.speedLimitEnabled && config.network.speedLimitKBps > 0) {
      args.push('--limit-rate', `${config.network.speedLimitKBps}K`);
    }

    // Apply site-specific gallery-dl options
    const lowerUrl = task.url.toLowerCase();
    if (lowerUrl.includes('pixiv.net') && config.sites.pixiv.filenameTemplate) {
      args.push('-o', `extractor.pixiv.filename=${config.sites.pixiv.filenameTemplate}`);
    }
    if (lowerUrl.includes('instagram.com')) {
      if (config.sites.instagram.filenameTemplate) {
        args.push('-o', `extractor.instagram.filename=${config.sites.instagram.filenameTemplate}`);
      }
      args.push('-o', `extractor.instagram.stories=${config.sites.instagram.includeStories ? 'true' : 'false'}`);
    }
    if (lowerUrl.includes('twitter.com') || lowerUrl.includes('x.com')) {
      if (config.sites.twitter.filenameTemplate) {
        args.push('-o', `extractor.twitter.filename=${config.sites.twitter.filenameTemplate}`);
      }
      args.push('-o', `extractor.twitter.retweets=${config.sites.twitter.includeRetweets ? 'true' : 'false'}`);
    }

    // Apply exclude extensions filter if configured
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

    // Apply user custom route extraArgs if matched
    const decision = routeUrl(task.url, config);
    if (decision.extraArgs.trim()) {
      args.push(...splitCliArgs(decision.extraArgs));
    }

    args.push(task.url);

    task.commandPreview = `"${resolved.path}" ${args.join(' ')}`;
    this.appendLog(task, `启动命令: ${task.commandPreview}`);

    const env = {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8'
    };

    const proc = spawn(resolved.path, args, { env, windowsHide: true });
    const handle: ActiveProcess = {
      proc,
      lastBytes: 0,
      lastTick: Date.now()
    };
    this.active.set(task.id, handle);

    // Poll directory every 800ms for real-time speed, byte count, file list & thumbnail
    handle.pollTimer = setInterval(() => {
      const now = Date.now();
      const stats = scanDirectoryStats(task.outputDir);
      const dtSec = Math.max(0.2, (now - handle.lastTick) / 1000);
      const deltaBytes = Math.max(0, stats.totalBytes - handle.lastBytes);

      task.downloadedBytes = stats.totalBytes;
      task.speedBytesPerSec = Math.round(deltaBytes / dtSec);
      task.completedFiles = stats.files.length;
      if (stats.files.length > task.totalFiles) {
        task.totalFiles = stats.files.length;
      }
      task.fileNames = stats.files;
      if (stats.firstImage && !task.thumbnailPath) {
        task.thumbnailPath = stats.firstImage;
      }
      if (task.startedAt) {
        task.elapsedMs = now - task.startedAt;
      }
      if (task.totalFiles > 0) {
        task.progress = Math.min(99, Math.round((task.completedFiles / task.totalFiles) * 100));
      }

      handle.lastBytes = stats.totalBytes;
      handle.lastTick = now;
      this.emit('tasks-updated', this.store.getTasks());
    }, 800);

    const onOutput = (chunk: Buffer, isErr: boolean) => {
      const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        if (task.status === 'parsing') task.status = 'downloading';
        this.appendLog(task, isErr ? `[stderr] ${line}` : line);

        // Extract cleaner title from first downloaded filename if still default
        const trimmed = line.replace(/^#\s*/, '').trim();
        if (trimmed && !isErr && (trimmed.includes(path.sep) || trimmed.includes('/'))) {
          const base = path.basename(trimmed);
          if (base && task.fileNames.length === 0) {
            task.title = base;
          }
        }
      }
      this.emit('tasks-updated', this.store.getTasks());
    };

    proc.stdout.on('data', (d) => onOutput(d, false));
    proc.stderr.on('data', (d) => onOutput(d, true));

    proc.on('error', (err) => {
      this.cleanupActive(task.id);
      this.failTask(task, `启动 gallery-dl 失败: ${err.message}`);
    });

    proc.on('close', async (code) => {
      const wasPaused = handle.pausedByUser;
      this.cleanupActive(task.id);
      if (wasPaused) return;

      const stats = scanDirectoryStats(task.outputDir);
      task.downloadedBytes = stats.totalBytes;
      task.fileNames = stats.files;
      task.completedFiles = stats.files.length;
      task.totalFiles = Math.max(task.totalFiles, stats.files.length);
      if (stats.firstImage) task.thumbnailPath = stats.firstImage;

      if (code === 0) {
        await this.completeTaskWithPostProcess(task, config);
      } else {
        this.failTask(task, `gallery-dl 退出码 ${code}（请点「信息」查看详细日志）`);
      }
    });
  }

  private runYtDlp(task: TaskItem, config: AppConfig): void {
    const resolved = this.engines.resolveBinary('yt-dlp', config);
    if (!resolved.path) {
      this.failTask(
        task,
        '未找到 yt-dlp 可执行文件。请在「首选项 -> 引擎与插件」指定路径，或运行 scripts/fetch-engines.ps1 下载。'
      );
      return;
    }

    const ffmpeg = this.engines.resolveBinary('ffmpeg', config);
    const yt = config.sites.youtube;
    const args: string[] = [
      '--newline',
      '--no-colors',
      '--progress-template',
      'download:OMNIDL_PROG|%(progress._percent_str)s|%(progress.speed)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(info.playlist_index)s|%(info.playlist_count)s|%(info.title)s',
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

    const proxy = buildProxyUrl(config);
    if (proxy) args.push('--proxy', proxy);

    if (this.store.hasCookies()) {
      args.push('--cookies', this.store.paths.cookiesPath);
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

    const decision = routeUrl(task.url, config);
    if (decision.extraArgs.trim()) {
      args.push(...splitCliArgs(decision.extraArgs));
    }

    args.push(task.url);

    task.commandPreview = `"${resolved.path}" ${args.join(' ')}`;
    this.appendLog(task, `启动命令: ${task.commandPreview}`);

    const proc = spawn(resolved.path, args, { windowsHide: true });
    const handle: ActiveProcess = {
      proc,
      lastBytes: 0,
      lastTick: Date.now()
    };
    this.active.set(task.id, handle);

    const handleLine = (line: string, isErr: boolean) => {
      if (line.startsWith('OMNIDL_PROG|')) {
        const parts = line.split('|');
        const pctStr = (parts[1] || '').replace('%', '').trim();
        const speedNum = parseFloat(parts[2] || '0');
        const dlBytes = parseInt(parts[3] || '0', 10);
        const totBytes = parseInt(parts[4] || '0', 10);
        const plIdx = parseInt(parts[5] || '0', 10);
        const plCnt = parseInt(parts[6] || '0', 10);
        const title = parts.slice(7).join('|').trim();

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
        if (title && title !== 'NA') task.title = title;
        if (task.startedAt) task.elapsedMs = Date.now() - task.startedAt;
        this.emit('tasks-updated', this.store.getTasks());
        return;
      }
      this.appendLog(task, isErr ? `[stderr] ${line}` : line);
      this.emit('tasks-updated', this.store.getTasks());
    };

    proc.stdout.on('data', (chunk: Buffer) => {
      for (const l of chunk.toString('utf8').split(/\r?\n/).filter(Boolean)) handleLine(l, false);
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      for (const l of chunk.toString('utf8').split(/\r?\n/).filter(Boolean)) handleLine(l, true);
    });

    proc.on('error', (err) => {
      this.cleanupActive(task.id);
      this.failTask(task, `启动 yt-dlp 失败: ${err.message}`);
    });

    proc.on('close', async (code) => {
      const wasPaused = handle.pausedByUser;
      this.cleanupActive(task.id);
      if (wasPaused) return;

      const stats = scanDirectoryStats(task.outputDir);
      task.downloadedBytes = Math.max(task.downloadedBytes, stats.totalBytes);
      task.fileNames = stats.files;
      task.completedFiles = stats.files.length;
      task.totalFiles = Math.max(1, stats.files.length);
      if (stats.firstImage) task.thumbnailPath = stats.firstImage;

      if (code === 0) {
        await this.completeTaskWithPostProcess(task, config);
      } else {
        this.failTask(task, `yt-dlp 退出码 ${code}（请点「信息」查看详细日志）`);
      }
    });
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
    const filename = sanitizeFolderName(decodeURIComponent(path.basename(parsed.pathname) || 'download.bin'));
    const destPath = path.join(task.outputDir, filename);
    task.title = filename;
    task.totalFiles = 1;
    task.status = 'downloading';
    this.appendLog(task, `开始直连 HTTP 下载 -> ${destPath}`);

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(task.url, { signal: abortController.signal }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        this.cleanupActive(task.id);
        task.url = new URL(res.headers.location, task.url).toString();
        this.runDirectHttp(task, config);
        return;
      }
      if (res.statusCode && res.statusCode >= 400) {
        this.cleanupActive(task.id);
        this.failTask(task, `HTTP 状态码 ${res.statusCode}`);
        return;
      }

      const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
      task.totalBytes = total;
      const out = fs.createWriteStream(destPath);
      let downloaded = 0;

      res.on('data', (chunk: Buffer) => {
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
        const wasPaused = handle.pausedByUser;
        this.cleanupActive(task.id);
        if (wasPaused) return;
        task.downloadedBytes = downloaded;
        task.completedFiles = 1;
        task.fileNames = [filename];
        await this.completeTaskWithPostProcess(task, config);
      });

      out.on('error', (err) => {
        this.cleanupActive(task.id);
        this.failTask(task, `写入文件失败: ${err.message}`);
      });
    });

    req.on('error', (err) => {
      if (handle.pausedByUser) return;
      this.cleanupActive(task.id);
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
    task.speedBytesPerSec = 0;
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
    task.errorMessage = reason;
    this.appendLog(task, `[错误] ${reason}`);
    this.scheduleSave();
    this.emit('tasks-updated', this.store.getTasks());
    this.pumpQueue();
  }

  private cleanupActive(taskId: string): void {
    const handle = this.active.get(taskId);
    if (handle?.pollTimer) clearInterval(handle.pollTimer);
    this.active.delete(taskId);
  }

  private killProcessTree(proc: ChildProcess): void {
    if (!proc.pid) return;
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(proc.pid), '/f', '/t'], { windowsHide: true });
    } else {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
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

  public shutdown(): void {
    for (const taskId of Array.from(this.active.keys())) {
      this.pauseTask(taskId);
    }
    this.store.saveTasks();
  }
}
