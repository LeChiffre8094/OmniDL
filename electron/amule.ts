import { ChildProcess, execFile, spawn } from 'child_process';
import crypto from 'crypto';
import { net } from 'electron';
import fs from 'fs';
import nodeNet from 'net';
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

const SERVER_MET_MIRRORS = [
  'http://upd.emule-security.org/server.met',
  'https://www.gruk.org/server.met',
  'http://www.gruk.org/server.met'
];

const NODES_DAT_MIRRORS = [
  'http://upd.emule-security.org/nodes.dat',
  'http://www.nodes-dat.com/dl.php?load=nodes&trace=28640713.9721'
];

function parseHumanSize(valStr: string, unitStr: string): number {
  const val = parseFloat(valStr);
  if (Number.isNaN(val)) return 0;
  const u = (unitStr || '').toUpperCase();
  if (u.startsWith('G')) return Math.round(val * 1024 * 1024 * 1024);
  if (u.startsWith('M')) return Math.round(val * 1024 * 1024);
  if (u.startsWith('K')) return Math.round(val * 1024);
  return Math.round(val);
}

function waitForTcpPort(port: number, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      if (Date.now() > deadline) {
        resolve(false);
        return;
      }
      const sock = nodeNet.createConnection({ host: '127.0.0.1', port });
      sock.once('connect', () => {
        sock.destroy();
        resolve(true);
      });
      sock.once('error', () => {
        sock.destroy();
        setTimeout(attempt, 300);
      });
    };
    attempt();
  });
}

async function fetchFirstMirror(urls: string[], destPath: string): Promise<boolean> {
  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await net.fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 64) {
          fs.writeFileSync(destPath, buf);
          return true;
        }
      }
    } catch {
      continue;
    }
  }
  return false;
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

  private toAmuleConfPath(p: string): string {
    // wxFileConfig unescapes backslashes (turning E:\OmniDL\data\amule\Temp into mniDLatamuleemp!).
    // Forward slashes work natively on Windows APIs and are never eaten by wxFileConfig.
    return path.resolve(p).replace(/\\/g, '/');
  }

  private async ensureConfigAndBootstrap(
    log?: (msg: string) => void,
    cacheMB = 512,
    uploadLimitKBps = -1
  ): Promise<void> {
    fs.mkdirSync(this.amuleConfigDir, { recursive: true });
    fs.mkdirSync(this.incomingDir, { recursive: true });
    fs.mkdirSync(this.tempDir, { recursive: true });

    const safeIncoming = this.toAmuleConfPath(this.incomingDir);
    const safeTemp = this.toAmuleConfPath(this.tempDir);
    // aMule FileBufferSize is in bytes (clamped to 16MB~64MB for stability while maximizing disk write batching)
    const amuleBufferBytes = Math.min(64, Math.max(16, Math.round(cacheMB / 8))) * 1024 * 1024;
    const maxUploadVal = uploadLimitKBps >= 0 ? String(uploadLimitKBps) : '512';

    const confPath = path.join(this.amuleConfigDir, 'amule.conf');
    const desiredSettings: Record<string, string> = {
      Nick: 'OmniDL',
      Port: '4662',
      UDPPort: '4672',
      UPnPEnabled: '1',
      ConnectToED2K: '1',
      ConnectToKad: '1',
      Autoconnect: '1',
      Reconnect: '1',
      AllocateFullFile: '0',
      FileBufferSize: String(amuleBufferBytes),
      MaxSourcesPerFile: '800',
      MaxConnections: '1200',
      MaxConnectionsPerFiveSeconds: '40',
      MaxUpload: maxUploadVal,
      MaxDownload: '0',
      IncomingDir: safeIncoming,
      TempDir: safeTemp
    };

    if (!fs.existsSync(confPath)) {
      const conf = [
        '[eMule]',
        ...Object.entries(desiredSettings).map(([k, v]) => `${k}=${v}`),
        '',
        '[ExternalConnect]',
        'AcceptExternalConnections=1',
        'ECAddress=127.0.0.1',
        `ECPort=${EC_PORT}`,
        `ECPassword=${EC_PASS_MD5}`,
        ''
      ].join('\n');
      fs.writeFileSync(confPath, conf, 'utf-8');
    } else {
      // Repair legacy unescaped Windows paths and apply latest performance settings
      let text = fs.readFileSync(confPath, 'utf-8');
      for (const [k, v] of Object.entries(desiredSettings)) {
        const re = new RegExp(`^${k}=.*$`, 'm');
        if (re.test(text)) {
          text = text.replace(re, `${k}=${v}`);
        } else if (text.includes('[eMule]')) {
          text = text.replace('[eMule]', `[eMule]\n${k}=${v}`);
        }
      }
      fs.writeFileSync(confPath, text, 'utf-8');
    }

    const serverMet = path.join(this.amuleConfigDir, 'server.met');
    if (!fs.existsSync(serverMet) || fs.statSync(serverMet).size < 64) {
      const ok = await fetchFirstMirror(SERVER_MET_MIRRORS, serverMet);
      log?.(ok ? '已拉取公共 ED2K 服务器列表 (server.met)' : '未能自动拉取 server.met，将依靠 Kad 网络搜源');
    }

    const nodesDat = path.join(this.amuleConfigDir, 'nodes.dat');
    if (!fs.existsSync(nodesDat) || fs.statSync(nodesDat).size < 64) {
      const ok = await fetchFirstMirror(NODES_DAT_MIRRORS, nodesDat);
      log?.(ok ? '已拉取 Kad 引导节点表 (nodes.dat)' : '未能自动拉取 nodes.dat');
    }
  }

  public async ensureRunning(
    log?: (msg: string) => void,
    cacheMB = 512,
    uploadLimitKBps = -1
  ): Promise<boolean> {
    const bins = this.resolveBinaries();
    if (!bins) return false;

    await this.ensureConfigAndBootstrap(log, cacheMB, uploadLimitKBps);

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
    }

    const portReady = await waitForTcpPort(EC_PORT, 8000);
    if (!portReady) {
      log?.('aMule 控制端口 4712 启动超时，请确认防火墙未拦截 amuled.exe');
      return false;
    }

    // Trigger ED2K + Kad connect actively
    await this.runCmd('connect');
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

  public async addEd2kLink(
    link: string,
    log?: (msg: string) => void,
    cacheMB = 512,
    uploadLimitKBps = -1
  ): Promise<boolean> {
    const ok = await this.ensureRunning(log, cacheMB, uploadLimitKBps);
    if (!ok) return false;
    const out = await this.runCmd(`add ${link}`);
    const summary = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('This is amulecmd') && !l.startsWith('Creating client'))
      .slice(-2)
      .join(' | ');
    if (summary) log?.(`[aMule] ${summary}`);
    return !/connection failed|not connected to amule/i.test(out);
  }

  public async getNetworkStatusSummary(): Promise<string> {
    if (!this.daemonProc) return '';
    const out = await this.runCmd('status');
    const lines = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^(eD2k|Kad|Download|Upload)/i.test(l));
    return lines.join(' | ');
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
