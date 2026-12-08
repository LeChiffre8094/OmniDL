import { AppConfig, EngineType, ProxyPolicy } from './types';

interface DomainFamilyRule {
  siteName: string;
  pattern: RegExp;
  engine: EngineType;
  defaultArgs?: string;
}

// Comprehensive SimpCity + general file-host / image-host / video-host family rules (suffix-agnostic)
const DOMAIN_FAMILIES: DomainFamilyRule[] = [
  // Core multi-file & album file hosts
  {
    siteName: 'bunkr',
    pattern: /(^|\.)(bunkr+|bunkr-albums|balbums)\./i,
    engine: 'gallery-dl',
    defaultArgs: '-o extractor.bunkr.tlds=true -o domain=bunkr.cr'
  },
  {
    siteName: 'gofile',
    pattern: /(^|\.)gofile\./i,
    engine: 'gallery-dl',
    defaultArgs: '-o extractor.gofile.recursive=true'
  },
  {
    siteName: 'filester',
    pattern: /(^|\.)filester\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'pixeldrain',
    pattern: /(^|\.)(pixeldrain\.|pixeldra\.in$)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'cyberdrop',
    pattern: /(^|\.)cyberdrop\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'cyberfile',
    pattern: /(^|\.)cyberfile\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'goonbox',
    pattern: /(^|\.)(goonbox\.|cuckcapital\.cr$|host\.church$|jpeg\.pet$|jpg[0-9]*\.(su|cr|fish|fishing|church|pet|homes)$)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'saint',
    pattern: /(^|\.)(turbo\.cr$|turbovid\.cr$|saint2?\.|saintt\.)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'buzzheavier',
    pattern: /(^|\.)(buzzheavier\.|bzzhr\.|fuckingfast\.)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'fileditch',
    pattern: /(^|\.)(fileditch|embedditch\.st$|theditch\.st$)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'iceyfile',
    pattern: /(^|\.)iceyfile\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'koofr',
    pattern: /(^|\.)(koofr\.|k00\.fr$)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'pillowcase',
    pattern: /(^|\.)(pillows\.su$|pillowcase\.su$)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'rootz',
    pattern: /(^|\.)rootz\.so$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'transferit',
    pattern: /(^|\.)transfer\.it$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'sendcm',
    pattern: /(^|\.)send\.(cm|now)$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'catbox',
    pattern: /(^|\.)(catbox\.moe$|fatbox\.moe$)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'nova',
    pattern: /(^|\.)nova\.storage$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'mediafire',
    pattern: /(^|\.)mediafire\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: '1fichier',
    pattern: /(^|\.)1fichier\.com$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'dropbox',
    pattern: /(^|\.)dropbox\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'pcloud',
    pattern: /(^|\.)(pcloud\.|pc\.cd$)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'box',
    pattern: /(^|\.)box\.com$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'gdrive',
    pattern: /(^|\.)(drive\.google\.com$|docs\.google\.com$)/i,
    engine: 'gallery-dl'
  },
  // Galleries & image hosts
  {
    siteName: 'erome',
    pattern: /(^|\.)erome\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'coomer',
    pattern: /(^|\.)coomer\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'kemono',
    pattern: /(^|\.)kemono\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'imagepond',
    pattern: /(^|\.)(imagepond\.net$|imglike\.com$)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'imagebam',
    pattern: /(^|\.)(imagebam\.com$|imagevenue\.|imgbox\.|imgchest\.|ibb\.co$|imgbb\.co$|imx\.(to|yt)$|lensdump\.com$|l3n\.co$|pixhost\.|postimg\.|postimages\.org$|pimpandhost\.)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'pixiv',
    pattern: /(^|\.)pixiv\.net$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'instagram',
    pattern: /(^|\.)instagram\.com$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'twitter',
    pattern: /(^|\.)(twitter\.com|x\.com)$/i,
    engine: 'gallery-dl'
  },
  // Video hosts -> yt-dlp
  {
    siteName: 'youtube',
    pattern: /(^|\.)(youtube\.com|youtu\.be)$/i,
    engine: 'yt-dlp'
  },
  {
    siteName: 'doodstream',
    pattern: /(^|\.)(doodstream|dood|d000d|d0000d|d0o0d|do0od|ds2play|ds2video|dsvplay|vidply|playmogo|myvidplay|all3do|do7go|d-s\.io)\./i,
    engine: 'yt-dlp'
  },
  {
    siteName: 'mixdrop',
    pattern: /(^|\.)(mixdrop|m1xdrop|miixdrop|mxdrop)\./i,
    engine: 'yt-dlp'
  },
  {
    siteName: 'streamtape',
    pattern: /(^|\.)streamtape\./i,
    engine: 'yt-dlp'
  },
  {
    siteName: 'lulustream',
    pattern: /(^|\.)(lulustream|lulu\.st$|luluvid|luluvdo|luluvd)\./i,
    engine: 'yt-dlp'
  },
  {
    siteName: 'redgifs',
    pattern: /(^|\.)redgifs\./i,
    engine: 'yt-dlp'
  },
  {
    siteName: 'streamable',
    pattern: /(^|\.)streamable\./i,
    engine: 'yt-dlp'
  }
];

const GALLERY_DL_EXTRA_DOMAINS = [
  'imgur.com',
  'danbooru.donmai.us',
  'gelbooru.com',
  'yande.re',
  'konachan.',
  'deviantart.com',
  'artstation.com',
  'flickr.com',
  'pinterest.',
  'tumblr.com',
  'weibo.com',
  'weibo.cn',
  'reddit.com',
  '4chan.org',
  '4plebs.org',
  'bsky.app',
  'civitai.com'
];

const YT_DLP_EXTRA_DOMAINS = [
  'bilibili.com',
  'b23.tv',
  'twitch.tv',
  'vimeo.com',
  'tiktok.com',
  'douyin.com',
  'soundcloud.com',
  'nicovideo.jp',
  'dailymotion.com',
  'facebook.com',
  'fb.watch',
  'pornhub.com',
  'xvideos.com',
  'xnxx.com',
  'spankbang.com',
  'eporner.com',
  'rumble.com',
  'kick.com',
  'odysee.com'
];

const DIRECT_FILE_EXTS = [
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.iso',
  '.exe',
  '.msi',
  '.dmg',
  '.apk',
  '.pdf',
  '.mp4',
  '.mkv',
  '.mov',
  '.avi',
  '.webm',
  '.mp3',
  '.flac',
  '.wav',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif'
];

export interface RouteDecision {
  engine: EngineType;
  extraArgs: string;
  proxyPolicy: ProxyPolicy;
  matchedRuleName?: string;
}

export interface ParsedUrlIdentity {
  siteName: string;
  linkCode: string;
  normalizedKey: string;
}

export function parseUrlIdentity(rawUrl: string): ParsedUrlIdentity {
  const trimmed = rawUrl.trim();
  if (/^ed2k:\/\//i.test(trimmed)) {
    const parts = trimmed.split('|');
    const hash = (parts[4] || '').trim().toLowerCase();
    return {
      siteName: 'ed2k',
      linkCode: hash ? hash.slice(0, 12) : 'ed2k',
      normalizedKey: `ed2k:${hash || trimmed.toLowerCase()}`
    };
  }
  if (/^magnet:\?/i.test(trimmed)) {
    const hashMatch = trimmed.match(/xt=urn:btih:([a-zA-Z0-9]+)/i);
    const linkCode = hashMatch ? hashMatch[1].slice(0, 12).toLowerCase() : 'magnet';
    return {
      siteName: 'torrent',
      linkCode,
      normalizedKey: `torrent:${hashMatch ? hashMatch[1].toLowerCase() : trimmed.toLowerCase()}`
    };
  }
  if (/\.torrent$/i.test(trimmed)) {
    const cleanName = trimmed.replace(/^file:\/\/\/*/i, '').split(/[\\/]/).pop() || 'torrent';
    const base = cleanName.replace(/\.torrent$/i, '');
    return {
      siteName: 'torrent',
      linkCode: base.slice(0, 16),
      normalizedKey: `torrent:${trimmed.toLowerCase()}`
    };
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');

    let siteName = host.split('.')[0] || host;
    const matchedFamily = DOMAIN_FAMILIES.find((f) => f.pattern.test(host));
    if (matchedFamily) {
      siteName = matchedFamily.siteName;
    }

    const segs = parsed.pathname.split('/').filter(Boolean);
    let linkCode = '';
    if (parsed.searchParams.get('v')) {
      linkCode = parsed.searchParams.get('v') || '';
    } else if (segs.length > 0) {
      linkCode = decodeURIComponent(segs[segs.length - 1]);
    }

    const normalizedKey = linkCode ? `${siteName}:${linkCode}` : trimmed.toLowerCase();
    return { siteName, linkCode, normalizedKey };
  } catch {
    return { siteName: 'web', linkCode: '', normalizedKey: trimmed.toLowerCase() };
  }
}

export function formatTaskDisplayTitle(
  siteName: string,
  albumName: string,
  linkCode: string
): string {
  const siteTag = siteName ? `[${siteName}]` : '';
  const cleanAlbum = (albumName || '').trim();
  const cleanCode = (linkCode || '').trim();

  if (cleanAlbum && cleanCode && !cleanAlbum.includes(cleanCode)) {
    return `${siteTag} ${cleanAlbum} (${cleanCode})`.trim();
  }
  if (cleanAlbum) {
    return `${siteTag} ${cleanAlbum}`.trim();
  }
  if (cleanCode) {
    return `${siteTag} ${cleanCode}`.trim();
  }
  return siteTag || 'download';
}

export function routeUrl(rawUrl: string, config: AppConfig): RouteDecision {
  const trimmed = rawUrl.trim();
  const lower = trimmed.toLowerCase();

  if (lower.startsWith('ed2k://')) {
    return { engine: 'amule', extraArgs: '', proxyPolicy: 'direct', matchedRuleName: 'ED2K' };
  }

  if (lower.startsWith('magnet:?') || lower.endsWith('.torrent')) {
    return { engine: 'aria2', extraArgs: '', proxyPolicy: 'direct', matchedRuleName: 'BitTorrent' };
  }

  let host = '';
  let pathname = '';
  try {
    const parsed = new URL(trimmed);
    host = parsed.hostname.toLowerCase();
    pathname = parsed.pathname.toLowerCase();
  } catch {
    host = lower;
  }

  // 1. User custom routing rules take highest priority (also carry per-domain proxyPolicy!)
  for (const rule of config.engines.customRoutes || []) {
    if (!rule.enabled || !rule.domainPattern.trim()) continue;
    const patterns = rule.domainPattern
      .split(/[,;\s]+/)
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    if (patterns.some((p) => host.includes(p) || lower.includes(p))) {
      const familyFallback = DOMAIN_FAMILIES.find((f) => f.pattern.test(host));
      return {
        engine: rule.engine,
        extraArgs: rule.extraArgs || familyFallback?.defaultArgs || '',
        proxyPolicy: rule.proxyPolicy || 'global',
        matchedRuleName: rule.name
      };
    }
  }

  // 2. HLS / DASH playlists -> yt-dlp
  if (pathname.endsWith('.m3u8') || pathname.endsWith('.mpd')) {
    return { engine: 'yt-dlp', extraArgs: '', proxyPolicy: 'global' };
  }

  // 3. Built-in domain family regex matching
  const matchedFamily = DOMAIN_FAMILIES.find((f) => f.pattern.test(host));
  if (matchedFamily) {
    return {
      engine: matchedFamily.engine,
      extraArgs: matchedFamily.defaultArgs || '',
      proxyPolicy: 'global',
      matchedRuleName: matchedFamily.siteName
    };
  }

  // 4. Extra gallery-dl domains
  if (GALLERY_DL_EXTRA_DOMAINS.some((d) => host.includes(d))) {
    return { engine: 'gallery-dl', extraArgs: '', proxyPolicy: 'global' };
  }

  // 5. Extra yt-dlp domains
  if (YT_DLP_EXTRA_DOMAINS.some((d) => host.includes(d))) {
    return { engine: 'yt-dlp', extraArgs: '', proxyPolicy: 'global' };
  }

  // 6. Direct file URL -> built-in HTTP downloader
  if (DIRECT_FILE_EXTS.some((ext) => pathname.endsWith(ext))) {
    return { engine: 'http', extraArgs: '', proxyPolicy: 'global' };
  }

  // 7. Default fallback to gallery-dl
  return { engine: 'gallery-dl', extraArgs: '', proxyPolicy: 'global' };
}

export function sanitizeFolderName(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'download'
  );
}
