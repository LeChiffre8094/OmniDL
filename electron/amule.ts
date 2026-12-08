import { ChildProcess, execFile, spawn } from 'child_process';
import crypto from 'crypto';
import { net } from 'electron';
import fs from 'fs';
import path from 'path';
import { AppPaths } from './store';

export interface AmuleDownloadEntry {
  hash: string;
  name: string;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  sources: number;
  statusText: string;
}

const EC_PORT = 4712;
const EC_PASS = 'omnidl-ed2k';
const EC_PASS_MD5 = crypto.createHash('md5').update(EC_PASS).digest('hex');

function parseHumanSize(valStr: string, unitStr: string): number {
  const val = parseFloat(valStr);
  if (Number.isNaN(val)) return 0;
  const u = (unitStr || '').toUpperCase();
  if (u.startsWith('G')) return Math.round(val * 1024 * 1024 * 1024);
  if (u.startsWith('M')) return Math.round(val * 1024 * 1024);
  if (u.startsWith('K')) return Math.round(val * 1024);
  return Math.round(val);
}

export class AmuleManager {
  private paths: AppPaths;
  private daemonProc: ChildProcess | null = null;
  private readonly amuleConfigDir: string;
  private readonly incomingDir: string;
  private readonly tempDir: string;

  constructor(paths: AppPaths) {
    this.paths = paths;
    this.amuleConfigDir = path.join(paths.dataDir, 'amule');
    this.incomingDir = path.join(paths.defaultDownloadsDir, 'amule');
    this.tempDir = path.join(this.amuleConfigDir, 'Temp');
  }

  public resolveBinaries(): { amuled: string; amulecmd: string } | null {
    const isWin = process.platform === 'win32';
    const dName = isWin ? 'amuled.exe' : 'amuled';
    const cName = isWin ? 'amulecmd.exe' : 'amulecmd';

    const bases = [
      path.join(this.paths.binDir, 'amule'),
      this.paths.binDir,
      path.join(process.cwd(), 'bin', 'amule')
    ];

    for (const base of bases) {
      const amuled = path.join(base, dName);
      const amulecmd = path.join(base, cName);
      if (fs.existsSync(amuled) && fs.existsSync(amulecmd)) {
        return { amuled, amulecmd };
      }
    }
    return null;
  }

  public getIncomingDir(): string {
    return this.incomingDir;
  }

  private async ensureConfigAndBootstrap(): Promise<void> {
    fs.mkdirSync(this.amuleConfigDir, { recursive: true });
    fs.mkdirSync(this.incomingDir, { recursive: true });
    fs.mkdirSync(this.tempDir, { recursive: true });

    const confPath = path.join(this.amuleConfigDir, 'amule.conf');
    if (!fs.existsSync(confPath)) {
      const conf = [
        '[eMule]',
        'Nick=OmniDL',
        'Port=4662',
        'UDPPort=4672',
        'UPnPEnabled=1',
        'ConnectToED2K=1',
        'ConnectToKad=1',
        'Autoconnect=1',
        'Reconnect=1',
        'MaxUpload=256',
        'MaxDownload=0',
        `IncomingDir=${this.incomingDir}`,
        `TempDir=${this.tempDir}`,
        '',
        '[ExternalConnect]',
        'AcceptExternalConnections=1',
        'ECAddress=127.0.0.1',
        `ECPort=${EC_PORT}`,
        `ECPassword=${EC_PASS_MD5}`,
        ''
      ].join('\n');
      fs.writeFileSync(confPath, conf, 'utf-8');
    }

    // Seed public server.met and Kad nodes.dat on first run if absent
    const serverMet = path.join(this.amuleConfigDir, 'server.met');
    if (!fs.existsSync(serverMet)) {
      try {
        const res = await net.fetch('http://upd.emule-security.org/server.met');
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 32) fs.writeFileSync(serverMet, buf);
        }
      } catch {
        // ignore network errors
      }
    }

    const nodesDat = path.join(this.amuleConfigDir, 'nodes.dat');
    if (!fs.existsSync(nodesDat)) {
      try {
        const res = await net.fetch('http://upd.emule-security.org/nodes.dat');
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 32) fs.writeFileSync(nodesDat, buf);
        }
      } catch {
        // ignore network errors
      }
    }
  }

  public async ensureRunning(): Promise<boolean> {
    const bins = this.resolveBinaries();
    if (!bins) return false;

    await this.ensureConfigAndBootstrap();

    if (!this.daemonProc || this.daemonProc.killed || this.daemonProc.exitCode !== null) {
      this.daemonProc = spawn(bins.amuled, ['-c', this.amuleConfigDir], {
        windowsHide: true,
        env: {
          ...process.env,
          NO_PROXY: '*',
          HTTP_PROXY: '',
          HTTPS_PROXY: '',
          ALL_PROXY: ''
        }
      });
      this.daemonProc.on('error', () => {});
      this.daemonProc.on('exit', () => {
        this.daemonProc = null;
      });
      // Give amuled a moment to open EC port 4712
      await new Promise((r) => setTimeout(r, 1500));
    }

    return true;
  }

  private runCmd(command: string): Promise<string> {
    const bins = this.resolveBinaries();
    if (!bins) return Promise.resolve('');
    return new Promise((resolve) => {
      execFile(
        bins.amulecmd,
        ['-h', '127.0.0.1', '-p', String(EC_PORT), '-P', EC_PASS, '-c', command],
        { timeout: 10000, windowsHide: true },
        (_err, stdout, stderr) => {
          resolve((stdout || '') + '\n' + (stderr || ''));
        }
      );
    });
  }

  public async addEd2kLink(link: string): Promise<boolean> {
    const ok = await this.ensureRunning();
    if (!ok) return false;
    const out = await this.runCmd(`add ${link}`);
    return !/error|failed/i.test(out) || /added|already/i.test(out);
  }

  public async pauseByHash(hash: string): Promise<void> {
    if (!hash) return;
    await this.runCmd(`pause ${hash.toUpperCase()}`);
  }

  public async resumeByHash(hash: string): Promise<void> {
    if (!hash) return;
    await this.runCmd(`resume ${hash.toUpperCase()}`);
  }

  public async cancelByHash(hash: string): Promise<void> {
    if (!hash) return;
    await this.runCmd(`cancel ${hash.toUpperCase()}`);
  }

  public async getDownloads(): Promise<AmuleDownloadEntry[]> {
    if (!this.daemonProc) return [];
    const out = await this.runCmd('show dl');
    const lines = out.split(/\r?\n/);
    const entries: AmuleDownloadEntry[] = [];
    let cur: AmuleDownloadEntry | null = null;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const headMatch = line.match(/^>\s*([A-Fa-f0-9]{32})\s+(.+)$/);
      if (headMatch) {
        if (cur) entries.push(cur);
        cur = {
          hash: headMatch[1].toUpperCase(),
          name: headMatch[2].trim(),
          progressPct: 0,
          downloadedBytes: 0,
          totalBytes: 0,
          speedBytesPerSec: 0,
          sources: 0,
          statusText: ''
        };
        continue;
      }
      if (cur && line.startsWith('>')) {
        cur.statusText = line;
        const pctM = line.match(/\[\s*(\d+(?:\.\d+)?)%\s*\]/);
        if (pctM) cur.progressPct = Math.min(99, Math.round(parseFloat(pctM[1])));
        const spdM = line.match(/(\d+(?:\.\d+)?)\s*(B|kB|KB|MB|GB)\/s/i);
        if (spdM) cur.speedBytesPerSec = parseHumanSize(spdM[1], spdM[2]);
        const srcM = line.match(/(\d+)\s*\/\s*(\d+)\s*src/i) || line.match(/(\d+)\s+sources?/i);
        if (srcM) cur.sources = parseInt(srcM[1], 10) || 0;
        const sizeM = line.match(
          /(\d+(?:\.\d+)?)\s*(B|kB|KB|MB|GB)\s*\/\s*(\d+(?:\.\d+)?)\s*(B|kB|KB|MB|GB)/i
        );
        if (sizeM) {
          cur.downloadedBytes = parseHumanSize(sizeM[1], sizeM[2]);
          cur.totalBytes = parseHumanSize(sizeM[3], sizeM[4]);
        }
      }
    }
    if (cur) entries.push(cur);
    return entries;
  }

  public shutdown(): void {
    if (this.daemonProc && this.daemonProc.pid) {
      try {
        this.daemonProc.kill('SIGKILL');
      } catch {
        // ignore
      }
      if (process.platform === 'win32') {
        const taskkillExe = path.join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32',
          'taskkill.exe'
        );
        const tk = spawn(taskkillExe, ['/pid', String(this.daemonProc.pid), '/f', '/t'], {
          windowsHide: true
        });
        tk.on('error', () => {});
      }
      this.daemonProc = null;
    }
  }
}
