import { AppConfig, EngineType } from './types';

const GALLERY_DL_DOMAINS = [
  'gofile.io',
  'bunkr.',
  'bunkrr.',
  'cyberdrop.',
  'pixeldrain.com',
  'dropbox.com',
  'imagepond.net',
  'jpg4.su',
  'jpg5.su',
  'buzzheavier.com',
  'erome.com',
  'cyberfile.me',
  'saint2.su',
  'coomer.',
  'kemono.',
  'pixiv.net',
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
  'instagram.com',
  'twitter.com',
  'x.com',
  'reddit.com',
  '4chan.org',
  '4plebs.org',
  'catbox.moe',
  'imgbox.com',
  'ibb.co',
  'postimg.cc',
  'pixhost.to'
];

const YT_DLP_DOMAINS = [
  'youtube.com',
  'youtu.be',
  'bilibili.com',
  'b23.tv',
  'twitch.tv',
  'vimeo.com',
  'dood.yt',
  'dood.re',
  'doodstream.',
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

  // 3. Built-in gallery-dl file hosts & galleries
  if (GALLERY_DL_DOMAINS.some((d) => host.includes(d))) {
    return { engine: 'gallery-dl', extraArgs: '' };
  }

  // 4. Built-in yt-dlp video/audio platforms
  if (YT_DLP_DOMAINS.some((d) => host.includes(d))) {
    return { engine: 'yt-dlp', extraArgs: '' };
  }

  // 5. Direct file URL -> built-in HTTP downloader
  if (DIRECT_FILE_EXTS.some((ext) => pathname.endsWith(ext))) {
    return { engine: 'http', extraArgs: '' };
  }

  // 6. Default fallback to gallery-dl (broadest support for file hosts & folders)
  return { engine: 'gallery-dl', extraArgs: '' };
}

export function extractInitialTitle(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    const segs = parsed.pathname.split('/').filter(Boolean);
    const tail = segs.slice(-2).join('_') || parsed.hostname;
    const shortHost = parsed.hostname.replace(/^www\./, '');
    return `${shortHost} — ${decodeURIComponent(tail)}`.slice(0, 120);
  } catch {
    return rawUrl.trim().slice(0, 120);
  }
}

export function sanitizeFolderName(name: string): string {
  return name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100) || 'download';
}
