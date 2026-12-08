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

function probeVersion(binPath: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(binPath, args, { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => {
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

  public resolveEmbeddedPython(): string | null {
    const candidates = [
      path.join(this.paths.binDir, 'python', exeName('python')),
      path.join(process.cwd(), 'bin', 'python', exeName('python'))
    ];
    return candidates.find((p) => fs.existsSync(p)) || null;
  }

  public resolveBtPython(): { exe: string; script: string } | null {
    const exeCandidates = [
      path.join(this.paths.binDir, 'python', exeName('omnidl-bt')),
      path.join(this.paths.binDir, 'python', exeName('python')),
      path.join(process.cwd(), 'bin', 'python', exeName('omnidl-bt')),
      path.join(process.cwd(), 'bin', 'python', exeName('python'))
    ];
    const scriptCandidates = [
      path.join(this.paths.binDir, 'omnidl_bt.py'),
      path.join(process.cwd(), 'bin', 'omnidl_bt.py'),
      path.join(process.cwd(), 'scripts', 'omnidl_bt.py')
    ];
    const exe = exeCandidates.find((p) => fs.existsSync(p));
    const script = scriptCandidates.find((p) => fs.existsSync(p));
    if (!exe || !script) return null;
    return { exe, script };
  }

  public resolveBinary(
    name: 'gallery-dl' | 'yt-dlp' | 'ffmpeg' | 'aria2c' | 'amule',
    config: AppConfig
  ): { path: string; source: EngineStatus['source']; viaPython?: boolean } {
    const customPath =
      name === 'gallery-dl'
        ? config.engines.galleryDlPath
        : name === 'yt-dlp'
        ? config.engines.ytDlpPath
        : name === 'aria2c'
        ? config.engines.aria2cPath || ''
        : name === 'amule'
        ? config.engines.amulePath || ''
        : config.engines.ffmpegPath;

    if (customPath && fs.existsSync(customPath)) {
      return { path: customPath, source: 'custom' };
    }

    // Prefer unpacked embedded Python + pre-warmed resident worker for gallery-dl & yt-dlp!
    if (name === 'gallery-dl' || name === 'yt-dlp') {
      const pyExe = this.resolveEmbeddedPython();
      if (pyExe) {
        return { path: pyExe, source: 'portable', viaPython: true };
      }
    }

    if (name === 'amule') {
      const amuleCandidates = [
        path.join(this.paths.binDir, 'amule', exeName('amuled')),
        path.join(this.paths.binDir, exeName('amuled')),
        path.join(process.cwd(), 'bin', 'amule', exeName('amuled'))
      ];
      const foundAmule = amuleCandidates.find((p) => fs.existsSync(p));
      if (foundAmule) return { path: foundAmule, source: 'portable' };
      return { path: '', source: 'missing' };
    }

    const filename = exeName(name);

    const portableCandidate = path.join(this.paths.binDir, filename);
    if (fs.existsSync(portableCandidate)) {
      return { path: portableCandidate, source: 'portable' };
    }

    if (app.isPackaged && process.resourcesPath) {
      const bundledCandidate = path.join(process.resourcesPath, 'bin', filename);
      if (fs.existsSync(bundledCandidate)) {
        return { path: bundledCandidate, source: 'bundled' };
      }
    }

    const devCandidate = path.join(process.cwd(), 'bin', filename);
    if (fs.existsSync(devCandidate)) {
      return { path: devCandidate, source: 'portable' };
    }

    const systemCandidate = findInPath(name);
    if (systemCandidate) {
      return { path: systemCandidate, source: 'system' };
    }

    return { path: '', source: 'missing' };
  }

  public async getAllStatuses(config: AppConfig): Promise<EngineStatus[]> {
    const names: Array<'gallery-dl' | 'yt-dlp' | 'ffmpeg' | 'aria2c' | 'amule'> = [
      'gallery-dl',
      'yt-dlp',
      'ffmpeg',
      'aria2c',
      'amule'
    ];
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
        let version = '';
        if (resolved.viaPython) {
          const mod = name === 'gallery-dl' ? 'gallery_dl' : 'yt_dlp';
          version = await probeVersion(resolved.path, ['-m', mod, '--version']);
          version = version ? `${version} (常驻预热)` : '常驻预热已就绪';
        } else if (name === 'amule') {
          // Avoid spawning amuled.exe --version which blocks 8s on Windows startup
          version = 'aMule 3.2.0 (ED2K/Kad)';
        } else {
          const flag = name === 'ffmpeg' ? '-version' : '--version';
          version = await probeVersion(resolved.path, [flag]);
        }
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
