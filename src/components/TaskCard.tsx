import React from 'react';
import {
  Eye,
  FolderOpen,
  Lock,
  MoreVertical,
  Pause,
  Pin,
  Play,
  RotateCcw,
  Trash2,
  X
} from 'lucide-react';
import { ColorTag, formatBytes, formatSpeed, TaskItem } from '../types';

export const COLOR_TAG_HEX: Record<ColorTag, string> = {
  '': 'transparent',
  red: '#ef4444',
  orange: '#f97316',
  yellow: '#eab308',
  green: '#22c55e',
  cyan: '#06b6d4',
  purple: '#a855f7',
  gray: '#94a3b8'
};

interface Props {
  task: TaskItem;
  selected: boolean;
  hideThumbnails: boolean;
  thumbnailSize: number;
  onSelect: (e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onPauseResume: () => void;
  onPreview: () => void;
  onOpenFolder: () => void;
  onDeleteFiles: () => void;
  onRestart: () => void;
  onRemoveOnly: () => void;
  onOpenInfo: () => void;
}

const STATUS_LABEL: Record<TaskItem['status'], string> = {
  queued: '排队中',
  parsing: '解析合集信息...',
  downloading: '下载中',
  compressing: '压缩打包中...',
  paused: '已暂停',
  completed: '已完成',
  error: '出错'
};

export const TaskCard: React.FC<Props> = ({
  task,
  selected,
  hideThumbnails,
  thumbnailSize,
  onSelect,
  onContextMenu,
  onPauseResume,
  onPreview,
  onOpenFolder,
  onDeleteFiles,
  onRestart,
  onRemoveOnly,
  onOpenInfo
}) => {
  const isRunning = task.status === 'downloading' || task.status === 'parsing';
  const thumbPx = 36 + thumbnailSize * 10;

  const titleClass =
    task.status === 'error'
      ? 'task-title err'
      : task.status === 'completed'
      ? 'task-title done'
      : 'task-title';

  const currentIndex =
    isRunning && task.totalFiles > 0
      ? Math.min(task.totalFiles, task.completedFiles + 1)
      : task.completedFiles;

  const countText =
    task.totalFiles > 0
      ? `${currentIndex} / ${task.totalFiles}`
      : task.completedFiles > 0
      ? `${task.completedFiles} 个文件`
      : task.status === 'completed'
      ? `${task.completedFiles} / ${task.completedFiles}`
      : `${task.progress.toFixed(0)}%`;

  return (
    <div
      className={`task-card ${selected ? 'selected' : ''}`}
      onClick={onSelect}
      onContextMenu={onContextMenu}
      onDoubleClick={onOpenFolder}
    >
      {!hideThumbnails && task.thumbnailPath && (
        <img
          className="task-thumb"
          src={`file:///${task.thumbnailPath.replace(/\\/g, '/')}`}
          alt=""
          style={{ width: thumbPx, height: thumbPx }}
        />
      )}

      <div className="task-body">
        <div className="task-top">
          <div className="task-title-wrap">
            {task.colorTag && (
              <span
                className="color-dot"
                style={{ backgroundColor: COLOR_TAG_HEX[task.colorTag] }}
              />
            )}
            {task.pinned && <Pin size={13} color="var(--accent)" />}
            {task.locked && <Lock size={13} color="var(--text-muted)" />}
            {task.siteName && <span className="site-pill">{task.siteName}</span>}
            {task.proxyOverride === 'proxy' && <span className="proxy-pill proxy">代理</span>}
            {task.proxyOverride === 'direct' && <span className="proxy-pill direct">直连</span>}
            <span
              className={titleClass}
              title={
                [
                  task.title,
                  task.albumName ? `合集/博主: ${task.albumName}` : '',
                  task.linkCode ? `识别码: ${task.linkCode}` : '',
                  task.note ? `注释: ${task.note}` : '',
                  task.url
                ]
                  .filter(Boolean)
                  .join('\n')
              }
            >
              {task.albumName || task.linkCode || task.title}
            </span>
            {task.linkCode && <span className="code-pill">{task.linkCode}</span>}
            {task.group && <span className="engine-pill">{task.group}</span>}
          </div>

          <div className="task-actions" onClick={(e) => e.stopPropagation()}>
            <button
              className="task-action-btn"
              title={isRunning ? '暂停' : '继续'}
              onClick={onPauseResume}
            >
              {isRunning ? <Pause size={15} /> : <Play size={15} />}
            </button>
            <button className="task-action-btn" title="预览 (V)" onClick={onPreview}>
              <Eye size={15} />
            </button>
            <button className="task-action-btn" title="打开文件夹" onClick={onOpenFolder}>
              <FolderOpen size={15} />
            </button>
            <button className="task-action-btn" title="删除任务与文件" onClick={onDeleteFiles}>
              <Trash2 size={15} />
            </button>
            <button className="task-action-btn" title="重新开始 (S)" onClick={onRestart}>
              <RotateCcw size={15} />
            </button>
            <button className="task-action-btn" title="任务信息与日志 (A)" onClick={onOpenInfo}>
              <MoreVertical size={15} />
            </button>
            <button className="task-action-btn" title="仅从列表移除" onClick={onRemoveOnly}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="task-bottom">
          <div className="task-progress-group">
            <span className={`engine-badge ${task.engine}`}>
              {task.engine === 'aria2' ? 'libtorrent' : task.engine}
            </span>
            <div className="progress-track">
              <div
                className={`progress-fill ${task.status === 'error' ? 'error' : ''} ${task.progressIndeterminate && isRunning ? 'indeterminate' : ''}`}
                style={{ width: `${Math.min(100, Math.max(0, task.progress))}%` }}
              />
            </div>
            <span className="task-count">
              {countText} · {STATUS_LABEL[task.status]}
              {task.totalFiles <= 1 && task.completedFiles <= 1 && (task.downloadedBytes > 0 || task.totalBytes > 0)
                ? task.totalBytes > 0 && task.status !== 'completed'
                  ? ` (${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)})`
                  : ` (${formatBytes(task.downloadedBytes)})`
                : ''}
              {task.currentFileName && isRunning ? ` · ${task.currentFileName}` : ''}
            </span>
          </div>

          <span className="task-speed">
            {task.status === 'error'
              ? task.errorMessage?.slice(0, 36) || '下载失败'
              : isRunning
              ? formatSpeed(task.speedBytesPerSec)
              : ''}
          </span>
        </div>
      </div>
    </div>
  );
};
