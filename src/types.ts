export type {
  AfterAllDoneAction,
  AppConfig,
  ArchiveFormat,
  ColorTag,
  CompressionRule,
  CustomRouteRule,
  EngineStatus,
  EngineType,
  PreviewMediaFile,
  ProxyPolicy,
  SystemMetrics,
  TaskItem,
  TaskStatus,
  TorrentFileInfo,
  TorrentSelectionPrompt
} from '../electron/types';

import type { OmniDlApi } from '../electron/preload';

declare global {
  interface Window {
    omnidl: OmniDlApi;
  }
}

export function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '0.0 KB/s';
  if (bytesPerSec < 1024 * 1024) {
    return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatElapsed(ms: number): string {
  if (!ms || ms < 1000) return '0s';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return `${m}m ${remS}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}
