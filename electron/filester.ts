import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import { sanitizeFolderName } from './router';

export interface FilesterEntry {
  slug: string;
  name: string;
  size: number;
}

function fetchText(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(
      url,
      {
        signal,
        timeout: 15000,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          ...headers
        }
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const next = new URL(res.headers.location, url).toString();
          res.resume();
          fetchText(next, headers, signal).then(resolve, reject);
          return;
        }
        if (res.statusCode && res.statusCode >= 400) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve(body));
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

function postJson(
  url: string,
  payload: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<any> {
  return new Promise((resolve, reject) => {
    const bodyStr = JSON.stringify(payload);
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      url,
      {
        method: 'POST',
        signal,
        timeout: 15000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyStr),
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          ...headers
        }
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`API HTTP ${res.statusCode}: ${data.slice(0, 160)}`));
            return;
          }
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('API timeout'));
    });
    req.write(bodyStr);
    req.end();
  });
}

function downloadStream(
  url: string,
  destPath: string,
  referer: string,
  onProgress: (downloaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<number> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(
      url,
      {
        signal,
        timeout: 30000,
        headers: {
          Referer: referer,
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        }
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const next = new URL(res.headers.location, url).toString();
          res.resume();
          downloadStream(next, destPath, referer, onProgress, signal).then(resolve, reject);
          return;
        }
        if (res.statusCode && res.statusCode >= 400) {
          res.resume();
          reject(new Error(`Download HTTP ${res.statusCode}`));
          return;
        }
        const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
        const partPath = `${destPath}.part`;
        const out = fs.createWriteStream(partPath);
        let downloaded = 0;

        res.on('data', (chunk: Buffer) => {
          downloaded += chunk.length;
          onProgress(downloaded, total);
        });

        res.pipe(out);

        out.on('finish', () => {
          try {
            fs.renameSync(partPath, destPath);
          } catch {
            // fallback if cross-device
          }
          resolve(downloaded);
        });
        out.on('error', reject);
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Download timeout'));
    });
  });
}

export async function probeBunkrAlbumHtml(
  rawUrl: string
): Promise<{ albumName?: string; totalFiles?: number }> {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.pathname.startsWith('/a/')) return {};
    const canonical = `https://bunkr.cr${parsed.pathname}`;
    const html = await fetchText(canonical, { Referer: 'https://bunkr.cr/' });
    let albumName: string | undefined;
    let totalFiles: number | undefined;

    const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1Match) {
      const cleaned = h1Match[1].replace(/<[^>]+>/g, '').trim();
      if (cleaned && cleaned.length < 160) albumName = cleaned;
    }

    const filesMatch = html.match(/(\d[\d,]*)\s+Files?\b/i);
    if (filesMatch) {
      const n = parseInt(filesMatch[1].replace(/,/g, ''), 10);
      if (!Number.isNaN(n) && n > 0) totalFiles = n;
    }

    return { albumName, totalFiles };
  } catch {
    return {};
  }
}

export async function runNativeFilesterFallback(
  folderUrl: string,
  outputDir: string,
  callbacks: {
    log: (msg: string) => void;
    onTotals: (totalFiles: number, albumName?: string) => void;
    onFileProgress: (fileName: string, downloaded: number, total: number, completedCount: number) => void;
  },
  signal?: AbortSignal
): Promise<number> {
  const canonicalUrl = folderUrl.replace(/filester\.[a-z]+/i, 'filester.me');
  callbacks.log(`[Filester 原生回退] 正在解析目录页面: ${canonicalUrl}`);

  const visited = new Set<string>();
  const entries: FilesterEntry[] = [];
  const seenSlugs = new Set<string>();
  let nextPage: string | null = canonicalUrl;
  let albumName: string | undefined;

  while (nextPage && !visited.has(nextPage) && visited.size < 30) {
    visited.add(nextPage);
    const html = await fetchText(nextPage, { Referer: 'https://filester.me/' }, signal);

    if (!albumName) {
      const titleMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || html.match(/<title>([^<]+)<\/title>/i);
      if (titleMatch) {
        const clean = titleMatch[1].replace(/<[^>]+>/g, '').replace(/\s*[-|]\s*Filester.*$/i, '').trim();
        if (clean) albumName = clean;
      }
    }

    // Extract /d/<slug> links from folder page
    const linkRegex = /href=["'](?:https?:\/\/[^"']+)?\/d\/([a-zA-Z0-9_-]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = linkRegex.exec(html)) !== null) {
      const slug = m[1];
      if (seenSlugs.has(slug)) continue;
      seenSlugs.add(slug);
      const textName = m[2].replace(/<[^>]+>/g, '').trim();
      entries.push({ slug, name: textName || `${slug}.bin`, size: 0 });
    }

    // Check pagination (?page=N)
    const nextMatch = html.match(/href=["']([^"']*\?page=\d+[^"']*)["'][^>]*>\s*(?:Next|→|&rarr;)/i);
    nextPage = nextMatch ? new URL(nextMatch[1], canonicalUrl).toString() : null;
  }

  if (entries.length === 0) {
    callbacks.log('[Filester 原生回退] 页面未找到公开的 /d/<slug> 文件条目（可能需要密码或链接已失效）');
    return 0;
  }

  callbacks.onTotals(entries.length, albumName);
  callbacks.log(`[Filester 原生回退] 解析到 ${entries.length} 个文件，开始下载...`);
  fs.mkdirSync(outputDir, { recursive: true });

  let completed = 0;
  for (const entry of entries) {
    if (signal?.aborted) break;
    try {
      const payload = await postJson(
        'https://filester.me/v2/api/public/download',
        { file_slug: entry.slug },
        { Referer: canonicalUrl, Origin: 'https://filester.me' },
        signal
      );

      const server = String(payload?.server || '').replace(/\/+$/, '');
      const filePath = String(payload?.file || '').replace(/^\/+/, '');
      const token = String(payload?.token || '');
      if (!server || !filePath) {
        callbacks.log(`[Filester 原生回退] 跳过 ${entry.slug}: API 未返回直链`);
        continue;
      }

      const directUrl = token ? `${server}/${filePath}?token=${encodeURIComponent(token)}` : `${server}/${filePath}`;
      const rawName = decodeURIComponent(path.basename(filePath)) || entry.name;
      const safeName = sanitizeFolderName(rawName);
      const destPath = path.join(outputDir, safeName);

      if (fs.existsSync(destPath) && fs.statSync(destPath).size > 0) {
        completed++;
        callbacks.onFileProgress(safeName, 1, 1, completed);
        callbacks.log(`[Filester 原生回退] 已存在跳过: ${safeName}`);
        continue;
      }

      callbacks.log(`[Filester 原生回退] 下载 (${completed + 1}/${entries.length}): ${safeName}`);
      await downloadStream(
        directUrl,
        destPath,
        canonicalUrl,
        (dl, tot) => callbacks.onFileProgress(safeName, dl, tot, completed),
        signal
      );
      completed++;
      callbacks.onFileProgress(safeName, 1, 1, completed);
    } catch (err: any) {
      callbacks.log(`[Filester 原生回退] 文件 ${entry.slug} 失败: ${err?.message || err}`);
    }
  }

  return completed;
}
