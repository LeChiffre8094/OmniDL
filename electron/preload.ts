import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  AppConfig,
  EngineStatus,
  EngineType,
  PreviewMediaFile,
  ProxyPolicy,
  SystemMetrics,
  TaskItem,
  TorrentSelectionPrompt
} from './types';

const api = {
  getInitialState: (): Promise<{
    config: AppConfig;
    tasks: TaskItem[];
    engines: EngineStatus[];
    globalRunning: boolean;
    paths: { baseDir: string; defaultDownloadsDir: string; binDir: string; isPortable: boolean };
  }> => ipcRenderer.invoke('app:get-initial-state'),

  updateConfig: (partial: Partial<AppConfig>): Promise<AppConfig> =>
    ipcRenderer.invoke('config:update', partial),

  selectFolder: (defaultPath?: string): Promise<string | null> =>
    ipcRenderer.invoke('dialog:select-folder', defaultPath),

  selectFile: (filters?: Array<{ name: string; extensions: string[] }>): Promise<string | null> =>
    ipcRenderer.invoke('dialog:select-file', filters),

  addUrls: (
    rawInput: string,
    group?: string,
    engine?: EngineType,
    options?: { startImmediately?: boolean; customFolderName?: string }
  ): Promise<TaskItem[]> =>
    ipcRenderer.invoke('tasks:add', {
      rawInput,
      group,
      engine,
      startImmediately: options?.startImmediately,
      customFolderName: options?.customFolderName
    }),

  pauseTask: (id: string): Promise<void> => ipcRenderer.invoke('tasks:pause', id),
  resumeTask: (id: string): Promise<void> => ipcRenderer.invoke('tasks:resume', id),
  restartTask: (id: string): Promise<void> => ipcRenderer.invoke('tasks:restart', id),
  retryTaskWithProxy: (id: string, proxyOverride: ProxyPolicy): Promise<void> =>
    ipcRenderer.invoke('tasks:retry-with-proxy', { id, proxyOverride }),
  confirmTorrentSelection: (
    id: string,
    indices: number[],
    startImmediately = true,
    customFolderName = ''
  ): Promise<void> =>
    ipcRenderer.invoke('tasks:confirm-torrent-selection', {
      id,
      indices,
      startImmediately,
      customFolderName
    }),
  restartAllUnfinished: (): Promise<void> => ipcRenderer.invoke('tasks:restart-unfinished'),
  removeTasks: (ids: string[], deleteFiles: boolean): Promise<void> =>
    ipcRenderer.invoke('tasks:remove', { ids, deleteFiles }),
  clearCompleted: (): Promise<void> => ipcRenderer.invoke('tasks:clear-completed'),
  updateTaskMeta: (id: string, patch: Partial<TaskItem>): Promise<TaskItem | null> =>
    ipcRenderer.invoke('tasks:update-meta', { id, patch }),
  saveTasksNow: (): Promise<void> => ipcRenderer.invoke('tasks:save-now'),
  exportTasks: (ids: string[]): Promise<boolean> => ipcRenderer.invoke('tasks:export', ids),
  importTasks: (): Promise<number> => ipcRenderer.invoke('tasks:import'),

  setGlobalRunning: (running: boolean): Promise<void> =>
    ipcRenderer.invoke('queue:set-global-running', running),

  openFolder: (dirPath: string): Promise<void> => ipcRenderer.invoke('shell:open-folder', dirPath),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:open-external', url),
  openFileExternal: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke('shell:open-file-external', filePath),
  getPreviewFiles: (
    taskId: string
  ): Promise<{ title: string; dir: string; files: PreviewMediaFile[] }> =>
    ipcRenderer.invoke('preview:get-files', taskId),
  releasePreview: (): Promise<void> => ipcRenderer.invoke('preview:release'),
  previewTask: (taskId: string): Promise<boolean> => ipcRenderer.invoke('shell:preview-task', taskId),
  copyText: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:write', text),
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return String((file as any)?.path || '');
    }
  },
  readClipboard: (): Promise<string> => ipcRenderer.invoke('clipboard:read'),

  refreshEngines: (): Promise<EngineStatus[]> => ipcRenderer.invoke('engines:refresh'),
  checkPublicIp: (): Promise<string> => ipcRenderer.invoke('network:check-ip'),

  getCookies: (): Promise<string> => ipcRenderer.invoke('cookies:get'),
  saveCookies: (content: string): Promise<void> => ipcRenderer.invoke('cookies:save', content),
  importCookiesFile: (): Promise<boolean> => ipcRenderer.invoke('cookies:import-file'),
  exportCookiesFile: (): Promise<boolean> => ipcRenderer.invoke('cookies:export-file'),
  clearCookies: (): Promise<void> => ipcRenderer.invoke('cookies:clear'),
  openLoginCookies: (
    targetUrl: string
  ): Promise<{ ok: boolean; count: number; message: string }> =>
    ipcRenderer.invoke('cookies:open-login', targetUrl),
  saveXCookies: (
    authToken: string,
    ct0?: string
  ): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('cookies:save-x-token', { authToken, ct0 }),

  minimizeToTray: (): Promise<void> => ipcRenderer.invoke('window:minimize-tray'),
  closeWindow: (): Promise<void> => ipcRenderer.invoke('window:close'),
  quitAppSafe: (): Promise<void> => ipcRenderer.invoke('app:quit-safe'),
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: (): Promise<void> => ipcRenderer.invoke('window:toggle-maximize'),

  onTasksUpdated: (cb: (tasks: TaskItem[]) => void) => {
    const listener = (_: unknown, tasks: TaskItem[]) => cb(tasks);
    ipcRenderer.on('tasks:updated', listener);
    return () => ipcRenderer.removeListener('tasks:updated', listener);
  },

  onMetricsUpdated: (cb: (metrics: SystemMetrics) => void) => {
    const listener = (_: unknown, metrics: SystemMetrics) => cb(metrics);
    ipcRenderer.on('system:metrics', listener);
    return () => ipcRenderer.removeListener('system:metrics', listener);
  },

  onToast: (cb: (msg: string) => void) => {
    const listener = (_: unknown, msg: string) => cb(msg);
    ipcRenderer.on('ui:toast', listener);
    return () => ipcRenderer.removeListener('ui:toast', listener);
  },

  onTorrentSelectionRequired: (cb: (payload: TorrentSelectionPrompt) => void) => {
    const listener = (_: unknown, payload: TorrentSelectionPrompt) => cb(payload);
    ipcRenderer.on('torrent:select-files', listener);
    return () => ipcRenderer.removeListener('torrent:select-files', listener);
  }
};

contextBridge.exposeInMainWorld('omnidl', api);
export type OmniDlApi = typeof api;
