import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { AppPaths } from './store';

interface WarmSlot {
  proc: ChildProcess;
  ready: boolean;
  capabilities: { gallery_dl?: boolean; yt_dlp?: boolean };
}

export class WarmWorkerPool {
  private paths: AppPaths;
  private pool: WarmSlot[] = [];
  private readonly targetStandby = 2;
  private closed = false;

  constructor(paths: AppPaths) {
    this.paths = paths;
  }

  public resolvePythonRuntime(): { pythonExe: string; workerScript: string } | null {
    const pyCandidates = [
      path.join(this.paths.binDir, 'python', process.platform === 'win32' ? 'python.exe' : 'python3'),
      path.join(process.cwd(), 'bin', 'python', process.platform === 'win32' ? 'python.exe' : 'python3')
    ];
    const workerCandidates = [
      path.join(this.paths.binDir, 'omnidl_worker.py'),
      path.join(process.cwd(), 'bin', 'omnidl_worker.py'),
      path.join(process.cwd(), 'scripts', 'omnidl_worker.py')
    ];

    const pythonExe = pyCandidates.find((p) => fs.existsSync(p));
    const workerScript = workerCandidates.find((p) => fs.existsSync(p));
    if (!pythonExe || !workerScript) return null;
    return { pythonExe, workerScript };
  }

  public isAvailable(): boolean {
    return this.resolvePythonRuntime() !== null;
  }

  public warmup(): void {
    if (this.closed || !this.isAvailable()) return;
    while (this.pool.length < this.targetStandby) {
      const slot = this.spawnStandby();
      if (!slot) break;
      this.pool.push(slot);
    }
  }

  private spawnStandby(): WarmSlot | null {
    const rt = this.resolvePythonRuntime();
    if (!rt) return null;

    const proc = spawn(rt.pythonExe, ['-u', rt.workerScript], {
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1'
      }
    });

    const slot: WarmSlot = {
      proc,
      ready: false,
      capabilities: {}
    };

    const onReadyChunk = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      const line = text
        .split(/\r?\n/)
        .find((l) => l.startsWith('OMNIDL_WORKER_READY|'));
      if (line) {
        slot.ready = true;
        try {
          slot.capabilities = JSON.parse(line.slice('OMNIDL_WORKER_READY|'.length));
        } catch {
          // ignore
        }
        proc.stdout?.removeListener('data', onReadyChunk);
      }
    };

    proc.stdout?.on('data', onReadyChunk);
    proc.on('exit', () => {
      this.pool = this.pool.filter((s) => s !== slot);
    });
    proc.on('error', () => {
      this.pool = this.pool.filter((s) => s !== slot);
    });

    return slot;
  }

  public dispatch(
    engine: 'gallery-dl' | 'yt-dlp' | 'pixeldrain-zip',
    args: string[],
    envPatch: Record<string, string | null>,
    threads = 4
  ): ChildProcess | null {
    if (this.closed || !this.isAvailable()) return null;

    // Prefer an already-warmed standby process (0.01s instant launch!)
    let idx = this.pool.findIndex((s) => s.ready && !s.proc.killed);
    if (idx === -1 && this.pool.length > 0) {
      idx = 0;
    }

    let slot: WarmSlot | null = null;
    if (idx >= 0) {
      slot = this.pool.splice(idx, 1)[0];
    } else {
      slot = this.spawnStandby();
    }

    if (!slot || !slot.proc.stdin) return null;

    const payload = JSON.stringify({ engine, args, env: envPatch, threads }) + '\n';
    try {
      slot.proc.stdin.write(payload);
      slot.proc.stdin.end();
    } catch {
      return null;
    }

    // Immediately replenish a fresh standby worker in the background
    setTimeout(() => this.warmup(), 150);
    return slot.proc;
  }

  public shutdownAll(): void {
    this.closed = true;
    for (const slot of this.pool) {
      if (slot.proc.pid && !slot.proc.killed) {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(slot.proc.pid), '/f', '/t'], { windowsHide: true });
        } else {
          try {
            slot.proc.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
      }
    }
    this.pool = [];
  }
}
