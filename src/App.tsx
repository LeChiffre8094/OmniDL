import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpDown,
  Check,
  Clipboard,
  Download,
  FolderOpen,
  FolderPlus,
  Inbox,
  Link2,
  Minus,
  Pause,
  Play,
  Save,
  Search,
  Settings,
  Shuffle,
  Square,
  Upload,
  X
} from 'lucide-react';
import { ContextMenu } from './components/ContextMenu';
import { MediaPreviewModal } from './components/MediaPreviewModal';
import { PreferencesModal } from './components/PreferencesModal';
import { TaskCard } from './components/TaskCard';
import { TaskInfoModal } from './components/TaskInfoModal';
import { TorrentSelectModal } from './components/TorrentSelectModal';
import {
  AppConfig,
  ColorTag,
  EngineStatus,
  EngineType,
  formatSpeed,
  PreviewMediaFile,
  SystemMetrics,
  TaskItem,
  TorrentSelectionPrompt
} from './types';

const PRESET_COLORS: Record<'emerald' | 'ocean' | 'violet', string> = {
  emerald: '#00c853',
  ocean: '#0284c7',
  violet: '#7c3aed'
};

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [engines, setEngines] = useState<EngineStatus[]>([]);
  const [globalRunning, setGlobalRunning] = useState(true);
  const [metrics, setMetrics] = useState<SystemMetrics>({
    rssMB: 0,
    heapUsedMB: 0,
    activeDownloads: 0,
    totalSpeedBytesPerSec: 0,
    globalRunning: true,
    clipboardMonitoring: false
  });

  const [urlInput, setUrlInput] = useState('');
  const [forcedEngine, setForcedEngine] = useState<'' | EngineType>('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [openMenu, setOpenMenu] = useState<'' | 'task' | 'tools' | 'options' | 'help'>('');
  const [showPrefs, setShowPrefs] = useState(false);
  const [infoTaskId, setInfoTaskId] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<{
    title: string;
    dir: string;
    files: PreviewMediaFile[];
  } | null>(null);
  const [torrentPrompt, setTorrentPrompt] = useState<TorrentSelectionPrompt | null>(null);
  const lastSelectedIdRef = useRef<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; task: TaskItem } | null>(
    null
  );
  const [toast, setToast] = useState<string | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeGroup, setActiveGroup] = useState('');
  const [sortBy, setSortBy] = useState<'created' | 'title' | 'status'>('created');
  const toastTimer = useRef<number>();
  const searchInputRef = useRef<HTMLInputElement>(null);

  const showToastMsg = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  };

  useEffect(() => {
    window.omnidl.getInitialState().then((state) => {
      setConfig(state.config);
      setTasks(state.tasks);
      setEngines(state.engines);
      setGlobalRunning(state.globalRunning);
      window.omnidl
        .refreshEngines()
        .then((next) => setEngines(next))
        .catch(() => {});
    });

    const offTasks = window.omnidl.onTasksUpdated((next) => setTasks([...next]));
    const offMetrics = window.omnidl.onMetricsUpdated((m) => {
      setMetrics(m);
      setGlobalRunning(m.globalRunning);
    });
    const offToast = window.omnidl.onToast((msg) => showToastMsg(msg));
    const offTorrentSelect = window.omnidl.onTorrentSelectionRequired((payload) => {
      setTorrentPrompt(payload);
    });

    return () => {
      offTasks();
      offMetrics();
      offToast();
      offTorrentSelect();
    };
  }, []);

  // Apply theme, accent color & UI scale
  useEffect(() => {
    if (!config) return;
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = config.appearance.followSystemTheme ? prefersDark : config.appearance.darkMode;
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');

    const accent = config.appearance.customAccentEnabled
      ? config.appearance.customAccentColor
      : PRESET_COLORS[config.appearance.themePreset] || '#00c853';
    document.documentElement.style.setProperty('--accent', accent);
    document.documentElement.style.setProperty('--accent-hover', accent);
    document.documentElement.style.zoom = `${(config.appearance.uiScale || 100) / 100}`;
  }, [config]);

  const updateConfig = async (partial: Partial<AppConfig>) => {
    const updated = await window.omnidl.updateConfig(partial);
    setConfig(updated);
  };

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const t of tasks) if (t.group) set.add(t.group);
    return Array.from(set);
  }, [tasks]);

  const visibleTasks = useMemo(() => {
    let list = tasks.filter((t) => {
      if (activeGroup && t.group !== activeGroup) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        return (
          t.title.toLowerCase().includes(q) ||
          t.url.toLowerCase().includes(q) ||
          t.note.toLowerCase().includes(q) ||
          t.engine.toLowerCase().includes(q)
        );
      }
      return true;
    });

    list = [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      if (sortBy === 'status') return a.status.localeCompare(b.status);
      return b.createdAt - a.createdAt;
    });
    return list;
  }, [tasks, activeGroup, searchQuery, sortBy]);

  const completedCount = useMemo(
    () => tasks.filter((t) => t.status === 'completed').length,
    [tasks]
  );

  const totalProgressPct = tasks.length > 0 ? Math.round((completedCount / tasks.length) * 100) : 0;

  const handleSubmitUrl = async () => {
    if (!urlInput.trim()) return;
    const rawLines = urlInput
      .split(/[\r\n]+/)
      .map((l) => l.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
    const ed2kLines = rawLines.filter((l) => /^ed2k:\/\//i.test(l));
    if (ed2kLines.length > 0 && ed2kLines.length === rawLines.length) {
      const files = ed2kLines.map((line, i) => {
        const parts = line.split('|');
        let name = parts[2] || `ed2k-file-${i + 1}`;
        try {
          name = decodeURIComponent(name).trim();
        } catch {
          name = name.trim();
        }
        const length = parseInt(parts[3] || '0', 10) || 0;
        return { index: i + 1, relPath: name, length };
      });
      const firstName = files[0]?.relPath || 'ED2K 下载';
      const defaultFolder = firstName.replace(/\.[^.]{1,6}$/, '') || firstName;
      setTorrentPrompt({
        taskId: '__ed2k_pending__',
        kind: 'ed2k',
        title: defaultFolder,
        files,
        ed2kUrls: ed2kLines
      });
      setUrlInput('');
      return;
    }

    const added = await window.omnidl.addUrls(
      urlInput,
      activeGroup,
      forcedEngine || undefined
    );
    if (added.length > 0) {
      setUrlInput('');
    } else {
      showToastMsg('请输入有效网址、magnet:? 磁力链接、ed2k:// 链接或 .torrent 种子路径');
    }
  };

  const handleToggleGlobal = async () => {
    const next = !globalRunning;
    setGlobalRunning(next);
    await window.omnidl.setGlobalRunning(next);
  };

  const openTaskPreview = async (taskId: string) => {
    const data = await window.omnidl.getPreviewFiles(taskId);
    setPreviewData(data);
  };

  const handleContextAction = async (task: TaskItem, action: string, payload?: any) => {
    const targetIds =
      selectedIds.includes(task.id) && selectedIds.length > 0 ? selectedIds : [task.id];
    const targetTasks = tasks.filter((t) => targetIds.includes(t.id));

    switch (action) {
      case 'preview':
        await openTaskPreview(task.id);
        break;
      case 'open-folder':
        await window.omnidl.openFolder(task.outputDir);
        break;
      case 'open-browser':
        await window.omnidl.openExternal(task.url);
        break;
      case 'copy-url': {
        const urls = targetTasks.map((t) => t.url).join('\n');
        await window.omnidl.copyText(urls || task.url);
        showToastMsg(
          targetIds.length > 1 ? `已复制 ${targetIds.length} 条链接地址` : '已复制链接地址'
        );
        break;
      }
      case 'restart':
        await Promise.all(targetIds.map((id) => window.omnidl.restartTask(id)));
        break;
      case 'retry-proxy':
        await Promise.all(targetIds.map((id) => window.omnidl.retryTaskWithProxy(id, 'proxy')));
        showToastMsg(
          targetIds.length > 1
            ? `已将 ${targetIds.length} 个任务切换为代理模式并重新开始`
            : '已切换为代理模式并重新开始'
        );
        break;
      case 'retry-direct':
        await Promise.all(targetIds.map((id) => window.omnidl.retryTaskWithProxy(id, 'direct')));
        showToastMsg(
          targetIds.length > 1
            ? `已将 ${targetIds.length} 个任务切换为直连模式并重新开始`
            : '已切换为直连模式并重新开始'
        );
        break;
      case 'restart-unfinished':
        await window.omnidl.restartAllUnfinished();
        break;
      case 'clear-completed':
        await window.omnidl.clearCompleted();
        break;
      case 'mark-done':
        await Promise.all(
          targetIds.map((id) =>
            window.omnidl.updateTaskMeta(id, { status: 'completed', progress: 100 })
          )
        );
        break;
      case 'toggle-lock': {
        const nextLocked = !task.locked;
        await Promise.all(
          targetIds.map((id) => window.omnidl.updateTaskMeta(id, { locked: nextLocked }))
        );
        break;
      }
      case 'toggle-pin': {
        const nextPinned = !task.pinned;
        await Promise.all(
          targetIds.map((id) => window.omnidl.updateTaskMeta(id, { pinned: nextPinned }))
        );
        break;
      }
      case 'set-color':
        await Promise.all(
          targetIds.map((id) =>
            window.omnidl.updateTaskMeta(id, { colorTag: payload as ColorTag })
          )
        );
        break;
      case 'edit-title': {
        const nextTitle = window.prompt('修改任务标题', task.title);
        if (nextTitle !== null && nextTitle.trim()) {
          await window.omnidl.updateTaskMeta(task.id, { title: nextTitle.trim() });
        }
        break;
      }
      case 'edit-note': {
        const nextNote = window.prompt('编辑任务注释', task.note || '');
        if (nextNote !== null) {
          await Promise.all(
            targetIds.map((id) => window.omnidl.updateTaskMeta(id, { note: nextNote }))
          );
        }
        break;
      }
      case 'move-group': {
        const nextGroup = window.prompt('输入目标分组名（留空移回默认）', task.group || '');
        if (nextGroup !== null) {
          await Promise.all(
            targetIds.map((id) => window.omnidl.updateTaskMeta(id, { group: nextGroup.trim() }))
          );
        }
        break;
      }
      case 'delete-files': {
        const msg =
          targetIds.length > 1
            ? `确定删除选中的 ${targetIds.length} 个任务及其本地文件吗？`
            : `确定删除任务「${task.title}」及其本地文件吗？`;
        if (config?.advanced.deleteWithoutConfirm || window.confirm(msg)) {
          if (previewData && targetTasks.some((t) => t.outputDir === previewData.dir)) {
            setPreviewData(null);
          }
          await window.omnidl.releasePreview();
          await window.omnidl.removeTasks(targetIds, true);
          setSelectedIds((prev) => prev.filter((id) => !targetIds.includes(id)));
        }
        break;
      }
      case 'remove-only':
        await window.omnidl.removeTasks(targetIds, false);
        setSelectedIds((prev) => prev.filter((id) => !targetIds.includes(id)));
        break;
      case 'info':
        setInfoTaskId(task.id);
        break;
    }
  };

  // Global keyboard shortcuts matching Hitomi Downloader habits
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F5') {
        e.preventDefault();
        setShowPrefs((v) => !v);
      } else if (e.ctrlKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        window.omnidl.saveTasksNow();
        showToastMsg('任务列表已保存');
      } else if (e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.ctrlKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        window.omnidl.minimizeToTray();
      } else if (e.ctrlKey && e.key.toLowerCase() === 't' && config) {
        e.preventDefault();
        updateConfig({
          appearance: { ...config.appearance, alwaysOnTop: !config.appearance.alwaysOnTop }
        });
      } else if (e.altKey && e.key.toLowerCase() === 't' && config) {
        e.preventDefault();
        updateConfig({
          appearance: { ...config.appearance, hideThumbnails: !config.appearance.hideThumbnails }
        });
      } else if (e.ctrlKey && e.key.toLowerCase() === 'a') {
        const tag = (document.activeElement?.tagName || '').toLowerCase();
        if (tag !== 'input' && tag !== 'textarea' && visibleTasks.length > 0) {
          e.preventDefault();
          setSelectedIds(visibleTasks.map((t) => t.id));
        }
      } else if (e.key === 'Delete' && selectedIds.length > 0 && !showPrefs && !infoTaskId && !previewData) {
        const tag = (document.activeElement?.tagName || '').toLowerCase();
        if (tag !== 'input' && tag !== 'textarea') {
          e.preventDefault();
          const msg =
            selectedIds.length > 1
              ? `确定删除选中的 ${selectedIds.length} 个任务及其本地文件吗？`
              : '确定删除当前选中任务及其本地文件吗？';
          if (config?.advanced.deleteWithoutConfirm || window.confirm(msg)) {
            setPreviewData(null);
            window.omnidl.releasePreview().finally(() => {
              window.omnidl.removeTasks(selectedIds, true);
              setSelectedIds([]);
            });
          }
        }
      } else if (e.ctrlKey && e.key.toLowerCase() === 'r' && visibleTasks.length > 0) {
        e.preventDefault();
        const pick = visibleTasks[Math.floor(Math.random() * visibleTasks.length)];
        setSelectedIds([pick.id]);
      } else if (e.key === 'Escape') {
        setOpenMenu('');
        setContextMenu(null);
        setShowPrefs(false);
        setInfoTaskId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [config, visibleTasks, selectedIds, showPrefs, infoTaskId, previewData]);

  const infoTask = useMemo(
    () => tasks.find((t) => t.id === infoTaskId) || null,
    [tasks, infoTaskId]
  );

  if (!config) return null;

  const bgStyle = config.appearance.backgroundImage
    ? {
        backgroundImage: `linear-gradient(rgba(255,255,255,0.82), rgba(255,255,255,0.82)), url("file:///${config.appearance.backgroundImage.replace(
          /\\/g,
          '/'
        )}")`
      }
    : undefined;

  return (
    <div
      className="app-shell"
      style={bgStyle}
      onDragOver={(e) => {
        e.preventDefault();
      }}
      onDrop={async (e) => {
        e.preventDefault();
        const dropped = Array.from(e.dataTransfer.files || [])
          .map((f) => window.omnidl.getPathForFile(f))
          .filter((p) => /\.torrent$/i.test(p));
        if (dropped.length > 0) {
          const added = await window.omnidl.addUrls(dropped.join('\n'), activeGroup, 'aria2');
          if (added.length > 0) {
            showToastMsg(`已添加 ${added.length} 个种子任务`);
          }
        }
      }}
      onClick={() => {
        setOpenMenu('');
        setContextMenu(null);
      }}
    >
      {/* Custom Titlebar */}
      <div className="titlebar">
        <div className="titlebar-brand">
          <img src="./icon.png" alt="OmniDL" className="titlebar-logo-img" />
          <span>OmniDL</span>
          {metrics.activeDownloads > 0 && (
            <span style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 500 }}>
              ({metrics.activeDownloads} 运行中 · {formatSpeed(metrics.totalSpeedBytesPerSec)})
            </span>
          )}
        </div>
        <div className="titlebar-controls">
          <button className="win-btn" onClick={() => window.omnidl.minimizeWindow()}>
            <Minus size={14} />
          </button>
          <button className="win-btn" onClick={() => window.omnidl.toggleMaximizeWindow()}>
            <Square size={12} />
          </button>
          <button className="win-btn close" onClick={() => window.omnidl.closeWindow()}>
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Top Menu Bar */}
      <div className="menubar" onClick={(e) => e.stopPropagation()}>
        <div className="menubar-left">
          <button
            className={`menu-trigger ${openMenu === 'task' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'task' ? '' : 'task')}
          >
            任务
          </button>
          <button
            className={`menu-trigger ${openMenu === 'tools' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'tools' ? '' : 'tools')}
          >
            工具
          </button>
          <button
            className={`menu-trigger ${openMenu === 'options' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'options' ? '' : 'options')}
          >
            选项
          </button>
          <button
            className={`menu-trigger ${openMenu === 'help' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'help' ? '' : 'help')}
          >
            帮助
          </button>
        </div>

        <div className="menubar-search">
          <Search size={14} color="var(--text-muted)" />
          <input
            ref={searchInputRef}
            className="menubar-search-input"
            placeholder="搜索合集、网盘、识别码或链接 (Ctrl+F)..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              className="icon-btn"
              style={{ width: 20, height: 20 }}
              onClick={() => setSearchQuery('')}
              title="清空搜索"
            >
              <X size={13} />
            </button>
          )}
        </div>
        <div className="menubar-spacer" />

        {/* Dropdown: 任务 */}
        {openMenu === 'task' && (
          <div className="menu-dropdown" style={{ left: 12 }}>
            <button
              className="menu-item"
              onClick={async () => {
                await window.omnidl.saveTasksNow();
                setOpenMenu('');
                showToastMsg('任务列表已保存');
              }}
            >
              <span className="menu-item-left"><Save size={14} /> 保存</span>
              <span className="menu-shortcut">Ctrl+S</span>
            </button>
            <button
              className="menu-item"
              onClick={async () => {
                const ok = await window.omnidl.exportTasks(selectedIds);
                setOpenMenu('');
                if (ok) showToastMsg('已导出任务链接');
              }}
            >
              <span className="menu-item-left"><Upload size={14} /> 导出所选任务...</span>
            </button>
            <button
              className="menu-item"
              onClick={async () => {
                const picked = await window.omnidl.selectFile([
                  { name: 'BitTorrent 种子', extensions: ['torrent'] }
                ]);
                setOpenMenu('');
                if (picked) {
                  await window.omnidl.addUrls(picked, activeGroup, 'aria2');
                }
              }}
            >
              <span className="menu-item-left"><FolderOpen size={14} /> 打开 .torrent 种子...</span>
            </button>
            <button
              className="menu-item"
              onClick={async () => {
                const count = await window.omnidl.importTasks();
                setOpenMenu('');
                if (count > 0) showToastMsg(`已导入 ${count} 个任务`);
              }}
            >
              <span className="menu-item-left"><Download size={14} /> 导入任务...</span>
            </button>
            <div className="menu-sep" />
            <button
              className="menu-item"
              onClick={() => {
                const g = window.prompt('输入新分组名称');
                setOpenMenu('');
                if (g && g.trim()) setActiveGroup(g.trim());
              }}
            >
              <span className="menu-item-left"><FolderPlus size={14} /> 创建新组</span>
              <span className="menu-shortcut">Ctrl+G</span>
            </button>
            <button
              className="menu-item"
              onClick={() => {
                window.omnidl.minimizeToTray();
                setOpenMenu('');
              }}
            >
              <span className="menu-item-left">最小化到系统托盘</span>
              <span className="menu-shortcut">Ctrl+H</span>
            </button>
            <div className="menu-sep" />
            <button
              className="menu-item"
              onClick={() => {
                setOpenMenu('');
                window.omnidl.quitAppSafe();
              }}
            >
              <span className="menu-item-left"><X size={14} /> 退出软件</span>
              <span className="menu-shortcut">Alt+F4</span>
            </button>
          </div>
        )}

        {/* Dropdown: 工具 */}
        {openMenu === 'tools' && (
          <div className="menu-dropdown" style={{ left: 66 }}>
            <button
              className="menu-item"
              onClick={() => {
                setOpenMenu('');
                searchInputRef.current?.focus();
              }}
            >
              <span className="menu-item-left"><Search size={14} /> 搜索...</span>
              <span className="menu-shortcut">Ctrl+F</span>
            </button>
            <button
              className="menu-item"
              onClick={() => {
                if (visibleTasks.length > 0) {
                  const pick = visibleTasks[Math.floor(Math.random() * visibleTasks.length)];
                  setSelectedIds([pick.id]);
                }
                setOpenMenu('');
              }}
            >
              <span className="menu-item-left"><Shuffle size={14} /> 随机选择一个</span>
              <span className="menu-shortcut">Ctrl+R</span>
            </button>
            <button
              className="menu-item"
              onClick={async () => {
                const next = await window.omnidl.refreshEngines();
                setEngines(next);
                setOpenMenu('');
                const ready = next.filter((e) => e.available).map((e) => e.name).join(', ');
                showToastMsg(`已就绪引擎: ${ready || '无'}`);
              }}
            >
              <span className="menu-item-left"><Settings size={14} /> 检测外部引擎状态</span>
            </button>
          </div>
        )}

        {/* Dropdown: 选项 */}
        {openMenu === 'options' && (
          <div className="menu-dropdown" style={{ left: 120, width: 250 }}>
            <button
              className="menu-item"
              onClick={() =>
                updateConfig({
                  appearance: { ...config.appearance, alwaysOnTop: !config.appearance.alwaysOnTop }
                })
              }
            >
              <span className="menu-item-left">
                {config.appearance.alwaysOnTop ? <Check size={14} /> : <span style={{ width: 14 }} />}
                总是可见
              </span>
              <span className="menu-shortcut">Ctrl+T</span>
            </button>
            <button
              className="menu-item"
              onClick={() =>
                updateConfig({
                  advanced: {
                    ...config.advanced,
                    monitorClipboard: !config.advanced.monitorClipboard
                  }
                })
              }
            >
              <span className="menu-item-left">
                {config.advanced.monitorClipboard ? (
                  <Check size={14} />
                ) : (
                  <Clipboard size={14} />
                )}
                监视剪贴板
              </span>
            </button>
            <button
              className="menu-item"
              onClick={() =>
                updateConfig({
                  advanced: {
                    ...config.advanced,
                    deleteWithoutConfirm: !config.advanced.deleteWithoutConfirm
                  }
                })
              }
            >
              <span className="menu-item-left">
                {config.advanced.deleteWithoutConfirm ? (
                  <Check size={14} />
                ) : (
                  <span style={{ width: 14 }} />
                )}
                删除无需确认
              </span>
            </button>
            <button
              className="menu-item"
              onClick={() =>
                updateConfig({
                  advanced: { ...config.advanced, deleteToTrash: !config.advanced.deleteToTrash }
                })
              }
            >
              <span className="menu-item-left">
                {config.advanced.deleteToTrash ? (
                  <Check size={14} />
                ) : (
                  <span style={{ width: 14 }} />
                )}
                删除到回收站
              </span>
            </button>
            <button
              className="menu-item"
              onClick={() =>
                updateConfig({
                  appearance: {
                    ...config.appearance,
                    hideThumbnails: !config.appearance.hideThumbnails
                  }
                })
              }
            >
              <span className="menu-item-left">
                {config.appearance.hideThumbnails ? (
                  <Check size={14} />
                ) : (
                  <span style={{ width: 14 }} />
                )}
                隐藏缩略图
              </span>
              <span className="menu-shortcut">Alt+T</span>
            </button>

            <div className="menu-sep" />

            <div className="menu-slider-row">
              <span>缩略图大小</span>
              <input
                type="range"
                min={1}
                max={5}
                value={config.appearance.thumbnailSize}
                onChange={(e) =>
                  updateConfig({
                    appearance: { ...config.appearance, thumbnailSize: Number(e.target.value) }
                  })
                }
              />
            </div>
            <div className="menu-slider-row">
              <span>透明度</span>
              <input
                type="range"
                min={50}
                max={100}
                value={config.appearance.opacity}
                onChange={(e) =>
                  updateConfig({
                    appearance: { ...config.appearance, opacity: Number(e.target.value) }
                  })
                }
              />
            </div>

            <div className="menu-sep" />

            <button
              className="menu-item"
              onClick={() => {
                setShowPrefs(true);
                setOpenMenu('');
              }}
            >
              <span className="menu-item-left"><Settings size={14} /> 首选项</span>
              <span className="menu-shortcut">F5</span>
            </button>
          </div>
        )}

        {/* Dropdown: 帮助 */}
        {openMenu === 'help' && (
          <div className="menu-dropdown" style={{ left: 174 }}>
            <button
              className="menu-item"
              onClick={() => {
                setOpenMenu('');
                showToastMsg('OmniDL v0.19 — 原生调度 gallery-dl / yt-dlp / libtorrent / aMule');
              }}
            >
              <span>关于 OmniDL v0.19</span>
            </button>
          </div>
        )}
      </div>

      {/* Main URL Input Bar */}
      <div className="inputbar">
        <button
          className={`global-toggle ${globalRunning ? 'active' : ''}`}
          title={globalRunning ? '点击暂停全部任务' : '点击继续全部任务'}
          onClick={handleToggleGlobal}
        >
          <span className="global-toggle-knob">
            {globalRunning ? <Play size={14} fill="currentColor" /> : <Pause size={14} />}
          </span>
        </button>

        <div className="url-input-wrap">
          <button
            className="icon-btn"
            style={{ width: 26, height: 26 }}
            title="点击直接粘贴剪贴板内容"
            onClick={async () => {
              const text = (await window.omnidl.readClipboard()).trim();
              if (text) {
                setUrlInput(text);
                showToastMsg('已粘贴剪贴板内容');
              } else {
                showToastMsg('剪贴板为空');
              }
            }}
          >
            <Link2 size={16} />
          </button>
          <input
            className="url-input"
            placeholder="请输入网址、磁力 (magnet:?)、电驴 (ed2k://) 或拖入 .torrent 种子，回车立即下载"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSubmitUrl();
            }}
          />
          <select
            className="pref-select"
            style={{ height: 26, fontSize: 11.5, padding: '0 6px' }}
            title="强制指定下载引擎（默认自动识别）"
            value={forcedEngine}
            onChange={(e) => setForcedEngine(e.target.value as '' | EngineType)}
          >
            <option value="">自动路由</option>
            <option value="gallery-dl">gallery-dl</option>
            <option value="yt-dlp">yt-dlp</option>
            <option value="aria2">libtorrent (BT/磁力)</option>
            <option value="amule">aMule (ED2K)</option>
            <option value="http">HTTP 直连</option>
          </select>
          {urlInput && (
            <button className="icon-btn" onClick={() => setUrlInput('')}>
              <X size={14} />
            </button>
          )}
        </div>

        <button className="download-btn" onClick={handleSubmitUrl} title="开始下载">
          <Download size={20} />
        </button>
      </div>

      {/* Optional Filter / Group / Search Bar */}
      {groups.length > 0 && (
        <div className="filterbar">
          <button
            className={`filter-chip ${activeGroup === '' ? 'active' : ''}`}
            onClick={() => setActiveGroup('')}
          >
            全部 ({tasks.length})
          </button>
          {groups.map((g) => (
            <button
              key={g}
              className={`filter-chip ${activeGroup === g ? 'active' : ''}`}
              onClick={() => setActiveGroup(g)}
            >
              {g}
            </button>
          ))}
        </div>
      )}

      {/* Task List */}
      <div className="task-list">
        {visibleTasks.length === 0 ? (
          <div className="empty-state">
            <Inbox size={56} strokeWidth={1.3} />
            <span>当前没有任务</span>
            <span style={{ fontSize: 12 }}>
              粘贴网盘链接（如 gofile.io、bunkr）或音视频网址按回车即可开始
            </span>
          </div>
        ) : (
          visibleTasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              selected={selectedIds.includes(task.id)}
              hideThumbnails={config.appearance.hideThumbnails}
              thumbnailSize={config.appearance.thumbnailSize}
              onSelect={(e) => {
                if (e.shiftKey && lastSelectedIdRef.current) {
                  const anchorIdx = visibleTasks.findIndex((t) => t.id === lastSelectedIdRef.current);
                  const curIdx = visibleTasks.findIndex((t) => t.id === task.id);
                  if (anchorIdx >= 0 && curIdx >= 0) {
                    const [start, end] = anchorIdx < curIdx ? [anchorIdx, curIdx] : [curIdx, anchorIdx];
                    const rangeIds = visibleTasks.slice(start, end + 1).map((t) => t.id);
                    setSelectedIds((prev) =>
                      e.ctrlKey ? Array.from(new Set([...prev, ...rangeIds])) : rangeIds
                    );
                    return;
                  }
                }
                if (e.ctrlKey) {
                  setSelectedIds((prev) =>
                    prev.includes(task.id)
                      ? prev.filter((id) => id !== task.id)
                      : [...prev, task.id]
                  );
                  lastSelectedIdRef.current = task.id;
                } else {
                  setSelectedIds([task.id]);
                  lastSelectedIdRef.current = task.id;
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!selectedIds.includes(task.id)) {
                  setSelectedIds([task.id]);
                  lastSelectedIdRef.current = task.id;
                }
                setContextMenu({ x: e.clientX, y: e.clientY, task });
              }}
              onPauseResume={() => {
                if (task.status === 'downloading' || task.status === 'parsing') {
                  window.omnidl.pauseTask(task.id);
                } else {
                  window.omnidl.resumeTask(task.id);
                }
              }}
              onPreview={() => openTaskPreview(task.id)}
              onOpenFolder={() => window.omnidl.openFolder(task.outputDir)}
              onDeleteFiles={() => handleContextAction(task, 'delete-files')}
              onRestart={() => window.omnidl.restartTask(task.id)}
              onRemoveOnly={() => window.omnidl.removeTasks([task.id], false)}
              onOpenInfo={() => setInfoTaskId(task.id)}
            />
          ))
        )}
      </div>

      {/* Bottom Status Bar */}
      <div className="statusbar">
        <div className="statusbar-left">
          <button
            className="icon-btn"
            title={`切换排序（当前: ${sortBy}）`}
            onClick={() =>
              setSortBy((s) => (s === 'created' ? 'title' : s === 'title' ? 'status' : 'created'))
            }
          >
            <ArrowUpDown size={15} />
          </button>
          <button
            className="icon-btn"
            title="搜索过滤 (Ctrl+F)"
            onClick={() => {
              searchInputRef.current?.focus();
            }}
          >
            <Search size={15} />
          </button>
          <div className="total-progress-track">
            <div className="total-progress-fill" style={{ width: `${totalProgressPct}%` }} />
          </div>
        </div>

        <div className="statusbar-right">
          {config.advanced.showMemoryUsage && metrics.rssMB > 0 && (
            <span>RAM {metrics.rssMB} MB</span>
          )}
          {config.advanced.monitorClipboard && (
            <span style={{ color: 'var(--accent)', fontWeight: 600 }}>剪贴板监听中</span>
          )}
          <span>
            {completedCount} / {tasks.length}
          </span>
          <button
            className="icon-btn"
            title="打开下载根目录"
            onClick={() => window.omnidl.openFolder(config.general.saveDir)}
          >
            <FolderOpen size={16} />
          </button>
        </div>
      </div>

      {/* Floating Center Toast */}
      {toast && <div className="center-toast">{toast}</div>}

      {/* Context Menu */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          task={contextMenu.task}
          selectedCount={selectedIds.includes(contextMenu.task.id) ? selectedIds.length : 1}
          groups={groups}
          onClose={() => setContextMenu(null)}
          onAction={(action, payload) => handleContextAction(contextMenu.task, action, payload)}
        />
      )}

      {previewData && (
        <MediaPreviewModal
          title={previewData.title}
          dir={previewData.dir}
          files={previewData.files}
          onClose={() => setPreviewData(null)}
        />
      )}

      {torrentPrompt && (
        <TorrentSelectModal
          prompt={torrentPrompt}
          onConfirm={async (indices, startImmediately, customFolderName) => {
            const current = torrentPrompt;
            setTorrentPrompt(null);
            if (current.kind === 'ed2k' && current.ed2kUrls) {
              const pickedUrls = indices
                .map((idx) => current.ed2kUrls?.[idx - 1])
                .filter((u): u is string => Boolean(u));
              if (pickedUrls.length > 0) {
                await window.omnidl.addUrls(pickedUrls.join('\n'), activeGroup, 'amule', {
                  startImmediately,
                  customFolderName
                });
              }
            } else {
              await window.omnidl.confirmTorrentSelection(
                current.taskId,
                indices,
                startImmediately,
                customFolderName
              );
            }
          }}
          onClose={async () => {
            const current = torrentPrompt;
            setTorrentPrompt(null);
            if (current.kind !== 'ed2k' && current.taskId) {
              await window.omnidl.removeTasks([current.taskId], true);
            }
          }}
        />
      )}

      {/* Task Info & Live Log Modal */}
      {infoTask && <TaskInfoModal task={infoTask} onClose={() => setInfoTaskId(null)} />}

      {/* Preferences Modal */}
      {showPrefs && (
        <PreferencesModal
          config={config}
          engines={engines}
          onChange={updateConfig}
          onRefreshEngines={async () => {
            const next = await window.omnidl.refreshEngines();
            setEngines(next);
          }}
          onClose={() => setShowPrefs(false)}
        />
      )}
    </div>
  );
}
