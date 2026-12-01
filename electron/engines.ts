import { app } from 'electron';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { AppConfig, EngineStatus } from './types';
import { AppPaths } from './store';

const IS_WIN = process.platform === 'win32';

function exeName(base: string): string {
  return IS_WIN ? `${base}.exe` : base;
}

function probeVersion(binPath: string, flag: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(binPath, [flag], { timeout: 6000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        resolve('');
        return;
      }
      const line = (stdout || stderr || '').split(/\r?\n/)[0]?.trim() || '';
      resolve(line.slice(0, 120));
    });
  });
}

function findInPath(cmd: string): string | null {
  const pathEnv = process.env.PATH || '';
  const exts = IS_WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, cmd.endsWith(ext) ? cmd : `${cmd}${ext}`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export class EngineManager {
  private paths: AppPaths;

  constructor(paths: AppPaths) {
    this.paths = paths;
  }

  public resolveBinary(
    name: 'gallery-dl' | 'yt-dlp' | 'ffmpeg',
    config: AppConfig
  ): { path: string; source: EngineStatus['source'] } {
    const customPath =
      name === 'gallery-dl'
        ? config.engines.galleryDlPath
        : name === 'yt-dlp'
        ? config.engines.ytDlpPath
        : config.engines.ffmpegPath;

    if (customPath && fs.existsSync(customPath)) {
      return { path: customPath, source: 'custom' };
    }

    const filename = exeName(name);

    // 1. Portable bin/ right next to OmniDL.exe
    const portableCandidate = path.join(this.paths.binDir, filename);
    if (fs.existsSync(portableCandidate)) {
      return { path: portableCandidate, source: 'portable' };
    }

    // 2. Bundled extraResources/bin inside packaged Electron app
    if (app.isPackaged && process.resourcesPath) {
      const bundledCandidate = path.join(process.resourcesPath, 'bin', filename);
      if (fs.existsSync(bundledCandidate)) {
        return { path: bundledCandidate, source: 'bundled' };
      }
    }

    // 3. Dev workspace bin/
    const devCandidate = path.join(process.cwd(), 'bin', filename);
    if (fs.existsSync(devCandidate)) {
      return { path: devCandidate, source: 'portable' };
    }

    // 4. System PATH fallback
    const systemCandidate = findInPath(name);
    if (systemCandidate) {
      return { path: systemCandidate, source: 'system' };
    }

    return { path: '', source: 'missing' };
  }

  public async getAllStatuses(config: AppConfig): Promise<EngineStatus[]> {
    const names: Array<'gallery-dl' | 'yt-dlp' | 'ffmpeg'> = ['gallery-dl', 'yt-dlp', 'ffmpeg'];
    const results = await Promise.all(
      names.map(async (name) => {
        const resolved = this.resolveBinary(name, config);
        if (!resolved.path) {
          return {
            name,
            available: false,
            resolvedPath: '',
            source: 'missing' as const,
            version: '未检测到（请运行 fetch-engines.ps1 或指定路径）'
          };
        }
        const flag = name === 'ffmpeg' ? '-version' : '--version';
        const version = await probeVersion(resolved.path, flag);
        return {
          name,
          available: true,
          resolvedPath: resolved.path,
          source: resolved.source,
          version: version || '已就绪'
        };
      })
    );
    return results;
  }
}
