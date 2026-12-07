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

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ');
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
  signal?: AbortSignal,
  timeoutMs = 12000
): Promise<string> {
  const res = await fetchWithTimeout(url, { method: 'GET', headers }, timeoutMs, signal);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

function isUsableAlbumTitle(candidate: string, siteName: string, linkCode: string): boolean {
  const clean = candidate.trim();
  if (!clean || clean.length > 160) return false;
  const lower = clean.toLowerCase();
  if (
    lower === siteName.toLowerCase() ||
    lower === linkCode.toLowerCase() ||
    lower.includes('just a moment') ||
    lower.includes('attention required') ||
    lower.includes('access denied') ||
    lower.includes('cloud storage made simple') ||
    lower.includes('image hosting') ||
    lower.includes('404') ||
    lower.includes('cloudflare')
  ) {
    return false;
  }
  return true;
}

export async function probeGenericAlbumHtml(
  rawUrl: string,
  siteName: string,
  linkCode: string
): Promise<{ albumName?: string; totalFiles?: number }> {
  try {
    const parsed = new URL(rawUrl);
    const html = await fetchText(rawUrl, { Referer: `${parsed.origin}/` }, undefined, 10000);
    let albumName: string | undefined;
    let totalFiles: number | undefined;

    // 1. og:title meta tag
    const ogMatch =
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    if (ogMatch) {
      const cleaned = decodeHtmlEntities(ogMatch[1])
        .replace(/\s*[-|·•—]\s*(?:GoonBox|Bunkr|Filester|Cyberdrop|Pixeldrain|Gofile|EroMe).*$/i, '')
        .trim();
      if (isUsableAlbumTitle(cleaned, siteName, linkCode)) albumName = cleaned;
    }

    // 2. First meaningful <h1>
    if (!albumName) {
      const h1Re = /<h1[^>]*>([\s\S]*?)<\/h1>/gi;
      let m: RegExpExecArray | null;
      while ((m = h1Re.exec(html)) !== null) {
        const cleaned = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '')).trim();
        if (isUsableAlbumTitle(cleaned, siteName, linkCode)) {
          albumName = cleaned;
          break;
        }
      }
    }

    // 3. <title> fallback
    if (!albumName) {
      const tMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (tMatch) {
        const cleaned = decodeHtmlEntities(tMatch[1])
          .replace(/\s*[-|·•—]\s*(?:GoonBox|Bunkr|Filester|Cyberdrop|Pixeldrain|Gofile|EroMe).*$/i, '')
          .trim();
        if (isUsableAlbumTitle(cleaned, siteName, linkCode)) albumName = cleaned;
      }
    }

    const plainText = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');
    const filesMatch = plainText.match(/(\d[\d,]*)\s+(?:Files?|Images?|Photos?|Videos?|Items?)\b/i);
    if (filesMatch) {
      const n = parseInt(filesMatch[1].replace(/,/g, ''), 10);
      if (!Number.isNaN(n) && n > 0) totalFiles = n;
    }

    return { albumName, totalFiles };
  } catch {
    return {};
  }
}


export async function probePixeldrainFile(
  rawUrl: string
): Promise<{ albumName?: string; totalFiles?: number; fileSizes?: Record<string, number> }> {
  try {
    const m = rawUrl.match(/(?:pixeldrain\.[a-z]+|pixeldra\.in)\/u\/([a-zA-Z0-9_-]+)/i);
    if (!m) return {};
    const fileId = m[1];
    const res = await fetchWithTimeout(
      `https://pixeldrain.com/api/file/${fileId}/info`,
      { method: 'GET', headers: { Accept: 'application/json', Referer: 'https://pixeldrain.com/' } },
      10000
    );
    if (!res.ok) return {};
    const data: any = await res.json();
    const name = typeof data?.name === 'string' && data.name.trim() ? data.name.trim() : undefined;
    const size = Number(data?.size || 0);
    const fileSizes: Record<string, number> = {};
    if (name && size > 0) fileSizes[name] = size;
    return { albumName: name, totalFiles: 1, fileSizes };
  } catch {
    return {};
  }
}

export async function probePixeldrainList(
  rawUrl: string
): Promise<{ albumName?: string; totalFiles?: number; fileSizes?: Record<string, number> }> {
  try {
    const m = rawUrl.match(/(?:pixeldrain\.[a-z]+|pixeldra\.in)\/l\/([a-zA-Z0-9_-]+)/i);
    if (!m) return {};
    const listId = m[1];
    const res = await fetchWithTimeout(
      `https://pixeldrain.com/api/list/${listId}`,
      { method: 'GET', headers: { Accept: 'application/json', Referer: 'https://pixeldrain.com/' } },
      10000
    );
    if (!res.ok) return {};
    const data: any = await res.json();
    const albumName = typeof data?.title === 'string' && data.title.trim() ? data.title.trim() : undefined;
    const filesArr = Array.isArray(data?.files) ? data.files : [];
    const totalFiles = Number(data?.file_count || filesArr.length || 0) || undefined;
    const fileSizes: Record<string, number> = {};
    for (const item of filesArr) {
      if (item && typeof item.name === 'string' && Number(item.size) > 0) {
        fileSizes[item.name] = Number(item.size);
      }
    }
    return { albumName, totalFiles, fileSizes };
  } catch {
    return {};
  }
}

export async function resolveBunkrFileToAlbum(
  rawUrl: string
): Promise<{ albumUrl: string; albumId: string } | null> {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.pathname.startsWith('/f/')) return null;
    const candidates = [rawUrl, `https://bunkr.cr${parsed.pathname}`];
    for (const target of candidates) {
      try {
        const html = await fetchText(target, { Referer: `${parsed.origin}/` }, undefined, 10000);
        // Match "More files in this <a href='.../a/<id>'>album</a>" or any /a/<id> album link
        const nearMatch =
          html.match(/more\s+files\s+in\s+this[\s\S]{0,200}?href=["']([^"']*\/a\/([a-zA-Z0-9_-]+))["']/i) ||
          html.match(/href=["']((?:https?:\/\/[^"']*bunkr[^"']*)?\/a\/([a-zA-Z0-9_-]+))["'][^>]*>\s*album\s*<\/a>/i) ||
          html.match(/href=["'](\/a\/([a-zA-Z0-9_-]{4,}))["']/i);
        if (nearMatch && nearMatch[2]) {
          const albumId = nearMatch[2];
          return { albumUrl: `https://bunkr.cr/a/${albumId}`, albumId };
        }
      } catch {
        continue;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function probeBunkrAlbumHtml(
  rawUrl: string
): Promise<{ albumName?: string; totalFiles?: number }> {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.pathname.startsWith('/a/')) return {};
    const canonical = `https://bunkr.cr${parsed.pathname}`;
    return await probeGenericAlbumHtml(canonical, 'bunkr', parsed.pathname.split('/').pop() || '');
  } catch {
    return {};
  }
}

function extractFilesterTitle(html: string): string | undefined {
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) {
    const clean = decodeHtmlEntities(h1[1].replace(/<[^>]+>/g, '')).trim();
    if (clean && clean.length < 160) return clean;
  }
  const t = html.match(/<title>([^<]+)<\/title>/i);
  if (t) {
    const clean = decodeHtmlEntities(t[1]).replace(/\s*[-|]\s*Filester.*$/i, '').trim();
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

  const linkRe = /<a\b[^>]*href=["'](?:https?:\/\/[^"']+)?\/f\/([a-zA-Z0-9_-]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    const slug = m[1];
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    const innerText = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '\n'))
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

// High-speed parallel BFS subfolder discovery (Promise.all per depth level)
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
    const rootHtml = await fetchText(canonicalUrl, { Referer: 'https://filester.me/' }, signal, 12000);
    result.albumName = extractFilesterTitle(rootHtml);
    result.directFileCount = extractDirectFileCount(rootHtml);

    let currentLevel: Array<{ slug: string; name: string; relPath: string; fileCount: number }> = [];
    for (const child of extractChildFolders(rootHtml, rootSlug)) {
      if (visited.has(child.slug)) continue;
      visited.add(child.slug);
      currentLevel.push({
        slug: child.slug,
        name: child.name,
        relPath: sanitizeFolderName(child.name),
        fileCount: child.fileCount
      });
    }

    // Parallel BFS up to depth 3 (all subfolders in each level probed concurrently!)
    for (let depth = 1; depth <= 3 && currentLevel.length > 0 && result.subfolders.length < 100; depth++) {
      const nextLevel: Array<{ slug: string; name: string; relPath: string; fileCount: number }> = [];

      const inspected = await Promise.all(
        currentLevel.map(async (item) => {
          const subUrl = `https://filester.me/f/${item.slug}`;
          if (depth >= 3) {
            return { item, subUrl, leafFileCount: item.fileCount, nested: [] as Array<{ slug: string; name: string; fileCount: number }> };
          }
          try {
            const subHtml = await fetchText(subUrl, { Referer: canonicalUrl }, signal, 10000);
            const parsedCount = extractDirectFileCount(subHtml);
            const leafFileCount = parsedCount > 0 ? parsedCount : item.fileCount;
            const nested = extractChildFolders(subHtml, item.slug);
            return { item, subUrl, leafFileCount, nested };
          } catch {
            return { item, subUrl, leafFileCount: item.fileCount, nested: [] as Array<{ slug: string; name: string; fileCount: number }> };
          }
        })
      );

      for (const { item, subUrl, leafFileCount, nested } of inspected) {
        const freshNested = nested.filter((c) => !visited.has(c.slug));
        if (freshNested.length > 0) {
          for (const nc of freshNested) {
            visited.add(nc.slug);
            nextLevel.push({
              slug: nc.slug,
              name: nc.name,
              relPath: path.join(item.relPath, sanitizeFolderName(nc.name)),
              fileCount: nc.fileCount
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

      currentLevel = nextLevel;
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
      const textName = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '')).trim();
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
