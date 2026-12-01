import { AppConfig, EngineType } from './types';

interface DomainFamilyRule {
  siteName: string;
  pattern: RegExp;
  engine: EngineType;
  defaultArgs?: string;
}

// Prefix/family regex rules so TLD rotations (bunkr.ph/.si/.cr/.sk/.black, filester.me/.sh/.si/.gg, etc.)
// are matched automatically without hardcoding every single suffix.
const DOMAIN_FAMILIES: DomainFamilyRule[] = [
  {
    siteName: 'bunkr',
    pattern: /(^|\.)(bunkr+|bunkr-albums|balbums)\./i,
    engine: 'gallery-dl',
    defaultArgs: '-o domain=bunkr.cr'
  },
  {
    siteName: 'filester',
    pattern: /(^|\.)filester\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'goonbox',
    pattern: /(^|\.)goonbox\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'gofile',
    pattern: /(^|\.)gofile\./i,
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
    siteName: 'pixeldrain',
    pattern: /(^|\.)pixeldrain\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'buzzheavier',
    pattern: /(^|\.)buzzheavier\./i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'saint',
    pattern: /(^|\.)(saint2?|saintt)\./i,
    engine: 'gallery-dl'
  },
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
    siteName: 'jpgfish',
    pattern: /(^|\.)(jpg[0-9]*\.(su|fish|church|pet)|imagepond\.net|imglike\.)/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'catbox',
    pattern: /(^|\.)catbox\.moe$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'dropbox',
    pattern: /(^|\.)dropbox\.com$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'mediafire',
    pattern: /(^|\.)mediafire\.com$/i,
    engine: 'gallery-dl'
  },
  {
    siteName: 'sendcm',
    pattern: /(^|\.)send\.(cm|now)$/i,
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
  {
    siteName: 'youtube',
    pattern: /(^|\.)(youtube\.com|youtu\.be)$/i,
    engine: 'yt-dlp'
  },
  {
    siteName: 'doodstream',
    pattern: /(^|\.)(doodstream|dood|d000d|ds2play|vidply)\./i,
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
  'imgbox.com',
  'ibb.co',
  'postimg.cc',
  'pixhost.to'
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
  'kick.com'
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
  matchedRuleName?: string;
}

export interface ParsedUrlIdentity {
  siteName: string;
  linkCode: string;
  normalizedKey: string;
}

export function parseUrlIdentity(rawUrl: string): ParsedUrlIdentity {
  const trimmed = rawUrl.trim();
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

  let host = '';
  let pathname = '';
  try {
    const parsed = new URL(trimmed);
    host = parsed.hostname.toLowerCase();
    pathname = parsed.pathname.toLowerCase();
  } catch {
    host = lower;
  }

  // 1. User custom routing rules take highest priority
  for (const rule of config.engines.customRoutes || []) {
    if (!rule.enabled || !rule.domainPattern.trim()) continue;
    const patterns = rule.domainPattern
      .split(/[,;\s]+/)
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    if (patterns.some((p) => host.includes(p) || lower.includes(p))) {
      return {
        engine: rule.engine,
        extraArgs: rule.extraArgs || '',
        matchedRuleName: rule.name
      };
    }
  }

  // 2. HLS / DASH playlists -> yt-dlp
  if (pathname.endsWith('.m3u8') || pathname.endsWith('.mpd')) {
    return { engine: 'yt-dlp', extraArgs: '' };
  }

  // 3. Built-in domain family regex matching (suffix-agnostic for bunkr.*, filester.*, cyberdrop.*, etc.)
  const matchedFamily = DOMAIN_FAMILIES.find((f) => f.pattern.test(host));
  if (matchedFamily) {
    return {
      engine: matchedFamily.engine,
      extraArgs: matchedFamily.defaultArgs || '',
      matchedRuleName: matchedFamily.siteName
    };
  }

  // 4. Extra gallery-dl domains
  if (GALLERY_DL_EXTRA_DOMAINS.some((d) => host.includes(d))) {
    return { engine: 'gallery-dl', extraArgs: '' };
  }

  // 5. Extra yt-dlp domains
  if (YT_DLP_EXTRA_DOMAINS.some((d) => host.includes(d))) {
    return { engine: 'yt-dlp', extraArgs: '' };
  }

  // 6. Direct file URL -> built-in HTTP downloader
  if (DIRECT_FILE_EXTS.some((ext) => pathname.endsWith(ext))) {
    return { engine: 'http', extraArgs: '' };
  }

  // 7. Default fallback to gallery-dl
  return { engine: 'gallery-dl', extraArgs: '' };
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
