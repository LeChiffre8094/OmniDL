import { net } from 'electron';
import fs from 'fs';
import path from 'path';
import { sanitizeFolderName } from './router';

export interface FilesterSubfolder {
  url: string;
  slug: string;
  name: string;
  relPath: string;
  fileCount: number;
}

export interface FilesterDiscoveryResult {
  albumName?: string;
  directFileCount: number;
  totalFiles: number;
  subfolders: FilesterSubfolder[];
}

export interface FilesterEntry {
  slug: string;
  name: string;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 15000,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  try {
    return await net.fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        ...(init.headers || {})
      }
    });
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function fetchText(
  url: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal
): Promise<string> {
  const res = await fetchWithTimeout(url, { method: 'GET', headers }, 15000, signal);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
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

function extractFilesterTitle(html: string): string | undefined {
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) {
    const clean = h1[1].replace(/<[^>]+>/g, '').trim();
    if (clean && clean.length < 160) return clean;
  }
  const t = html.match(/<title>([^<]+)<\/title>/i);
  if (t) {
    const clean = t[1].replace(/\s*[-|]\s*Filester.*$/i, '').trim();
    if (clean) return clean;
  }
  return undefined;
}

function extractDirectFileCount(html: string): number {
  const m = html.match(/(\d[\d,]*)\s+files?\b/i);
  if (m) {
    const n = parseInt(m[1].replace(/,/g, ''), 10);
    if (!Number.isNaN(n)) return n;
  }
  return 0;
}

function extractChildFolders(
  html: string,
  currentSlug: string
): Array<{ slug: string; name: string; fileCount: number }> {
  const found: Array<{ slug: string; name: string; fileCount: number }> = [];
  const seen = new Set<string>([currentSlug]);

  // Match anchor tags pointing to /f/<subslug>
  const linkRe = /<a\b[^>]*href=["'](?:https?:\/\/[^"']+)?\/f\/([a-zA-Z0-9_-]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    const slug = m[1];
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    const innerText = m[2]
      .replace(/<[^>]+>/g, '\n')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    let fileCount = 0;
    const nameParts: string[] = [];
    for (const part of innerText) {
      const cntMatch = part.match(/^(\d[\d,]*)\s+files?$/i);
      if (cntMatch) {
        fileCount = parseInt(cntMatch[1].replace(/,/g, ''), 10) || 0;
      } else if (!/^\d+\s+subfolders?$/i.test(part)) {
        nameParts.push(part);
      }
    }

    const name = nameParts[0] || slug;
    found.push({ slug, name, fileCount });
  }

  return found;
}

export async function discoverFilesterSubfolders(
  rawUrl: string,
  signal?: AbortSignal
): Promise<FilesterDiscoveryResult> {
  const canonicalUrl = rawUrl.replace(/filester\.[a-z]+/i, 'filester.me');
  const rootSlugMatch = canonicalUrl.match(/\/f\/([a-zA-Z0-9_-]+)/);
  const rootSlug = rootSlugMatch ? rootSlugMatch[1] : '';

  const result: FilesterDiscoveryResult = {
    directFileCount: 0,
    totalFiles: 0,
    subfolders: []
  };

  if (!rootSlug) return result;

  const visited = new Set<string>([rootSlug]);

  try {
    const rootHtml = await fetchText(canonicalUrl, { Referer: 'https://filester.me/' }, signal);
    result.albumName = extractFilesterTitle(rootHtml);
    result.directFileCount = extractDirectFileCount(rootHtml);

    const queue: Array<{ slug: string; name: string; relPath: string; fileCount: number; depth: number }> = [];
    for (const child of extractChildFolders(rootHtml, rootSlug)) {
      if (visited.has(child.slug)) continue;
      visited.add(child.slug);
      queue.push({
        slug: child.slug,
        name: child.name,
        relPath: sanitizeFolderName(child.name),
        fileCount: child.fileCount,
        depth: 1
      });
    }

    // BFS up to depth 3 so nested folders inside subfolders are also discovered
    while (queue.length > 0 && result.subfolders.length < 100) {
      const item = queue.shift()!;
      const subUrl = `https://filester.me/f/${item.slug}`;
      let nestedChildren: Array<{ slug: string; name: string; fileCount: number }> = [];
      let leafFileCount = item.fileCount;

      if (item.depth < 3) {
        try {
          const subHtml = await fetchText(subUrl, { Referer: canonicalUrl }, signal);
          const parsedCount = extractDirectFileCount(subHtml);
          if (parsedCount > 0) leafFileCount = parsedCount;
          nestedChildren = extractChildFolders(subHtml, item.slug).filter((c) => !visited.has(c.slug));
        } catch {
          // If probing child fails, still queue it for gallery-dl
        }
      }

      if (nestedChildren.length > 0) {
        for (const nc of nestedChildren) {
          visited.add(nc.slug);
          queue.push({
            slug: nc.slug,
            name: nc.name,
            relPath: path.join(item.relPath, sanitizeFolderName(nc.name)),
            fileCount: nc.fileCount,
            depth: item.depth + 1
          });
        }
        if (leafFileCount > 0) {
          result.subfolders.push({
            url: subUrl,
            slug: item.slug,
            name: item.name,
            relPath: item.relPath,
            fileCount: leafFileCount
          });
        }
      } else {
        result.subfolders.push({
          url: subUrl,
          slug: item.slug,
          name: item.name,
          relPath: item.relPath,
          fileCount: leafFileCount
        });
      }
    }

    const subSum = result.subfolders.reduce((acc, s) => acc + (s.fileCount || 0), 0);
    result.totalFiles = result.directFileCount + subSum;
  } catch {
    // Return partial result cleanly
  }

  return result;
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

  while (nextPage && !visited.has(nextPage) && visited.size < 40) {
    visited.add(nextPage);
    const html = await fetchText(nextPage, { Referer: 'https://filester.me/' }, signal);
    if (!albumName) albumName = extractFilesterTitle(html);

    const linkRegex = /href=["'](?:https?:\/\/[^"']+)?\/d\/([a-zA-Z0-9_-]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = linkRegex.exec(html)) !== null) {
      const slug = m[1];
      if (seenSlugs.has(slug)) continue;
      seenSlugs.add(slug);
      const textName = m[2].replace(/<[^>]+>/g, '').trim();
      entries.push({ slug, name: textName || `${slug}.bin` });
    }

    const nextMatch = html.match(/href=["']([^"']*\?page=\d+[^"']*)["'][^>]*>\s*(?:Next|→|&rarr;)/i);
    nextPage = nextMatch ? new URL(nextMatch[1], canonicalUrl).toString() : null;
  }

  if (entries.length === 0) {
    callbacks.log('[Filester 原生回退] 页面未找到公开的 /d/<slug> 文件条目');
    return 0;
  }

  callbacks.onTotals(entries.length, albumName);
  fs.mkdirSync(outputDir, { recursive: true });

  let completed = 0;
  for (const entry of entries) {
    if (signal?.aborted) break;
    try {
      const apiRes = await fetchWithTimeout(
        'https://filester.me/v2/api/public/download',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Referer: canonicalUrl,
            Origin: 'https://filester.me'
          },
          body: JSON.stringify({ file_slug: entry.slug })
        },
        15000,
        signal
      );
      if (!apiRes.ok) throw new Error(`API HTTP ${apiRes.status}`);
      const payload: any = await apiRes.json();

      const server = String(payload?.server || '').replace(/\/+$/, '');
      const filePath = String(payload?.file || '').replace(/^\/+/, '');
      const token = String(payload?.token || '');
      if (!server || !filePath) continue;

      const directUrl = token ? `${server}/${filePath}?token=${encodeURIComponent(token)}` : `${server}/${filePath}`;
      const rawName = decodeURIComponent(path.basename(filePath)) || entry.name;
      const safeName = sanitizeFolderName(rawName);
      const destPath = path.join(outputDir, safeName);

      if (fs.existsSync(destPath) && fs.statSync(destPath).size > 0) {
        completed++;
        callbacks.onFileProgress(safeName, 1, 1, completed);
        continue;
      }

      const fileRes = await fetchWithTimeout(
        directUrl,
        { method: 'GET', headers: { Referer: canonicalUrl } },
        60000,
        signal
      );
      if (!fileRes.ok || !fileRes.body) throw new Error(`Download HTTP ${fileRes.status}`);

      const total = parseInt(fileRes.headers.get('content-length') || '0', 10) || 0;
      const partPath = `${destPath}.part`;
      const out = fs.createWriteStream(partPath);
      const reader = fileRes.body.getReader();
      let downloaded = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          out.write(Buffer.from(value));
          downloaded += value.byteLength;
          callbacks.onFileProgress(safeName, downloaded, total, completed);
        }
      }
      await new Promise<void>((resolve, reject) => {
        out.end(() => resolve());
        out.on('error', reject);
      });
      fs.renameSync(partPath, destPath);
      completed++;
      callbacks.onFileProgress(safeName, 1, 1, completed);
    } catch (err: any) {
      callbacks.log(`[Filester 原生回退] 文件 ${entry.slug} 失败: ${err?.message || err}`);
    }
  }

  return completed;
}
